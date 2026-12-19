import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TaskRecord } from '../../shared/ipc'

const testState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (): string => testState.userDataDir,
  },
}))

import { closeDatabase, initDatabase, runDbOperation } from '../../electron/db'

const tempDirs: string[] = []

async function makeUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-h-db-read-'))
  tempDirs.push(dir)
  return dir
}

function addExpense(amount: number, date: string, desc: string): void {
  const result = runDbOperation('add_expense', {
    amount,
    category: '餐饮',
    desc,
    date,
  })
  expect(result.ok).toBe(true)
}

function addTask(input: Record<string, unknown>): number {
  const result = runDbOperation('add_task', input)
  expect(result.ok).toBe(true)
  return (result.data as { id: number }).id
}

function listTasks(payload: unknown): TaskRecord[] {
  const result = runDbOperation('list_tasks', payload)
  expect(result.ok).toBe(true)
  return result.data as TaskRecord[]
}

function localDateString(date: Date): string {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

afterEach(async () => {
  closeDatabase()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('list_recent_expenses', () => {
  beforeEach(async () => {
    testState.userDataDir = await makeUserDataDir()
    await initDatabase()
  })

  it('validates limit and rejects unknown fields', () => {
    expect(runDbOperation('list_recent_expenses', undefined).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', {}).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: 0 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: -1 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: 1.5 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: '5' }).ok).toBe(false)
    expect(
      runDbOperation('list_recent_expenses', { limit: 5, extra: true }).ok,
    ).toBe(false)
  })

  it('returns records sorted by date DESC then id DESC', () => {
    addExpense(12, '2026-12-18', '前一天的早餐')
    addExpense(30, '2026-12-19', '午餐')
    addExpense(8, '2026-12-19', '咖啡')
    addExpense(5, '2026-12-17', '更早的零食')

    const result = runDbOperation('list_recent_expenses', { limit: 10 })
    expect(result.ok).toBe(true)
    const data = result.data as Array<{
      amount: number
      desc: string
      date: string
      category: string
      createdAt: number
    }>
    expect(data.map((item) => item.desc)).toEqual([
      '咖啡',
      '午餐',
      '前一天的早餐',
      '更早的零食',
    ])
    expect(data[0]).toMatchObject({
      amount: 8,
      category: '餐饮',
      date: '2026-12-19',
    })
    expect(typeof data[0]?.createdAt).toBe('number')
  })

  it('honors the requested limit and clamps values above 50', () => {
    for (let index = 0; index < 55; index += 1) {
      addExpense(index + 1, '2026-12-19', `第 ${String(index + 1)} 笔`)
    }

    const two = runDbOperation('list_recent_expenses', { limit: 2 })
    expect(two.ok).toBe(true)
    expect((two.data as unknown[]).length).toBe(2)

    const clamped = runDbOperation('list_recent_expenses', { limit: 100 })
    expect(clamped.ok).toBe(true)
    expect((clamped.data as unknown[]).length).toBe(50)
  })
})

describe('list_tasks', () => {
  beforeEach(async () => {
    testState.userDataDir = await makeUserDataDir()
    await initDatabase()
  })

  it('returns full TaskRecord fields, excludes soft-deleted rows and filters by status/type', () => {
    const pendingTodoId = addTask({ title: '待办一', startTime: '2026-12-19T09:00' })
    const eventId = addTask({
      title: '会议',
      startTime: '2026-12-19T10:00',
      type: 'event',
      dueAt: 1_800_000_000_000,
      priority: 'high',
      source: 'ai',
    })
    const completedId = addTask({ title: '已完成', startTime: '2026-12-19T11:00' })
    const deletedId = addTask({
      title: '已删除',
      startTime: '2026-12-19T12:00',
      type: 'event',
    })
    expect(runDbOperation('complete_task', { id: completedId }).ok).toBe(true)
    expect(runDbOperation('delete_task', { id: deletedId }).ok).toBe(true)

    const all = listTasks({})
    expect(all.map((task) => task.id)).toEqual([pendingTodoId, completedId, eventId])
    expect(all.find((task) => task.id === deletedId)).toBeUndefined()
    expect(all[0]).toEqual({
      id: pendingTodoId,
      title: '待办一',
      startTime: '2026-12-19T09:00',
      status: 'pending',
      createdAt: expect.any(Number),
      type: 'todo',
      dueAt: null,
      remindAt: null,
      priority: 'normal',
      source: null,
      updatedAt: expect.any(Number),
      deletedAt: null,
    })
    expect(all.find((task) => task.id === eventId)).toMatchObject({
      id: eventId,
      title: '会议',
      type: 'event',
      dueAt: 1_800_000_000_000,
      priority: 'high',
      source: 'ai',
    })

    expect(listTasks({ status: 'pending' }).map((task) => task.id)).toEqual([
      pendingTodoId,
      eventId,
    ])
    expect(listTasks({ status: 'completed' }).map((task) => task.id)).toEqual([completedId])
    expect(listTasks({ type: 'event' }).map((task) => task.id)).toEqual([eventId])
    expect(listTasks({ type: 'todo' }).map((task) => task.id)).toEqual([
      pendingTodoId,
      completedId,
    ])
    expect(listTasks({ status: 'pending', type: 'todo' }).map((task) => task.id)).toEqual([
      pendingTodoId,
    ])
    expect(listTasks({ status: 'completed', type: 'event' })).toEqual([])
  })

  it('sorts by effective time ascending with id tiebreak and puts tasks without effective time last', () => {
    const now = new Date()
    const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    const yesterday = localDateString(yesterdayDate)
    const todayAt = (hours: number, minutes: number): number =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0).getTime()

    const yesterdayMidnightA = addTask({ title: '昨天零点 A', startTime: yesterday })
    const yesterdayMidnightB = addTask({ title: '昨天零点 B', startTime: yesterday })
    const yesterdayOne = addTask({ title: '昨天一点', startTime: `${yesterday} 01:00` })
    const yesterdayMorning = addTask({ title: '昨天上午', startTime: `${yesterday} 09:00` })
    const yesterdayNight = addTask({ title: '昨天深夜', startTime: `${yesterday}T23:00` })
    const todayEight = addTask({ title: '今天八点', startTime: '08:00' })
    const todayNineThirty = addTask({ title: '今天九点半', startTime: '09:30' })
    // dueAt 优先于 startTime：startTime 是昨天，但应按今天的 dueAt 排序
    const todayTenDue = addTask({
      title: '今天十点到期',
      startTime: yesterday,
      dueAt: todayAt(10, 0),
    })
    const todayEleven = addTask({ title: '今天二十三点', startTime: '23:00' })
    const noEffectiveTime = addTask({ title: '没有有效时间', startTime: '不是时间' })

    expect(listTasks({}).map((task) => task.id)).toEqual([
      yesterdayMidnightA,
      yesterdayMidnightB,
      yesterdayOne,
      yesterdayMorning,
      yesterdayNight,
      todayEight,
      todayNineThirty,
      todayTenDue,
      todayEleven,
      noEffectiveTime,
    ])
  })

  it('filters by inclusive effective-time range, honors HH:mm and dueAt precedence, excludes tasks without effective time', () => {
    const now = new Date()
    const todayAt0930 = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      9,
      30,
      0,
      0,
    ).getTime()
    const dueAtMs = todayAt0930 + 60_000

    const timeOnlyId = addTask({ title: '纯 HH:mm', startTime: '09:30' })
    const dueTaskId = addTask({ title: 'dueAt 优先', startTime: '09:30', dueAt: dueAtMs })
    const noTimeId = addTask({ title: '无效时间', startTime: 'not-a-time' })
    const invalidClockId = addTask({ title: '非法时刻', startTime: '25:99' })

    // 与纯 HH:mm 的有效时间正好相等：闭区间两端都命中
    expect(listTasks({ since: todayAt0930, until: todayAt0930 }).map((task) => task.id)).toEqual([
      timeOnlyId,
    ])
    // dueAt 优先：range 命中 dueAt，而不是 startTime 的 09:30
    expect(listTasks({ since: dueAtMs, until: dueAtMs }).map((task) => task.id)).toEqual([
      dueTaskId,
    ])
    // 只给 since：纯 HH:mm 被排除，dueAt 更晚的任务保留
    expect(listTasks({ since: todayAt0930 + 1 }).map((task) => task.id)).toEqual([dueTaskId])
    // 只给 until：早于 range 的都不命中；无有效时间的任务也被排除
    expect(listTasks({ until: todayAt0930 - 1 })).toEqual([])
    expect(listTasks({ until: todayAt0930 }).map((task) => task.id)).toEqual([timeOnlyId])
    expect(listTasks({ since: todayAt0930, until: dueAtMs }).map((task) => task.id)).toEqual([
      timeOnlyId,
      dueTaskId,
    ])
    expect(listTasks({ since: todayAt0930 + 1, until: dueAtMs }).map((task) => task.id)).toEqual([
      dueTaskId,
    ])

    // 无有效时间的任务在无范围查询里仍会返回，但排最后
    const all = listTasks({})
    expect(all.map((task) => task.id)).toEqual(
      expect.arrayContaining([timeOnlyId, dueTaskId, noTimeId, invalidClockId]),
    )
    expect(all.slice(-2).map((task) => task.id).sort((a, b) => a - b)).toEqual(
      [noTimeId, invalidClockId].sort((a, b) => a - b),
    )
  })

  it('uses limit 200 by default and clamps larger limits to 200', () => {
    for (let index = 1; index <= 205; index += 1) {
      addTask({ title: `任务 ${String(index)}`, startTime: '12:00' })
    }

    expect(listTasks({}).length).toBe(200)
    expect(listTasks({ limit: 200 }).length).toBe(200)
    expect(listTasks({ limit: 201 }).length).toBe(200)
    expect(listTasks({ limit: 1000 }).length).toBe(200)
    expect(listTasks({ limit: 3 }).length).toBe(3)
  })

  it('validates payload shape, enums, timestamps, unknown fields and since > until', () => {
    expect(runDbOperation('list_tasks', undefined).ok).toBe(false)
    expect(runDbOperation('list_tasks', null).ok).toBe(false)
    expect(runDbOperation('list_tasks', 'all').ok).toBe(false)
    expect(runDbOperation('list_tasks', []).ok).toBe(false)
    expect(runDbOperation('list_tasks', { extra: true }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { status: 'pending', extra: 1 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { status: 'done' }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { status: null }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { type: 'meeting' }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { type: null }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: 0 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: -1 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: 1.5 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: '100' }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: null }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { until: 0 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { until: -5 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { until: Number.NaN }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { limit: 0 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { limit: -1 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { limit: 1.5 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { limit: '5' }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { limit: null }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: 200, until: 100 }).ok).toBe(false)
    expect(runDbOperation('list_tasks', { since: 100, until: 100 }).ok).toBe(true)
    expect(runDbOperation('list_tasks', {}).ok).toBe(true)
  })
})
