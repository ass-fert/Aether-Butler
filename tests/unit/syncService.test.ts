import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReminderRecord, TaskRecord } from '../../shared/ipc'
import { SYNC_IDEMPOTENCY_TTL_MS } from '../../shared/sync'

const testState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (): string => testState.userDataDir,
  },
}))

import { closeDatabase, initDatabase, runDbOperation } from '../../electron/db'
import { SyncService } from '../../electron/syncService'

const tempDirs: string[] = []

async function makeUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-i4-sync-'))
  tempDirs.push(dir)
  return dir
}

function localDate(): string {
  const date = new Date()
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function listTasks(): TaskRecord[] {
  const result = runDbOperation('list_tasks', {})
  expect(result.ok).toBe(true)
  return result.data as TaskRecord[]
}

function listReminders(): ReminderRecord[] {
  const result = runDbOperation('list_reminders', {})
  expect(result.ok).toBe(true)
  return result.data as ReminderRecord[]
}

function addTask(title: string, dueAt: number | null = null): TaskRecord {
  const result = runDbOperation('add_task', { title, dueAt })
  expect(result.ok).toBe(true)
  return result.data as TaskRecord
}

beforeEach(async () => {
  testState.userDataDir = await makeUserDataDir()
  await initDatabase()
})

afterEach(async () => {
  closeDatabase()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('SyncService 幂等写入', () => {
  it('同 eventId 的记账只写一次；重复命中返回 duplicate 且不再广播/回执', () => {
    const service = new SyncService()
    const payload = {
      action: 'finance.add',
      amount: 35,
      category: '餐饮',
      desc: '午饭',
      date: localDate(),
    }
    const first = service.handleWrite('event-expense-1', payload)
    expect(first.receipt).toMatchObject({
      replyTo: 'event-expense-1',
      action: 'finance.add',
      ok: true,
      duplicate: false,
    })
    expect(first.changedDomain).toBe('finance')
    expect(first.pcNotice).not.toBeNull()

    const second = service.handleWrite('event-expense-1', payload)
    expect(second.receipt).toMatchObject({
      replyTo: 'event-expense-1',
      action: 'finance.add',
      ok: true,
      duplicate: true,
    })
    expect(second.changedDomain).toBeNull()
    expect(second.pcNotice).toBeNull()

    const recent = runDbOperation('list_recent_expenses', { limit: 10 })
    expect(recent.ok).toBe(true)
    expect((recent.data as unknown[]).length).toBe(1)
  })

  it('同 eventId 不同命令返回 event_id_conflict 且不写库', () => {
    const service = new SyncService()
    const first = service.handleWrite('event-conflict', {
      action: 'task.add',
      title: '待办 A',
      dueAt: null,
    })
    expect(first.receipt.ok).toBe(true)
    const conflict = service.handleWrite('event-conflict', {
      action: 'finance.add',
      amount: 1,
    })
    expect(conflict.receipt).toMatchObject({
      ok: false,
      action: 'finance.add',
      code: 'event_id_conflict',
    })
    expect(conflict.changedDomain).toBeNull()
    expect(conflict.pcNotice).toBeNull()
    expect(listTasks()).toHaveLength(1)
    const expenses = runDbOperation('list_recent_expenses', { limit: 10 })
    expect(expenses.ok).toBe(true)
    expect((expenses.data as unknown[]).length).toBe(0)
  })

  it('eventId 60 字符可用，61 字符返回 invalid_input 且不写库', () => {
    const service = new SyncService()
    const accepted = service.handleWrite('a'.repeat(60), {
      action: 'task.add',
      title: '长度 60',
      dueAt: null,
    })
    expect(accepted.receipt.ok).toBe(true)

    const before = listTasks().length
    const rejected = service.handleWrite('a'.repeat(61), {
      action: 'task.add',
      title: '长度 61',
      dueAt: null,
    })
    expect(rejected.receipt).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
    expect(listTasks()).toHaveLength(before)
  })

  it('UUID 写提醒落库为 rem-${UUID}，且不复活已删除提醒', () => {
    const service = new SyncService()
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    const created = service.handleWrite(uuid, {
      action: 'reminder.add',
      title: '吃药',
      dueAt: 1_800_000_000_000,
    })
    expect(created.receipt).toMatchObject({ ok: true, entityId: `rem-${uuid}` })
    const reminder = listReminders().find((item) => item.id === `rem-${uuid}`)
    expect(reminder?.title).toBe('吃药')

    const deleted = runDbOperation('delete_reminder', { id: `rem-${uuid}` })
    expect(deleted.ok).toBe(true)
    service.reset()
    const afterRestart = service.handleWrite(uuid, {
      action: 'reminder.add',
      title: '吃药',
      dueAt: 1_800_000_000_000,
    })
    expect(afterRestart.receipt.ok).toBe(true)
    expect(listReminders().find((item) => item.id === `rem-${uuid}`)).toBeUndefined()
  })

  it('非法金额/日期/标题返回 invalid_input，失败结果不缓存', () => {
    const service = new SyncService()
    const invalidAmount = service.handleWrite('event-invalid-amount', {
      action: 'finance.add',
      amount: 1.234,
      date: localDate(),
    })
    expect(invalidAmount.receipt).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
    const invalidDate = service.handleWrite('event-invalid-date', {
      action: 'finance.add',
      amount: 1,
      date: '2026-02-30',
    })
    expect(invalidDate.receipt).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
    const invalidTitle = service.handleWrite('event-invalid-title', {
      action: 'reminder.add',
      title: 'a'.repeat(121),
      dueAt: 1,
    })
    expect(invalidTitle.receipt).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
    const retry = service.handleWrite('event-invalid-amount', {
      action: 'finance.add',
      amount: 2,
      date: localDate(),
    })
    expect(retry.receipt).toMatchObject({ ok: true, duplicate: false })
  })

  it('幂等缓存 24 小时后过期，过期后同 eventId 会重新写入', () => {
    let now = 1_800_000_000_000
    const service = new SyncService({ now: () => now })
    const payload = {
      action: 'finance.add',
      amount: 3,
      date: localDate(),
    }
    expect(service.handleWrite('event-ttl', payload).receipt).toMatchObject({
      ok: true,
      duplicate: false,
    })
    now += SYNC_IDEMPOTENCY_TTL_MS - 1
    expect(service.handleWrite('event-ttl', payload).receipt).toMatchObject({
      ok: true,
      duplicate: true,
    })
    now += 1
    expect(service.handleWrite('event-ttl', payload).receipt).toMatchObject({
      ok: true,
      duplicate: false,
    })
    const recent = runDbOperation('list_recent_expenses', { limit: 10 })
    expect(recent.ok).toBe(true)
    expect((recent.data as unknown[]).length).toBe(2)
  })

  it('幂等缓存最多保留 500 条，超限后最旧 eventId 不再命中', () => {
    const service = new SyncService()
    for (let index = 0; index < 500; index += 1) {
      const result = service.handleWrite(`event-cap-${String(index)}`, {
        action: 'task.add',
        title: `容量 ${String(index)}`,
        dueAt: null,
      })
      expect(result.receipt.ok).toBe(true)
    }
    const cached = service.handleWrite('event-cap-0', {
      action: 'task.add',
      title: '容量 0',
      dueAt: null,
    })
    expect(cached.receipt).toMatchObject({ ok: true, duplicate: true })
    expect(
      service.handleWrite('event-cap-500', {
        action: 'task.add',
        title: '容量 500',
        dueAt: null,
      }).receipt.ok,
    ).toBe(true)
    const evicted = service.handleWrite('event-cap-0', {
      action: 'task.add',
      title: '容量 0',
      dueAt: null,
    })
    expect(evicted.receipt).toMatchObject({
      ok: true,
      duplicate: false,
    })
  })
})

describe('SyncService 快照', () => {
  it('任务与提醒快照排除软删除；完成任务仍保留 completed 状态', () => {
    const service = new SyncService()
    const task = addTask('会消失的任务')
    const kept = addTask('保留的任务')
    runDbOperation('complete_task', { id: kept.id })
    runDbOperation('delete_task', { id: task.id })
    const reminder = service.handleWrite('event-reminder-delete', {
      action: 'reminder.add',
      title: '会删除的提醒',
      dueAt: 1_800_000_000_000,
    })
    expect(reminder.receipt.ok).toBe(true)
    const reminderId = reminder.receipt.ok ? reminder.receipt.entityId : ''
    runDbOperation('delete_reminder', { id: reminderId })

    const taskSnapshot = service.handlePull('pull-tasks', { domain: 'task' })
    expect(taskSnapshot.ok).toBe(true)
    if (taskSnapshot.ok && taskSnapshot.domain === 'task') {
      expect(taskSnapshot.items.map((item) => item.id)).toEqual([kept.id])
      expect(taskSnapshot.items[0]?.status).toBe('completed')
    }
    const reminderSnapshot = service.handlePull('pull-reminders', {
      domain: 'reminder',
    })
    expect(reminderSnapshot.ok).toBe(true)
    if (reminderSnapshot.ok && reminderSnapshot.domain === 'reminder') {
      expect(reminderSnapshot.items.some((item) => item.id === reminderId)).toBe(false)
    }
  })

  it('任务/提醒按 limit 截断，记账返回 PC 本地月汇总与最近记录', () => {
    const service = new SyncService()
    addTask('任务 1', 1_800_000_000_001)
    addTask('任务 2', 1_800_000_000_002)
    addTask('任务 3', 1_800_000_000_003)
    const taskSnapshot = service.handlePull('pull-task-limit', {
      domain: 'task',
      limit: 2,
    })
    expect(taskSnapshot.ok).toBe(true)
    if (taskSnapshot.ok && taskSnapshot.domain === 'task') {
      expect(taskSnapshot.items).toHaveLength(2)
    }

    service.handleWrite('event-task-limit', { action: 'task.add', title: '额外任务' })
    service.handleWrite('event-reminder-limit', {
      action: 'reminder.add',
      title: '提醒',
      dueAt: 1_800_000_000_000,
    })
    const reminderSnapshot = service.handlePull('pull-reminder-limit', {
      domain: 'reminder',
      limit: 1,
    })
    expect(reminderSnapshot.ok).toBe(true)
    if (reminderSnapshot.ok && reminderSnapshot.domain === 'reminder') {
      expect(reminderSnapshot.items).toHaveLength(1)
    }

    const date = localDate()
    const expense = runDbOperation('add_expense', {
      amount: 35,
      category: '餐饮',
      desc: '午饭',
      date,
    })
    expect(expense.ok).toBe(true)
    const financeSnapshot = service.handlePull('pull-finance', {
      domain: 'finance',
      limit: 20,
    })
    expect(financeSnapshot.ok).toBe(true)
    if (financeSnapshot.ok && financeSnapshot.domain === 'finance') {
      expect(financeSnapshot.finance.month).toBe(date.slice(0, 7))
      expect(financeSnapshot.finance.total).toBe(35)
      expect(financeSnapshot.finance.recent[0]?.desc).toBe('午饭')
    }
  })

  it('非法拉取返回 invalid_input；超过 64 KiB 返回 too_large', () => {
    const service = new SyncService()
    const invalid = service.handlePull('pull-invalid', {
      domain: 'finance',
      month: '2026-12',
    })
    expect(invalid).toMatchObject({
      ok: false,
      domain: 'finance',
      code: 'invalid_input',
    })

    addTask('x'.repeat(70_000))
    const tooLarge = service.handlePull('pull-large', { domain: 'task' })
    expect(tooLarge).toMatchObject({
      ok: false,
      domain: 'task',
      code: 'too_large',
      message: '数据过多，请在 PC 端查看',
    })
  })
})
