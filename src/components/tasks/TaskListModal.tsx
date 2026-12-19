import { AlertTriangle, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { normalizeTaskRecords } from '@/core/taskCards'
import type { TaskCardModel, TaskSegment } from '@/core/taskCards'
import { Button, IconButton, Modal } from '@/components/ui'
import { useCardActions } from '@/hooks/useCardActions'
import type { TaskRecord } from '../../../shared/ipc'
import EditTaskModal from './EditTaskModal'
import TaskListView from './TaskListView'

export interface TaskListModalProps {
  open: boolean
  kind: 'todo' | 'event'
  onClose: () => void
  onChanged?: () => void | Promise<void>
}

/**
 * 全部待办 / 全部日程弹窗（Batch H）。
 *
 * 每次打开都重新读取 list_tasks({ type: kind, limit: 200 })，默认回到「待办」
 * 分段与第 1 页。待办分段可操作并支持编辑弹窗；日程分段只读展示。
 */
export default function TaskListModal({
  open,
  kind,
  onClose,
  onChanged,
}: TaskListModalProps): ReactElement {
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [segment, setSegment] = useState<TaskSegment>('pending')
  const [page, setPage] = useState<number>(1)
  const [loading, setLoading] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [editingTask, setEditingTask] = useState<TaskCardModel | null>(null)
  const requestIdRef = useRef<number>(0)
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged

  const typeLabel = kind === 'todo' ? '待办' : '日程'
  const title = kind === 'todo' ? '全部待办' : '全部日程'

  const load = useCallback(async (): Promise<void> => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    setLoadError(null)
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    if (bridge === undefined) {
      setTasks([])
      setLoadError('无法与主进程通信，请稍后重试。')
      setLoading(false)
      return
    }
    try {
      const result = await bridge.dbOperation('list_tasks', {
        type: kind,
        limit: 200,
      })
      if (requestIdRef.current !== requestId) {
        return
      }
      if (!result.ok) {
        const message = result.error !== undefined ? result.error.trim() : ''
        setTasks([])
        setLoadError(
          message.length > 0
            ? message
            : `读取${typeLabel}失败，请稍后重试。`,
        )
        return
      }
      setTasks(normalizeTaskRecords(result.data))
    } catch (caught: unknown) {
      if (requestIdRef.current !== requestId) {
        return
      }
      const detail = caught instanceof Error ? caught.message.trim() : ''
      setLoadError(
        detail.length > 0
          ? `读取${typeLabel}失败：${detail}`
          : `读取${typeLabel}失败，请稍后重试。`,
      )
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [kind, typeLabel])

  const handleChanged = useCallback(async (): Promise<void> => {
    await load()
    await onChangedRef.current?.()
  }, [load])

  const {
    completeTask,
    reopenTask,
    deleteTask,
    updateTask,
    error: actionError,
    clearError,
    isTaskBusy,
  } = useCardActions(handleChanged)

  useEffect(() => {
    if (!open) {
      return
    }
    setSegment('pending')
    setPage(1)
    setEditingTask(null)
    setTasks([])
    setLoadError(null)
    clearError()
    void load()
  }, [open, kind, load, clearError])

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

  const handleDelete = useCallback(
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

  const handleEdit = useCallback((task: TaskCardModel): void => {
    setEditingTask(task)
  }, [])

  const handleSegmentChange = useCallback((next: TaskSegment): void => {
    setSegment(next)
    setPage(1)
  }, [])

  const closeEdit = useCallback((): void => {
    setEditingTask(null)
  }, [])

  const shownError = loadError ?? actionError
  const now = Date.now()

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        role="dialog"
        ariaLabelledBy={headingId}
        initialFocusRef={headingRef}
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id={headingId}
                ref={headingRef}
                tabIndex={-1}
                className="text-title font-semibold tracking-wide text-main"
              >
                {title}
              </h2>
              <p className="mt-0.5 text-caption leading-relaxed text-muted">
                {kind === 'todo'
                  ? '完成、重新打开、编辑、推迟截止或删除待办；所有写操作都会立即生效。'
                  : '日程为只读视图；按日期分组展示当前筛选下的日程，包含已完成与更早的日程。'}
              </p>
            </div>
            <IconButton
              label="关闭"
              tooltip="关闭"
              variant="ghost"
              size="sm"
              icon={<X className="h-4 w-4" strokeWidth={2} />}
              onClick={onClose}
              className="shrink-0"
            />
          </div>

          {shownError !== null ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-ui-md border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-caption leading-relaxed text-danger"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span className="min-w-0 flex-1 break-words">{shownError}</span>
              {loadError !== null ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className="h-3 w-3" strokeWidth={2} />}
                  onClick={() => {
                    void load()
                  }}
                >
                  重试
                </Button>
              ) : (
                <IconButton
                  label="关闭错误提示"
                  tooltip="关闭错误提示"
                  variant="ghost"
                  size="sm"
                  icon={<X className="h-3.5 w-3.5" strokeWidth={2} />}
                  onClick={clearError}
                />
              )}
            </div>
          ) : null}

          <TaskListView
            kind={kind}
            tasks={tasks}
            segment={segment}
            onSegmentChange={handleSegmentChange}
            page={page}
            onPageChange={setPage}
            now={now}
            loading={loading}
            isTaskBusy={isTaskBusy}
            onComplete={kind === 'todo' ? handleComplete : undefined}
            onReopen={kind === 'todo' ? handleReopen : undefined}
            onDelete={kind === 'todo' ? handleDelete : undefined}
            onDefer={kind === 'todo' ? handleDefer : undefined}
            onEdit={kind === 'todo' ? handleEdit : undefined}
          />
        </div>
      </Modal>
      <EditTaskModal
        open={open && editingTask !== null}
        task={editingTask}
        onClose={closeEdit}
        onChanged={handleChanged}
      />
    </>
  )
}
