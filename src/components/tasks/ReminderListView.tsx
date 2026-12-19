import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'
import { filterReminders, paginate, toReminderCard } from '@/core/taskCards'
import type { ReminderSegment } from '@/core/taskCards'
import type { ReminderRecord } from '../../../shared/ipc'
import { Button, Skeleton } from '@/components/ui'
import ReminderCard from './ReminderCard'

export const REMINDER_PAGE_SIZE = 20

export const REMINDER_SEGMENT_OPTIONS: ReadonlyArray<{
  id: ReminderSegment
  label: string
}> = [
  { id: 'pending', label: '待处理' },
  { id: 'notified', label: '已通知' },
  { id: 'all', label: '全部' },
]

export interface ReminderListViewProps {
  reminders: readonly ReminderRecord[]
  segment: ReminderSegment
  onSegmentChange?: (segment: ReminderSegment) => void
  showSegments?: boolean
  page: number
  onPageChange: (page: number) => void
  now: number
  loading?: boolean
  compact?: boolean
  isReminderBusy?: (id: string) => boolean
  onSnooze?: (id: string) => void
  onDelete?: (id: string) => void
  /** 传 undefined 用默认文案；传 null 则完全隐藏空状态 */
  emptyState?: ReactNode
}

function defaultEmptyText(segment: ReminderSegment): string {
  if (segment === 'notified') {
    return '暂无已通知提醒。'
  }
  if (segment === 'pending') {
    return '暂无待处理提醒。'
  }
  return '暂无提醒。'
}

/**
 * 提醒列表的共享视图（Batch H）。
 *
 * 筛选与状态文案全部来自 core：filterReminders + toReminderCard + paginate。
 * 弹窗默认「待处理」；设置页隐藏分段并传 segment='all'，保持展示全部未删除提醒。
 */
export default function ReminderListView({
  reminders,
  segment,
  onSegmentChange,
  showSegments = false,
  page,
  onPageChange,
  now,
  loading = false,
  compact = false,
  isReminderBusy,
  onSnooze,
  onDelete,
  emptyState,
}: ReminderListViewProps): ReactElement {
  const filtered = filterReminders(reminders, segment, now)
  const pageResult = paginate(filtered, page, REMINDER_PAGE_SIZE)
  const cards = pageResult.items.map((reminder) => toReminderCard(reminder, now))
  const initialLoading = loading && reminders.length === 0

  return (
    <div className="min-w-0 space-y-2.5">
      {showSegments ? (
        <div
          role="group"
          aria-label="提醒状态筛选"
          className="flex flex-wrap items-center gap-1.5"
        >
          {REMINDER_SEGMENT_OPTIONS.map((option) => (
            <Button
              key={option.id}
              variant={segment === option.id ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={segment === option.id}
              onClick={() => {
                onSegmentChange?.(option.id)
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}

      {initialLoading ? (
        <div className="space-y-2" role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">读取中…</span>
          <Skeleton count={3} className="h-16 w-full" />
        </div>
      ) : cards.length === 0 ? (
        emptyState !== undefined ? (
          emptyState
        ) : (
          <p className="rounded-ui-lg border border-dashed border-border bg-surface-muted px-4 py-6 text-center text-caption leading-relaxed text-muted">
            {defaultEmptyText(segment)}
          </p>
        )
      ) : (
        <ul className="space-y-2" aria-label="提醒列表">
          {cards.map((card) => (
            <li key={card.id} className="min-w-0">
              <ReminderCard
                reminder={card}
                compact={compact}
                busy={isReminderBusy?.(card.id) === true}
                onSnooze={onSnooze}
                onDelete={onDelete}
              />
            </li>
          ))}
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
