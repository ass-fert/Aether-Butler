import { describe, expect, it } from 'vitest'
import {
  computeDeferredDueAt,
  describeReminderStatus,
  filterReminders,
  filterTasks,
  formatLocalDateTime,
  getRecordSourceLabel,
  getReminderStatusKind,
  groupScheduleEvents,
  normalizeReminderRecords,
  normalizeTaskRecords,
  paginate,
  parseLocalDateTimeInput,
  parseStartTimeAsLocal,
  toLocalDateTimeInput,
  toReminderCard,
  toTaskCard,
} from '@/core/taskCards'
import type { ReminderRecord, TaskRecord } from '../../shared/ipc'

const NOW = new Date(2026, 0, 5, 12, 0, 0, 0).getTime()

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 1,
    title: '待办',
    startTime: '09:00',
    status: 'pending',
    createdAt: NOW,
    type: 'todo',
    dueAt: null,
    remindAt: null,
    priority: 'normal',
    source: null,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  }
}

function reminder(overrides: Partial<ReminderRecord> = {}): ReminderRecord {
  return {
    id: 'r1',
    title: '喝水',
    dueAt: NOW + 60_000,
    repeatRule: null,
    notifiedAt: null,
    snoozedUntil: null,
    source: 'text',
    createdAt: NOW,
    deletedAt: null,
    updatedAt: NOW,
    ...overrides,
  }
}

describe('taskCards 纯逻辑', () => {
  it('relay 来源标签为「中继」，且任务记录保留 relay 来源', () => {
    expect(getRecordSourceLabel('relay')).toBe('中继')
    expect(normalizeTaskRecords([task({ source: 'relay' })])[0]).toMatchObject({
      source: 'relay',
    })
  })

  it('normalizes tolerant task/reminder payloads and skips invalid records', () => {
    const tasks = normalizeTaskRecords([
      { id: 2, title: '极简任务', startTime: '09:00', status: 'pending' },
      { id: 0, title: '坏 id', startTime: '09:00', status: 'pending' },
      { id: 3, title: '未知状态', startTime: '09:00', status: 'doing' },
      'bad',
    ])
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ id: 2, type: 'todo', priority: 'normal' })

    const reminders = normalizeReminderRecords([
      { id: 'a', title: '提醒', dueAt: NOW },
      { id: '', title: '坏 id', dueAt: NOW },
      { id: 'b', title: '坏时间', dueAt: 'soon' },
    ])
    expect(reminders).toHaveLength(1)
    expect(reminders[0]).toMatchObject({ id: 'a', repeatRule: null, source: null })
  })

  it('filters tasks and reminders with the modal segments', () => {
    const pending = task({ id: 1, status: 'pending' })
    const completed = task({ id: 2, status: 'completed' })
    expect(filterTasks([pending, completed], 'pending')).toEqual([pending])
    expect(filterTasks([pending, completed], 'completed')).toEqual([completed])
    expect(filterTasks([pending, completed], 'all')).toHaveLength(2)

    const active = reminder()
    const due = reminder({ id: 'due', dueAt: NOW })
    const future = reminder({ id: 'future', dueAt: NOW + 10_000 })
    const notified = reminder({ id: 'notified', notifiedAt: NOW - 10 })
    const deleted = reminder({ id: 'deleted', deletedAt: NOW })
    expect(
      filterReminders([active, due, future, notified, deleted], 'pending', NOW).map(
        (item) => item.id,
      ),
    ).toEqual(['r1', 'due', 'future'])
    expect(
      filterReminders([active, due, future, notified, deleted], 'notified', NOW).map(
        (item) => item.id,
      ),
    ).toEqual(['notified'])
    expect(
      filterReminders([active, due, future, notified, deleted], 'all', NOW),
    ).toHaveLength(4)
  })

  it('paginates and clamps the requested page', () => {
    const items = Array.from({ length: 25 }, (_, index) => index)
    const second = paginate(items, 2, 20)
    expect(second.items).toHaveLength(5)
    expect(second).toMatchObject({ page: 2, pageCount: 2, total: 25 })
    expect(paginate(items, 99, 20).page).toBe(2)
    expect(paginate([], 1, 20)).toMatchObject({ page: 1, pageCount: 1, total: 0 })
  })

  it('keeps the existing reminder status derivation and labels', () => {
    const snoozed = reminder({ snoozedUntil: NOW + 60_000 })
    expect(getReminderStatusKind(snoozed, NOW)).toBe('snoozed')
    expect(describeReminderStatus(snoozed, NOW)).toBe(
      `已推迟至 ${formatLocalDateTime(NOW + 60_000)}`,
    )

    expect(getReminderStatusKind(reminder({ notifiedAt: NOW }), NOW)).toBe('notified')
    expect(describeReminderStatus(reminder({ notifiedAt: NOW }), NOW)).toBe('已提醒')
    expect(describeReminderStatus(reminder({ dueAt: NOW - 1 }), NOW)).toBe(
      '已到点，等待通知',
    )
    expect(describeReminderStatus(reminder({ dueAt: NOW + 1 }), NOW)).toBe('待提醒')
    expect(toReminderCard(reminder(), NOW).repeatLabel).toBe('一次')
  })

  it('parses pure time and local date-time startTime', () => {
    expect(parseStartTimeAsLocal('09:30', NOW)).toBe(
      new Date(2026, 0, 5, 9, 30).getTime(),
    )
    expect(parseStartTimeAsLocal('2026-01-06 08:15', NOW)).toBe(
      new Date(2026, 0, 6, 8, 15).getTime(),
    )
    expect(parseStartTimeAsLocal('2026-01-06', NOW)).toBe(
      new Date(2026, 0, 6, 0, 0).getTime(),
    )
    expect(parseStartTimeAsLocal('25:00', NOW)).toBeNull()
    expect(parseStartTimeAsLocal('not-a-date', NOW)).toBeNull()
  })

  it('groups events by local date and can include past events', () => {
    const events = [
      toTaskCard(
        task({
          id: 1,
          type: 'event',
          startTime: '09:00',
          dueAt: new Date(2026, 0, 5, 18, 0).getTime(),
          title: '今天',
        }),
      ),
      toTaskCard(
        task({
          id: 2,
          type: 'event',
          startTime: '09:00',
          title: '纯时间今天',
        }),
      ),
      toTaskCard(
        task({
          id: 3,
          type: 'event',
          startTime: '10:00',
          dueAt: new Date(2026, 0, 6, 10, 0).getTime(),
          title: '明天',
        }),
      ),
      toTaskCard(
        task({
          id: 4,
          type: 'event',
          startTime: '10:00',
          dueAt: new Date(2026, 0, 8, 10, 0).getTime(),
          title: '本周',
        }),
      ),
      toTaskCard(
        task({
          id: 5,
          type: 'event',
          startTime: '10:00',
          dueAt: new Date(2026, 0, 12, 10, 0).getTime(),
          title: '以后',
        }),
      ),
      toTaskCard(
        task({
          id: 6,
          type: 'event',
          startTime: '10:00',
          dueAt: new Date(2026, 0, 4, 10, 0).getTime(),
          title: '过去',
        }),
      ),
    ]

    const groups = groupScheduleEvents(events, NOW)
    expect(groups.map((group) => group.key)).toEqual([
      'today',
      'tomorrow',
      'thisWeek',
      'later',
    ])
    expect(groups[0]?.items.map((item) => item.id)).toEqual([2, 1])
    expect(groups[0]?.label).toBe('今天')
    expect(groups[1]?.label).toBe('明天')
    expect(groups[2]?.label).toBe('本周剩余')
    expect(groups[3]?.label).toBe('以后')

    const withPast = groupScheduleEvents(events, NOW, { includePast: true })
    expect(withPast[0]?.key).toBe('earlier')
    expect(withPast[0]?.items[0]?.id).toBe(6)
  })

  it('computes deferral from the later of dueAt/now, and tomorrow 9:00', () => {
    expect(computeDeferredDueAt(NOW + 60_000, NOW, 'tenMinutes')).toBe(
      NOW + 60_000 + 10 * 60_000,
    )
    expect(computeDeferredDueAt(NOW - 60_000, NOW, 'oneHour')).toBe(
      NOW + 60 * 60_000,
    )
    expect(computeDeferredDueAt(NOW, NOW, 'tomorrowNine')).toBe(
      new Date(2026, 0, 6, 9, 0).getTime(),
    )
  })

  it('round-trips datetime-local input in local time', () => {
    const timestamp = new Date(2026, 0, 6, 9, 30).getTime()
    expect(toLocalDateTimeInput(timestamp)).toBe('2026-01-06T09:30')
    expect(parseLocalDateTimeInput('2026-01-06T09:30')).toBe(timestamp)
    expect(parseLocalDateTimeInput('')).toBeNull()
    expect(parseLocalDateTimeInput('2026-02-30T09:30')).toBeNull()
  })
})
