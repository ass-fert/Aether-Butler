import { describe, expect, it, vi } from 'vitest'
import { routeAiTaskAction, type TaskActionSource } from '@/core/aiTaskActionRouter'
import type { AIAction } from '@/core/aiService'
import type {
  LocalCommandEnvironment,
  LocalCommandExecutionResult,
} from '@/core/localCommandExecutor'
import type { DbAction, IpcResult } from '../../shared/ipc'

const NOW = new Date(2026, 11, 19, 10, 0, 0, 0)

function createEnv(dbOperation: LocalCommandEnvironment['dbOperation']): LocalCommandEnvironment {
  return {
    dbOperation,
    now: () => NOW.getTime(),
  }
}

async function route(
  action: AIAction,
  env: LocalCommandEnvironment,
  source: TaskActionSource = 'ai',
): Promise<LocalCommandExecutionResult> {
  const result = await routeAiTaskAction(action, env, source)
  if (result === null) {
    throw new Error('动作应被任务路由处理')
  }
  return result
}

function createReminderDb(overrides: Partial<Record<DbAction, IpcResult>> = {}) {
  return vi.fn(async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
    const override = overrides[action]
    if (override !== undefined) {
      return override
    }
    if (action === 'add_reminder') {
      return { ok: true, data: { id: 'rem-1' } }
    }
    if (action === 'delete_reminder') {
      return { ok: true, data: { changed: true } }
    }
    return { ok: false, error: 'unexpected action' }
  })
}

function addReminderPayload(dbOperation: ReturnType<typeof createReminderDb>): Record<string, unknown> {
  const call = dbOperation.mock.calls.find((entry) => entry[0] === 'add_reminder')
  if (call === undefined) {
    throw new Error('未调用 add_reminder')
  }
  return call[1] as Record<string, unknown>
}

describe('AI create_reminder：dueAt 本地时间字符串与 epoch 容错', () => {
  it.each([
    ['今天稍后', '2026-12-19 12:00', new Date(2026, 11, 19, 12, 0, 0, 0).getTime()],
    ['明天', '2026-12-20 09:00', new Date(2026, 11, 20, 9, 0, 0, 0).getTime()],
    ['T 分隔兼容', '2026-12-20T09:00', new Date(2026, 11, 20, 9, 0, 0, 0).getTime()],
  ])('解析 %s → 写入 DB；回执可撤销', async (_label, dueAtText, expectedEpoch) => {
    const dbOperation = createReminderDb()
    const result = await route(
      { type: 'create_reminder', payload: { title: '喝水', dueAt: dueAtText } },
      createEnv(dbOperation),
    )

    expect(result.ok).toBe(true)
    expect(result.receipt.kind).toBe('create_reminder')
    expect(result.receipt.summary).toContain('已设置提醒')
    expect(result.receipt.summary).not.toContain('Batch C')
    const payload = addReminderPayload(dbOperation)
    expect(payload).toMatchObject({ title: '喝水', dueAt: expectedEpoch, source: 'ai' })
    expect(typeof payload['id']).toBe('string')

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销提醒' })
    expect(dbOperation).toHaveBeenCalledWith('delete_reminder', {
      id: payload['id'],
    })
  })

  it('兼容 epoch 毫秒整数', async () => {
    const dbOperation = createReminderDb()
    const dueAt = NOW.getTime() + 3_600_000
    const result = await route(
      { type: 'create_reminder', payload: { title: '喝水', dueAt } },
      createEnv(dbOperation),
    )

    expect(result.ok).toBe(true)
    expect(addReminderPayload(dbOperation)).toMatchObject({ dueAt, source: 'ai' })
  })

  it.each([
    ['自然语言', '明天早上九点'],
    ['错误日期', '2026-02-30 09:00'],
    ['非法时刻', '2026-12-19 25:00'],
    ['斜杠格式', '2026/12/19 12:00'],
  ])('非法时间格式（%s）→ 确认回执、不写入', async (_label, dueAtText) => {
    const dbOperation = createReminderDb()
    const result = await route(
      { type: 'create_reminder', payload: { title: '喝水', dueAt: dueAtText } },
      createEnv(dbOperation),
    )

    expect(result.ok).toBe(false)
    expect(result.receipt.kind).toBe('confirmation')
    expect(result.receipt.summary).toContain('时间已过或格式无法识别，请重新说明')
    expect(result.receipt.undoable).toBe(false)
    expect(dbOperation).not.toHaveBeenCalled()
  })

  it('已过去的时间 → 确认回执、不写入；epoch 过去时间同样拒绝', async () => {
    for (const dueAt of ['2026-12-19 09:00', NOW.getTime() - 60_000]) {
      const dbOperation = createReminderDb()
      const result = await route(
        { type: 'create_reminder', payload: { title: '喝水', dueAt } },
        createEnv(dbOperation),
      )

      expect(result.ok).toBe(false)
      expect(result.receipt.kind).toBe('confirmation')
      expect(result.receipt.summary).toContain('时间已过或格式无法识别，请重新说明')
      expect(dbOperation).not.toHaveBeenCalled()
    }
  })
})

describe('AI 任务动作路由', () => {
  it('add_task 映射 type/dueAt/priority/source，回执可撤销', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_task') {
          return { ok: true, data: { id: 7 } }
        }
        if (action === 'delete_task') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const dueAt = new Date(2026, 11, 20, 9, 0, 0, 0).getTime()

    const result = await route(
      {
        type: 'add_task',
        payload: { title: '交报表', dueAt: '2026-12-20 09:00', priority: 'high', type: 'event' },
      },
      createEnv(dbOperation),
    )

    expect(result.ok).toBe(true)
    expect(result.receipt.summary).toBe('已添加待办：交报表')
    expect(dbOperation).toHaveBeenCalledWith('add_task', {
      title: '交报表',
      type: 'event',
      dueAt,
      priority: 'high',
      source: 'ai',
    })
    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销待办' })
    expect(dbOperation).toHaveBeenCalledWith('delete_task', { id: 7 })
  })

  it('插件来源使用 source=plugin；非法 payload 不执行', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_task') {
          return { ok: true, data: { id: 8 } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )

    const result = await route(
      { type: 'add_task', payload: { title: '插件任务' } },
      createEnv(dbOperation),
      'plugin',
    )
    expect(result.ok).toBe(true)
    expect(dbOperation).toHaveBeenCalledWith('add_task', {
      title: '插件任务',
      source: 'plugin',
    })

    const dbOperation2 = vi.fn(async (): Promise<IpcResult> => ({ ok: true, data: { id: 1 } }))
    const invalid = await route(
      { type: 'add_task', payload: { title: '坏日期', dueAt: '明天' } },
      createEnv(dbOperation2),
      'plugin',
    )
    expect(invalid.ok).toBe(false)
    expect(invalid.receipt.kind).toBe('failure')
    expect(dbOperation2).not.toHaveBeenCalled()
  })

  it('add_task 缺少标题 / 待办参数非法时不写入', async () => {
    const dbOperation = vi.fn(async (): Promise<IpcResult> => ({ ok: true, data: { id: 1 } }))

    const missingTitle = await route(
      { type: 'add_task', payload: { title: '  ' } },
      createEnv(dbOperation),
    )
    expect(missingTitle.ok).toBe(false)
    expect(missingTitle.receipt.kind).toBe('failure')

    const badType = await route(
      { type: 'add_task', payload: { title: '交报表', type: 'meeting' } },
      createEnv(dbOperation),
    )
    expect(badType.ok).toBe(false)
    expect(badType.receipt.kind).toBe('failure')

    expect(dbOperation).not.toHaveBeenCalled()
  })

  it('complete_task 按标题匹配 pending，找不到/多条不写入', async () => {
    const tasks = [
      { id: 3, title: '交报表', status: 'pending', startTime: '10:00', createdAt: 1 },
      { id: 4, title: '交报表', status: 'completed', startTime: '09:00', createdAt: 2 },
    ]
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'get_today_tasks') {
          return { ok: true, data: tasks }
        }
        if (action === 'complete_task') {
          return { ok: true, data: { changed: true } }
        }
        if (action === 'reopen_task') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )

    const result = await route(
      { type: 'complete_task', payload: { title: '交报表' } },
      createEnv(dbOperation),
    )
    expect(result.ok).toBe(true)
    expect(result.receipt.summary).toBe('已完成待办：交报表')
    expect(dbOperation).toHaveBeenCalledWith('complete_task', { id: 3 })
    await expect(result.undo?.()).resolves.toEqual({
      ok: true,
      message: '已恢复待办为未完成',
    })
    expect(dbOperation).toHaveBeenCalledWith('reopen_task', { id: 3 })

    const missing = await route(
      { type: 'complete_task', payload: { title: '不存在' } },
      createEnv(dbOperation),
    )
    expect(missing.ok).toBe(false)
    expect(missing.receipt.kind).toBe('failure')
    expect(missing.undo).toBeUndefined()
  })

  it('query_today_expense / query_today_todo 返回紧凑回执、无撤销', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'get_today_expenses') {
          return {
            ok: true,
            data: [
              { id: 1, amount: 20, desc: '午饭', category: '其他' },
              { id: 2, amount: 15.5, desc: '打车', category: '其他' },
            ],
          }
        }
        if (action === 'get_today_tasks') {
          return {
            ok: true,
            data: [
              { id: 1, title: '买牛奶', status: 'pending', startTime: '10:00', createdAt: 1 },
              { id: 2, title: '已完成', status: 'completed', startTime: '09:00', createdAt: 2 },
            ],
          }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )

    const expense = await route(
      { type: 'query_today_expense', payload: {} },
      createEnv(dbOperation),
    )
    expect(expense.ok).toBe(true)
    expect(expense.receipt.kind).toBe('query_today_expense')
    expect(expense.receipt.summary).toContain('2 笔')
    expect(expense.undo).toBeUndefined()

    const todo = await route(
      { type: 'query_today_todo', payload: {} },
      createEnv(dbOperation),
    )
    expect(todo.ok).toBe(true)
    expect(todo.receipt.kind).toBe('query_today_todo')
    expect(todo.receipt.detailLines).toEqual(['买牛奶'])
    expect(todo.undo).toBeUndefined()
  })

  it('非任务类动作返回 null，不接管既有处理器', async () => {
    const dbOperation = vi.fn(async (): Promise<IpcResult> => ({ ok: true, data: {} }))
    await expect(
      routeAiTaskAction(
        { type: 'add_expense', payload: { amount: 10, desc: '午饭' } },
        createEnv(dbOperation),
        'ai',
      ),
    ).resolves.toBeNull()
    expect(dbOperation).not.toHaveBeenCalled()
  })
})
