import {
  CalendarClock,
  CheckCircle2,
  Circle,
  Clock,
  Flag,
  Pencil,
  Trash2,
} from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import {
  TASK_DEFER_OPTIONS,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
  computeDeferredDueAt,
  formatLocalDateTime,
  getRecordSourceLabel,
} from '@/core/taskCards'
import type { TaskCardModel, TaskDeferOption } from '@/core/taskCards'
import { IconButton } from '@/components/ui'

export interface TaskCardProps {
  task: TaskCardModel
  compact?: boolean
  busy?: boolean
  readOnly?: boolean
  onComplete?: (id: number) => void
  onReopen?: (id: number) => void
  onDelete?: (id: number) => void
  onEdit?: (task: TaskCardModel) => void
  onDefer?: (id: number, dueAt: number) => void
}

function priorityTone(priority: TaskCardModel['priority']): string {
  if (priority === 'high') {
    return 'text-danger'
  }
  if (priority === 'low') {
    return 'text-muted'
  }
  return 'text-main'
}

/**
 * 待办 / 日程卡片（Batch H）。
 *
 * 所有状态、优先级都带文字说明，不依赖颜色单独表达；
 * 推迟菜单只在存在截止时间时出现，菜单项固定为 10 分钟 / 1 小时 / 明天 9:00。
 * 日程只读展示时由调用方传 readOnly，不提供任何写操作。
 */
function TaskCardComponent({
  task,
  compact = false,
  busy = false,
  readOnly = false,
  onComplete,
  onReopen,
  onDelete,
  onEdit,
  onDefer,
}: TaskCardProps): ReactElement {
  const [menuOpen, setMenuOpen] = useState<boolean>(false)
  const menuRootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const typeLabel = TASK_TYPE_LABELS[task.type]
  const completed = task.status === 'completed'
  const startTimeText = task.startTime.trim()
  const canDefer = task.dueAt !== null
  // 日程一律只读；调用方也可以显式传 readOnly 让待办卡片只读展示。
  const isReadOnly = readOnly || task.type === 'event'

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const handlePointerDown = (event: MouseEvent): void => {
      const root = menuRootRef.current
      if (root !== null && event.target instanceof Node && root.contains(event.target)) {
        return
      }
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
    first?.focus()
  }, [menuOpen])

  useEffect(() => {
    if (busy || isReadOnly || !canDefer) {
      setMenuOpen(false)
    }
  }, [busy, isReadOnly, canDefer])

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      triggerRef.current?.focus()
      return
    }
    if (event.key === 'Tab') {
      setMenuOpen(false)
      triggerRef.current?.focus()
      return
    }
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    )
    if (items.length === 0) {
      return
    }
    event.preventDefault()
    const active = document.activeElement
    const activeIndex = active instanceof HTMLElement ? items.indexOf(active) : -1
    let nextIndex = 0
    if (event.key === 'ArrowDown') {
      nextIndex = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length
    } else if (event.key === 'ArrowUp') {
      nextIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1
    } else if (event.key === 'End') {
      nextIndex = items.length - 1
    }
    items[nextIndex]?.focus()
  }

  const handleDefer = (option: TaskDeferOption): void => {
    if (task.dueAt === null) {
      return
    }
    setMenuOpen(false)
    triggerRef.current?.focus()
    onDefer?.(task.id, computeDeferredDueAt(task.dueAt, Date.now(), option))
  }

  const statusButton =
    completed ? (
      <IconButton
        label="重新打开任务"
        tooltip={`重新打开任务：${task.title}`}
        variant="ghost"
        size="sm"
        icon={<CheckCircle2 className="h-4 w-4" strokeWidth={2} style={{ color: 'var(--ui-success)' }} />}
        disabled={busy || onReopen === undefined}
        onClick={() => {
          onReopen?.(task.id)
        }}
      />
    ) : (
      <IconButton
        label="完成任务"
        tooltip={`完成任务：${task.title}`}
        variant="ghost"
        size="sm"
        icon={<Circle className="h-4 w-4" strokeWidth={2} />}
        disabled={busy || onComplete === undefined}
        onClick={() => {
          onComplete?.(task.id)
        }}
      />
    )

  const actionButtons = (
    <>
      <IconButton
        label={`编辑${typeLabel}`}
        tooltip={`编辑${typeLabel}：${task.title}`}
        variant="ghost"
        size="sm"
        icon={<Pencil className="h-3.5 w-3.5" strokeWidth={2} />}
        disabled={busy || onEdit === undefined}
        onClick={() => {
          onEdit?.(task)
        }}
      />
      {canDefer ? (
        <div ref={menuRootRef} className="relative">
          <IconButton
            ref={triggerRef}
            label="推迟截止"
            tooltip={`推迟截止：${task.title}`}
            variant="ghost"
            size="sm"
            icon={<CalendarClock className="h-3.5 w-3.5" strokeWidth={2} />}
            disabled={busy || onDefer === undefined}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen((open) => !open)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setMenuOpen(true)
              }
            }}
          />
          {menuOpen ? (
            <div
              ref={menuRef}
              role="menu"
              aria-label="推迟截止"
              className="absolute right-0 top-full z-30 mt-1 min-w-[8.5rem] overflow-hidden rounded-ui-md border border-border bg-surface-strong p-1 shadow-float backdrop-blur-strong"
              onKeyDown={handleMenuKeyDown}
            >
              {TASK_DEFER_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center rounded-ui-sm px-2.5 py-1.5 text-left text-caption text-main transition-colors hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)]"
                  onClick={() => {
                    handleDefer(option.id)
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <IconButton
        label={`删除${typeLabel}`}
        tooltip={`删除${typeLabel}：${task.title}`}
        variant="ghost"
        size="sm"
        icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={2} style={{ color: 'var(--ui-danger)' }} />}
        disabled={busy || onDelete === undefined}
        onClick={() => {
          onDelete?.(task.id)
        }}
      />
    </>
  )

  return (
    <article
      aria-busy={busy || undefined}
      className={`min-w-0 rounded-ui-lg border border-border bg-surface shadow-panel ${
        compact ? 'p-2.5' : 'p-3'
      } ${busy ? 'opacity-80' : ''}`.trim()}
    >
      <div className="flex min-w-0 items-start gap-1.5">
        {isReadOnly ? null : <div className="shrink-0">{statusButton}</div>}
        <div className="min-w-0 flex-1">
          <p
            className={`line-clamp-2 break-words font-medium leading-snug ${
              completed ? 'text-muted line-through' : 'text-main'
            } ${compact ? 'text-caption' : 'text-body'}`}
          >
            {task.title}
          </p>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Flag
                className={`h-3 w-3 shrink-0 ${priorityTone(task.priority)}`}
                strokeWidth={2}
                aria-hidden
              />
              <span>优先级：</span>
              <span className={`font-medium ${priorityTone(task.priority)}`}>
                {TASK_PRIORITY_LABELS[task.priority]}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span>{typeLabel}</span>
              <span aria-hidden>·</span>
              <span>{completed ? '已完成' : '待完成'}</span>
            </span>
            {task.dueAt !== null ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <Clock className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden />
                <span>截止</span>
                <span>{formatLocalDateTime(task.dueAt)}</span>
              </span>
            ) : null}
            {startTimeText.length > 0 ? (
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <span>开始</span>
                <span>{startTimeText}</span>
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span>来源：</span>
              <span>{getRecordSourceLabel(task.source)}</span>
            </span>
          </div>
        </div>
        {isReadOnly ? null : compact ? null : (
          <div className="flex shrink-0 items-center gap-0.5">{actionButtons}</div>
        )}
      </div>
      {isReadOnly ? null : compact ? (
        <div className="mt-1.5 flex items-center justify-end gap-0.5">{actionButtons}</div>
      ) : null}
    </article>
  )
}

export const TaskCard = memo(TaskCardComponent)

export default TaskCard
