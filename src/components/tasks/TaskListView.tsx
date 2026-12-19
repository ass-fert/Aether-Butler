import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'
import {
  filterTasks,
  groupScheduleEvents,
  paginate,
  toTaskCard,
} from '@/core/taskCards'
import type {
  TaskCardModel,
  TaskSegment,
} from '@/core/taskCards'
import type { TaskRecord } from '../../../shared/ipc'
import { Button, Skeleton } from '@/components/ui'
import TaskCard from './TaskCard'
import ScheduleTimeline from './ScheduleTimeline'

export const TASK_PAGE_SIZE = 20

export const TASK_SEGMENT_OPTIONS: ReadonlyArray<{
  id: TaskSegment
  label: string
}> = [
  { id: 'pending', label: '待办' },
  { id: 'completed', label: '已完成' },
  { id: 'all', label: '全部' },
]

export interface TaskListViewProps {
  kind: 'todo' | 'event'
  tasks: readonly TaskRecord[]
  segment: TaskSegment
  onSegmentChange: (segment: TaskSegment) => void
  page: number
  onPageChange: (page: number) => void
  /** 分组 / 纯时间 startTime 的解析基准 */
  now: number
  loading?: boolean
  compact?: boolean
  isTaskBusy?: (id: number) => boolean
  onComplete?: (id: number) => void
  onReopen?: (id: number) => void
  onDelete?: (id: number) => void
  onDefer?: (id: number, dueAt: number) => void
  onEdit?: (task: TaskCardModel) => void
  /** 传 undefined 用默认文案；传 null 则完全隐藏空状态 */
  emptyState?: ReactNode
}

function defaultEmptyText(kind: 'todo' | 'event', segment: TaskSegment): string {
  if (kind === 'event') {
    if (segment === 'completed') {
      return '没有已完成的日程。'
    }
    if (segment === 'pending') {
      return '没有即将到来的日程。'
    }
    return '暂无日程。'
  }
  if (segment === 'completed') {
    return '没有已完成的待办。'
  }
  return '暂无待办。'
}

/**
 * 待办 / 日程列表的共享视图（Batch H）。
 *
 * 设置页与「全部待办 / 全部日程」弹窗复用同一套筛选、分组与分页：
 * - 待办：filterTasks → paginate 20/页 → TaskCard；
 * - 日程：filterTasks → paginate 20/页 → groupScheduleEvents(includePast: true) → 只读时间线。
 * 具体取数、错误展示和弹窗壳由调用方负责。
 */
export default function TaskListView({
  kind,
  tasks,
  segment,
  onSegmentChange,
  page,
  onPageChange,
  now,
  loading = false,
  compact = false,
  isTaskBusy,
  onComplete,
  onReopen,
  onDelete,
  onDefer,
  onEdit,
  emptyState,
}: TaskListViewProps): ReactElement {
  const filtered = filterTasks(tasks, segment)
  const pageResult = paginate(filtered, page, TASK_PAGE_SIZE)
  const groups =
    kind === 'event'
      ? groupScheduleEvents(pageResult.items.map(toTaskCard), now, {
          includePast: true,
        })
      : []
  const isEmpty = kind === 'event' ? groups.length === 0 : pageResult.total === 0
  const initialLoading = loading && tasks.length === 0

  return (
    <div className="min-w-0 space-y-2.5">
      <div
        role="group"
        aria-label={kind === 'todo' ? '待办状态筛选' : '日程状态筛选'}
        className="flex flex-wrap items-center gap-1.5"
      >
        {TASK_SEGMENT_OPTIONS.map((option) => (
          <Button
            key={option.id}
            variant={segment === option.id ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={segment === option.id}
            onClick={() => {
              onSegmentChange(option.id)
            }}
          >
            {option.label}
          </Button>
        ))}
      </div>

      {initialLoading ? (
        <div className="space-y-2" role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">读取中…</span>
          <Skeleton count={3} className="h-16 w-full" />
        </div>
      ) : isEmpty ? (
        emptyState !== undefined ? (
          emptyState
        ) : (
          <p className="rounded-ui-lg border border-dashed border-border bg-surface-muted px-4 py-6 text-center text-caption leading-relaxed text-muted">
            {defaultEmptyText(kind, segment)}
          </p>
        )
      ) : kind === 'event' ? (
        <div role="region" aria-label="日程列表">
          <ScheduleTimeline groups={groups} compact={compact} now={now} />
        </div>
      ) : (
        <ul className="space-y-2" aria-label="待办列表">
          {pageResult.items.map((task) => {
            const card = toTaskCard(task)
            return (
              <li key={card.id} className="min-w-0">
                <TaskCard
                  task={card}
                  compact={compact}
                  busy={isTaskBusy?.(card.id) === true}
                  onComplete={onComplete}
                  onReopen={onReopen}
                  onDelete={onDelete}
                  onDefer={onDefer}
                  onEdit={onEdit}
                />
              </li>
            )
          })}
        </ul>
      )}

      {pageResult.total > 0 ? (
        <nav
          aria-label="分页"
          className="flex flex-wrap items-center justify-between gap-2 pt-0.5"
        >
          <span className="text-caption tabular-nums text-muted" aria-live="polite">
            第 {String(pageResult.page)} / {String(pageResult.pageCount)} 页 · 共{' '}
            {String(pageResult.total)} 条
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              icon={<ChevronLeft className="h-3.5 w-3.5" strokeWidth={2} />}
              disabled={pageResult.page <= 1}
              onClick={() => {
                onPageChange(pageResult.page - 1)
              }}
            >
              上一页
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={pageResult.page >= pageResult.pageCount}
              onClick={() => {
                onPageChange(pageResult.page + 1)
              }}
            >
              下一页
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            </Button>
          </div>
        </nav>
      ) : null}
    </div>
  )
}
