import { useCallback, useRef, useState } from 'react'
import { useAppStore } from '@/store/useAppStore'
import type { TaskPriority } from '../../shared/ipc'

/**
 * Batch H：待办 / 日程 / 提醒卡片共用的写操作封装。
 *
 * - 所有写操作都走现有 dbOperation，不新增动作；
 * - 每个目标独立跟踪 busy，互不阻塞；同一目标重复点击直接忽略；
 * - 失败信息只留在调用方内联展示，不弹全局 Toast；
 * - 成功后统一 bumpTodayRefresh，让今日面板重新读取；
 * - 返回的写操作回调保持引用稳定，供 memo 卡片使用。
 */

export interface UpdateTaskPayload {
  id: number
  title?: string
  priority?: TaskPriority
  dueAt?: number | null
  startTime?: string
}

export interface CardActions {
  /** 当前是否有任意卡片动作在途 */
  busy: boolean
  busyTaskId: number | null
  busyReminderId: string | null
  isTaskBusy: (id: number) => boolean
  isReminderBusy: (id: string) => boolean
  error: string | null
  clearError: () => void
  completeTask: (id: number) => Promise<boolean>
  reopenTask: (id: number) => Promise<boolean>
  deleteTask: (id: number) => Promise<boolean>
  updateTask: (payload: UpdateTaskPayload) => Promise<boolean>
  snoozeReminder: (id: string) => Promise<boolean>
  deleteReminder: (id: string) => Promise<boolean>
}

type CardActionTarget =
  | { kind: 'task'; id: number }
  | { kind: 'reminder'; id: string }

type WrappedAction =
  | 'complete_task'
  | 'reopen_task'
  | 'delete_task'
  | 'update_task'
  | 'snooze_reminder'
  | 'delete_reminder'

const SNOOZE_MS = 10 * 60_000
const NO_BRIDGE_ERROR = '无法与主进程通信，请稍后重试。'

function targetKey(target: CardActionTarget): string {
  return target.kind === 'task'
    ? `task:${String(target.id)}`
    : `reminder:${target.id}`
}

function errorMessage(fallback: string, thrown: unknown): string {
  const detail = thrown instanceof Error ? thrown.message.trim() : ''
  return detail.length > 0 ? `${fallback}：${detail}` : fallback
}

export function useCardActions(onChanged?: () => void | Promise<void>): CardActions {
  const [busyTargets, setBusyTargets] = useState<CardActionTarget[]>([])
  const [error, setError] = useState<string | null>(null)
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged
  const inFlightRef = useRef<Set<string>>(new Set())

  const run = useCallback(
    async (
      target: CardActionTarget,
      action: WrappedAction,
      payload: unknown,
      fallbackError: string,
    ): Promise<boolean> => {
      const key = targetKey(target)
      if (inFlightRef.current.has(key)) {
        return false
      }
      const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
      if (bridge === undefined) {
        setError(NO_BRIDGE_ERROR)
        return false
      }
      inFlightRef.current.add(key)
      setBusyTargets((current) =>
        current.some((item) => targetKey(item) === key) ? current : [...current, target],
      )
      setError(null)
      try {
        const result = await bridge.dbOperation(action, payload)
        if (!result.ok) {
          const message = result.error !== undefined ? result.error.trim() : ''
          setError(message.length > 0 ? message : fallbackError)
          return false
        }
        useAppStore.getState().bumpTodayRefresh()
        try {
          await onChangedRef.current?.()
        } catch {
          // 写库已经成功；刷新回调抛错不应把本次操作标记为失败。
        }
        return true
      } catch (caught: unknown) {
        setError(errorMessage(fallbackError, caught))
        return false
      } finally {
        inFlightRef.current.delete(key)
        setBusyTargets((current) =>
          current.filter((item) => targetKey(item) !== key),
        )
      }
    },
    [],
  )

  const completeTask = useCallback(
    (id: number): Promise<boolean> =>
      run({ kind: 'task', id }, 'complete_task', { id }, '完成待办失败，请稍后重试。'),
    [run],
  )

  const reopenTask = useCallback(
    (id: number): Promise<boolean> =>
      run({ kind: 'task', id }, 'reopen_task', { id }, '重新打开待办失败，请稍后重试。'),
    [run],
  )

  const deleteTask = useCallback(
    (id: number): Promise<boolean> =>
      run({ kind: 'task', id }, 'delete_task', { id }, '删除待办失败，请稍后重试。'),
    [run],
  )

  const updateTask = useCallback(
    (payload: UpdateTaskPayload): Promise<boolean> =>
      run(
        { kind: 'task', id: payload.id },
        'update_task',
        payload,
        '保存待办失败，请稍后重试。',
      ),
    [run],
  )

  const snoozeReminder = useCallback(
    (id: string): Promise<boolean> =>
      run(
        { kind: 'reminder', id },
        'snooze_reminder',
        { id, snoozedUntil: Date.now() + SNOOZE_MS },
        '推迟提醒失败，请稍后重试。',
      ),
    [run],
  )

  const deleteReminder = useCallback(
    (id: string): Promise<boolean> =>
      run(
        { kind: 'reminder', id },
        'delete_reminder',
        { id },
        '删除提醒失败，请稍后重试。',
      ),
    [run],
  )

  const clearError = useCallback((): void => {
    setError(null)
  }, [])

  const busyTaskIds = new Set<number>()
  const busyReminderIds = new Set<string>()
  let busyTaskId: number | null = null
  let busyReminderId: string | null = null
  for (const target of busyTargets) {
    if (target.kind === 'task') {
      busyTaskIds.add(target.id)
      if (busyTaskId === null) {
        busyTaskId = target.id
      }
    } else {
      busyReminderIds.add(target.id)
      if (busyReminderId === null) {
        busyReminderId = target.id
      }
    }
  }

  return {
    busy: busyTargets.length > 0,
    busyTaskId,
    busyReminderId,
    isTaskBusy: (id: number): boolean => busyTaskIds.has(id),
    isReminderBusy: (id: string): boolean => busyReminderIds.has(id),
    error,
    clearError,
    completeTask,
    reopenTask,
    deleteTask,
    updateTask,
    snoozeReminder,
    deleteReminder,
  }
}
