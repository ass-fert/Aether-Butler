import { CheckCircle2, Clock, Loader2, RefreshCw, Trash2, XCircle } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { SettingsSectionProps } from '@/components/settings/settingsTypes'
import {
  SettingField,
  SettingsCard,
  SettingsInlineWarning,
} from '@/components/settings/SettingsUi'
import type { DbStatus, RecordSource, ReminderRecord } from '../../shared/ipc'

const SNOOZE_MS = 10 * 60_000

const SOURCE_LABELS: Record<string, string> = {
  text: '文本',
  voice: '语音',
  lan: '局域网',
  clipboard: '剪贴板',
  plugin: '插件',
  ai: 'AI',
}

const RECORD_SOURCES: readonly RecordSource[] = [
  'text',
  'voice',
  'lan',
  'clipboard',
  'plugin',
  'ai',
]

function isRecordSource(value: unknown): value is RecordSource {
  return typeof value === 'string' && RECORD_SOURCES.some((candidate) => candidate === value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeReminderRecord(raw: unknown): ReminderRecord | null {
  if (!isRecord(raw)) {
    return null
  }
  const id = raw['id']
  const title = raw['title']
  const dueAt = raw['dueAt']
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof title !== 'string' ||
    title.length === 0 ||
    typeof dueAt !== 'number' ||
    !Number.isFinite(dueAt)
  ) {
    return null
  }
  const createdAt = optionalNumber(raw['createdAt']) ?? dueAt
  const source = raw['source']
  const normalizedSource = isRecordSource(source) ? source : null
  return {
    id,
    title,
    dueAt,
    repeatRule: typeof raw['repeatRule'] === 'string' ? raw['repeatRule'] : null,
    notifiedAt: optionalNumber(raw['notifiedAt']),
    snoozedUntil: optionalNumber(raw['snoozedUntil']),
    source: normalizedSource,
    createdAt,
    deletedAt: optionalNumber(raw['deletedAt']),
    updatedAt: optionalNumber(raw['updatedAt']) ?? createdAt,
  }
}

function parseReminderList(data: unknown): ReminderRecord[] {
  if (!Array.isArray(data)) {
    return []
  }
  const reminders: ReminderRecord[] = []
  for (const raw of data) {
    const reminder = normalizeReminderRecord(raw)
    if (reminder !== null) {
      reminders.push(reminder)
    }
  }
  return reminders
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDateTime(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function getSourceLabel(source: string | null): string {
  if (source === null) {
    return '未知'
  }
  return SOURCE_LABELS[source] ?? source
}

function describeStatus(reminder: ReminderRecord, now: number): string {
  if (reminder.snoozedUntil !== null && reminder.snoozedUntil > now) {
    return `已推迟至 ${formatDateTime(reminder.snoozedUntil)}`
  }
  if (reminder.notifiedAt !== null) {
    return '已提醒'
  }
  if (reminder.dueAt <= now) {
    return '已到点，等待通知'
  }
  return '待提醒'
}

/**
 * 设置 → 提醒（Batch C）。
 *
 * 只展示/删除/推迟已有提醒，不在这里新建（新建走聊天本地命令或 AI 动作）。
 * DB 不可用时显示主进程返回的可读状态与迁移重试说明。
 */
export default function RemindersSection({ active }: SettingsSectionProps): ReactElement {
  const [reminders, setReminders] = useState<ReminderRecord[]>([])
  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const bridge = window.electronAPI
      if (bridge === undefined) {
        setError('无法与主进程通信，请稍后重试。')
        return
      }
      const [status, list] = await Promise.all([
        bridge.dbStatus(),
        bridge.dbOperation('list_reminders', undefined),
      ])
      setDbStatus(status)
      if (!list.ok) {
        setError(list.error ?? '读取提醒失败，请稍后重试。')
        setReminders([])
        return
      }
      setReminders(parseReminderList(list.data))
    } catch {
      setError('读取提醒失败，请稍后重试。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active) {
      return
    }
    void load()
    const api = window.electronAPI?.reminders
    if (api === undefined) {
      return
    }
    const offTriggered = api.onTriggered(() => {
      void load()
    })
    const offMissed = api.onMissed(() => {
      void load()
    })
    return () => {
      offTriggered()
      offMissed()
    }
  }, [active, load])

  const handleSnooze = async (id: string): Promise<void> => {
    setBusyId(id)
    setError(null)
    try {
      const result = await window.electronAPI.dbOperation('snooze_reminder', {
        id,
        snoozedUntil: Date.now() + SNOOZE_MS,
      })
      if (!result.ok) {
        setError(result.error ?? '推迟失败，请稍后重试。')
        return
      }
      await load()
    } catch {
      setError('推迟失败，请稍后重试。')
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = async (id: string): Promise<void> => {
    setBusyId(id)
    setError(null)
    try {
      const result = await window.electronAPI.dbOperation('delete_reminder', { id })
      if (!result.ok) {
        setError(result.error ?? '删除失败，请稍后重试。')
        return
      }
      await load()
    } catch {
      setError('删除失败，请稍后重试。')
    } finally {
      setBusyId(null)
    }
  }

  const now = Date.now()
  const disabled = busyId !== null

  return (
    <SettingsCard className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold tracking-wide text-ink">提醒</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
            到点由主进程发送系统通知；错过的提醒会在下次启动汇总提示。这里可推迟或删除。
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void load()
          }}
          disabled={loading}
          aria-label="刷新提醒"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/70 bg-white/65 text-ink-soft transition-colors hover:bg-white disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
          ) : (
            <RefreshCw className="h-4 w-4" strokeWidth={2} />
          )}
        </button>
      </div>

      <SettingField
        fieldId="reminder-db-status"
        label="数据库状态"
        hint="本地 SQLite 迁移失败时会降级为不可用，并保留迁移前备份；重启应用可重试迁移。"
      >
        {dbStatus === null ? (
          <p className="text-[11px] text-ink-faint">读取中…</p>
        ) : dbStatus.ok ? (
          <p className="flex items-center gap-1.5 text-[11px] text-emerald-600">
            <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={2} />
            数据库正常（schema v{String(dbStatus.schemaVersion)}）
          </p>
        ) : (
          <div className="flex items-start gap-1.5 text-[11px]">
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" strokeWidth={2} />
            <SettingsInlineWarning>
              {dbStatus.message.length > 0 ? dbStatus.message : '数据库不可用'}
            </SettingsInlineWarning>
          </div>
        )}
      </SettingField>

      <SettingField
        fieldId="reminder-list"
        label="提醒列表"
        hint="删除为软删除，删除后的提醒不会再被调度器唤醒。"
      >
        {error !== null ? <SettingsInlineWarning>{error}</SettingsInlineWarning> : null}
        {loading && reminders.length === 0 ? (
          <p className="text-[11px] text-ink-faint">读取中…</p>
        ) : null}
        {!loading && error === null && reminders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-white/70 bg-white/50 px-4 py-6 text-center text-[11px] leading-relaxed text-ink-faint">
            暂无提醒。
            <br />
            在聊天里说「10 分钟后提醒我喝水」，或让 AI 帮你创建提醒。
          </div>
        ) : null}
        {reminders.length > 0 ? (
          <ul className="space-y-2">
            {reminders.map((reminder) => (
              <li
                key={reminder.id}
                className="rounded-2xl border border-white/70 bg-white/55 p-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-xs font-medium text-ink">
                      {reminder.title}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-ink-faint">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" strokeWidth={2} />
                        {formatDateTime(reminder.dueAt)}
                      </span>
                      <span>来源：{getSourceLabel(reminder.source)}</span>
                      <span>{describeStatus(reminder, now)}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        void handleSnooze(reminder.id)
                      }}
                      disabled={disabled}
                      className="rounded-md border border-white/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white disabled:opacity-50"
                    >
                      推迟 10 分钟
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleDelete(reminder.id)
                      }}
                      disabled={disabled}
                      className="inline-flex items-center gap-1 rounded-md border border-rose-200/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-rose-600 transition-colors hover:bg-white disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={2} />
                      删除
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </SettingField>
    </SettingsCard>
  )
}
