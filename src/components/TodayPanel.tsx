import {
  AlertTriangle,
  Bell,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ListTodo,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
  Wallet,
  X,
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
import {
  filterTasks,
  groupScheduleEvents,
  normalizeTaskRecords,
  toTaskCard,
} from '@/core/taskCards'
import type { TaskCardModel } from '@/core/taskCards'
import EditTaskModal from '@/components/tasks/EditTaskModal'
import ReminderCard from '@/components/tasks/ReminderCard'
import ReminderListModal from '@/components/tasks/ReminderListModal'
import ScheduleTimeline from '@/components/tasks/ScheduleTimeline'
import TaskCard from '@/components/tasks/TaskCard'
import TaskListModal from '@/components/tasks/TaskListModal'
import { Button, IconButton, Skeleton } from '@/components/ui'
import { useCardActions } from '@/hooks/useCardActions'
import { useAppStore } from '@/store/useAppStore'
import type { TaskRecord } from '../../shared/ipc'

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
    <span className="flex shrink-0 items-center gap-1.5 rounded-ui-pill border border-border bg-surface px-2 py-1 text-caption text-muted">
      <Clock className="h-3 w-3" strokeWidth={2} style={{ color: themeColor }} />
      <span className="font-medium tabular-nums">
        专注 {formatFocusRemaining(endsAt, clockNow)}
      </span>
      <button
        type="button"
        onClick={onCancel}
        className="rounded-ui-pill px-1.5 py-0.5 font-medium text-danger transition-colors hover:bg-rose-50"
      >
        取消
      </button>
    </span>
  )
}

/**
 * 今日面板（Batch F + Batch H）：右侧对话面板顶部摘要 + 展开 2×2 卡片。
 *
 * 数据只来自现有 DB 只读查询（今日支出 / 今日任务 / 提醒 / 全部日程）；任何错误
 * 都留在本组件内联显示。待办、提醒与日程卡片可执行与弹窗相同的操作，但日程只读。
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
  const [events, setEvents] = useState<TaskRecord[]>([])
  const [error, setError] = useState<string | null>(null)
  const [dbDegraded, setDbDegraded] = useState<string | null>(null)
  const [focusClock, setFocusClock] = useState<number>(() => Date.now())
  const [todoModalOpen, setTodoModalOpen] = useState<boolean>(false)
  const [eventModalOpen, setEventModalOpen] = useState<boolean>(false)
  const [reminderModalOpen, setReminderModalOpen] = useState<boolean>(false)
  const [editingTask, setEditingTask] = useState<TaskCardModel | null>(null)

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
            setEvents([])
            setError(null)
          } else {
            setDbDegraded(null)
            const [expenses, tasks, reminders, eventList] = await Promise.all([
              bridge.dbOperation('get_today_expenses', undefined),
              bridge.dbOperation('get_today_tasks', undefined),
              bridge.dbOperation('list_reminders', undefined),
              bridge.dbOperation('list_tasks', { type: 'event', limit: 200 }),
            ])
            if (!expenses.ok || !tasks.ok || !reminders.ok || !eventList.ok) {
              setError(
                expenses.error ??
                  tasks.error ??
                  reminders.error ??
                  eventList.error ??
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
              setEvents(
                normalizeTaskRecords(eventList.data).filter(
                  (task) => task.deletedAt === null && task.type === 'event',
                ),
              )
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

  const {
    completeTask,
    reopenTask,
    deleteTask,
    updateTask,
    snoozeReminder,
    deleteReminder,
    error: actionError,
    clearError,
    isTaskBusy,
    isReminderBusy,
  } = useCardActions(refresh)

  const handleComplete = useCallback(
    (id: number): void => {
      void completeTask(id)
    },
    [completeTask],
  )

  const handleReopen = useCallback(
    (id: number): void => {
      void reopenTask(id)
    },
    [reopenTask],
  )

  const handleDeleteTask = useCallback(
    (id: number): void => {
      void deleteTask(id)
    },
    [deleteTask],
  )

  const handleDefer = useCallback(
    (id: number, dueAt: number): void => {
      void updateTask({ id, dueAt })
    },
    [updateTask],
  )

  const handleSnooze = useCallback(
    (id: string): void => {
      void snoozeReminder(id)
    },
    [snoozeReminder],
  )

  const handleDeleteReminder = useCallback(
    (id: string): void => {
      void deleteReminder(id)
    },
    [deleteReminder],
  )

  const handleEdit = useCallback((task: TaskCardModel): void => {
    setEditingTask(task)
  }, [])

  const closeEdit = useCallback((): void => {
    setEditingTask(null)
  }, [])

  const closeTodoModal = useCallback((): void => {
    setTodoModalOpen(false)
  }, [])

  const closeEventModal = useCallback((): void => {
    setEventModalOpen(false)
  }, [])

  const closeReminderModal = useCallback((): void => {
    setReminderModalOpen(false)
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
      <div className="shrink-0 border-b border-border px-6 py-2.5">
        <div className="flex items-start gap-2.5 rounded-ui-lg border border-amber-200/80 bg-amber-50/80 px-3.5 py-2.5 text-caption leading-relaxed text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <p className="font-medium">数据库暂不可用，今日数据无法读取</p>
            <p className="mt-0.5 text-caption text-warning">
              {dbDegraded} 聊天仍可用；记账、待办与提醒需要数据库恢复。
            </p>
          </div>
          {focusChip}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRestart}
          >
            重启应用
          </Button>
        </div>
      </div>
    )
  }

  if (data === null) {
    if (error !== null) {
      return (
        <div className="shrink-0 border-b border-border px-6 py-2.5">
          <div className="flex items-center gap-2.5 rounded-ui-lg border border-rose-200/80 bg-rose-50/80 px-3.5 py-2.5 text-caption text-danger">
            <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={2} />
            <span className="min-w-0 flex-1 break-words">{error}</span>
            {focusChip}
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className="h-3 w-3" strokeWidth={2} />}
              onClick={() => {
                void refresh()
              }}
            >
              重试
            </Button>
          </div>
        </div>
      )
    }
    return (
      <div className="shrink-0 border-b border-border px-6 py-2.5">
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          className="flex items-center gap-2 text-caption text-muted"
        >
          <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" strokeWidth={2} />
          正在读取今日数据…
          <span className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3 w-20" />
          </span>
          {focusChip}
        </div>
      </div>
    )
  }

  const nextReminderText =
    data.nextReminder === null
      ? '暂无'
      : formatReminderClock(data.nextReminder.dueAt, data.generatedAt)

  const panelEvents = events.filter(
    (task) => task.deletedAt === null && task.type === 'event',
  )
  const upcomingGroups = groupScheduleEvents(
    filterTasks(panelEvents, 'pending').map(toTaskCard),
    data.generatedAt,
    { includePast: false },
  )
  const hasEvents = panelEvents.length > 0
  const latestExpense = data.latestExpense

  return (
    <div className="today-panel-container shrink-0 border-b border-border px-6 py-2.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value)
          }}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-ui-md px-1 py-1 text-left transition-colors hover:bg-surface-muted"
        >
          <span
            aria-hidden
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-ui-md text-accent-contrast shadow-panel"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted">
            <span className="inline-flex items-center gap-1">
              <Wallet className="h-3 w-3 text-muted" strokeWidth={2} />
              今日支出 <strong className="font-semibold text-main">{formatMoney(data.expenseTotal)}</strong>
            </span>
            <span>
              待办 <strong className="font-semibold text-main">{String(data.pendingTaskCount)}</strong>
            </span>
            <span>
              下一个提醒 <strong className="font-semibold text-main">{nextReminderText}</strong>
            </span>
          </span>
          {expanded ? (
            <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={2} />
          ) : (
            <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={2} />
          )}
        </button>
        {focusChip}
      </div>

      {expanded ? (
        <div className="settings-scroll mt-2.5 max-h-[52vh] space-y-2.5 overflow-y-auto pr-1">
          {error !== null ? (
            <div className="flex items-center gap-2 rounded-ui-md border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-caption text-danger">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="h-3 w-3" strokeWidth={2} />}
                onClick={() => {
                  void refresh()
                }}
              >
                重试
              </Button>
            </div>
          ) : null}
          {actionError !== null ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-ui-md border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-caption text-danger"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span className="min-w-0 flex-1 break-words">{actionError}</span>
              <IconButton
                label="关闭错误提示"
                tooltip="关闭错误提示"
                variant="ghost"
                size="sm"
                icon={<X className="h-3.5 w-3.5" strokeWidth={2} />}
                onClick={clearError}
                className="shrink-0"
              />
            </div>
          ) : null}

          <div className="today-panel-grid min-w-0">
            <section
              aria-label="今日支出"
              className="min-w-0 rounded-ui-lg border border-border bg-surface-muted p-3"
            >
              <div className="flex items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
                <Wallet className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                今日支出
              </div>
              <p className="mt-1 text-heading font-semibold text-main">
                {formatMoney(data.expenseTotal)}
              </p>
              <p className="mt-0.5 text-caption text-muted">
                {String(data.expenseCount)} 笔
              </p>
              {latestExpense === null ? (
                <p className="mt-1 text-caption text-muted">今天还没有记账</p>
              ) : (
                <p className="mt-1 break-words text-caption text-muted">
                  最近：{latestExpense.category}
                  {latestExpense.desc.trim().length > 0
                    ? ` · ${latestExpense.desc.trim()}`
                    : ''}{' '}
                  · {formatMoney(latestExpense.amount)}
                </p>
              )}
            </section>

            <section
              aria-label="待办"
              className="min-w-0 rounded-ui-lg border border-border bg-surface-muted p-3"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
                  <ListTodo className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                  <span className="truncate">待办</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setTodoModalOpen(true)
                  }}
                >
                  查看全部
                </Button>
              </div>
              {data.taskCards.length === 0 ? (
                <p className="mt-1.5 rounded-ui-md border border-dashed border-border bg-surface-muted px-3 py-4 text-center text-caption text-muted">
                  今天没有待办
                </p>
              ) : (
                <ul className="mt-1.5 space-y-1.5" aria-label="待办列表">
                  {data.taskCards.map((task) => (
                    <li key={task.id} className="min-w-0">
                      <TaskCard
                        task={task}
                        compact
                        busy={isTaskBusy(task.id)}
                        onComplete={handleComplete}
                        onReopen={handleReopen}
                        onDelete={handleDeleteTask}
                        onDefer={handleDefer}
                        onEdit={handleEdit}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              aria-label="提醒"
              className="min-w-0 rounded-ui-lg border border-border bg-surface-muted p-3"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
                  <Bell className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                  <span className="truncate">提醒</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setReminderModalOpen(true)
                  }}
                >
                  查看全部
                </Button>
              </div>
              {data.reminderCards.length === 0 ? (
                <p className="mt-1.5 rounded-ui-md border border-dashed border-border bg-surface-muted px-3 py-4 text-center text-caption text-muted">
                  没有等待中的提醒
                </p>
              ) : (
                <ul className="mt-1.5 space-y-1.5" aria-label="提醒列表">
                  {data.reminderCards.map((reminder) => (
                    <li key={reminder.id} className="min-w-0">
                      <ReminderCard
                        reminder={reminder}
                        compact
                        busy={isReminderBusy(reminder.id)}
                        onSnooze={handleSnooze}
                        onDelete={handleDeleteReminder}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              aria-label="快捷操作"
              className="min-w-0 rounded-ui-lg border border-border bg-surface-muted p-3"
            >
              <div className="flex items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
                <Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                快捷操作
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="h-3 w-3" strokeWidth={2} />}
                  onClick={() => {
                    onOpenQuickInput('记一笔 ')
                  }}
                >
                  记一笔
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<CheckCircle2 className="h-3 w-3" strokeWidth={2} />}
                  onClick={() => {
                    onOpenQuickInput('加个待办 ')
                  }}
                >
                  加待办
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Clock className="h-3 w-3" strokeWidth={2} />}
                  onClick={() => {
                    onRunLocalCommand('专注 25 分钟')
                  }}
                >
                  专注 25 分钟
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={
                    silentMode ? (
                      <Volume2 className="h-3 w-3" strokeWidth={2} />
                    ) : (
                      <VolumeX className="h-3 w-3" strokeWidth={2} />
                    )
                  }
                  onClick={() => {
                    onRunLocalCommand(silentMode ? '恢复说话' : '安静')
                  }}
                >
                  {silentMode ? '恢复说话' : '静默'}
                </Button>
              </div>
            </section>
          </div>

          {hasEvents ? (
            <section
              aria-label="近期日程"
              className="min-w-0 rounded-ui-lg border border-border bg-surface-muted p-3"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
                  <CalendarDays className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                  <span className="truncate">近期日程</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setEventModalOpen(true)
                  }}
                >
                  查看全部
                </Button>
              </div>
              {upcomingGroups.length === 0 ? (
                <p className="mt-1.5 rounded-ui-md border border-dashed border-border bg-surface-muted px-3 py-4 text-center text-caption text-muted">
                  没有即将到来的日程
                </p>
              ) : (
                <div className="mt-1.5">
                  <ScheduleTimeline
                    groups={upcomingGroups}
                    compact
                    now={data.generatedAt}
                  />
                </div>
              )}
            </section>
          ) : null}
        </div>
      ) : null}

      <TaskListModal
        open={todoModalOpen}
        kind="todo"
        onClose={closeTodoModal}
        onChanged={refresh}
      />
      <TaskListModal
        open={eventModalOpen}
        kind="event"
        onClose={closeEventModal}
        onChanged={refresh}
      />
      <ReminderListModal
        open={reminderModalOpen}
        onClose={closeReminderModal}
        onChanged={refresh}
      />
      <EditTaskModal
        open={editingTask !== null}
        task={editingTask}
        onClose={closeEdit}
        onChanged={refresh}
      />
    </div>
  )
}
