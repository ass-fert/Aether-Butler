import { memo } from 'react'
import type { ReactElement } from 'react'
import {
  TASK_PRIORITY_LABELS,
  formatLocalClock,
  formatLocalDateTime,
  getRecordSourceLabel,
  taskEffectiveTime,
} from '@/core/taskCards'
import type { ScheduleEventGroup, TaskCardModel } from '@/core/taskCards'

export interface ScheduleTimelineProps {
  groups: ScheduleEventGroup[]
  compact?: boolean
  /** 仅用于纯 HH:mm 的 startTime 解析基准；不传时取当前时间 */
  now?: number
}

function eventDateLabel(time: number): string {
  const formatted = formatLocalDateTime(time)
  return formatted.length >= 10 ? formatted.slice(0, 10) : ''
}

function EventRow({
  item,
  groupKey,
  now,
  compact,
}: {
  item: TaskCardModel
  groupKey: ScheduleEventGroup['key']
  now: number
  compact: boolean
}): ReactElement {
  const effectiveAt = taskEffectiveTime(item, now)
  const timeText =
    effectiveAt === null
      ? item.startTime.trim().length > 0
        ? item.startTime.trim()
        : '--:--'
      : formatLocalClock(effectiveAt)
  const showDate =
    effectiveAt !== null &&
    (groupKey === 'earlier' || groupKey === 'thisWeek' || groupKey === 'later')
  const dateText = effectiveAt === null ? '' : eventDateLabel(effectiveAt)

  return (
    <li
      className={`flex min-w-0 items-start gap-2 rounded-ui-md border border-border bg-surface ${
        compact ? 'px-2 py-1.5' : 'px-2.5 py-2'
      }`}
    >
      <div className="flex w-14 shrink-0 flex-col items-start tabular-nums">
        {effectiveAt !== null ? (
          <time
            dateTime={new Date(effectiveAt).toISOString()}
            className="text-caption font-medium text-main"
          >
            {timeText}
          </time>
        ) : (
          <span className="text-caption font-medium text-main">{timeText}</span>
        )}
        {showDate && dateText.length > 0 ? (
          <span className="text-caption text-muted">{dateText}</span>
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <p
          className={`line-clamp-2 break-words font-medium leading-snug ${
            item.status === 'completed' ? 'text-muted line-through' : 'text-main'
          } ${compact ? 'text-caption' : 'text-body'}`}
        >
          {item.title}
        </p>
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <span>优先级：</span>
            <span className="font-medium text-main">
              {TASK_PRIORITY_LABELS[item.priority]}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <span>来源：</span>
            <span>{getRecordSourceLabel(item.source)}</span>
          </span>
          {item.status === 'completed' ? <span>已完成</span> : null}
        </p>
      </div>
    </li>
  )
}

/**
 * 只读日程时间线（Batch H）。
 *
 * 分组由 core 的 groupScheduleEvents 计算，这里只负责渲染；
 * 不提供完成、删除、编辑等操作，也不提供新建日程入口。
 */
function ScheduleTimelineComponent({
  groups,
  compact = false,
  now,
}: ScheduleTimelineProps): ReactElement | null {
  if (groups.length === 0) {
    return null
  }
  const referenceNow = now ?? Date.now()
  return (
    <div className="min-w-0 space-y-2.5">
      {groups.map((group) => (
        <section key={group.key} aria-label={group.label} className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-caption font-medium tracking-wider text-muted">
            <span
              aria-hidden
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: 'var(--ui-accent)' }}
            />
            {group.label}
          </h3>
          <ul className="mt-1 space-y-1.5">
            {group.items.map((item) => (
              <EventRow
                key={item.id}
                item={item}
                groupKey={group.key}
                now={referenceNow}
                compact={compact}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

export const ScheduleTimeline = memo(ScheduleTimelineComponent)

export default ScheduleTimeline
