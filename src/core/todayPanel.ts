import { roundMoney } from './money'
import {
  normalizeReminderRecords,
  normalizeTaskRecords,
  toReminderCard,
  toTaskCard,
} from './taskCards'
import type { ReminderCardModel, TaskCardModel } from './taskCards'
import type { RecentExpenseRecord } from '../../shared/ipc'

/**
 * 今日面板纯聚合（Batch F）。
 *
 * 只消费现有 DB 只读查询结果：
 * - get_today_expenses：金额与笔数；
 * - get_today_tasks：status='pending' 且未删除，数量 + 首条 pending；
 * - list_reminders：未删除、未通知且 dueAt >= now，dueAt 最早的一条。
 *
 * 不写库、不调用 AI、不发起网络请求。
 */

export interface TodayTaskSummary {
  id: number
  title: string
  startTime: string
}

export interface TodayReminderSummary {
  id: string
  title: string
  dueAt: number
}

export interface TodayPanelData {
  status: 'ready' | 'degraded'
  generatedAt: number
  expenseTotal: number
  expenseCount: number
  pendingTaskCount: number
  /** 按 DB 返回的 startTime 升序结果，首条 pending；不额外按当前时间过滤。 */
  nextTask: TodayTaskSummary | null
  nextReminder: TodayReminderSummary | null
  /** 今日最近一笔完整记账；没有完整记录时为 null */
  latestExpense: RecentExpenseRecord | null
  /** 待办卡：只含 type='todo' 的 pending，最多 3 条 */
  taskCards: TaskCardModel[]
  /** 提醒卡：未删除、未通知、dueAt >= now，最多 2 条 */
  reminderCards: ReminderCardModel[]
}

export interface TodayPanelAggregateInput {
  now: number
  dbOk: boolean
  expenses: unknown
  tasks: unknown
  reminders: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nullableTimestamp(value: unknown): number | null | undefined {
  if (value === null || value === undefined) {
    return null
  }
  const number = finiteNumber(value)
  return number === null ? undefined : number
}

function emptyData(now: number, status: TodayPanelData['status']): TodayPanelData {
  return {
    status,
    generatedAt: now,
    expenseTotal: 0,
    expenseCount: 0,
    pendingTaskCount: 0,
    nextTask: null,
    nextReminder: null,
    latestExpense: null,
    taskCards: [],
    reminderCards: [],
  }
}

function summarizeLatestExpense(raw: unknown): RecentExpenseRecord | null {
  if (!Array.isArray(raw)) {
    return null
  }
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const id = finiteNumber(item['id'])
    const amount = finiteNumber(item['amount'])
    const category = item['category']
    const desc = item['desc']
    const date = item['date']
    const createdAt = finiteNumber(item['createdAt'])
    if (
      id === null ||
      amount === null ||
      typeof category !== 'string' ||
      typeof desc !== 'string' ||
      typeof date !== 'string' ||
      createdAt === null
    ) {
      continue
    }
    return { id, amount, category, desc, date, createdAt }
  }
  return null
}

function summarizeTaskCards(raw: unknown): TaskCardModel[] {
  return normalizeTaskRecords(raw)
    .filter(
      (task) =>
        task.deletedAt === null &&
        task.status === 'pending' &&
        task.type === 'todo',
    )
    .slice(0, 3)
    .map(toTaskCard)
}

function summarizeReminderCards(
  raw: unknown,
  now: number,
): ReminderCardModel[] {
  return normalizeReminderRecords(raw)
    .filter(
      (reminder) =>
        reminder.deletedAt === null &&
        reminder.notifiedAt === null &&
        reminder.dueAt >= now,
    )
    .sort((left, right) => left.dueAt - right.dueAt || left.id.localeCompare(right.id))
    .slice(0, 2)
    .map((reminder) => toReminderCard(reminder, now))
}

function summarizeExpenses(raw: unknown): { total: number; count: number } {
  if (!Array.isArray(raw)) {
    return { total: 0, count: 0 }
  }
  let total = 0
  let count = 0
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const amount = finiteNumber(item['amount'])
    if (amount === null) {
      continue
    }
    total += amount
    count += 1
  }
  return { total: roundMoney(total), count }
}

function summarizeTasks(raw: unknown): {
  pendingCount: number
  nextTask: TodayTaskSummary | null
} {
  if (!Array.isArray(raw)) {
    return { pendingCount: 0, nextTask: null }
  }
  let pendingCount = 0
  let nextTask: TodayTaskSummary | null = null
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    if (item['status'] !== 'pending') {
      continue
    }
    const deletedAt = nullableTimestamp(item['deletedAt'])
    if (deletedAt === undefined || deletedAt !== null) {
      continue
    }
    const id = finiteNumber(item['id'])
    const title = item['title']
    const startTime = item['startTime']
    if (id === null || typeof title !== 'string' || typeof startTime !== 'string') {
      continue
    }
    pendingCount += 1
    // get_today_tasks 已按 startTime ASC, id ASC 返回；这里不再重排。
    if (nextTask === null) {
      nextTask = { id, title, startTime }
    }
  }
  return { pendingCount, nextTask }
}

function summarizeNextReminder(raw: unknown, now: number): TodayReminderSummary | null {
  if (!Array.isArray(raw)) {
    return null
  }
  let next: TodayReminderSummary | null = null
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const removedAt = nullableTimestamp(item['deletedAt'])
    const notifiedAt = nullableTimestamp(item['notifiedAt'])
    const dueAt = finiteNumber(item['dueAt'])
    const id = item['id']
    const title = item['title']
    if (
      removedAt === undefined ||
      removedAt !== null ||
      notifiedAt === undefined ||
      notifiedAt !== null ||
      dueAt === null ||
      dueAt < now ||
      typeof id !== 'string' ||
      typeof title !== 'string'
    ) {
      continue
    }
    if (next === null || dueAt < next.dueAt) {
      next = { id, title, dueAt }
    }
  }
  return next
}

export function aggregateTodayPanel(input: TodayPanelAggregateInput): TodayPanelData {
  if (!input.dbOk) {
    return emptyData(input.now, 'degraded')
  }
  const expenses = summarizeExpenses(input.expenses)
  const tasks = summarizeTasks(input.tasks)
  return {
    status: 'ready',
    generatedAt: input.now,
    expenseTotal: expenses.total,
    expenseCount: expenses.count,
    pendingTaskCount: tasks.pendingCount,
    nextTask: tasks.nextTask,
    nextReminder: summarizeNextReminder(input.reminders, input.now),
    latestExpense: summarizeLatestExpense(input.expenses),
    taskCards: summarizeTaskCards(input.tasks),
    reminderCards: summarizeReminderCards(input.reminders, input.now),
  }
}
