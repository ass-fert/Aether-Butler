import { describe, expect, it } from 'vitest'
import {
  aggregateTodayPanel,
  type TodayPanelAggregateInput,
} from '@/core/todayPanel'

const NOW = new Date(2026, 0, 1, 12, 0).getTime()

function input(overrides: Partial<TodayPanelAggregateInput> = {}): TodayPanelAggregateInput {
  return {
    now: NOW,
    dbOk: true,
    expenses: [],
    tasks: [],
    reminders: [],
    ...overrides,
  }
}

describe('今日面板纯聚合', () => {
  it('今日支出金额按分汇总并统计笔数', () => {
    const data = aggregateTodayPanel(
      input({
        expenses: [
          { amount: 0.1, desc: 'A' },
          { amount: 0.2, desc: 'B' },
          { amount: 'bad', desc: 'C' },
          { amount: 35, desc: '午饭' },
        ],
      }),
    )
    expect(data.status).toBe('ready')
    expect(data.expenseTotal).toBe(35.3)
    expect(data.expenseCount).toBe(3)
  })

  it('只统计今日 pending 且未删除的待办，取返回顺序首条', () => {
    const data = aggregateTodayPanel(
      input({
        tasks: [
          { id: 1, title: '已完成', startTime: '08:00', status: 'completed', deletedAt: null },
          { id: 2, title: '已删除', startTime: '09:00', status: 'pending', deletedAt: 123 },
          { id: 3, title: '交报表', startTime: '09:30', status: 'pending', deletedAt: null },
          { id: 4, title: '喝水', startTime: '10:00', status: 'pending', deletedAt: null },
        ],
      }),
    )
    expect(data.pendingTaskCount).toBe(2)
    expect(data.nextTask).toEqual({ id: 3, title: '交报表', startTime: '09:30' })
  })

  it('下一个提醒只取未删除、未通知且 dueAt 不早于 now 的最早一条', () => {
    const data = aggregateTodayPanel(
      input({
        reminders: [
          { id: 'deleted', title: '已删除', dueAt: NOW + 1000, notifiedAt: null, deletedAt: 1 },
          { id: 'notified', title: '已通知', dueAt: NOW + 2000, notifiedAt: 1, deletedAt: null },
          { id: 'past', title: '已过期', dueAt: NOW - 1000, notifiedAt: null, deletedAt: null },
          { id: 'late', title: '喝水', dueAt: NOW + 5000, notifiedAt: null, deletedAt: null },
          { id: 'next', title: '开会', dueAt: NOW + 3000, notifiedAt: null, deletedAt: null },
        ],
      }),
    )
    expect(data.nextReminder).toEqual({ id: 'next', title: '开会', dueAt: NOW + 3000 })
  })

  it('没有待办/提醒时返回空摘要', () => {
    const data = aggregateTodayPanel(
      input({
        reminders: [
          { id: 'past', title: '过去', dueAt: NOW - 1, notifiedAt: null, deletedAt: null },
        ],
      }),
    )
    expect(data.pendingTaskCount).toBe(0)
    expect(data.nextTask).toBeNull()
    expect(data.nextReminder).toBeNull()
  })

  it('DB 降级时返回 degraded，不读取任何数据', () => {
    const data = aggregateTodayPanel(
      input({
        dbOk: false,
        expenses: [{ amount: 100 }],
        tasks: [{ id: 1, title: 'X', startTime: '09:00', status: 'pending', deletedAt: null }],
        reminders: [{ id: 'r', title: 'Y', dueAt: NOW + 1, notifiedAt: null, deletedAt: null }],
      }),
    )
    expect(data.status).toBe('degraded')
    expect(data.expenseTotal).toBe(0)
    expect(data.pendingTaskCount).toBe(0)
    expect(data.nextReminder).toBeNull()
  })

  it('新增最近一笔完整记账、待办卡最多 3 条且只含 todo', () => {
    const data = aggregateTodayPanel(
      input({
        expenses: [
          {
            id: 9,
            amount: 28.5,
            category: '餐饮',
            desc: '午饭',
            date: '2026-01-01',
            createdAt: NOW + 1000,
          },
          { id: 8, amount: 10, category: '交通', desc: '地铁', date: '2026-01-01', createdAt: NOW },
        ],
        tasks: [
          { id: 1, title: 'todo 1', startTime: '09:00', status: 'pending' },
          { id: 2, title: 'todo 2', startTime: '09:10', status: 'pending', type: 'todo' },
          { id: 3, title: 'todo 3', startTime: '09:20', status: 'pending', type: 'todo' },
          { id: 4, title: 'todo 4', startTime: '09:30', status: 'pending', type: 'todo' },
          { id: 5, title: 'event', startTime: '10:00', status: 'pending', type: 'event' },
          { id: 6, title: 'done', startTime: '10:10', status: 'completed', type: 'todo' },
          { id: 7, title: 'deleted', startTime: '10:20', status: 'pending', type: 'todo', deletedAt: 1 },
        ],
      }),
    )
    expect(data.latestExpense).toMatchObject({ id: 9, desc: '午饭', amount: 28.5 })
    expect(data.taskCards.map((task) => task.id)).toEqual([1, 2, 3])
    expect(data.pendingTaskCount).toBe(5)
    expect(data.nextTask).toEqual({ id: 1, title: 'todo 1', startTime: '09:00' })
  })

  it('提醒卡最多 2 条，保持未通知且未过期的排序和既有状态文案', () => {
    const data = aggregateTodayPanel(
      input({
        reminders: [
          { id: 'late', title: '晚一点', dueAt: NOW + 5000, notifiedAt: null, deletedAt: null },
          { id: 'past', title: '已过期', dueAt: NOW - 1, notifiedAt: null, deletedAt: null },
          { id: 'next', title: '马上', dueAt: NOW + 1000, notifiedAt: null, deletedAt: null },
          { id: 'third', title: '第三条', dueAt: NOW + 9000, notifiedAt: null, deletedAt: null },
          { id: 'notified', title: '已通知', dueAt: NOW + 2000, notifiedAt: 1, deletedAt: null },
        ],
      }),
    )
    expect(data.reminderCards.map((item) => item.id)).toEqual(['next', 'late'])
    expect(data.reminderCards[0]?.statusLabel).toBe('待提醒')
    expect(data.reminderCards[0]?.repeatLabel).toBe('一次')
    expect(data.nextReminder).toEqual({ id: 'next', title: '马上', dueAt: NOW + 1000 })
  })
})
