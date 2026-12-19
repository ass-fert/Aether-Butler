import {
  CheckCircle2,
  Download,
  FileText,
  FolderOpen,
  Info,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { HighlightField } from '@/components/settings/SettingsSearchContext'
import { DiagnosticExportToast } from '@/components/DiagnosticExportToast'
import { buildDiagnosticExportRequest } from '@/core/healthContext'
import { applyUpdateEvent } from '@/core/updateStatus'
import { useAppStore } from '@/store/useAppStore'
import type {
  AppInfo,
  LogExportResult,
  UpdateEvent,
  UpdateStatus,
} from '../../shared/ipc'

export interface AboutSectionProps {
  themeColor: string
  /** 当前是否处于激活的 Tab：避免抽屉没打开就发 IPC */
  active: boolean
}

type BusyAction = 'check' | 'download' | 'install' | 'export' | null

interface Notice {
  kind: 'success' | 'error' | 'info'
  text: string
}

/** 更新状态在 UI 上的展示元数据：颜色 + 文案与 shared/ipc 的 4 个状态一一对应 */
const UPDATE_STATUS_META: Record<
  UpdateStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  idle: { label: '未检查', dotClass: 'bg-ink-faint', textClass: 'text-ink-soft' },
  checking: { label: '检查中', dotClass: 'bg-amber-400 animate-pulse', textClass: 'text-amber-600' },
  available: { label: '发现新版本', dotClass: 'bg-halo-500', textClass: 'text-halo-700' },
  downloaded: { label: '等待重启', dotClass: 'bg-emerald-500', textClass: 'text-emerald-600' },
}

const NOTICE_DURATION_MS = 6000

/** 前端缓存最多展示多少条；与 store 的 200 条上限解耦，面板里只看最近的 */
const RECENT_LOG_PREVIEW = 5

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pickLogLines(lines: string[]): string[] {
  return lines.slice(-RECENT_LOG_PREVIEW)
}

/**
 * 关于与诊断面板（Sprint 8.1 任务二 / 任务三）。
 *
 * 这里刻意不碰任何凭据：只展示版本、更新状态与日志路径。
 * 「导出诊断包」会把前端异常缓存、主/渲染日志、能力状态与配置结构交给主进程，
 * 脱敏后打包成 userData/exports/diagnostics-<timestamp>.zip；界面提示 ZIP 路径
 * 并提供「打开所在目录」。日志目录入口仍独立保留。
 */
export default function AboutSection({ themeColor, active }: AboutSectionProps): ReactElement {
  const logs = useAppStore((state) => state.logs)
  const clearLogs = useAppStore((state) => state.clearLogs)
  const updateStatus = useAppStore((state) => state.updateStatus)
  const updateVersion = useAppStore((state) => state.updateVersion)

  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [updateDetail, setUpdateDetail] = useState<UpdateEvent | null>(null)
  const [busy, setBusy] = useState<BusyAction>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [exportResult, setExportResult] = useState<LogExportResult | null>(null)

  const noticeTimerRef = useRef<number | null>(null)
  const loadedRef = useRef<boolean>(false)

  const showNotice = useCallback((kind: Notice['kind'], text: string): void => {
    setNotice({ kind, text })
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null)
      noticeTimerRef.current = null
    }, NOTICE_DURATION_MS)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [])

  // 首次进入该 Tab 时读取版本信息与更新快照（之后靠事件推送增量更新）
  useEffect(() => {
    if (!active || loadedRef.current) {
      return
    }
    loadedRef.current = true

    let cancelled = false
    void (async () => {
      try {
        const [info, snapshot] = await Promise.all([
          window.electronAPI.getAppInfo(),
          window.electronAPI.getUpdateSnapshot(),
        ])
        if (cancelled) {
          return
        }
        setAppInfo(info)
        setUpdateDetail(snapshot)
        applyUpdateEvent(snapshot)
      } catch (error: unknown) {
        if (!cancelled) {
          showNotice('error', `读取应用信息失败：${toMessage(error)}`)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [active, showNotice])

  // 订阅更新状态：后台检查的进度/失败也要在面板里实时可见
  useEffect(() => {
    if (!active) {
      return
    }

    const offUpdate = window.electronAPI.onUpdateStatus((event: UpdateEvent) => {
      setUpdateDetail(event)
      applyUpdateEvent(event)
      // 自动检查失败时给一次提示；成功/进行中的状态由卡片本身表达，不弹提示
      if (event.phase === 'error') {
        showNotice('error', event.message)
      }
    })

    return () => {
      offUpdate()
    }
  }, [active, showNotice])

  const handleCheck = useCallback(async (): Promise<void> => {
    setBusy('check')
    try {
      const result = await window.electronAPI.checkForUpdates()
      setUpdateDetail({
        phase: result.phase,
        version: result.version,
        message: result.message,
        progress: null,
      })
      showNotice(result.ok ? 'success' : 'info', result.message)
    } catch (error: unknown) {
      showNotice('error', `检查更新失败：${toMessage(error)}`)
    } finally {
      setBusy(null)
    }
  }, [showNotice])

  const handleDownload = useCallback(async (): Promise<void> => {
    setBusy('download')
    try {
      const result = await window.electronAPI.downloadUpdate(false)
      showNotice(result.ok ? 'info' : 'error', result.message)
    } catch (error: unknown) {
      showNotice('error', `下载更新失败：${toMessage(error)}`)
    } finally {
      setBusy(null)
    }
  }, [showNotice])

  const handleInstall = useCallback(async (): Promise<void> => {
    setBusy('install')
    try {
      const ok = await window.electronAPI.quitAndInstallUpdate()
      if (!ok) {
        showNotice('error', '更新尚未下载完成，暂时无法重启安装')
      }
      // 成功时应用会立即退出安装，这里不需要再改 UI 状态
    } catch (error: unknown) {
      showNotice('error', `重启安装失败：${toMessage(error)}`)
      setBusy(null)
    }
  }, [showNotice])

  const handleExport = useCallback(async (): Promise<void> => {
    setBusy('export')
    setExportResult(null)
    try {
      const result = await window.electronAPI.exportDiagnostics(buildDiagnosticExportRequest())
      if (result.ok) {
        setNotice(null)
        setExportResult(result)
      } else {
        showNotice('error', result.message)
      }
    } catch (error: unknown) {
      showNotice('error', `导出诊断包失败：${toMessage(error)}`)
    } finally {
      setBusy(null)
    }
  }, [showNotice])

  const handleOpenDir = useCallback(
    async (target: 'logs' | 'exports'): Promise<void> => {
      try {
        const ok = await window.electronAPI.openHealthDir(target)
        if (!ok) {
          showNotice('error', target === 'logs' ? '打开日志目录失败' : '打开导出目录失败')
        }
      } catch (error: unknown) {
        showNotice(
          'error',
          `${target === 'logs' ? '打开日志目录' : '打开导出目录'}失败：${toMessage(error)}`,
        )
      }
    },
    [showNotice],
  )

  const statusMeta = UPDATE_STATUS_META[updateStatus]
  const progress = updateDetail?.progress ?? null
  const checking = busy === 'check' || updateStatus === 'checking'
  const downloading = busy === 'download'
  const installing = busy === 'install'
  const exporting = busy === 'export'
  const recentLogs = pickLogLines(logs)
  // 下载进度到达后按钮仍然存在：必须锁住它，否则用户会以为没反应而重复点击
  const downloadInProgress = downloading || (progress !== null && updateStatus === 'available')

  return (
    <div className="space-y-4">
      {/* ================= 应用信息 ================= */}
      <HighlightField fieldId="about-version">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-center gap-3">
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-card"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-5 w-5 text-white" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-wide text-ink">
              {appInfo === null ? 'AI 管家' : appInfo.name}
            </p>
            <p className="mt-0.5 text-[10px] text-ink-faint">
              {appInfo === null
                ? '读取版本信息…'
                : `v${appInfo.version}${appInfo.isPackaged ? '' : ' · 开发模式'}`}
            </p>
          </div>
        </div>

        {appInfo === null ? (
          <p className="text-[10px] leading-relaxed text-ink-faint">
            正在向主进程读取运行时版本…
          </p>
        ) : (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[10px]">
            <div className="min-w-0">
              <dt className={LABEL_CLASS}>Electron</dt>
              <dd className="mt-0.5 truncate font-mono text-ink-soft">{appInfo.electron}</dd>
            </div>
            <div className="min-w-0">
              <dt className={LABEL_CLASS}>Chromium</dt>
              <dd className="mt-0.5 truncate font-mono text-ink-soft">{appInfo.chrome}</dd>
            </div>
            <div className="min-w-0">
              <dt className={LABEL_CLASS}>Node</dt>
              <dd className="mt-0.5 truncate font-mono text-ink-soft">{appInfo.node}</dd>
            </div>
            <div className="min-w-0">
              <dt className={LABEL_CLASS}>平台</dt>
              <dd className="mt-0.5 truncate font-mono text-ink-soft">
                {appInfo.platform} · {appInfo.arch}
              </dd>
            </div>
          </dl>
        )}
        </section>
      </HighlightField>

      {/* ================= 自动更新 ================= */}
      <HighlightField fieldId="about-update">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
              自动更新
            </h3>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              后台每 4 小时检查一次；发现新版本会弹出系统通知，由你决定何时下载与重启。
            </p>
          </div>
          <span
            className={`flex shrink-0 items-center gap-1.5 rounded-full border border-white/70 bg-white/60 px-2.5 py-1 text-[10px] ${statusMeta.textClass}`}
          >
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`} />
            {statusMeta.label}
          </span>
        </div>

        <p className="rounded-xl bg-white/60 px-3 py-2 text-[10px] leading-relaxed text-ink-soft">
          {updateDetail === null
            ? updateStatus === 'idle'
              ? '尚未检查更新。'
              : `当前状态：${statusMeta.label}`
            : updateDetail.message}
          {updateVersion !== null && updateStatus !== 'checking' ? (
            <span className="ml-1 font-mono text-ink-faint">v{updateVersion}</span>
          ) : null}
        </p>

        {progress !== null && updateStatus === 'available' ? (
          <div
            role="progressbar"
            aria-label="更新下载进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            className="h-1.5 w-full overflow-hidden rounded-full bg-halo-100"
          >
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, progress))}%`, backgroundColor: themeColor }}
            />
          </div>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            disabled={checking || downloading || installing}
            onClick={() => {
              void handleCheck()
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {checking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
            )}
            {checking ? '检查中…' : '检查更新'}
          </button>

          {updateStatus === 'available' ? (
            <button
              type="button"
              disabled={downloadInProgress || installing}
              onClick={() => {
                void handleDownload()
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              style={{ backgroundColor: themeColor }}
            >
              {downloadInProgress ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <Download className="h-3.5 w-3.5" strokeWidth={2} />
              )}
              {downloadInProgress ? '下载中…' : '下载更新'}
            </button>
          ) : null}

          {updateStatus === 'downloaded' ? (
            <button
              type="button"
              disabled={installing}
              onClick={() => {
                void handleInstall()
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-card transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {installing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
              )}
              重启并安装
            </button>
          ) : null}
        </div>

        {appInfo !== null && !appInfo.isPackaged ? (
          <p className="text-[10px] leading-relaxed text-ink-faint">
            当前是开发模式：更新检查只会返回提示，打包安装后才会真正请求 GitHub Releases。
          </p>
        ) : null}
        </section>
      </HighlightField>

      {/* ================= 诊断日志 ================= */}
      <HighlightField fieldId="about-logs">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
              <FileText className="h-3.5 w-3.5" strokeWidth={2} />
              本地诊断日志
            </h3>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              主进程 console / 未捕获异常写入 main.log，渲染进程异常写入 renderer.log，
              两者都会在 5MB / 2MB 后自动轮转；导出诊断包会附带最近日志、能力状态、
              数据库计数与配置结构，密钥、账号与路径均会脱敏。
            </p>
          </div>
          <span className="flex shrink-0 items-center gap-1 rounded-full border border-white/70 bg-white/60 px-2.5 py-1 text-[10px] text-ink-soft">
            <Info className="h-3 w-3" strokeWidth={2} />
            {logs.length} 条
          </span>
        </div>

        {appInfo !== null && appInfo.logPath.length > 0 ? (
          <p className="select-text break-all rounded-xl bg-white/60 px-3 py-2 font-mono text-[10px] leading-relaxed text-ink-faint">
            {appInfo.logPath}
          </p>
        ) : null}

        {recentLogs.length > 0 ? (
          <details className="rounded-xl border border-white/60 bg-white/60 px-3 py-2">
            <summary className="cursor-pointer select-none text-[10px] font-medium tracking-wider text-ink-faint">
              最近 {recentLogs.length} 条前端异常
            </summary>
            <pre className="select-text mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-ink-soft">
              {recentLogs.join('\n\n')}
            </pre>
          </details>
        ) : (
          <p className="rounded-xl bg-white/60 px-3 py-2 text-[10px] leading-relaxed text-ink-faint">
            暂无前端异常记录。运行稳定时这里保持为空。
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              void handleExport()
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
            style={{ backgroundColor: themeColor }}
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <FileText className="h-3.5 w-3.5" strokeWidth={2} />
            )}
            {exporting ? '导出中…' : '导出诊断包'}
          </button>
          <button
            type="button"
            onClick={() => {
              void handleOpenDir('logs')
            }}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90"
          >
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={2} />
            打开日志目录
          </button>
          <button
            type="button"
            disabled={exporting || logs.length === 0}
            onClick={clearLogs}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
            清空缓存
          </button>
        </div>
        </section>
      </HighlightField>

      {/* ================= 操作结果提示 ================= */}
      {notice !== null ? (
        <div
          role="status"
          aria-live="polite"
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 shadow-card backdrop-blur-md ${
            notice.kind === 'success'
              ? 'border-emerald-300/70 bg-emerald-50/90'
              : notice.kind === 'error'
                ? 'border-rose-300/70 bg-rose-50/90'
                : 'border-white/70 bg-white/80'
          }`}
        >
          {notice.kind === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" strokeWidth={2} />
          ) : notice.kind === 'error' ? (
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" strokeWidth={2} />
          ) : (
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-soft" strokeWidth={2} />
          )}
          <p
            className={`break-words text-[11px] leading-relaxed ${
              notice.kind === 'success'
                ? 'text-emerald-700'
                : notice.kind === 'error'
                  ? 'text-rose-700'
                  : 'text-ink-soft'
            }`}
          >
            {notice.text}
          </p>
        </div>
      ) : null}

      {exportResult !== null ? (
        <DiagnosticExportToast
          result={exportResult}
          onOpenDir={() => {
            void handleOpenDir('exports')
          }}
          onClose={() => {
            setExportResult(null)
          }}
        />
      ) : null}
    </div>
  )
}
