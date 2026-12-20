import { Copy, Eye, EyeOff, Server, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { HighlightField } from '@/components/settings/SettingsSearchContext'
import { Button, Input, Switch } from '@/components/ui'
import { showToast as enqueueToast } from '@/core/toastQueue'
import {
  RELAY_CAPABILITIES,
  RELAY_MAX_RETRIES,
  type RelayConfigSaveResult,
  type RelayConfigUpdate,
  type RelayState,
  type RelayStatus,
} from '../../../../shared/relay'

export interface RelaySectionProps {
  active: boolean
}

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const STATE_META: Record<
  RelayState,
  { label: string; dotClass: string; textClass: string }
> = {
  disabled: {
    label: '未配置',
    dotClass: 'bg-ink-faint',
    textClass: 'text-ink-faint',
  },
  disconnected: {
    label: '已断开',
    dotClass: 'bg-ink-faint',
    textClass: 'text-ink-soft',
  },
  connecting: {
    label: '连接中',
    dotClass: 'bg-amber-400',
    textClass: 'text-amber-600',
  },
  connected: {
    label: '已连接，等待注册',
    dotClass: 'bg-amber-400',
    textClass: 'text-amber-600',
  },
  registered: {
    label: '已注册',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-600',
  },
  error: {
    label: '连接错误',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-600',
  },
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function statusText(status: RelayStatus, now: number): string {
  if (
    status.state === 'connecting' &&
    status.retryCount !== undefined &&
    status.retryCount > 0
  ) {
    const count = Math.min(status.retryCount, RELAY_MAX_RETRIES)
    if (status.nextRetryAt !== undefined) {
      const seconds = Math.max(
        0,
        Math.ceil((status.nextRetryAt - now) / 1000),
      )
      return `重连中（第 ${String(count)}/${String(RELAY_MAX_RETRIES)} 次，${String(seconds)}s 后）`
    }
    return `重连中（第 ${String(count)}/${String(RELAY_MAX_RETRIES)} 次）`
  }
  return STATE_META[status.state].label
}

function statusLine(status: RelayStatus): string {
  if (status.state === 'error' && status.lastError !== undefined) {
    return status.lastError
  }
  if (status.state === 'registered') {
    const parts: string[] = []
    if (status.deviceName !== undefined) {
      parts.push(`设备：${status.deviceName}`)
    }
    if (status.rttMs !== undefined) {
      parts.push(`RTT ${String(status.rttMs)} ms`)
    }
    return parts.length > 0 ? parts.join(' · ') : '已连接中继服务器'
  }
  if (status.lastError !== undefined) {
    return status.lastError
  }
  if (status.state === 'disabled') {
    return '请填写服务器地址并保存设备 Token 后连接。'
  }
  if (status.state === 'disconnected') {
    return '配置已保存，当前未连接。'
  }
  if (status.state === 'connecting') {
    return '正在连接中继服务器…'
  }
  if (status.state === 'connected') {
    return 'WebSocket 已连接，等待服务器注册确认…'
  }
  return ''
}

export default function RelaySection({
  active,
}: RelaySectionProps): ReactElement {
  const [serverUrl, setServerUrl] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [autoConnect, setAutoConnect] = useState(false)
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [tokenConfigured, setTokenConfigured] = useState(false)
  const [status, setStatus] = useState<RelayStatus>({ state: 'disabled' })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [hint, setHint] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const loadedRef = useRef(false)

  const showToast = useCallback(
    (kind: 'success' | 'error', text: string): void => {
      enqueueToast({ tone: kind, message: text })
    },
    [],
  )

  useEffect(() => {
    if (!active) {
      return
    }
    const unsubscribe = window.electronAPI.onRelayStatus((next) => {
      setStatus(next)
    })
    let cancelled = false
    if (!loadedRef.current) {
      loadedRef.current = true
      void (async () => {
        try {
          const [config, currentStatus] = await Promise.all([
            window.electronAPI.getRelayConfig(),
            window.electronAPI.getRelayStatus(),
          ])
          if (cancelled) {
            return
          }
          setServerUrl(config.serverUrl)
          setDeviceName(config.deviceName)
          setAutoConnect(config.autoConnect)
          setTokenConfigured(config.deviceTokenConfigured)
          setStatus(currentStatus)
        } catch (error: unknown) {
          if (!cancelled) {
            showToast('error', `读取中继配置失败：${toMessage(error)}`)
          }
        } finally {
          if (!cancelled) {
            setLoading(false)
          }
        }
      })()
    }
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [active, showToast])

  useEffect(() => {
    if (status.nextRetryAt === undefined) {
      return
    }
    setNow(Date.now())
    const timer = window.setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(timer)
    }
  }, [status.nextRetryAt])

  const saveConfig = useCallback(async (): Promise<RelayConfigSaveResult> => {
    const update: RelayConfigUpdate = {
      serverUrl,
      deviceName,
      autoConnect,
    }
    if (token.trim().length > 0) {
      update.deviceToken = token
    }
    const result = await window.electronAPI.setRelayConfig(update)
    if (result.ok) {
      if (result.config !== undefined) {
        setServerUrl(result.config.serverUrl)
        setDeviceName(result.config.deviceName)
        setAutoConnect(result.config.autoConnect)
        setTokenConfigured(result.config.deviceTokenConfigured)
      }
      if (update.deviceToken !== undefined) {
        setToken('')
        setShowToken(false)
      }
      setHint(result.message)
    }
    return result
  }, [autoConnect, deviceName, serverUrl, token])

  const handleSave = useCallback(async (): Promise<void> => {
    setSaving(true)
    try {
      const result = await saveConfig()
      if (!result.ok) {
        showToast('error', result.message)
        return
      }
      showToast('success', result.message)
    } catch (error: unknown) {
      showToast('error', `保存中继配置失败：${toMessage(error)}`)
    } finally {
      setSaving(false)
    }
  }, [saveConfig, showToast])

  const handleConnect = useCallback(async (): Promise<void> => {
    setConnecting(true)
    try {
      const result = await window.electronAPI.connectRelay()
      setStatus(result.status)
      setHint(result.message)
      if (!result.ok) {
        showToast('error', result.message)
      }
    } catch (error: unknown) {
      showToast('error', `连接中继失败：${toMessage(error)}`)
    } finally {
      setConnecting(false)
    }
  }, [showToast])

  const handleTestAndConnect = useCallback(async (): Promise<void> => {
    setSaving(true)
    setConnecting(true)
    try {
      const saved = await saveConfig()
      if (!saved.ok) {
        showToast('error', saved.message)
        return
      }
      const result = await window.electronAPI.connectRelay()
      setStatus(result.status)
      setHint(result.message)
      if (!result.ok) {
        showToast('error', result.message)
      }
    } catch (error: unknown) {
      showToast('error', `测试并连接失败：${toMessage(error)}`)
    } finally {
      setSaving(false)
      setConnecting(false)
    }
  }, [saveConfig, showToast])

  const handleDisconnect = useCallback(async (): Promise<void> => {
    try {
      const next = await window.electronAPI.disconnectRelay()
      setStatus(next)
      setHint('已断开中继连接')
    } catch (error: unknown) {
      showToast('error', `断开中继失败：${toMessage(error)}`)
    }
  }, [showToast])

  const handleClearToken = useCallback(async (): Promise<void> => {
    try {
      const result = await window.electronAPI.setRelayConfig({
        clearDeviceToken: true,
      })
      if (!result.ok) {
        showToast('error', result.message)
        return
      }
      setToken('')
      setShowToken(false)
      setTokenConfigured(false)
      setHint(result.message)
    } catch (error: unknown) {
      showToast('error', `清除 Token 失败：${toMessage(error)}`)
    }
  }, [showToast])

  const handleCopyDeviceId = useCallback((): void => {
    const deviceId = status.deviceId
    if (deviceId === undefined) {
      return
    }
    if (typeof navigator.clipboard?.writeText !== 'function') {
      showToast('error', '复制失败，请手动选择设备 ID 复制')
      return
    }
    void navigator.clipboard
      .writeText(deviceId)
      .then(() => {
        showToast('success', '已复制 PC 设备 ID')
      })
      .catch(() => {
        showToast('error', '复制失败，请手动选择设备 ID 复制')
      })
  }, [showToast, status.deviceId])

  const meta = STATE_META[status.state]
  const statusLabel = statusText(status, now)
  const safetyLine = statusLine(status)

  if (loading) {
    return (
      <HighlightField fieldId="services-relay">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
            <Server className="h-3.5 w-3.5" strokeWidth={2} />
            服务器中继
          </h3>
          <p className="text-[11px] text-ink-soft">正在读取中继配置…</p>
        </section>
      </HighlightField>
    )
  }

  return (
    <HighlightField fieldId="services-relay">
      <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
            <Server className="h-3.5 w-3.5" strokeWidth={2} />
            服务器中继
          </h3>
          <div className="flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${meta.dotClass} ${
                status.state === 'connecting' || status.state === 'connected'
                  ? 'animate-pulse'
                  : ''
              }`}
            />
            <span className={`text-[10px] font-medium ${meta.textClass}`}>
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-relay-server-url" className={LABEL_CLASS}>
            中继服务器地址
          </label>
          <Input
            id="settings-relay-server-url"
            type="text"
            value={serverUrl}
            onChange={(event) => {
              setServerUrl(event.target.value)
            }}
            placeholder="wss://relay.example.com"
            spellCheck={false}
            className="font-mono text-xs"
          />
          <p className="text-[10px] leading-relaxed text-ink-faint">
            仅支持 ws:// 或 wss://，不要带路径、query 或 Token；客户端会自动连接 /ws。
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="settings-relay-token" className={LABEL_CLASS}>
              设备 Token
            </label>
            <span className="text-[10px] text-ink-faint">
              {tokenConfigured ? '已配置' : '未配置'}
            </span>
          </div>
          <div className="relative">
            <Input
              id="settings-relay-token"
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(event) => {
                setToken(event.target.value)
              }}
              placeholder={
                tokenConfigured ? '已配置（留空表示不修改）' : '粘贴 server CLI 生成的 PC Token'
              }
              spellCheck={false}
              autoComplete="off"
              className="pr-9 font-mono text-xs"
            />
            <button
              type="button"
              aria-label={showToken ? '隐藏 Token' : '显示 Token'}
              title={showToken ? '隐藏 Token' : '显示 Token'}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-faint hover:text-ink"
              onClick={() => {
                setShowToken((current) => !current)
              }}
            >
              {showToken ? (
                <EyeOff className="h-3.5 w-3.5" strokeWidth={2} />
              ) : (
                <Eye className="h-3.5 w-3.5" strokeWidth={2} />
              )}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] leading-relaxed text-ink-faint">
              Token 仅写入主进程加密存储；保存后输入框清空，不会回显。轮换 Token 后设备 ID 会变化。
            </p>
            {tokenConfigured ? (
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-rose-500 hover:text-rose-600"
                onClick={() => {
                  void handleClearToken()
                }}
              >
                <Trash2 className="h-3 w-3" strokeWidth={2} />
                清除 Token
              </button>
            ) : null}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-relay-device-name" className={LABEL_CLASS}>
            设备名
          </label>
          <Input
            id="settings-relay-device-name"
            type="text"
            value={deviceName}
            onChange={(event) => {
              setDeviceName(event.target.value)
            }}
            placeholder="留空则使用 Token 注册的设备名"
            spellCheck={false}
          />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl bg-white/40 px-2.5 py-2">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-ink">启动时自动连接</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
              仅控制启动 / 保存时是否自动连接；手动连接后断线仍会自动重连。
            </p>
          </div>
          <Switch
            checked={autoConnect}
            onChange={(next) => {
              setAutoConnect(next)
            }}
            label="启动时自动连接中继"
          />
        </div>

        <div className="space-y-1 rounded-xl bg-white/40 px-2.5 py-2">
          <div className="flex items-center gap-2 text-[11px]">
            <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
            <span className={`font-medium ${meta.textClass}`}>{statusLabel}</span>
          </div>
          {status.state === 'registered' && status.deviceId !== undefined ? (
            <div className="space-y-1 rounded-lg bg-white/40 px-2 py-1.5">
              <div className="flex items-start gap-2">
                <span className="min-w-0 break-all font-mono text-[10px] leading-relaxed text-ink-soft">
                  设备 ID：{status.deviceId}
                </span>
                <button
                  type="button"
                  aria-label="复制 PC 设备 ID"
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/50 bg-white/50 px-1.5 py-0.5 text-[10px] font-medium text-ink-soft hover:text-ink"
                  onClick={handleCopyDeviceId}
                >
                  <Copy className="h-3 w-3" strokeWidth={2} />
                  复制
                </button>
              </div>
              <p className="text-[10px] leading-relaxed text-ink-faint">
                手机端中继配置需填写此设备 ID。
              </p>
            </div>
          ) : (
            <div className="space-y-0.5">
              <p className="text-[10px] text-ink-faint">连接后可获得设备 ID</p>
              <p className="text-[10px] leading-relaxed text-ink-faint">
                手机端中继配置需填写此设备 ID。
              </p>
            </div>
          )}
          {safetyLine.length > 0 ? (
            <p className="break-words text-[10px] leading-relaxed text-ink-soft">
              {safetyLine}
            </p>
          ) : null}
          <p className="text-[10px] text-ink-faint">
            能力：{RELAY_CAPABILITIES.join(' · ')}
          </p>
        </div>

        {hint.length > 0 ? (
          <p className="rounded-lg bg-amber-50/70 px-2.5 py-1.5 text-[10px] leading-relaxed text-amber-700">
            {hint}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={saving}
            disabled={saving}
            onClick={() => {
              void handleSave()
            }}
          >
            保存
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={connecting}
            disabled={connecting || saving}
            onClick={() => {
              void handleConnect()
            }}
          >
            立即连接
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={connecting}
            disabled={connecting || saving}
            onClick={() => {
              void handleTestAndConnect()
            }}
            className="col-span-2"
          >
            测试并连接
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={status.state === 'disabled' || status.state === 'disconnected'}
            onClick={() => {
              void handleDisconnect()
            }}
            className="col-span-2"
          >
            断开连接
          </Button>
        </div>
        <p className="text-[10px] leading-relaxed text-ink-faint">
          测试并连接会保存当前表单并调用同一连接流程；测试成功后将保持连接，可随时点击断开。
          “立即连接”使用已保存配置，不保存当前未保存的输入。
        </p>
      </section>
    </HighlightField>
  )
}
