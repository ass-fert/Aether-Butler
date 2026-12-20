import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { nextPermissionAction, permissionLabel } from '../native/permissions'
import type {
  MobileNativeBridge,
  NativeCapabilityInfo,
  NativeCapabilityMode,
  NativePermissionName,
  NativeRuntimeInfo,
} from '../native/types'

export interface NativePanelProps {
  bridge: MobileNativeBridge
}

type CapabilityKey =
  | 'notifications'
  | 'scanner'
  | 'sms'
  | 'alarm'
  | 'calendar'

const CAPABILITIES: ReadonlyArray<{
  key: CapabilityKey
  label: string
  permission?: NativePermissionName
}> = [
  { key: 'notifications', label: '本地通知', permission: 'notifications' },
  { key: 'scanner', label: '扫码', permission: 'camera' },
  { key: 'sms', label: '短信', permission: 'sms' },
  { key: 'alarm', label: '闹钟' },
  { key: 'calendar', label: '日历' },
]

const MODE_LABELS: Record<NativeCapabilityMode, string> = {
  direct: '原生直连',
  system_ui: '系统界面确认',
  unsupported: '不支持',
}

function capabilityFor(
  info: NativeRuntimeInfo | null,
  key: CapabilityKey,
): NativeCapabilityInfo | null {
  return info?.capabilities[key] ?? null
}

function toDatetimeLocal(date: Date): string {
  const pad = (value: number): string => value.toString().padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function parseDatetimeLocal(value: string): number | null {
  if (value.length === 0) {
    return null
  }
  const parsed = new Date(value).getTime()
  return Number.isFinite(parsed) ? parsed : null
}

function parseTime(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (match === null) {
    return null
  }
  const hour = Number(match[1])
  const minute = Number(match[2])
  return Number.isInteger(hour) && Number.isInteger(minute) ? { hour, minute } : null
}

export default function NativePanel({
  bridge,
}: NativePanelProps): ReactElement | null {
  const [info, setInfo] = useState<NativeRuntimeInfo | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [settingsHint, setSettingsHint] = useState(false)
  const [smsTo, setSmsTo] = useState('')
  const [smsText, setSmsText] = useState('')
  const [alarmTime, setAlarmTime] = useState('08:00')
  const [alarmLabel, setAlarmLabel] = useState('AI 管家提醒')
  const [calendarTitle, setCalendarTitle] = useState('AI 管家日程')
  const [calendarStart, setCalendarStart] = useState(() =>
    toDatetimeLocal(new Date(Date.now() + 60 * 60 * 1_000)),
  )
  const [calendarEnd, setCalendarEnd] = useState(() =>
    toDatetimeLocal(new Date(Date.now() + 2 * 60 * 60 * 1_000)),
  )
  const [calendarNotes, setCalendarNotes] = useState('')
  const notificationIdRef = useRef(1_000)

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      const next = await bridge.getRuntimeInfo()
      setInfo(next)
      if (
        next.capabilities.notifications.permission === 'granted' &&
        next.capabilities.scanner.permission === 'granted'
      ) {
        setSettingsHint(false)
      }
    } catch {
      setMessage('无法读取原生能力状态，请稍后重试')
    } finally {
      setRefreshing(false)
    }
  }, [bridge])

  useEffect(() => {
    void refresh()
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        void refresh()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [refresh])

  const anyDenied = useMemo(() => {
    if (info === null) {
      return false
    }
    return (
      info.capabilities.notifications.permission === 'denied' ||
      info.capabilities.scanner.permission === 'denied'
    )
  }, [info])

  if (!bridge.nativeShell) {
    return null
  }

  const requestPermission = async (
    permission: NativePermissionName,
  ): Promise<void> => {
    setActionBusy(`permission:${permission}`)
    setMessage('')
    try {
      const state = await bridge.requestPermission(permission)
      await refresh()
      if (state === 'denied') {
        setSettingsHint(true)
        setMessage(
          permission === 'camera'
            ? '相机权限被拒绝，扫码不可用；可点击“去系统设置”开启。'
            : '通知权限被拒绝，消息仍会显示在应用内；可点击“去系统设置”开启。',
        )
      } else if (state === 'granted') {
        setSettingsHint(false)
        setMessage(permission === 'camera' ? '相机权限已开启' : '通知权限已开启')
      } else if (state === 'prompt' || state === 'not_required') {
        setSettingsHint(true)
        setMessage(
          permission === 'camera'
            ? '未获得相机权限，扫码不可用；可再次请求或去系统设置开启。'
            : '未获得通知权限，消息仍会显示在应用内；可再次请求或去系统设置开启。',
        )
      } else if (state === 'unsupported') {
        setMessage('当前设备不支持该权限')
      }
    } catch {
      setMessage('权限请求失败，请稍后重试或去系统设置')
    } finally {
      setActionBusy(null)
    }
  }

  const openSettings = async (): Promise<void> => {
    setActionBusy('settings')
    setMessage('')
    try {
      const result = await bridge.openAppSettings()
      if (!result.ok) {
        setMessage(result.message)
      }
    } catch {
      setMessage('无法打开系统设置')
    } finally {
      setActionBusy(null)
    }
  }

  const testNotification = async (): Promise<void> => {
    const capability = capabilityFor(info, 'notifications')
    if (capability === null || !capability.supported) {
      setMessage('当前设备不支持本地通知')
      return
    }
    setActionBusy('notification')
    setMessage('')
    try {
      let permission = capability.permission
      if (nextPermissionAction(permission) === 'request') {
        permission = await bridge.requestPermission('notifications')
      }
      if (permission !== 'granted') {
        setMessage('通知权限未开启，消息仍会显示在应用内；可点击“去系统设置”开启。')
        await refresh()
        return
      }
      const id = notificationIdRef.current
      notificationIdRef.current = id >= 2_000_000_000 ? 1_001 : id + 1
      const result = await bridge.showNotification({
        id,
        title: 'AI 管家',
        body: '这是一条 Android 本地通知测试',
      })
      setMessage(result.ok ? '本地通知已发送' : result.message)
      await refresh()
    } catch {
      setMessage('本地通知发送失败')
    } finally {
      setActionBusy(null)
    }
  }

  const openSms = async (): Promise<void> => {
    if (smsTo.trim().length === 0 || smsText.trim().length === 0) {
      setMessage('请填写短信收件人和短信内容')
      return
    }
    setActionBusy('sms')
    setMessage('')
    try {
      const result = await bridge.sendSms({ to: smsTo, text: smsText })
      setMessage(
        result.ok
          ? '已打开系统短信，请在系统界面确认发送'
          : result.message,
      )
    } catch {
      setMessage('无法打开系统短信')
    } finally {
      setActionBusy(null)
    }
  }

  const openAlarm = async (): Promise<void> => {
    const time = parseTime(alarmTime)
    if (time === null) {
      setMessage('请填写有效的闹钟时间')
      return
    }
    setActionBusy('alarm')
    setMessage('')
    try {
      const result = await bridge.setAlarm({
        hour: time.hour,
        minute: time.minute,
        label: alarmLabel,
      })
      setMessage(
        result.ok
          ? '已打开系统时钟，请在系统界面确认或设置闹钟'
          : result.message,
      )
    } catch {
      setMessage('无法打开系统时钟')
    } finally {
      setActionBusy(null)
    }
  }

  const openCalendar = async (): Promise<void> => {
    const startAt = parseDatetimeLocal(calendarStart)
    const endAt = parseDatetimeLocal(calendarEnd)
    if (calendarTitle.trim().length === 0 || startAt === null || endAt === null) {
      setMessage('请填写有效的日程标题、开始时间和结束时间')
      return
    }
    if (endAt <= startAt) {
      setMessage('日程结束时间必须晚于开始时间')
      return
    }
    setActionBusy('calendar')
    setMessage('')
    try {
      const result = await bridge.addCalendarEvent({
        title: calendarTitle,
        startAt,
        endAt,
        notes: calendarNotes.length > 0 ? calendarNotes : undefined,
      })
      setMessage(
        result.ok
          ? '已打开系统日历，请在系统界面确认保存'
          : result.message,
      )
    } catch {
      setMessage('无法打开系统日历')
    } finally {
      setActionBusy(null)
    }
  }

  const disabled = actionBusy !== null || refreshing

  return (
    <details className="native-panel">
      <summary>Android 原生能力</summary>
      <div className="native-panel-body">
        <p className="hint">
          本地通知、扫码、短信、闹钟、日历均由 Android 系统处理；手机端不运行 AI /
          Live2D，也不保存 AI API Key。
        </p>
        <p className="hint hint-warning">
          通知限制：应用进程被系统杀掉后，将不再收到新的 PC 消息通知。Batch J
          不使用 FCM 或前台服务保活。
        </p>
        {message.length > 0 ? (
          <p className="notice" role="status">
            {message}
          </p>
        ) : null}
        <div className="native-capabilities">
          {CAPABILITIES.map(({ key, label, permission }) => {
            const capability = capabilityFor(info, key)
            const action = permission
              ? nextPermissionAction(capability?.permission ?? 'unsupported')
              : 'none'
            return (
              <div key={key} className="native-capability" data-capability={key}>
                <div className="native-capability-head">
                  <strong>{label}</strong>
                  <span>{capability === null ? '读取中…' : MODE_LABELS[capability.mode]}</span>
                </div>
                {capability === null ? (
                  <p className="hint">正在读取能力状态…</p>
                ) : (
                  <p className="hint">
                    支持：{capability.supported ? '是' : '否'} · 模式：
                    {capability.mode} · 权限：{capability.permission}（
                    {permissionLabel(capability.permission)}）
                  </p>
                )}
                {permission !== undefined && capability?.supported === true ? (
                  action === 'request' ? (
                    <button
                      type="button"
                      className="small-button"
                      disabled={disabled}
                      onClick={() => {
                        void requestPermission(permission)
                      }}
                    >
                      请求权限
                    </button>
                  ) : action === 'open_settings' ? (
                    <button
                      type="button"
                      className="small-button"
                      disabled={disabled}
                      onClick={() => {
                        void openSettings()
                      }}
                    >
                      去系统设置
                    </button>
                  ) : null
                ) : null}
              </div>
            )
          })}
        </div>
        {anyDenied || settingsHint ? (
          <button
            type="button"
            className="small-button"
            disabled={disabled}
            onClick={() => {
              void openSettings()
            }}
          >
            去系统设置
          </button>
        ) : null}

        <div className="native-action">
          <h2>本地通知</h2>
          <button
            type="button"
            className="small-button"
            disabled={
              disabled ||
              capabilityFor(info, 'notifications')?.supported !== true
            }
            onClick={() => {
              void testNotification()
            }}
          >
            发送测试通知
          </button>
        </div>

        <div className="native-action">
          <h2>短信（打开系统短信）</h2>
          <label htmlFor="native-sms-to">收件人</label>
          <input
            id="native-sms-to"
            type="text"
            value={smsTo}
            maxLength={32}
            placeholder="手机号或联系人号码"
            onChange={(event) => {
              setSmsTo(event.target.value)
            }}
          />
          <label htmlFor="native-sms-text">短信内容</label>
          <input
            id="native-sms-text"
            type="text"
            value={smsText}
            maxLength={1_000}
            placeholder="短信正文"
            onChange={(event) => {
              setSmsText(event.target.value)
            }}
          />
          <button
            type="button"
            className="small-button"
            disabled={disabled || capabilityFor(info, 'sms')?.supported !== true}
            onClick={() => {
              void openSms()
            }}
          >
            打开短信
          </button>
        </div>

        <div className="native-action">
          <h2>闹钟（打开系统时钟）</h2>
          <label htmlFor="native-alarm-time">时间</label>
          <input
            id="native-alarm-time"
            type="time"
            value={alarmTime}
            onChange={(event) => {
              setAlarmTime(event.target.value)
            }}
          />
          <label htmlFor="native-alarm-label">标签</label>
          <input
            id="native-alarm-label"
            type="text"
            value={alarmLabel}
            maxLength={80}
            onChange={(event) => {
              setAlarmLabel(event.target.value)
            }}
          />
          <button
            type="button"
            className="small-button"
            disabled={disabled || capabilityFor(info, 'alarm')?.supported !== true}
            onClick={() => {
              void openAlarm()
            }}
          >
            打开时钟
          </button>
        </div>

        <div className="native-action">
          <h2>日历（打开系统日历）</h2>
          <label htmlFor="native-calendar-title">标题</label>
          <input
            id="native-calendar-title"
            type="text"
            value={calendarTitle}
            maxLength={200}
            onChange={(event) => {
              setCalendarTitle(event.target.value)
            }}
          />
          <label htmlFor="native-calendar-start">开始时间</label>
          <input
            id="native-calendar-start"
            type="datetime-local"
            value={calendarStart}
            onChange={(event) => {
              setCalendarStart(event.target.value)
            }}
          />
          <label htmlFor="native-calendar-end">结束时间</label>
          <input
            id="native-calendar-end"
            type="datetime-local"
            value={calendarEnd}
            onChange={(event) => {
              setCalendarEnd(event.target.value)
            }}
          />
          <label htmlFor="native-calendar-notes">备注</label>
          <input
            id="native-calendar-notes"
            type="text"
            value={calendarNotes}
            maxLength={2_000}
            onChange={(event) => {
              setCalendarNotes(event.target.value)
            }}
          />
          <button
            type="button"
            className="small-button"
            disabled={
              disabled || capabilityFor(info, 'calendar')?.supported !== true
            }
            onClick={() => {
              void openCalendar()
            }}
          >
            打开日历
          </button>
        </div>
      </div>
    </details>
  )
}
