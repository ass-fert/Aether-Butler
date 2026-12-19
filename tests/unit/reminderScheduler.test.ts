import { describe, expect, it } from 'vitest'
import {
  REMINDER_MISSED_THRESHOLD_MS,
  REMINDER_PRECISE_WINDOW_MS,
  getReminderEffectiveAt,
  selectDueReminders,
  selectMissedReminders,
  selectNextReminder,
  type ReminderScheduleItem,
} from '../../electron/reminderSchedulerCore'

const NOW = 1_800_000_000_000

function reminder(
  id: string,
  overrides: Partial<Omit<ReminderScheduleItem, 'id'>> = {},
): ReminderScheduleItem {
  return {
    id,
    title: `提醒 ${id}`,
    dueAt: NOW,
    notifiedAt: null,
    snoozedUntil: null,
    deletedAt: null,
    ...overrides,
  }
}

function ids(items: readonly ReminderScheduleItem[]): string[] {
  return items.map((item) => item.id)
}

describe('selectDueReminders', () => {
  it('只选未删除、未通知、已到点且 snooze 已到期的提醒', () => {
    const items = [
      reminder('due-now', { dueAt: NOW }),
      reminder('due-earlier', { dueAt: NOW - 1_000 }),
      reminder('future', { dueAt: NOW + 1_000 }),
      reminder('notified', { dueAt: NOW - 1_000, notifiedAt: NOW - 500 }),
      reminder('deleted', { dueAt: NOW - 1_000, deletedAt: NOW - 500 }),
      reminder('snoozed-future', { dueAt: NOW - 1_000, snoozedUntil: NOW + 60_000 }),
      reminder('snoozed-past', { dueAt: NOW - 1_000, snoozedUntil: NOW - 1 }),
    ]

    expect(ids(selectDueReminders(NOW, items))).toEqual([
      'due-now',
      'due-earlier',
      'snoozed-past',
    ])
  })
})

describe('selectMissedReminders', () => {
  it('只选超过 5 分钟、未通知、未删除且 snooze 已到期的提醒', () => {
    const old = NOW - REMINDER_MISSED_THRESHOLD_MS - 1
    const items = [
      reminder('missed', { dueAt: old }),
      reminder('boundary', { dueAt: NOW - REMINDER_MISSED_THRESHOLD_MS }),
      reminder('recent', { dueAt: NOW - 1_000 }),
      reminder('notified', { dueAt: old, notifiedAt: NOW - 2_000 }),
      reminder('deleted', { dueAt: old, deletedAt: NOW - 2_000 }),
      reminder('snoozed-future', { dueAt: old, snoozedUntil: NOW + 60_000 }),
      reminder('snoozed-past', { dueAt: old, snoozedUntil: NOW - 1 }),
    ]

    expect(ids(selectMissedReminders(NOW, items))).toEqual(['missed', 'snoozed-past'])
  })

  it('正好 5 分钟内不进入错过，未来提醒也不进入', () => {
    const dueInWindow = reminder('recent', {
      dueAt: NOW - REMINDER_MISSED_THRESHOLD_MS + 1_000,
    })
    const future = reminder('future', { dueAt: NOW + 60_000 })
    expect(selectMissedReminders(NOW, [dueInWindow, future])).toEqual([])
  })
})

describe('24h 内最近一条（精确 timeout）', () => {
  it('使用 max(dueAt, snoozedUntil)，跳过已通知/已删除/超过 24h 的条目', () => {
    const items = [
      reminder('near', { dueAt: NOW + 5_000 }),
      reminder('snoozed', { dueAt: NOW + 1_000, snoozedUntil: NOW + 8_000 }),
      reminder('later', { dueAt: NOW + 6_000 }),
      reminder('outside', { dueAt: NOW + REMINDER_PRECISE_WINDOW_MS + 1 }),
      reminder('notified', { dueAt: NOW + 1_000, notifiedAt: 1 }),
      reminder('deleted', { dueAt: NOW + 1_000, deletedAt: 1 }),
      reminder('past', { dueAt: NOW - 1 }),
    ]

    const next = selectNextReminder(NOW, items)
    expect(next?.id).toBe('near')
    expect(next === null ? null : getReminderEffectiveAt(next)).toBe(NOW + 5_000)

    // snooze 把 effectiveAt 推到未来；若它是唯一候选，应被选中
    expect(selectNextReminder(NOW, [items[1] as ReminderScheduleItem])?.id).toBe('snoozed')
    // 超过 24h 或没有未来候选时不设定时器
    expect(selectNextReminder(NOW, [items[3] as ReminderScheduleItem])).toBeNull()
    expect(selectNextReminder(NOW, [])).toBeNull()
  })

  it('恰好 24h 边界仍属于精确窗口', () => {
    const edge = reminder('edge', { dueAt: NOW + REMINDER_PRECISE_WINDOW_MS })
    expect(selectNextReminder(NOW, [edge])?.id).toBe('edge')
  })
})
