import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { HighlightField } from '@/components/settings/SettingsSearchContext'
import { SettingsCard, SettingsSubCard } from '@/components/settings/SettingsUi'
import type { SettingsSectionProps } from '@/components/settings/settingsTypes'
import { DiagnosticExportToast } from '@/components/DiagnosticExportToast'
import {
  buildDiagnosticExportRequest,
  collectHealthRendererContext,
  requestHealthRefresh,
} from '@/core/healthContext'
import { initMemoryService } from '@/core/memoryService'
import type {
  HealthCapabilitiesResult,
  HealthCapabilityId,
  HealthCapabilityItem,
  HealthOpenDirTarget,
  CapabilityRemediation,
  CapabilityStatus,
} from '../../shared/health'
import { LIVE2D_DOWNLOAD_URL } from '../../shared/health'
import type { LogExportResult } from '../../shared/ipc'

interface HealthGroup {
  id: string
  title: string
  ids: readonly HealthCapabilityId[]
}

const HEALTH_GROUPS: readonly HealthGroup[] = [
  {
    id: 'visual-voice',
    title: '形象与语音',
    ids: ['cubismCore', 'live2d', 'live2dModel3d', 'offlineVoice', 'onlineVoice'],
  },
  { id: 'device', title: '设备与感知', ids: ['microphone', 'camera'] },
  { id: 'runtime', title: '数据与运行时', ids: ['database', 'nativeModules', 'rag'] },
  {
    id: 'services',
    title: '服务与扩展',
    ids: ['ai', 'lan', 'mqtt', 'smtp', 'reminders', 'updater', 'plugins'],
  },
]

const STATUS_META: Record<
  CapabilityStatus,
  { label: string; dotClass: string; textClass: string }
> = {
  ready: { label: '正常', dotClass: 'bg-emerald-500', textClass: 'text-emerald-600' },
  missing: { label: '缺失', dotClass: 'bg-amber-400', textClass: 'text-amber-600' },
  loading: {
    label: '检查中',
    dotClass: 'bg-amber-400 animate-pulse',
    textClass: 'text-amber-600',
  },
  degraded: { label: '需注意', dotClass: 'bg-amber-400', textClass: 'text-amber-600' },
  error: { label: '错误', dotClass: 'bg-rose-500', textClass: 'text-rose-600' },
  disabled: { label: '已关闭', dotClass: 'bg-ink-faint', textClass: 'text-ink-soft' },
}

const REMEDIATION_LABEL: Record<CapabilityRemediation, string> = {
  openDir: '打开目录',
  downloadCore: '下载指引',
  configureAi: '配置 AI',
  'openSettings:ai': '去 AI 设置',
  'openSettings:voice': '去语音设置',
  'openSettings:services': '去服务设置',
  retry: '重试',
  restartApp: '重启应用',
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatCheckedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '未知'
  }
  try {
    return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return '未知'
  }
}

function openDirTargetFor(id: string): HealthOpenDirTarget | null {
  if (id === 'cubismCore') {
    return 'cubismCore'
  }
  if (id === 'live2d') {
    return 'live2dModels'
  }
  return null
}

function HealthSkeleton(): ReactElement {
  return (
    <div className="space-y-3" role="status" aria-live="polite" aria-busy="true">
      <div className="flex items-center gap-2 text-[11px] tracking-wider text-ink-faint">
        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
        正在检查能力状态…
      </div>
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="space-y-2 rounded-2xl border border-white/60 bg-white/45 p-4"
        >
          <div className="h-3 w-28 animate-pulse rounded bg-ink-faint/15" />
          <div className="h-2.5 w-full animate-pulse rounded bg-ink-faint/10" />
          <div className="h-2.5 w-2/3 animate-pulse rounded bg-ink-faint/10" />
        </div>
      ))}
    </div>
  )
}

interface SummaryCounts {
  ready: number
  attention: number
  loading: number
  disabled: number
  errors: number
}

function countSummary(result: HealthCapabilitiesResult | null): SummaryCounts {
  const counts: SummaryCounts = {
    ready: 0,
    attention: 0,
    loading: 0,
    disabled: 0,
    errors: 0,
  }
  if (result === null) {
    return counts
  }
  for (const item of result.capabilities) {
    if (item.status === 'ready') {
      counts.ready += 1
    } else if (item.status === 'loading') {
      counts.loading += 1
    } else if (item.status === 'disabled') {
      counts.disabled += 1
    } else {
      counts.attention += 1
      if (item.status === 'error') {
        counts.errors += 1
      }
    }
  }
  return counts
}

interface QuickNotice {
  text: string
}

const HEALTH_NOTICE_CLASS =
  'flex items-start gap-2 break-words rounded-xl border border-rose-300/70 bg-rose-50/90 px-3 py-2 text-[11px] leading-relaxed text-rose-700'

/**
 * 健康中心（Batch E）。
 *
 * 这里只显示并手动请求主进程的只读能力聚合；每个可执行动作都调用现有
 * IPC/设置回调，不在这里自动修复、轮询或启动任何能力。
 */
export default function HealthSection({
  themeColor,
  active,
  onSelectTab,
}: SettingsSectionProps): ReactElement {
  const [result, setResult] = useState<HealthCapabilitiesResult | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [exporting, setExporting] = useState<boolean>(false)
  const [notice, setNotice] = useState<QuickNotice | null>(null)
  const [exportResult, setExportResult] = useState<LogExportResult | null>(null)
  const loadedRef = useRef<boolean>(false)

  const refresh = useCallback(async (mode: 'initial' | 'manual'): Promise<void> => {
    if (mode === 'initial') {
      setLoading(true)
    } else {
      setRefreshing(true)
    }
    setError(null)
    try {
      const next = await window.electronAPI.getHealthCapabilities(
        collectHealthRendererContext(),
      )
      setResult(next)
      if (mode === 'manual') {
        // 只在用户主动重检后广播；Live2D 画布据此决定是否尝试恢复。
        requestHealthRefresh()
      }
    } catch (refreshError: unknown) {
      setError(toMessage(refreshError))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (!active || loadedRef.current) {
      return
    }
    loadedRef.current = true
    void refresh('initial')
  }, [active, refresh])

  const handleRefresh = useCallback((): void => {
    if (loading || refreshing) {
      return
    }
    void refresh('manual')
  }, [loading, refreshing, refresh])

  const handleOpenExports = useCallback(async (): Promise<void> => {
    try {
      const ok = await window.electronAPI.openHealthDir('exports')
      if (!ok) {
        setNotice({ text: '打开导出目录失败，请稍后重试。' })
      }
    } catch (openError: unknown) {
      setNotice({ text: `打开导出目录失败：${toMessage(openError)}` })
    }
  }, [])

  const handleExport = useCallback(async (): Promise<void> => {
    if (exporting) {
      return
    }
    setExporting(true)
    setNotice(null)
    setExportResult(null)
    try {
      const exportResponse = await window.electronAPI.exportDiagnostics(
        buildDiagnosticExportRequest(),
      )
      if (exportResponse.ok) {
        setExportResult(exportResponse)
      } else {
        setNotice({ text: exportResponse.message })
      }
    } catch (exportError: unknown) {
      setNotice({ text: `导出诊断包失败：${toMessage(exportError)}` })
    } finally {
      setExporting(false)
    }
  }, [exporting])

  const handleAction = useCallback(
    async (item: HealthCapabilityItem): Promise<void> => {
      const action = item.remediation
      if (action === undefined || busyId !== null) {
        return
      }
      setBusyId(item.id)
      setNotice(null)
      try {
        switch (action) {
          case 'openDir': {
            const target = openDirTargetFor(item.id)
            if (target === null) {
              setNotice({ text: '该项目前没有可打开的目录。' })
              break
            }
            const ok = await window.electronAPI.openHealthDir(target)
            if (!ok) {
              setNotice({ text: '打开目录失败，请稍后重试。' })
            }
            break
          }
          case 'downloadCore': {
            const ok = await window.electronAPI.openExternal(LIVE2D_DOWNLOAD_URL)
            if (!ok) {
              setNotice({ text: '无法打开下载指引，请检查网络或稍后重试。' })
            }
            break
          }
          case 'configureAi':
          case 'openSettings:ai':
            onSelectTab?.('ai')
            break
          case 'openSettings:voice':
            onSelectTab?.('voice')
            break
          case 'openSettings:services':
            onSelectTab?.('services')
            break
          case 'retry': {
            if (item.id === 'rag') {
              // 只有 unavailable 的 rag 能力会带 retry；点击瞬间再核对一次当前上下文。
              if (collectHealthRendererContext().ragStatus === 'unavailable') {
                try {
                  await initMemoryService()
                } catch (retryError: unknown) {
                  setNotice({ text: `本地记忆重试失败：${toMessage(retryError)}` })
                }
              }
            }
            await refresh('manual')
            break
          }
          case 'restartApp': {
            const ok = await window.electronAPI.relaunchApp()
            if (!ok) {
              setNotice({ text: '重启请求失败，请手动重启应用。' })
            }
            break
          }
        }
      } catch (actionError: unknown) {
        setNotice({ text: `执行操作失败：${toMessage(actionError)}` })
      } finally {
        setBusyId(null)
      }
    },
    [busyId, onSelectTab, refresh],
  )

  const counts = useMemo(() => countSummary(result), [result])
  const grouped = useMemo(() => {
    if (result === null) {
      return []
    }
    const knownIds = new Set<string>(HEALTH_GROUPS.flatMap((group) => [...group.ids]))
    const groups = HEALTH_GROUPS.map((group) => ({
      id: group.id,
      title: group.title,
      items: group.ids
        .map((id) => result.capabilities.find((item) => item.id === id))
        .filter((item): item is HealthCapabilityItem => item !== undefined),
    }))
    const other = result.capabilities.filter((item) => !knownIds.has(item.id))
    if (other.length > 0) {
      groups.push({ id: 'other', title: '其他', items: other })
    }
    return groups.filter((group) => group.items.length > 0)
  }, [result])

  const allReady =
    result !== null && counts.attention === 0 && counts.loading === 0
  const summaryText =
    result === null
      ? loading
        ? '正在读取能力状态…'
        : '健康状态读取失败'
      : [
          `${String(counts.ready)} 项正常`,
          `${String(counts.attention)} 项需要处理`,
          ...(counts.loading > 0 ? [`${String(counts.loading)} 项检查中`] : []),
          ...(counts.disabled > 0 ? [`${String(counts.disabled)} 项已关闭`] : []),
        ].join('，')
  const overallDotClass =
    result === null
      ? loading
        ? 'bg-ink-faint animate-pulse'
        : 'bg-rose-500'
      : counts.errors > 0
        ? 'bg-rose-500'
        : counts.attention > 0 || counts.loading > 0
          ? 'bg-amber-400'
          : 'bg-emerald-500'

  return (
    <div className="space-y-4">
      <HighlightField fieldId="health-summary">
        <SettingsCard className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-semibold tracking-wide text-ink">
                <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${overallDotClass}`} />
                {summaryText}
              </p>
              <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
                {result === null
                  ? '主进程只读检查运行库、模型、语音、数据库与外部服务状态。'
                  : `上次检查：${formatCheckedAt(result.generatedAt)} · 只读聚合，不自动修复`}
              </p>
            </div>
            <HighlightField fieldId="health-export" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loading || refreshing}
                onClick={handleRefresh}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {refreshing || loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
                )}
                {refreshing ? '检查中…' : '重新检查'}
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => {
                  void handleExport()
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
                style={{ backgroundColor: themeColor }}
              >
                {exporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                ) : (
                  <FileText className="h-3.5 w-3.5" strokeWidth={2} />
                )}
                {exporting ? '导出中…' : '导出诊断包'}
              </button>
            </HighlightField>
          </div>

          {error !== null ? (
            <p role="alert" className={HEALTH_NOTICE_CLASS}>
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span>
                健康检查刷新失败：{error}
                {result !== null ? '（仍显示上次结果）' : ''}
              </span>
            </p>
          ) : null}
          {notice !== null ? (
            <p role="alert" className={HEALTH_NOTICE_CLASS}>
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span>{notice.text}</span>
            </p>
          ) : null}
        </SettingsCard>
      </HighlightField>

      <HighlightField fieldId="health-capabilities">
        {loading && result === null ? (
          <HealthSkeleton />
        ) : result === null ? (
          <SettingsSubCard
            title="无法读取健康状态"
            description={error ?? '请稍后重试；如果问题持续，可导出一份诊断包排查。'}
          >
            <button
              type="button"
              onClick={() => {
                void refresh('initial')
              }}
              className="flex w-fit items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
              重试
            </button>
          </SettingsSubCard>
        ) : (
          <div className="space-y-3">
            {allReady ? (
              <div
                role="status"
                className="flex items-center gap-2 rounded-2xl border border-emerald-300/70 bg-emerald-50/90 px-4 py-3 text-xs font-medium text-emerald-700"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2} />
                所有核心能力就绪
              </div>
            ) : null}

            {grouped.map((group) => (
              <SettingsSubCard key={group.id} title={group.title}>
                <div className="space-y-2">
                  {group.items.map((item) => {
                    const meta = STATUS_META[item.status]
                    const action = item.remediation
                    const busy = busyId === item.id
                    return (
                      <div
                        key={item.id}
                        className="flex flex-col gap-2 rounded-xl bg-white/50 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span
                            aria-hidden
                            className={`mt-1 h-2 w-2 shrink-0 rounded-full ${meta.dotClass}`}
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-xs font-semibold tracking-wide text-ink">
                                {item.label}
                              </p>
                              <span className={`text-[10px] ${meta.textClass}`}>
                                {meta.label}
                              </span>
                            </div>
                            {item.detail !== undefined ? (
                              <p className="mt-0.5 break-words text-[10px] leading-relaxed text-ink-soft">
                                {item.detail}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        {action !== undefined ? (
                          <button
                            type="button"
                            disabled={busyId !== null}
                            onClick={() => {
                              void handleAction(item)
                            }}
                            className="flex shrink-0 items-center justify-center gap-1 self-start rounded-lg border border-white/80 bg-white/80 px-2.5 py-1.5 text-[10px] font-semibold text-ink-soft transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-50 sm:self-center"
                          >
                            {busy ? (
                              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
                            ) : null}
                            {REMEDIATION_LABEL[action]}
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </SettingsSubCard>
            ))}
          </div>
        )}
      </HighlightField>

      {exportResult !== null ? (
        <DiagnosticExportToast
          result={exportResult}
          onOpenDir={() => {
            void handleOpenExports()
          }}
          onClose={() => {
            setExportResult(null)
          }}
        />
      ) : null}
    </div>
  )
}
