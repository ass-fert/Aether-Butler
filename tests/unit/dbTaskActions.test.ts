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
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-h-db-tasks-'))
  tempDirs.push(dir)
  return dir
}

function addTask(input: Record<string, unknown>): TaskRecord {
  const result = runDbOperation('add_task', input)
  expect(result.ok).toBe(true)
  return result.data as TaskRecord
}

function listTasks(payload: unknown = {}): TaskRecord[] {
  const result = runDbOperation('list_tasks', payload)
  expect(result.ok).toBe(true)
  return result.data as TaskRecord[]
}

function getTask(id: number): TaskRecord | undefined {
  return listTasks({}).find((task) => task.id === id)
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

describe('update_task', () => {
  it('updates title/priority/dueAt/startTime and returns the full updated TaskRecord', () => {
    const added = addTask({
      title: '  原标题  ',
      startTime: '09:30',
      priority: 'low',
      type: 'event',
      source: 'voice',
    })
    expect(added.title).toBe('原标题')

    const titleResult = runDbOperation('update_task', { id: added.id, title: '  新标题  ' })
    expect(titleResult.ok).toBe(true)
    const titleData = titleResult.data as { changed: boolean; task: TaskRecord | null }
    expect(Object.keys(titleData).sort()).toEqual(['changed', 'task'])
    expect(titleData.changed).toBe(true)
    expect(titleData.task).toEqual({
      id: added.id,
      title: '新标题',
      startTime: '09:30',
      status: 'pending',
      createdAt: added.createdAt,
      type: 'event',
      dueAt: null,
      remindAt: null,
      priority: 'low',
      source: 'voice',
      updatedAt: expect.any(Number),
      deletedAt: null,
    })
    expect(getTask(added.id)).toEqual(titleData.task)

    const dueAt = 1_800_000_000_000
    const allResult = runDbOperation('update_task', {
      id: added.id,
      title: '  全部更新  ',
      priority: 'high',
      dueAt,
      startTime: '  2026-12-20T10:00  ',
    })
    expect(allResult.ok).toBe(true)
    const allData = allResult.data as { changed: boolean; task: TaskRecord | null }
    expect(allData.changed).toBe(true)
    expect(allData.task).toMatchObject({
      id: added.id,
      title: '全部更新',
      priority: 'high',
      dueAt,
      startTime: '2026-12-20T10:00',
      type: 'event',
      source: 'voice',
      status: 'pending',
      createdAt: added.createdAt,
    })
    expect(typeof allData.task?.updatedAt).toBe('number')

    // dueAt 可以清空为 null
    const cleared = runDbOperation('update_task', { id: added.id, dueAt: null })
    expect(cleared).toEqual({
      ok: true,
      data: {
        changed: true,
        task: expect.objectContaining({ id: added.id, dueAt: null, title: '全部更新' }),
      },
    })
    expect(getTask(added.id)).toMatchObject({ dueAt: null, title: '全部更新' })
  })

  it('rejects unknown/immutable fields, invalid ids and invalid values without mutating the task', () => {
    const added = addTask({
      title: '原任务',
      startTime: '09:30',
      priority: 'normal',
      type: 'event',
      source: 'ai',
    })

    // 非对象 / 缺 id / 非法 id
    expect(runDbOperation('update_task', undefined).ok).toBe(false)
    expect(runDbOperation('update_task', null).ok).toBe(false)
    expect(runDbOperation('update_task', []).ok).toBe(false)
    expect(runDbOperation('update_task', 'x').ok).toBe(false)
    expect(runDbOperation('update_task', { title: '新标题' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: 0, title: '新标题' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: -1, title: '新标题' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: 1.5, title: '新标题' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: '1', title: '新标题' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: null, title: '新标题' }).ok).toBe(false)

    // 至少一个可变字段
    expect(runDbOperation('update_task', { id: added.id }).ok).toBe(false)

    // 不允许修改 type/status/source/deletedAt/remindAt 或未知字段
    expect(runDbOperation('update_task', { id: added.id, type: 'todo' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, status: 'completed' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, source: 'text' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, deletedAt: null }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, remindAt: 123 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, extra: 1 }).ok).toBe(false)
    // 混入合法字段 + 未知字段：整次拒绝，合法字段也不会写入
    expect(
      runDbOperation('update_task', { id: added.id, title: '不应写入', type: 'todo' }).ok,
    ).toBe(false)
    expect(
      runDbOperation('update_task', { id: added.id, title: '不应写入', extra: true }).ok,
    ).toBe(false)

    // 非法 title / priority / dueAt / startTime
    expect(runDbOperation('update_task', { id: added.id, title: '' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, title: '   ' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, title: 123 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, title: null }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, priority: 'urgent' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, priority: 'HIGH' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, priority: 1 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, priority: null }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, dueAt: 0 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, dueAt: -1 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, dueAt: 1.5 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, dueAt: '200' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, dueAt: Number.NaN }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, startTime: '' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, startTime: '   ' }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, startTime: 123 }).ok).toBe(false)
    expect(runDbOperation('update_task', { id: added.id, startTime: null }).ok).toBe(false)

    // 失败的校验没有任何副作用
    expect(getTask(added.id)).toEqual(added)
  })

  it('returns {changed:false, task} without writing when values are unchanged and is idempotent on repeat', () => {
    const dueAt = 1_800_000_000_000
    const added = addTask({
      title: '整理桌面',
      startTime: '09:30',
      priority: 'normal',
      dueAt,
    })

    const unchanged = runDbOperation('update_task', {
      id: added.id,
      title: '  整理桌面  ',
      priority: 'normal',
      dueAt,
      startTime: ' 09:30 ',
    })
    expect(unchanged).toEqual({
      ok: true,
      data: { changed: false, task: added },
    })

    // 单字段相同也视为无变化、不刷新 updatedAt
    expect(runDbOperation('update_task', { id: added.id, dueAt }).data).toEqual({
      changed: false,
      task: added,
    })
    expect(runDbOperation('update_task', { id: added.id, priority: 'normal' }).data).toEqual({
      changed: false,
      task: added,
    })
    expect(runDbOperation('update_task', { id: added.id, title: '整理桌面' }).data).toEqual({
      changed: false,
      task: added,
    })

    const first = runDbOperation('update_task', { id: added.id, title: ' 新标题 ' })
    expect(first.ok).toBe(true)
    const firstData = first.data as { changed: boolean; task: TaskRecord | null }
    expect(firstData.changed).toBe(true)
    expect(firstData.task?.title).toBe('新标题')

    // 相同 payload 重复调用幂等
    expect(runDbOperation('update_task', { id: added.id, title: '新标题' })).toEqual({
      ok: true,
      data: { changed: false, task: firstData.task },
    })
    expect(getTask(added.id)).toEqual(firstData.task)
    expect(listTasks({}).filter((task) => task.id === added.id)).toHaveLength(1)
  })

  it('returns {changed:false, task:null} for missing or soft-deleted tasks and never revives them', () => {
    expect(runDbOperation('update_task', { id: 999_999, title: '不存在' })).toEqual({
      ok: true,
      data: { changed: false, task: null },
    })

    const added = addTask({ title: '要删除的任务', startTime: '09:30' })
    expect(runDbOperation('delete_task', { id: added.id })).toEqual({
      ok: true,
      data: { changed: true },
    })

    expect(runDbOperation('update_task', { id: added.id, title: '尝试复活' })).toEqual({
      ok: true,
      data: { changed: false, task: null },
    })
    expect(runDbOperation('update_task', { id: added.id, priority: 'high' })).toEqual({
      ok: true,
      data: { changed: false, task: null },
    })
    expect(listTasks({})).toEqual([])
    expect(runDbOperation('delete_task', { id: added.id }).data).toEqual({ changed: false })
    expect(runDbOperation('complete_task', { id: added.id }).data).toEqual({ changed: false })
    expect(runDbOperation('reopen_task', { id: added.id }).data).toEqual({ changed: false })
  })

  it('never changes type/source/status when updating mutable fields', () => {
    const added = addTask({
      title: '事件',
      type: 'event',
      source: 'lan',
      priority: 'low',
      startTime: '09:30',
    })
    expect(runDbOperation('complete_task', { id: added.id }).data).toEqual({ changed: true })

    const result = runDbOperation('update_task', {
      id: added.id,
      title: '事件改名',
      priority: 'high',
      dueAt: 1_700_000_000_000,
      startTime: '10:00',
    })
    expect(result.ok).toBe(true)
    const data = result.data as { changed: boolean; task: TaskRecord | null }
    expect(data.changed).toBe(true)
    expect(data.task).toMatchObject({
      id: added.id,
      title: '事件改名',
      priority: 'high',
      dueAt: 1_700_000_000_000,
      startTime: '10:00',
      type: 'event',
      source: 'lan',
      status: 'completed',
      deletedAt: null,
    })
    expect(getTask(added.id)).toEqual(data.task)
  })
})

describe('relay 来源', () => {
  it('任务与提醒都接受并保留 source=relay', () => {
    const task = addTask({
      title: '中继待办',
      source: 'relay',
    })
    expect(task.source).toBe('relay')

    const reminder = runDbOperation('add_reminder', {
      id: 'relay-reminder-1',
      title: '中继提醒',
      dueAt: Date.now() + 60_000,
      source: 'relay',
    })
    expect(reminder.ok).toBe(true)
    expect(reminder.data).toMatchObject({ source: 'relay' })
  })
})

describe('complete_task / reopen_task / delete_task', () => {
  it('is idempotent, keeps status transitions and rejects invalid ids', () => {
    const added = addTask({ title: '买牛奶' })
    const id = added.id

    expect(runDbOperation('complete_task', { id })).toEqual({
      ok: true,
      data: { changed: true },
    })
    expect(runDbOperation('complete_task', { id })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(getTask(id)).toMatchObject({ status: 'completed', type: 'todo' })

    expect(runDbOperation('reopen_task', { id })).toEqual({
      ok: true,
      data: { changed: true },
    })
    expect(runDbOperation('reopen_task', { id })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(getTask(id)).toMatchObject({ status: 'pending' })

    expect(runDbOperation('delete_task', { id })).toEqual({
      ok: true,
      data: { changed: true },
    })
    expect(runDbOperation('delete_task', { id })).toEqual({
      ok: true,
      data: { changed: false },
    })
    expect(listTasks({})).toEqual([])
    expect(runDbOperation('complete_task', { id }).data).toEqual({ changed: false })
    expect(runDbOperation('reopen_task', { id }).data).toEqual({ changed: false })

    // 不存在的 id 幂等成功
    expect(runDbOperation('complete_task', { id: 424_242 }).data).toEqual({ changed: false })
    expect(runDbOperation('reopen_task', { id: 424_242 }).data).toEqual({ changed: false })
    expect(runDbOperation('delete_task', { id: 424_242 }).data).toEqual({ changed: false })

    // 非法 id 返回失败
    expect(runDbOperation('complete_task', { id: 0 }).ok).toBe(false)
    expect(runDbOperation('complete_task', undefined).ok).toBe(false)
    expect(runDbOperation('reopen_task', { id: '1' }).ok).toBe(false)
    expect(runDbOperation('delete_task', undefined).ok).toBe(false)
  })
})
