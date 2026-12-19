import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
  Wallet,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  aggregateTodayPanel,
  type TodayPanelData,
} from '@/core/todayPanel'
import {
  formatFocusRemaining,
  useFocusSession,
} from '@/core/focusState'
import { formatMoney } from '@/core/money'
import { useAppStore } from '@/store/useAppStore'

export interface TodayPanelProps {
  themeColor: string
  onOpenQuickInput: (seed: string) => void
  onRunLocalCommand: (text: string) => void
  onCancelFocus: () => void
}

const REFRESH_INTERVAL_MS = 60_000

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatReminderClock(dueAt: number, now: number): string {
  const due = new Date(dueAt)
  const current = new Date(now)
  if (Number.isNaN(due.getTime())) {
    return '--:--'
  }
  const time = `${pad2(due.getHours())}:${pad2(due.getMinutes())}`
  const sameDay =
    due.getFullYear() === current.getFullYear() &&
    due.getMonth() === current.getMonth() &&
    due.getDate() === current.getDate()
  return sameDay ? time : `${pad2(due.getMonth() + 1)}-${pad2(due.getDate())} ${time}`
}

function FocusChip({
  endsAt,
  clockNow,
  onCancel,
  themeColor,
}: {
  endsAt: number
  clockNow: number
  onCancel: () => void
  themeColor: string
}): ReactElement {
  return (
    <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/70 bg-white/70 px-2 py-1 text-[10px] text-ink-soft">
      <Clock className="h-3 w-3" strokeWidth={2} style={{ color: themeColor }} />
      <span className="font-medium tabular-nums">
        专注 {formatFocusRemaining(endsAt, clockNow)}
      </span>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-full px-1.5 py-0.5 font-medium text-rose-600 transition-colors hover:bg-rose-50"
      >
        取消
      </button>
    </span>
  )
}

/**
 * 今日面板（Batch F）：右侧对话面板顶部摘要 + 展开 2×2 卡片。
 *
 * 数据只来自现有 DB 只读查询和提醒列表；任何错误都留在本组件内联显示。
 */
export default function TodayPanel({
  themeColor,
  onOpenQuickInput,
  onRunLocalCommand,
  onCancelFocus,
}: TodayPanelProps): ReactElement {
  const silentMode = useAppStore((state) => state.silentMode)
  const todayRefreshKey = useAppStore((state) => state.todayRefreshKey)
  const focusSession = useFocusSession()

  const [expanded, setExpanded] = useState<boolean>(false)
  const [data, setData] = useState<TodayPanelData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dbDegraded, setDbDegraded] = useState<string | null>(null)
  const [focusClock, setFocusClock] = useState<number>(() => Date.now())

  const inFlightRef = useRef<boolean>(false)
  const pendingRefreshRef = useRef<boolean>(false)

  /**
   * 合并刷新请求：任何时刻最多一轮读取；期间再次触发只记 pending，
   * 当前轮结束后再补一次，避免并发 IPC 和旧结果覆盖新结果。
   */
  const refresh = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) {
      pendingRefreshRef.current = true
      return
    }
    inFlightRef.current = true
    try {
      let keepGoing = true
      while (keepGoing) {
        pendingRefreshRef.current = false
        const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
        if (bridge === undefined) {
          setError('无法与主进程通信，请稍后重试。')
          keepGoing = pendingRefreshRef.current
          continue
        }
        try {
          const status = await bridge.dbStatus()
          if (!status.ok) {
            setDbDegraded(status.message || '数据库不可用，记账、待办与提醒暂不可用。')
            setData(null)
            setError(null)
          } else {
            setDbDegraded(null)
            const [expenses, tasks, reminders] = await Promise.all([
              bridge.dbOperation('get_today_expenses', undefined),
              bridge.dbOperation('get_today_tasks', undefined),
              bridge.dbOperation('list_reminders', undefined),
            ])
            if (!expenses.ok || !tasks.ok || !reminders.ok) {
              setError(
                expenses.error ??
                  tasks.error ??
                  reminders.error ??
                  '读取今日数据失败，请稍后重试。',
              )
            } else {
              const next = aggregateTodayPanel({
                now: Date.now(),
                dbOk: true,
                expenses: expenses.data,
                tasks: tasks.data,
                reminders: reminders.data,
              })
              setData(next)
              setDbDegraded(null)
              setError(null)
            }
          }
        } catch (caught: unknown) {
          setError(
            `读取今日数据失败：${
              caught instanceof Error ? caught.message : '请稍后重试。'
            }`,
          )
        }
        keepGoing = pendingRefreshRef.current
      }
    } finally {
      pendingRefreshRef.current = false
      inFlightRef.current = false
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [todayRefreshKey, refresh])

  useEffect(() => {
    if (expanded) {
      void refresh()
    }
  }, [expanded, refresh])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refresh()
      }
    }, REFRESH_INTERVAL_MS)
    return () => {
      window.clearInterval(timer)
    }
  }, [refresh])

  useEffect(() => {
    const handleFocus = (): void => {
      void refresh()
    }
    const handleVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        void refresh()
      }
    }
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [refresh])

  useEffect(() => {
    const api = window.electronAPI?.reminders
    if (api === undefined) {
      return
    }
    const offTriggered = api.onTriggered(() => {
      void refresh()
    })
    const offMissed = api.onMissed(() => {
      void refresh()
    })
    return () => {
      offTriggered()
      offMissed()
    }
  }, [refresh])

  useEffect(() => {
    if (focusSession === null) {
      return
    }
    setFocusClock(Date.now())
    const timer = window.setInterval(() => {
      setFocusClock(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(timer)
    }
  }, [focusSession])

  const handleRestart = (): void => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    if (bridge === undefined) {
      return
    }
    void bridge.relaunchApp().catch(() => false)
  }

  const focusChip =
    focusSession === null ? null : (
      <FocusChip
        endsAt={focusSession.endsAt}
        clockNow={focusClock}
        onCancel={onCancelFocus}
        themeColor={themeColor}
      />
    )

  if (dbDegraded !== null) {
    return (
      <div className="shrink-0 border-b border-white/50 px-6 py-2.5">
        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <p className="font-medium">数据库暂不可用，今日数据无法读取</p>
            <p className="mt-0.5 text-[10px] text-amber-700/80">
              {dbDegraded} 聊天仍可用；记账、待办与提醒需要数据库恢复。
            </p>
          </div>
          {focusChip}
          <button
            type="button"
            onClick={handleRestart}
            className="shrink-0 rounded-lg border border-amber-300/70 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-amber-800 transition-colors hover:bg-white"
          >
            重启应用
          </button>
        </div>
      </div>
    )
  }

  if (data === null) {
    if (error !== null) {
      return (
        <div className="shrink-0 border-b border-white/50 px-6 py-2.5">
          <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200/80 bg-rose-50/80 px-3.5 py-2.5 text-[11px] text-rose-700">
            <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2} />
            <span className="min-w-0 flex-1 break-words">{error}</span>
            {focusChip}
            <button
              type="button"
              onClick={() => {
                void refresh()
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200/80 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-rose-700 transition-colors hover:bg-white"
            >
              <RefreshCw className="h-3 w-3" strokeWidth={2} />
              重试
            </button>
          </div>
        </div>
      )
    }
    return (
      <div className="shrink-0 border-b border-white/50 px-6 py-2.5">
        <div className="flex items-center gap-2 text-[11px] text-ink-faint">
          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
          正在读取今日数据…
          {focusChip}
        </div>
      </div>
    )
  }

  const nextReminderText =
    data.nextReminder === null
      ? '暂无'
      : formatReminderClock(data.nextReminder.dueAt, data.generatedAt)

  return (
    <div className="shrink-0 border-b border-white/50 px-6 py-2.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value)
          }}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-xl px-1 py-1 text-left transition-colors hover:bg-white/40"
        >
          <span
            aria-hidden
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-white shadow-card"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-soft">
            <span className="inline-flex items-center gap-1">
              <Wallet className="h-3 w-3 text-ink-faint" strokeWidth={2} />
              今日支出 <strong className="font-semibold text-ink">{formatMoney(data.expenseTotal)}</strong>
            </span>
            <span>
              待办 <strong className="font-semibold text-ink">{String(data.pendingTaskCount)}</strong>
            </span>
            <span>
              下一个提醒 <strong className="font-semibold text-ink">{nextReminderText}</strong>
            </span>
          </span>
          {expanded ? (
            <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-faint" strokeWidth={2} />
          ) : (
            <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-faint" strokeWidth={2} />
          )}
        </button>
        {focusChip}
      </div>

      {expanded ? (
        <div className="mt-2.5 space-y-2.5">
          {error !== null ? (
            <div className="flex items-center gap-2 rounded-xl border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-[10px] text-rose-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <button
                type="button"
                onClick={() => {
                  void refresh()
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-200/80 bg-white/80 px-2 py-0.5 font-medium text-rose-700 transition-colors hover:bg-white"
              >
                <RefreshCw className="h-3 w-3" strokeWidth={2} />
                重试
              </button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-2xl border border-white/60 bg-white/45 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-ink-faint">
                <Wallet className="h-3.5 w-3.5" strokeWidth={2} />
                今日支出
              </div>
              <p className="mt-1 text-lg font-semibold text-ink">{formatMoney(data.expenseTotal)}</p>
              <p className="mt-0.5 text-[10px] text-ink-faint">{String(data.expenseCount)} 笔</p>
            </div>
            <div className="rounded-2xl border border-white/60 bg-white/45 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-ink-faint">
                <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={2} />
                待办
              </div>
              <p className="mt-1 text-lg font-semibold text-ink">
                {String(data.pendingTaskCount)}
                <span className="ml-1 text-[11px] font-normal text-ink-faint">项待完成</span>
              </p>
              <p className="mt-0.5 truncate text-[10px] text-ink-faint">
                {data.nextTask === null
                  ? '今天没有待办'
                  : `最近：${data.nextTask.title}${data.nextTask.startTime.length > 0 ? ` · ${data.nextTask.startTime}` : ''}`}
              </p>
            </div>
            <div className="rounded-2xl border border-white/60 bg-white/45 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-ink-faint">
                <Bell className="h-3.5 w-3.5" strokeWidth={2} />
                下一个提醒
              </div>
              <p className="mt-1 text-lg font-semibold text-ink">
                {data.nextReminder === null
                  ? '暂无'
                  : formatReminderClock(data.nextReminder.dueAt, data.generatedAt)}
              </p>
              <p className="mt-0.5 truncate text-[10px] text-ink-faint">
                {data.nextReminder === null ? '没有等待中的提醒' : data.nextReminder.title}
              </p>
            </div>
            <div className="rounded-2xl border border-white/60 bg-white/45 p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-medium tracking-wider text-ink-faint">
                <Clock className="h-3.5 w-3.5" strokeWidth={2} />
                专注
              </div>
              <p className="mt-1 text-lg font-semibold tabular-nums text-ink">
                {focusSession === null
                  ? '未在专注'
                  : formatFocusRemaining(focusSession.endsAt, focusClock)}
              </p>
              {focusSession === null ? (
                <p className="mt-0.5 text-[10px] text-ink-faint">可在下方开始 25 分钟专注</p>
              ) : (
                <button
                  type="button"
                  onClick={onCancelFocus}
                  className="mt-0.5 rounded-md border border-rose-200/80 bg-white/80 px-2 py-0.5 text-[10px] font-medium text-rose-600 transition-colors hover:bg-white"
                >
                  取消专注
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onOpenQuickInput('记一笔 ')
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              <Plus className="h-3 w-3" strokeWidth={2} />
              记一笔
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenQuickInput('加个待办 ')
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
              加待办
            </button>
            <button
              type="button"
              onClick={() => {
                onRunLocalCommand('专注 25 分钟')
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              <Clock className="h-3 w-3" strokeWidth={2} />
              专注 25 分钟
            </button>
            <button
              type="button"
              onClick={() => {
                onRunLocalCommand(silentMode ? '恢复说话' : '安静')
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              {silentMode ? (
                <Volume2 className="h-3 w-3" strokeWidth={2} />
              ) : (
                <VolumeX className="h-3 w-3" strokeWidth={2} />
              )}
              {silentMode ? '恢复说话' : '静默'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
