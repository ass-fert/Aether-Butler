import { Bell, Clock, Repeat, Trash2 } from 'lucide-react'
import { memo } from 'react'
import type { ReactElement } from 'react'
import {
  formatLocalDateTime,
  getRecordSourceLabel,
} from '@/core/taskCards'
import type { ReminderCardModel, ReminderStatusKind } from '@/core/taskCards'
import { Button } from '@/components/ui'

export interface ReminderCardProps {
  reminder: ReminderCardModel
  compact?: boolean
  busy?: boolean
  onSnooze?: (id: string) => void
  onDelete?: (id: string) => void
}

function statusTone(kind: ReminderStatusKind): string {
  if (kind === 'notified') {
    return 'text-success'
  }
  if (kind === 'due') {
    return 'text-danger'
  }
  if (kind === 'snoozed') {
    return 'text-warning'
  }
  return 'text-muted'
}

/**
 * 提醒卡片（Batch H）。
 *
 * 状态文案直接使用 core 的 statusLabel，不在这里重新推导；
 * 按钮只做推迟 10 分钟与删除，新建提醒仍走聊天 / AI 动作。
 */
function ReminderCardComponent({
  reminder,
  compact = false,
  busy = false,
  onSnooze,
  onDelete,
}: ReminderCardProps): ReactElement {
  return (
    <article
      aria-busy={busy || undefined}
      className={`min-w-0 rounded-ui-lg border border-border bg-surface shadow-panel ${
        compact ? 'p-2.5' : 'p-3'
      } ${busy ? 'opacity-80' : ''}`.trim()}
    >
      <div className="flex min-w-0 items-start gap-1.5">
        <Bell
          className="mt-0.5 h-3.5 w-3.5 shrink-0"
          strokeWidth={2}
          style={{ color: 'var(--ui-accent)' }}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p
            className={`line-clamp-2 break-words font-medium leading-snug text-main ${
              compact ? 'text-caption' : 'text-body'
            }`}
          >
            {reminder.title}
          </p>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Clock className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden />
              <span>{formatLocalDateTime(reminder.dueAt)}</span>
            </span>
            <span className={`font-medium ${statusTone(reminder.statusKind)}`}>
              {reminder.statusLabel}
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Repeat className="h-3 w-3 shrink-0" strokeWidth={2} aria-hidden />
              <span>重复：</span>
              <span>{reminder.repeatLabel}</span>
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span>来源：</span>
              <span>{getRecordSourceLabel(reminder.source)}</span>
            </span>
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            onSnooze?.(reminder.id)
          }}
          disabled={busy || onSnooze === undefined}
        >
          推迟 10 分钟
        </Button>
        <Button
          variant="danger"
          size="sm"
          icon={<Trash2 className="h-3 w-3" strokeWidth={2} />}
          onClick={() => {
            onDelete?.(reminder.id)
          }}
          disabled={busy || onDelete === undefined}
        >
          删除
        </Button>
      </div>
    </article>
  )
}

export const ReminderCard = memo(ReminderCardComponent)

export default ReminderCard
