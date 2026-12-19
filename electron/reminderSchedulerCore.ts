/**
 * 提醒调度选择逻辑（纯函数，Batch C）。
 *
 * 与 Electron / 数据库解耦，测试用固定 now 直接验证边界。
 * 调度器与集合均使用 epoch 毫秒。
 */

export const REMINDER_MISSED_THRESHOLD_MS = 5 * 60_000
export const REMINDER_PRECISE_WINDOW_MS = 24 * 60 * 60_000

export interface ReminderScheduleItem {
  id: string
  title: string
  dueAt: number
  notifiedAt: number | null
  snoozedUntil: number | null
  deletedAt: number | null
}

/** 到点：未删除、未通知、已到 due_at，且 snooze 已到期 */
export function selectDueReminders(
  now: number,
  reminders: readonly ReminderScheduleItem[],
): ReminderScheduleItem[] {
  return reminders.filter(
    (reminder) =>
      reminder.deletedAt === null &&
      reminder.notifiedAt === null &&
      reminder.dueAt <= now &&
      (reminder.snoozedUntil === null || reminder.snoozedUntil <= now),
  )
}

/**
 * 启动时错过：超过 5 分钟仍未通知。
 * 仍被 snooze 到未来的提醒不算错过；已删除/已通知不算。
 */
export function selectMissedReminders(
  now: number,
  reminders: readonly ReminderScheduleItem[],
): ReminderScheduleItem[] {
  const cutoff = now - REMINDER_MISSED_THRESHOLD_MS
  return reminders.filter(
    (reminder) =>
      reminder.deletedAt === null &&
      reminder.notifiedAt === null &&
      reminder.dueAt < cutoff &&
      (reminder.snoozedUntil === null || reminder.snoozedUntil <= now),
  )
}

/** 实际可触发的时刻：snooze 与 due_at 之后较晚的那个 */
export function getReminderEffectiveAt(reminder: ReminderScheduleItem): number {
  return Math.max(reminder.dueAt, reminder.snoozedUntil ?? reminder.dueAt)
}

/**
 * 24 小时内最近一条未通知提醒（精确 timeout 用）。
 * 超过 24h 的交给分钟级轮询，避免 setTimeout 2^31-1 上限。
 */
export function selectNextReminder(
  now: number,
  reminders: readonly ReminderScheduleItem[],
): ReminderScheduleItem | null {
  const windowEnd = now + REMINDER_PRECISE_WINDOW_MS
  let next: ReminderScheduleItem | null = null
  let nextAt = Number.POSITIVE_INFINITY

  for (const reminder of reminders) {
    if (reminder.deletedAt !== null || reminder.notifiedAt !== null) {
      continue
    }
    const effectiveAt = getReminderEffectiveAt(reminder)
    if (effectiveAt <= now || effectiveAt > windowEnd) {
      continue
    }
    if (
      effectiveAt < nextAt ||
      (effectiveAt === nextAt && (next === null || reminder.id < next.id))
    ) {
      next = reminder
      nextAt = effectiveAt
    }
  }

  return next
}
