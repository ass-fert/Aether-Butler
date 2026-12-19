import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { SettingsSectionProps } from '@/components/settings/settingsTypes'
import {
  SettingField,
  SettingsCard,
  SettingsInlineWarning,
  SettingsSubCard,
} from '@/components/settings/SettingsUi'
import EditTaskModal from '@/components/tasks/EditTaskModal'
import ReminderListView from '@/components/tasks/ReminderListView'
import TaskListView from '@/components/tasks/TaskListView'
import { IconButton } from '@/components/ui'
import { normalizeReminderRecords, normalizeTaskRecords } from '@/core/taskCards'
import type { TaskCardModel, TaskSegment } from '@/core/taskCards'
import { useCardActions } from '@/hooks/useCardActions'
import type { DbStatus, ReminderRecord, TaskRecord } from '../../shared/ipc'

/**
 * 设置 → 提醒（Batch C + Batch H）。
 *
 * 提醒：保留全部未删除提醒列表（不套用弹窗的默认待处理筛选）、推迟 / 删除与既有空状态引导；
 * 待办 / 日程：与「查看全部」弹窗共用 TaskListView 的筛选、分页与只读日程时间线；
 * 所有写操作都经 useCardActions 走现有 DB 动作，不新建提醒 / 日程 / 事件。
 * DB 不可用时显示主进程返回的可读状态与迁移重试说明。
 */
export default function RemindersSection({ active }: SettingsSectionProps): ReactElement {
  const [reminders, setReminders] = useState<ReminderRecord[]>([])
  const [todoTasks, setTodoTasks] = useState<TaskRecord[]>([])
  const [eventTasks, setEventTasks] = useState<TaskRecord[]>([])
  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [todoSegment, setTodoSegment] = useState<TaskSegment>('pending')
  const [todoPage, setTodoPage] = useState<number>(1)
  const [eventSegment, setEventSegment] = useState<TaskSegment>('pending')
  const [eventPage, setEventPage] = useState<number>(1)
  const [reminderPage, setReminderPage] = useState<number>(1)
  const [editingTask, setEditingTask] = useState<TaskCardModel | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setLoadError(null)
    try {
      const bridge = window.electronAPI
      if (bridge === undefined) {
        setLoadError('无法与主进程通信，请稍后重试。')
        return
      }
      const [status, reminderList, todoList, eventList] = await Promise.all([
        bridge.dbStatus(),
        bridge.dbOperation('list_reminders', undefined),
        bridge.dbOperation('list_tasks', { type: 'todo', limit: 200 }),
        bridge.dbOperation('list_tasks', { type: 'event', limit: 200 }),
      ])
      setDbStatus(status)
      const failures: string[] = []
      if (reminderList.ok) {
        setReminders(normalizeReminderRecords(reminderList.data))
      } else {
        setReminders([])
        const message = reminderList.error !== undefined ? reminderList.error.trim() : ''
        failures.push(message.length > 0 ? message : '读取提醒失败，请稍后重试。')
      }
      if (todoList.ok) {
        setTodoTasks(normalizeTaskRecords(todoList.data))
      } else {
        setTodoTasks([])
        const message = todoList.error !== undefined ? todoList.error.trim() : ''
        failures.push(message.length > 0 ? message : '读取待办失败，请稍后重试。')
      }
      if (eventList.ok) {
        setEventTasks(normalizeTaskRecords(eventList.data))
      } else {
        setEventTasks([])
        const message = eventList.error !== undefined ? eventList.error.trim() : ''
        failures.push(message.length > 0 ? message : '读取日程失败，请稍后重试。')
      }
      setLoadError(failures.length > 0 ? failures.join(' ') : null)
    } catch {
      setLoadError('读取提醒失败，请稍后重试。')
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

  const {
    completeTask,
    reopenTask,
    deleteTask,
    updateTask,
    snoozeReminder,
    deleteReminder,
    error: actionError,
    isTaskBusy,
    isReminderBusy,
  } = useCardActions(load)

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

  const handleTodoSegmentChange = useCallback((next: TaskSegment): void => {
    setTodoSegment(next)
    setTodoPage(1)
  }, [])

  const handleEventSegmentChange = useCallback((next: TaskSegment): void => {
    setEventSegment(next)
    setEventPage(1)
  }, [])

  const handleEdit = useCallback((task: TaskCardModel): void => {
    setEditingTask(task)
  }, [])

  const closeEdit = useCallback((): void => {
    setEditingTask(null)
  }, [])

  const now = Date.now()

  return (
    <>
      <SettingsCard className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-title font-semibold tracking-wide text-main">提醒</p>
            <p className="mt-0.5 text-caption leading-relaxed text-muted">
              到点由主进程发送系统通知；错过的提醒会在下次启动汇总提示。这里可推迟或删除提醒，也可管理待办与日程。
            </p>
          </div>
          <IconButton
            label="刷新提醒"
            variant="secondary"
            size="sm"
            loading={loading}
            icon={<RefreshCw className="h-4 w-4" strokeWidth={2} />}
            onClick={() => {
              void load()
            }}
            className="shrink-0"
          />
        </div>

        {loadError !== null ? (
          <div role="alert">
            <SettingsInlineWarning>{loadError}</SettingsInlineWarning>
          </div>
        ) : null}
        {actionError !== null ? (
          <div role="alert">
            <SettingsInlineWarning>{actionError}</SettingsInlineWarning>
          </div>
        ) : null}

        <SettingField
          fieldId="reminder-db-status"
          label="数据库状态"
          hint="本地 SQLite 迁移失败时会降级为不可用，并保留迁移前备份；重启应用可重试迁移。"
        >
          {dbStatus === null ? (
            <p className="text-caption text-muted">读取中…</p>
          ) : dbStatus.ok ? (
            <p className="flex items-center gap-1.5 text-caption text-success">
              <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={2} />
              数据库正常（schema v{String(dbStatus.schemaVersion)}）
            </p>
          ) : (
            <div className="flex items-start gap-1.5 text-caption">
              <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" strokeWidth={2} />
              <SettingsInlineWarning>
                {dbStatus.message.length > 0 ? dbStatus.message : '数据库不可用'}
              </SettingsInlineWarning>
            </div>
          )}
        </SettingField>

        <SettingsSubCard
          title="待办"
          description="按待办 / 已完成 / 全部筛选，每页 20 条；可完成、重新打开、编辑、推迟截止或删除。"
        >
          <TaskListView
            kind="todo"
            tasks={todoTasks}
            segment={todoSegment}
            onSegmentChange={handleTodoSegmentChange}
            page={todoPage}
            onPageChange={setTodoPage}
            now={now}
            loading={loading}
            isTaskBusy={isTaskBusy}
            onComplete={handleComplete}
            onReopen={handleReopen}
            onDelete={handleDeleteTask}
            onDefer={handleDefer}
            onEdit={handleEdit}
          />
        </SettingsSubCard>

        <SettingsSubCard
          title="日程"
          description="只读时间线：按今天 / 明天 / 本周剩余 / 以后 / 更早分组，包含已完成与历史日程。"
        >
          <TaskListView
            kind="event"
            tasks={eventTasks}
            segment={eventSegment}
            onSegmentChange={handleEventSegmentChange}
            page={eventPage}
            onPageChange={setEventPage}
            now={now}
            loading={loading}
          />
        </SettingsSubCard>

        <SettingField
          fieldId="reminder-list"
          label="提醒列表"
          hint="删除为软删除，删除后的提醒不会再被调度器唤醒。"
        >
          <ReminderListView
            reminders={reminders}
            segment="all"
            page={reminderPage}
            onPageChange={setReminderPage}
            now={now}
            loading={loading}
            isReminderBusy={isReminderBusy}
            onSnooze={handleSnooze}
            onDelete={handleDeleteReminder}
            emptyState={
              loadError !== null ? null : (
                <div className="rounded-ui-lg border border-dashed border-border bg-surface-muted px-4 py-6 text-center text-caption leading-relaxed text-muted">
                  暂无提醒。
                  <br />
                  在聊天里说「10 分钟后提醒我喝水」，或让 AI 帮你创建提醒。
                </div>
              )
            }
          />
        </SettingField>
      </SettingsCard>

      <EditTaskModal
        open={editingTask !== null}
        task={editingTask}
        onClose={closeEdit}
        onChanged={load}
      />
    </>
  )
}
