import { CheckCircle2, Link2, Loader2, Mail, Send, XCircle } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import type { MailResult, MqttStatus, SmtpConfig } from '../../shared/ipc'
import { HighlightField } from '@/components/settings/SettingsSearchContext'

export interface ServicesSectionProps {
  themeColor: string
  /** 当前是否处于激活的 Tab（用于懒加载配置，避免抽屉没开就发 IPC） */
  active: boolean
}

/** 主进程回传的密码占位符 */
const PASSWORD_MASK = '***'

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

/** 状态灯：绿=已连、黄=过程中、红=失败、灰=未启用 */
const STATUS_META: Record<MqttStatus, { label: string; dotClass: string; textClass: string }> = {
  connected: { label: '已连接', dotClass: 'bg-emerald-500', textClass: 'text-emerald-600' },
  connecting: { label: '连接中', dotClass: 'bg-amber-400', textClass: 'text-amber-600' },
  reconnecting: { label: '重连中', dotClass: 'bg-amber-400', textClass: 'text-amber-600' },
  disconnected: { label: '已断开', dotClass: 'bg-rose-500', textClass: 'text-rose-600' },
  error: { label: '连接错误', dotClass: 'bg-rose-500', textClass: 'text-rose-600' },
  disabled: { label: '未启用', dotClass: 'bg-ink-faint', textClass: 'text-ink-faint' },
}

const DEFAULT_SMTP_PORT = '465'

const TOAST_DURATION_MS = 4000

interface ToastState {
  kind: 'success' | 'error'
  text: string
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 外部服务面板（Sprint 6.1 MQTT + 6.2 SMTP）。
 *
 * 安全边界：
 * - 所有凭据都用局部 state，绝不进 Zustand / localStorage。
 * - 读回时密码只有 '***'，用户能表达的只有「不修改」。
 * - 真正的明文只存在于主进程的加密配置文件里。
 */
export default function ServicesSection({ themeColor, active }: ServicesSectionProps): ReactElement {
  // ---- MQTT ----
  const [brokerUrl, setBrokerUrl] = useState<string>('')
  const [mqttUsername, setMqttUsername] = useState<string>('')
  const [mqttPassword, setMqttPassword] = useState<string>('')
  const [mqttStatus, setMqttStatus] = useState<MqttStatus>('disabled')
  const [mqttSaving, setMqttSaving] = useState<boolean>(false)

  // ---- SMTP ----
  const [smtpHost, setSmtpHost] = useState<string>('')
  const [smtpPort, setSmtpPort] = useState<string>(DEFAULT_SMTP_PORT)
  const [smtpUser, setSmtpUser] = useState<string>('')
  const [smtpPass, setSmtpPass] = useState<string>('')
  const [smtpTo, setSmtpTo] = useState<string>('')
  const [smtpSecure, setSmtpSecure] = useState<boolean>(true)
  const [smtpSaving, setSmtpSaving] = useState<boolean>(false)
  const [smtpTesting, setSmtpTesting] = useState<boolean>(false)

  // ---- Toast ----
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const loadedRef = useRef<boolean>(false)

  const showToast = useCallback((kind: ToastState['kind'], text: string): void => {
    setToast({ kind, text })
    if (toastTimerRef.current !== null) {
      // 新 toast 覆盖旧的：先清掉上一个定时器，否则旧定时器会把新 toast 提前关掉
      window.clearTimeout(toastTimerRef.current)
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null)
      toastTimerRef.current = null
    }, TOAST_DURATION_MS)
  }, [])

  // 卸载时清定时器（7.5：任何 setTimeout 必须被清理）
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
    }
  }, [])

  // 首次进入该 Tab 时懒加载配置 + 订阅 MQTT 状态
  useEffect(() => {
    if (!active) {
      return
    }

    const unsubscribe = window.electronAPI.onMqttStatus((status: MqttStatus) => {
      setMqttStatus(status)
    })

    let cancelled = false
    if (!loadedRef.current) {
      loadedRef.current = true
      void (async () => {
        try {
          const mqttConfig = await window.electronAPI.getMqttConfig()
          if (cancelled) {
            return
          }
          setBrokerUrl(mqttConfig.brokerUrl)
          setMqttUsername(mqttConfig.username)
          setMqttPassword(mqttConfig.password)

          const smtpConfig = await window.electronAPI.getSmtpConfig()
          if (cancelled) {
            return
          }
          setSmtpHost(smtpConfig.host)
          setSmtpPort(String(smtpConfig.port))
          setSmtpUser(smtpConfig.user)
          setSmtpPass(smtpConfig.pass)
          setSmtpTo(smtpConfig.to)
          setSmtpSecure(smtpConfig.secure)
        } catch (error: unknown) {
          if (!cancelled) {
            showToast('error', `读取配置失败：${toMessage(error)}`)
          }
        }
      })()
    }

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [active, showToast])

  const handleSaveMqtt = async (): Promise<void> => {
    setMqttSaving(true)
    try {
      const result = await window.electronAPI.setMqttConfig({
        brokerUrl,
        username: mqttUsername,
        password: mqttPassword,
      })
      showToast(result.success ? 'success' : 'error', result.msg)
      if (result.success) {
        const config = await window.electronAPI.getMqttConfig()
        setMqttPassword(config.password)
      }
    } catch (error: unknown) {
      showToast('error', toMessage(error))
    } finally {
      setMqttSaving(false)
    }
  }

  /** 组装 SMTP 配置；端口非法时返回 null */
  const buildSmtpConfig = (): SmtpConfig | null => {
    const parsedPort = Number(smtpPort)
    if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
      showToast('error', '端口必须是 1~65535 之间的整数')
      return null
    }
    return {
      host: smtpHost.trim(),
      port: parsedPort,
      user: smtpUser.trim(),
      pass: smtpPass,
      to: smtpTo.trim(),
      secure: smtpSecure,
    }
  }

  const saveSmtp = async (): Promise<MailResult | null> => {
    const config = buildSmtpConfig()
    if (config === null) {
      return null
    }
    setSmtpSaving(true)
    try {
      const result = await window.electronAPI.setSmtpConfig(config)
      if (result.success) {
        const fresh = await window.electronAPI.getSmtpConfig()
        setSmtpPass(fresh.pass)
        setSmtpSecure(fresh.secure)
      }
      return result
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    } finally {
      setSmtpSaving(false)
    }
  }

  const handleSaveSmtp = async (): Promise<void> => {
    const result = await saveSmtp()
    if (result !== null) {
      showToast(result.success ? 'success' : 'error', result.msg)
    }
  }

  const handleSendTestMail = async (): Promise<void> => {
    // 先保存，保证主进程内存里的配置就是屏幕上这份
    const saved = await saveSmtp()
    if (saved === null) {
      return
    }
    if (!saved.success) {
      showToast('error', saved.msg)
      return
    }

    setSmtpTesting(true)
    try {
      const result = await window.electronAPI.sendMail({
        subject: 'AI 管家 · 测试邮件',
        html: '<p>如果你看到这封邮件，说明 SMTP 配置正确。</p>',
      })
      showToast(result.success ? 'success' : 'error', result.msg)
    } catch (error: unknown) {
      showToast('error', toMessage(error))
    } finally {
      setSmtpTesting(false)
    }
  }

  const statusMeta = STATUS_META[mqttStatus]

  return (
    <div className="space-y-5">
      {/* ================= MQTT ================= */}
      <HighlightField fieldId="services-mqtt">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
            <Link2 className="h-3.5 w-3.5" strokeWidth={2} />
            MQTT 物联网
          </h3>
          <div className="flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${statusMeta.dotClass} ${
                mqttStatus === 'connecting' || mqttStatus === 'reconnecting' ? 'animate-pulse' : ''
              }`}
            />
            <span className={`text-[10px] font-medium ${statusMeta.textClass}`}>
              {statusMeta.label}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-broker-url" className={LABEL_CLASS}>
            Broker 地址
          </label>
          <input
            id="settings-broker-url"
            type="text"
            value={brokerUrl}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setBrokerUrl(event.target.value)
            }}
            placeholder="mqtt://192.168.1.10:1883"
            spellCheck={false}
            className={`${INPUT_CLASS} font-mono text-xs`}
          />
          <p className="text-[10px] leading-relaxed text-ink-faint">
            支持 mqtt:// / mqtts:// / ws:// / wss://。留空即关闭 MQTT。
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <label htmlFor="settings-mqtt-username" className={LABEL_CLASS}>
              用户名
            </label>
            <input
              id="settings-mqtt-username"
              type="text"
              value={mqttUsername}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setMqttUsername(event.target.value)
              }}
              placeholder="可选"
              spellCheck={false}
              autoComplete="off"
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="settings-mqtt-password" className={LABEL_CLASS}>
              密码
            </label>
            <input
              id="settings-mqtt-password"
              type="password"
              value={mqttPassword}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setMqttPassword(event.target.value)
              }}
              onFocus={() => {
                if (mqttPassword === PASSWORD_MASK) {
                  setMqttPassword('')
                }
              }}
              placeholder="可选"
              spellCheck={false}
              autoComplete="off"
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
        </div>

        <button
          type="button"
          disabled={mqttSaving}
          onClick={() => {
            void handleSaveMqtt()
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
          style={{ backgroundColor: themeColor }}
        >
          {mqttSaving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
          ) : (
            <Link2 className="h-3.5 w-3.5" strokeWidth={2} />
          )}
          保存并连接
        </button>
        </section>
      </HighlightField>

      {/* ================= SMTP ================= */}
      <HighlightField fieldId="services-smtp">
        <section className="space-y-3 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
          <Mail className="h-3.5 w-3.5" strokeWidth={2} />
          SMTP 邮件
        </h3>

        <div className="grid grid-cols-3 gap-2">
          <div className="col-span-2 space-y-1.5">
            <label htmlFor="settings-smtp-host" className={LABEL_CLASS}>
              Host
            </label>
            <input
              id="settings-smtp-host"
              type="text"
              value={smtpHost}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setSmtpHost(event.target.value)
              }}
              placeholder="smtp.qq.com"
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="settings-smtp-port" className={LABEL_CLASS}>
              端口
            </label>
            <input
              id="settings-smtp-port"
              type="number"
              min={1}
              max={65535}
              value={smtpPort}
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                setSmtpPort(event.target.value)
              }}
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
          </div>
        </div>

        <label
          htmlFor="settings-smtp-secure"
          className="flex cursor-pointer items-center gap-2 text-[11px] text-ink-soft"
        >
          <input
            id="settings-smtp-secure"
            type="checkbox"
            checked={smtpSecure}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setSmtpSecure(event.target.checked)
            }}
            className="h-3.5 w-3.5 accent-halo-600"
          />
          使用 SSL（465 端口勾选；587 用 STARTTLS 时取消）
        </label>

        <div className="space-y-1.5">
          <label htmlFor="settings-smtp-user" className={LABEL_CLASS}>
            账号
          </label>
          <input
            id="settings-smtp-user"
            type="text"
            value={smtpUser}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setSmtpUser(event.target.value)
            }}
            placeholder="you@example.com"
            spellCheck={false}
            autoComplete="off"
            className={INPUT_CLASS}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-smtp-pass" className={LABEL_CLASS}>
            密码 / 授权码
          </label>
          <input
            id="settings-smtp-pass"
            type="password"
            value={smtpPass}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setSmtpPass(event.target.value)
            }}
            onFocus={() => {
              if (smtpPass === PASSWORD_MASK) {
                setSmtpPass('')
              }
            }}
            placeholder="SMTP 授权码（不是登录密码）"
            spellCheck={false}
            autoComplete="off"
            className={`${INPUT_CLASS} font-mono`}
          />
          <p className="text-[10px] leading-relaxed text-ink-faint">
            密码经 safeStorage 加密后存在主进程，不进 localStorage；留空或保持 *** 表示不修改。
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-smtp-to" className={LABEL_CLASS}>
            默认收件人
          </label>
          <input
            id="settings-smtp-to"
            type="text"
            value={smtpTo}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setSmtpTo(event.target.value)
            }}
            placeholder="master@example.com"
            spellCheck={false}
            className={INPUT_CLASS}
          />
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={smtpSaving}
            onClick={() => {
              void handleSaveSmtp()
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90 disabled:opacity-60"
          >
            {smtpSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} /> : null}
            保存
          </button>
          <button
            type="button"
            disabled={smtpTesting || smtpSaving}
            onClick={() => {
              void handleSendTestMail()
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
            style={{ backgroundColor: themeColor }}
          >
            {smtpTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <Send className="h-3.5 w-3.5" strokeWidth={2} />
            )}
            发送测试邮件
          </button>
        </div>
        </section>
      </HighlightField>

      {/* ================= Toast ================= */}
      {toast !== null ? (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-6 right-6 z-50 flex max-w-[320px] items-start gap-2 rounded-xl px-3.5 py-2.5 shadow-2xl backdrop-blur-md ${
            toast.kind === 'success'
              ? 'border border-emerald-300/70 bg-emerald-50/90'
              : 'border border-rose-300/70 bg-rose-50/90'
          }`}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" strokeWidth={2} />
          ) : (
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" strokeWidth={2} />
          )}
          <p
            className={`break-words text-[11px] leading-relaxed ${
              toast.kind === 'success' ? 'text-emerald-700' : 'text-rose-700'
            }`}
          >
            {toast.text}
          </p>
        </div>
      ) : null}
    </div>
  )
}
