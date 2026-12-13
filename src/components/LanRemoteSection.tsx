import { Copy, Loader2, QrCode, Smartphone, Wifi } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { LanRemoteStatus } from '../../shared/ipc'
import { HighlightField } from '@/components/settings/SettingsSearchContext'

export interface LanRemoteSectionProps {
  themeColor: string
  active: boolean
}

const OFFLINE_STATUS: LanRemoteStatus = {
  running: false,
  port: null,
  token: null,
  lanIp: null,
  url: null,
  qrDataUrl: null,
  clients: 0,
  message: '未启动',
}

/**
 * 局域网遥控面板（Sprint 8.5 任务三）。
 *
 * 服务器完全由主进程管理，这里只做开关、状态展示与二维码。
 * Token 已经在二维码 URL 中；手机上打开页面后 WebSocket 会再次校验。
 */
export default function LanRemoteSection({
  themeColor,
  active,
}: LanRemoteSectionProps): ReactElement {
  const [status, setStatus] = useState<LanRemoteStatus>(OFFLINE_STATUS)
  const [busy, setBusy] = useState<boolean>(false)
  const [hint, setHint] = useState<string>('')

  useEffect(() => {
    if (!active) {
      return
    }
    let cancelled = false
    void window.electronAPI
      .getLanStatus()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setHint(`读取局域网状态失败：${error instanceof Error ? error.message : String(error)}`)
        }
      })

    const off = window.electronAPI.onLanStatus((next) => {
      setStatus(next)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [active])

  const toggleServer = useCallback(async (): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    setHint('')
    try {
      const next = status.running
        ? await window.electronAPI.stopLanRemote()
        : await window.electronAPI.startLanRemote()
      setStatus(next)
      setHint(next.message)
    } catch (error: unknown) {
      setHint(`操作失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }, [busy, status.running])

  const copyUrl = useCallback(async (): Promise<void> => {
    if (status.url === null) {
      return
    }
    try {
      await navigator.clipboard.writeText(status.url)
      setHint('已复制局域网地址')
    } catch {
      setHint('复制失败，请手动选择地址复制')
    }
  }, [status.url])

  return (
    <div className="space-y-3">
      <HighlightField fieldId="lan-server">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
              <Smartphone className="h-3.5 w-3.5" strokeWidth={2} />
              局域网遥控
            </h3>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              手机连接同一个 Wi-Fi，扫码后即可聊天、控制媒体、触发角色动作。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={status.running}
            aria-label="开启局域网遥控"
            disabled={busy}
            onClick={() => {
              void toggleServer()
            }}
            className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              status.running ? '' : 'bg-ink-faint/40'
            }`}
            style={status.running ? { backgroundColor: themeColor } : undefined}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                status.running ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center gap-2 rounded-xl bg-white/60 px-3 py-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              status.running ? 'bg-emerald-500' : 'bg-ink-faint/50'
            }`}
          />
          <p className="min-w-0 flex-1 text-[10px] leading-relaxed text-ink-soft">
            {busy ? '正在处理…' : status.message}
          </p>
          {status.running ? (
            <span className="shrink-0 rounded-full bg-white/70 px-2 py-0.5 text-[9px] text-ink-faint">
              {status.clients} 台手机
            </span>
          ) : null}
        </div>

        {hint.length > 0 ? (
          <p className="rounded-lg bg-white/70 px-3 py-2 text-[10px] leading-relaxed text-ink-soft">
            {hint}
          </p>
        ) : null}
        </section>
      </HighlightField>

      {status.running ? (
        <>
          <HighlightField fieldId="lan-server">
            <section className="space-y-2 rounded-2xl border border-white/60 bg-white/40 p-3.5">
            <div className="flex items-center gap-1.5">
              <Wifi className="h-3.5 w-3.5 text-ink-soft" strokeWidth={2} />
              <p className="text-[11px] font-medium tracking-wider text-ink-soft">连接地址</p>
              {busy ? <Loader2 className="h-3 w-3 animate-spin text-ink-faint" /> : null}
            </div>

            <div className="space-y-1">
              <p className="text-[10px] text-ink-faint">局域网 IP</p>
              <p className="select-text break-all rounded-lg bg-white/60 px-2.5 py-1.5 font-mono text-[11px] text-ink-soft">
                {status.lanIp ?? '未找到局域网 IPv4，请检查 Wi-Fi / 网线连接'}
              </p>
            </div>

            <div className="space-y-1">
              <p className="text-[10px] text-ink-faint">手机访问地址</p>
              <div className="flex gap-1.5">
                <p className="select-text min-w-0 flex-1 break-all rounded-lg bg-white/60 px-2.5 py-1.5 font-mono text-[10px] leading-relaxed text-ink-soft">
                  {status.url ?? '—'}
                </p>
                <button
                  type="button"
                  aria-label="复制局域网地址"
                  title="复制地址"
                  disabled={status.url === null}
                  onClick={() => {
                    void copyUrl()
                  }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/70 bg-white/70 text-ink-soft transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Copy className="h-3.5 w-3.5" strokeWidth={2} />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] text-ink-faint">本次 Token</p>
              <p className="font-mono text-[11px] tracking-[0.24em] text-ink-soft">
                {status.token ?? '—'}
              </p>
            </div>
            </section>
          </HighlightField>

          <HighlightField fieldId="lan-qr">
            <section className="space-y-2 rounded-2xl border border-white/60 bg-white/40 p-3.5">
            <div className="flex items-center gap-1.5">
              <QrCode className="h-3.5 w-3.5 text-ink-soft" strokeWidth={2} />
              <p className="text-[11px] font-medium tracking-wider text-ink-soft">手机扫码连接</p>
            </div>
            {status.qrDataUrl !== null ? (
              <div className="flex justify-center rounded-2xl bg-white p-3">
                <img
                  src={status.qrDataUrl}
                  alt="局域网遥控二维码"
                  width={240}
                  height={240}
                  className="h-auto w-full max-w-[240px]"
                />
              </div>
            ) : (
              <p className="rounded-xl bg-white/60 px-3 py-2 text-[10px] leading-relaxed text-ink-faint">
                二维码生成失败，请复制上方地址手动打开。
              </p>
            )}
            <p className="text-[10px] leading-relaxed text-ink-faint">
              扫码后页面会通过 Token 建立 WebSocket；Token 错误会被服务器直接返回 403
              并断开。请勿把二维码截图发到公共网络。首次开启时 Windows
              可能弹出防火墙提示，请允许“专用网络”访问。
            </p>
            </section>
          </HighlightField>
        </>
      ) : (
        <section className="rounded-2xl border border-white/60 bg-white/40 p-3.5">
          <p className="text-[10px] leading-relaxed text-ink-faint">
            服务器默认监听 8080 端口；如果被占用会自动尝试 8081、8082…。
            打开开关后这里会显示局域网 IP、随机 6 位 Token 和二维码。
          </p>
        </section>
      )}
    </div>
  )
}
