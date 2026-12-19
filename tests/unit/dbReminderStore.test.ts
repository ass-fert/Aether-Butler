import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (): string => testState.userDataDir,
  },
}))

import {
  closeDatabase,
  getDatabaseStatus,
  initDatabase,
  runDbOperation,
} from '../../electron/db'

const tempDirs: string[] = []

async function makeUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-c-db-actions-'))
  tempDirs.push(dir)
  return dir
}

async function addDbReminder(overrides: Record<string, unknown> = {}): Promise<void> {
  const result = runDbOperation('add_reminder', {
    id: 'db-rem-1',
    title: '喝水',
    dueAt: Date.now() + 60_000,
    source: 'voice',
    ...overrides,
  })
  expect(result.ok).toBe(true)
}

afterEach(async () => {
  closeDatabase()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('DB 提醒动作', () => {
  beforeEach(async () => {
    testState.userDataDir = await makeUserDataDir()
    await initDatabase()
  })

  it('add_reminder 按 id 幂等，保留 createdAt/source，非法 payload 返回失败', async () => {
    const createdAt = 1_700_000_000_000
    const dueAt = Date.now() + 10 * 60_000
    const first = runDbOperation('add_reminder', {
      id: 'rem-1',
      title: '  喝水  ',
      dueAt,
      source: 'voice',
      createdAt,
    })
    expect(first.ok).toBe(true)
    expect(first.data).toMatchObject({
      id: 'rem-1',
      title: '喝水',
      dueAt,
      source: 'voice',
      createdAt,
      notifiedAt: null,
      snoozedUntil: null,
      repeatRule: null,
      deletedAt: null,
    })

    // 同 id 重试不覆盖、不重复
    const retry = runDbOperation('add_reminder', {
      id: 'rem-1',
      title: '新标题',
      dueAt: dueAt + 1,
      source: 'ai',
      createdAt: createdAt + 1,
    })
    expect(retry.ok).toBe(true)
    expect(retry.data).toMatchObject({ title: '喝水', dueAt, source: 'voice', createdAt })

    expect(
      runDbOperation('add_reminder', { id: 'bad-1', title: '   ', dueAt }).ok,
    ).toBe(false)
    expect(
      runDbOperation('add_reminder', { id: 'bad-2', title: '标题', dueAt: 'soon' }).ok,
    ).toBe(false)
    expect(
      runDbOperation('add_reminder', { id: 'bad-3', title: '标题', dueAt, source: 'unknown' }).ok,
    ).toBe(false)
    expect(
      runDbOperation('add_reminder', { id: '', title: '标题', dueAt }).ok,
    ).toBe(false)
  })

  it('软删除后不再列出且同 id 新增不复活（tombstone）', async () => {
    await addDbReminder()

    const deleted = runDbOperation('delete_reminder', { id: 'db-rem-1' })
    expect(deleted).toEqual({ ok: true, data: { changed: true } })
    expect(runDbOperation('delete_reminder', { id: 'db-rem-1' })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(runDbOperation('list_reminders', undefined)).toEqual({ ok: true, data: [] })

    const reviveAttempt = runDbOperation('add_reminder', {
      id: 'db-rem-1',
      title: '喝水',
      dueAt: Date.now() + 60_000,
    })
    expect(reviveAttempt.ok).toBe(true)
    expect(reviveAttempt.data).toMatchObject({ id: 'db-rem-1' })
    expect((reviveAttempt.data as { deletedAt: number | null }).deletedAt).not.toBeNull()
    expect(runDbOperation('list_reminders', undefined)).toEqual({ ok: true, data: [] })

    // deleted 记录不能被标记/推迟
    expect(
      runDbOperation('mark_reminder_notified', { id: 'db-rem-1', notifiedAt: 1 }).data,
    ).toEqual({ changed: false })
    expect(
      runDbOperation('snooze_reminder', { id: 'db-rem-1', snoozedUntil: Date.now() + 60_000 })
        .data,
    ).toEqual({ changed: false })
  })

  it('mark_reminder_notified 条件更新；snooze 清空 notified_at 且同 payload 幂等', async () => {
    await addDbReminder()
    const notifiedAt = Date.now()
    expect(
      runDbOperation('mark_reminder_notified', { id: 'db-rem-1', notifiedAt }).data,
    ).toEqual({ changed: true })
    expect(
      runDbOperation('mark_reminder_notified', { id: 'db-rem-1', notifiedAt: notifiedAt + 1 })
        .data,
    ).toEqual({ changed: false })

    const listed = runDbOperation('list_reminders', undefined)
    expect(listed.ok).toBe(true)
    expect(listed.data).toMatchObject([{ id: 'db-rem-1', notifiedAt }])

    const snoozedUntil = Date.now() + 10 * 60_000
    expect(
      runDbOperation('snooze_reminder', { id: 'db-rem-1', snoozedUntil }).data,
    ).toEqual({ changed: true })
    const afterSnooze = runDbOperation('list_reminders', undefined)
    expect(afterSnooze.data).toMatchObject([
      { id: 'db-rem-1', notifiedAt: null, snoozedUntil },
    ])
    expect(
      runDbOperation('snooze_reminder', { id: 'db-rem-1', snoozedUntil }).data,
    ).toEqual({ changed: false })
    expect(
      runDbOperation('snooze_reminder', { id: 'db-rem-1', snoozedUntil: 'later' }).ok,
    ).toBe(false)
  })
})

describe('DB 待办扩列与软删除', () => {
  beforeEach(async () => {
    testState.userDataDir = await makeUserDataDir()
    await initDatabase()
  })

  it('add_task 支持 type/dueAt/priority/source；get_today_tasks 返回新字段', async () => {
    const dueAt = Date.now() + 60_000
    const added = runDbOperation('add_task', {
      title: '交报表',
      type: 'event',
      dueAt,
      priority: 'high',
      source: 'ai',
    })
    expect(added.ok).toBe(true)
    const record = added.data as { id: number }
    expect(added.data).toMatchObject({
      title: '交报表',
      type: 'event',
      dueAt,
      remindAt: null,
      priority: 'high',
      source: 'ai',
      deletedAt: null,
    })

    const today = runDbOperation('get_today_tasks', undefined)
    expect(today.ok).toBe(true)
    expect(today.data).toMatchObject([
      {
        id: record.id,
        title: '交报表',
        type: 'event',
        dueAt,
        priority: 'high',
        source: 'ai',
      },
    ])

    expect(runDbOperation('add_task', { title: 'x', type: 'bad' }).ok).toBe(false)
    expect(runDbOperation('add_task', { title: 'x', priority: 'urgent' }).ok).toBe(false)
    expect(runDbOperation('add_task', { title: 'x', dueAt: -1 }).ok).toBe(false)
  })

  it('delete_task 软删除；完成/恢复跳过 deleted；已完成任务仍可被查询', async () => {
    const added = runDbOperation('add_task', { title: '买牛奶' })
    expect(added.ok).toBe(true)
    const id = (added.data as { id: number }).id

    expect(runDbOperation('complete_task', { id })).toEqual({
      ok: true,
      data: { changed: true },
    })
    expect(runDbOperation('complete_task', { id })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(runDbOperation('get_today_tasks', undefined).data).toMatchObject([
      { id, status: 'completed' },
    ])

    expect(runDbOperation('delete_task', { id })).toEqual({
      ok: true,
      data: { changed: true },
    })
    expect(runDbOperation('delete_task', { id })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(runDbOperation('get_today_tasks', undefined)).toEqual({ ok: true, data: [] })
    expect(runDbOperation('complete_task', { id }).data).toEqual({ changed: false })
    expect(runDbOperation('reopen_task', { id }).data).toEqual({ changed: false })
  })

  it('未完成/已完成的 reopen 幂等', async () => {
    const added = runDbOperation('add_task', { title: '整理桌面' })
    const id = (added.data as { id: number }).id
    expect(runDbOperation('reopen_task', { id }).data).toEqual({ changed: false })
    runDbOperation('complete_task', { id })
    expect(runDbOperation('reopen_task', { id }).data).toEqual({ changed: true })
    expect(runDbOperation('reopen_task', { id }).data).toEqual({ changed: false })
  })
})

describe('DB 不可用降级', () => {
  it('初始化失败时状态可读、带重启重试说明，DB 动作返回可读错误', async () => {
    testState.userDataDir = await makeUserDataDir()
    // 让 butler.db 路径本身是一个目录，模拟无法打开的数据库
    await mkdir(path.join(testState.userDataDir, 'butler.db'))

    await expect(initDatabase()).rejects.toThrow(/数据库初始化失败/)
    const status = getDatabaseStatus()
    expect(status.ok).toBe(false)
    expect(status.message).toContain('重启应用可重试迁移')

    const result = runDbOperation('list_reminders', undefined)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('重启应用可重试迁移')
  })
})
