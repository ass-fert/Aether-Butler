import { describe, expect, it, vi } from 'vitest'
import {
  executeLocalCommand,
  type LocalCommandEnvironment,
} from '@/core/localCommandExecutor'
import {
  parseLocalCommand,
  type LocalCommand,
  type LocalCommandContext,
} from '@/core/localCommandRouter'
import { formatMoney } from '@/core/money'
import type {
  DbAction,
  FocusCancelResult,
  FocusStartResult,
  IpcResult,
} from '../../shared/ipc'

const NOW = new Date(2026, 11, 19, 10, 0, 0, 0)

function createEnv(
  dbOperation: LocalCommandEnvironment['dbOperation'],
  overrides: Partial<LocalCommandEnvironment> = {},
): LocalCommandEnvironment {
  return {
    dbOperation,
    now: () => NOW.getTime(),
    focusStart: async (minutes: number): Promise<FocusStartResult> => ({
      ok: true,
      startedAt: NOW.getTime(),
      endsAt: NOW.getTime() + minutes * 60_000,
      minutes,
    }),
    focusCancel: async (): Promise<FocusCancelResult> => ({ ok: true, cancelled: true }),
    setSilentMode: () => undefined,
    isSilentMode: () => false,
    ...overrides,
  }
}

function command(
  text: string,
  overrides: Partial<LocalCommandContext> = {},
): LocalCommand {
  const parsed = parseLocalCommand(text, {
    now: NOW,
    characterName: '小春',
    source: 'text',
    ...overrides,
  })
  if (parsed === null) {
    throw new Error(`未解析为本地命令: ${text}`)
  }
  return parsed
}

describe('LocalCommandExecutor：记账', () => {
  it('记账成功返回可撤销回执、角色确认与副作用', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_expense') {
          return { ok: true, data: { id: 42 } }
        }
        if (action === 'delete_expense') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const sideEffects = vi.fn()
    const react = vi.fn()
    const env = createEnv(dbOperation, {
      applyExpenseSideEffects: sideEffects,
      react,
    })

    const result = await executeLocalCommand(command('记一笔 35 午饭'), env)

    expect(result.ok).toBe(true)
    expect(result.receipt).toMatchObject({
      kind: 'add_expense',
      tone: 'success',
      undoable: true,
      undone: false,
    })
    expect(result.receipt.summary).toContain('午饭')
    expect(result.receipt.summary).toContain(formatMoney(35))
    expect(result.confirmation).toBe('小春记好了。')
    expect(sideEffects).toHaveBeenCalledWith({
      amount: 35,
      desc: '午饭',
      category: '其他',
    })
    expect(dbOperation).toHaveBeenCalledWith('add_expense', {
      amount: 35,
      desc: '午饭',
      category: '其他',
    })
    expect(react).toHaveBeenCalledWith('add_expense', true)

    const undo = await result.undo?.()
    expect(undo).toEqual({ ok: true, message: '已撤销记账' })
    expect(dbOperation).toHaveBeenCalledWith('delete_expense', { id: 42 })
  })

  it('撤销回调幂等：重复撤销仍返回 ok', async () => {
    let deleteCalls = 0
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_expense') {
          return { ok: true, data: { id: 7 } }
        }
        if (action === 'delete_expense') {
          deleteCalls += 1
          return { ok: true, data: { changed: deleteCalls === 1 } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const env = createEnv(dbOperation)
    const result = await executeLocalCommand(command('花 20 打车'), env)

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销记账' })
    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销记账' })
  })

  it('记账失败返回错误回执且无撤销、无确认句', async () => {
    const dbOperation = vi.fn(
      async (): Promise<IpcResult> => ({ ok: false, error: '数据库尚未初始化' }),
    )
    const env = createEnv(dbOperation)

    const result = await executeLocalCommand(command('记一笔 35 午饭'), env)

    expect(result.ok).toBe(false)
    expect(result.receipt).toMatchObject({
      kind: 'failure',
      tone: 'error',
      undoable: false,
    })
    expect(result.receipt.summary).toContain('记账失败')
    expect(result.undo).toBeUndefined()
    expect(result.confirmation).toBeUndefined()
  })

  it('语音输入且未静默时 TTS 播报回执摘要；文本输入不播报', async () => {
    const dbOperation = vi.fn(
      async (): Promise<IpcResult> => ({ ok: true, data: { id: 1 } }),
    )
    const speak = vi.fn()
    const env = createEnv(dbOperation, { speak })

    const textResult = await executeLocalCommand(command('记一笔 35 午饭'), env)
    expect(speak).not.toHaveBeenCalled()

    const voiceResult = await executeLocalCommand(command('记一笔 35 午饭'), env, {
      voiceInput: true,
    })
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledWith(voiceResult.receipt.summary)
    expect(textResult.receipt.summary).toBe(voiceResult.receipt.summary)
  })
})

describe('LocalCommandExecutor：待办', () => {
  it('relay 来源透传到写库 payload，不丢失为 text', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_task') {
          return {
            ok: true,
            data: {
              id: 8,
              title: '买牛奶',
              startTime: '10:00',
              status: 'pending',
              createdAt: 1,
            },
          }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const env = createEnv(dbOperation)
    const result = await executeLocalCommand(
      command('记个待办 买牛奶', { source: 'relay' }),
      env,
    )

    expect(result.ok).toBe(true)
    expect(dbOperation).toHaveBeenCalledWith('add_task', {
      title: '买牛奶',
      source: 'relay',
    })
  })

  it('添加待办与撤销', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_task') {
          return { ok: true, data: { id: 7, title: '买牛奶', startTime: '10:00', status: 'pending', createdAt: 1 } }
        }
        if (action === 'delete_task') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const env = createEnv(dbOperation)
    const result = await executeLocalCommand(command('记个待办 买牛奶'), env)

    expect(result.ok).toBe(true)
    expect(result.receipt).toMatchObject({ kind: 'add_todo', tone: 'success', undoable: true })
    expect(result.receipt.summary).toBe('已添加待办：买牛奶')
    expect(result.confirmation).toBe('小春记下了。')
    expect(dbOperation).toHaveBeenCalledWith('add_task', {
      title: '买牛奶',
      source: 'text',
    })

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销待办' })
    expect(dbOperation).toHaveBeenCalledWith('delete_task', { id: 7 })
  })

  it('完成任务：精确匹配 pending、忽略 completed、撤销恢复 pending', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'get_today_tasks') {
          return {
            ok: true,
            data: [
              { id: 7, title: '买牛奶', status: 'pending', startTime: '10:00', createdAt: 1 },
              { id: 8, title: '买牛奶', status: 'completed', startTime: '09:00', createdAt: 2 },
              { id: 9, title: '整理桌面', status: 'pending', startTime: '10:01', createdAt: 3 },
            ],
          }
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
    const env = createEnv(dbOperation)
    const result = await executeLocalCommand(command('完成任务 买牛奶'), env)

    expect(result.ok).toBe(true)
    expect(result.receipt.summary).toBe('已完成待办：买牛奶')
    expect(result.confirmation).toBe('小春完成了。')
    expect(dbOperation).toHaveBeenCalledWith('complete_task', { id: 7 })
    await expect(result.undo?.()).resolves.toEqual({
      ok: true,
      message: '已恢复待办为未完成',
    })
    expect(dbOperation).toHaveBeenCalledWith('reopen_task', { id: 7 })
  })

  it('找不到或多条同名待办时不写入、不提供撤销', async () => {
    const makeDb = (tasks: unknown[]) =>
      vi.fn(async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'get_today_tasks') {
          return { ok: true, data: tasks }
        }
        if (action === 'complete_task') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      })

    const notFoundDb = makeDb([
      { id: 7, title: '整理桌面', status: 'pending', startTime: '10:00', createdAt: 1 },
    ])
    const notFound = await executeLocalCommand(
      command('完成任务 买牛奶'),
      createEnv(notFoundDb),
    )
    expect(notFound.ok).toBe(false)
    expect(notFound.receipt.kind).toBe('failure')
    expect(notFound.receipt.undoable).toBe(false)
    expect(notFound.undo).toBeUndefined()
    expect(notFound.confirmation).toBeUndefined()
    expect(
      notFoundDb.mock.calls.filter((call) => call[0] === 'complete_task'),
    ).toHaveLength(0)

    const duplicateDb = makeDb([
      { id: 7, title: '买牛奶', status: 'pending', startTime: '10:00', createdAt: 1 },
      { id: 8, title: '买牛奶', status: 'pending', startTime: '10:01', createdAt: 2 },
    ])
    const duplicate = await executeLocalCommand(
      command('完成任务 买牛奶'),
      createEnv(duplicateDb),
    )
    expect(duplicate.ok).toBe(false)
    expect(duplicate.receipt.summary).toContain('同名待办')
    expect(duplicate.undo).toBeUndefined()
    expect(
      duplicateDb.mock.calls.filter((call) => call[0] === 'complete_task'),
    ).toHaveLength(0)
  })
})

describe('LocalCommandExecutor：查询', () => {
  it('今天花了多少：汇总金额与笔数，无撤销、无确认句', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'get_today_expenses') {
          return {
            ok: true,
            data: [
              { id: 1, amount: 20, desc: '午饭', category: '其他', date: '2026-12-19' },
              { id: 2, amount: 15.5, desc: '打车', category: '其他', date: '2026-12-19' },
            ],
          }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const env = createEnv(dbOperation)
    const result = await executeLocalCommand(command('今天花了多少'), env)

    expect(result.ok).toBe(true)
    expect(result.receipt.kind).toBe('query_today_expense')
    expect(result.receipt.tone).toBe('info')
    expect(result.receipt.summary).toContain(formatMoney(35.5))
    expect(result.receipt.summary).toContain('2 笔')
    expect(result.receipt.detailLines).toHaveLength(2)
    expect(result.receipt.undoable).toBe(false)
    expect(result.undo).toBeUndefined()
    expect(result.confirmation).toBeUndefined()
  })

  it('今天还没有记账 / 还有待办（过滤 completed）', async () => {
    const emptyDb = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> =>
        action === 'get_today_expenses'
          ? { ok: true, data: [] }
          : { ok: false, error: 'unexpected action' },
    )
    const empty = await executeLocalCommand(
      command('今天花了多少'),
      createEnv(emptyDb),
    )
    expect(empty.receipt.summary).toBe('今天还没有记账。')

    const todoDb = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> =>
        action === 'get_today_tasks'
          ? {
              ok: true,
              data: [
                { id: 1, title: '买牛奶', status: 'pending', startTime: '10:00', createdAt: 1 },
                { id: 2, title: '已完成项', status: 'completed', startTime: '09:00', createdAt: 2 },
              ],
            }
          : { ok: false, error: 'unexpected action' },
    )
    const todos = await executeLocalCommand(
      command('还有什么待办'),
      createEnv(todoDb),
    )
    expect(todos.ok).toBe(true)
    expect(todos.receipt.kind).toBe('query_today_todo')
    expect(todos.receipt.summary).toBe('还有 1 条待办')
    expect(todos.receipt.detailLines).toEqual(['买牛奶'])
    expect(todos.undo).toBeUndefined()
  })
})

describe('LocalCommandExecutor：提醒', () => {
  it('提醒写入 DB add_reminder；真实回执文字；撤销走 delete_reminder 且幂等', async () => {
    const dbOperation = vi.fn(
      async (action: DbAction, _payload: unknown): Promise<IpcResult> => {
        if (action === 'add_reminder') {
          return { ok: true, data: { id: 'generated' } }
        }
        if (action === 'delete_reminder') {
          return { ok: true, data: { changed: true } }
        }
        return { ok: false, error: 'unexpected action' }
      },
    )
    const env = createEnv(dbOperation)

    const result = await executeLocalCommand(command('10 分钟后提醒我喝水'), env)

    expect(result.ok).toBe(true)
    expect(result.receipt.kind).toBe('create_reminder')
    expect(result.receipt.summary).toContain('已设置提醒')
    expect(result.receipt.summary).not.toContain('Batch C')
    expect(result.receipt.summary).toContain('喝水')
    expect(result.receipt.detailLines).toEqual(['到点后会发送系统通知。'])
    expect(result.receipt.undoable).toBe(true)
    expect(result.confirmation).toBe('小春记下了。')

    const addCall = dbOperation.mock.calls.find((call) => call[0] === 'add_reminder')
    expect(addCall).toBeDefined()
    const addPayload = addCall?.[1] as
      | { id: string; title: string; dueAt: number; source?: string }
      | undefined
    expect(addPayload).toMatchObject({
      title: '喝水',
      dueAt: NOW.getTime() + 10 * 60_000,
      source: 'text',
    })
    expect(addPayload?.id).toMatch(/^reminder-/)
    const reminderId = addPayload?.id ?? ''

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销提醒' })
    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已撤销提醒' })
    expect(
      dbOperation.mock.calls.filter((call) => call[0] === 'delete_reminder'),
    ).toEqual([
      ['delete_reminder', { id: reminderId }],
      ['delete_reminder', { id: reminderId }],
    ])
  })

  it('提醒参数不完整时出确认回执，不写入、无确认句', async () => {
    const dbOperation = vi.fn(
      async (_action: DbAction, _payload: unknown): Promise<IpcResult> => ({
        ok: false,
        error: 'unexpected action',
      }),
    )
    const speak = vi.fn()
    const env = createEnv(dbOperation, { speak })

    const result = await executeLocalCommand(command('提醒我喝水'), env, {
      voiceInput: true,
    })

    expect(result.ok).toBe(false)
    expect(result.receipt.kind).toBe('confirmation')
    expect(result.receipt.tone).toBe('info')
    expect(result.receipt.undoable).toBe(false)
    expect(result.undo).toBeUndefined()
    expect(result.confirmation).toBeUndefined()
    expect(dbOperation).not.toHaveBeenCalled()
    expect(speak).toHaveBeenCalledWith(result.receipt.summary)
  })
})

describe('LocalCommandExecutor：专注', () => {
  it('专注调用主进程 IPC；语音播报摘要；可撤销且幂等', async () => {
    const focusStart = vi.fn(
      async (minutes: number): Promise<FocusStartResult> => ({
        ok: true,
        startedAt: NOW.getTime(),
        endsAt: NOW.getTime() + minutes * 60_000,
        minutes,
      }),
    )
    const focusCancel = vi
      .fn<() => Promise<FocusCancelResult>>()
      .mockResolvedValueOnce({ ok: true, cancelled: true })
      .mockResolvedValueOnce({ ok: true, cancelled: false })
    const speak = vi.fn()
    const env = createEnv(
      vi.fn(async (): Promise<IpcResult> => ({ ok: false, error: 'unexpected' })),
      { focusStart, focusCancel, speak },
    )

    const result = await executeLocalCommand(
      command('专注 25 分钟', { source: 'voice' }),
      env,
      { voiceInput: true },
    )

    expect(result.ok).toBe(true)
    expect(result.receipt.summary).toContain('25 分钟')
    expect(result.confirmation).toBe('小春开始了。')
    expect(focusStart).toHaveBeenCalledWith(25)
    expect(speak).toHaveBeenCalledWith(result.receipt.summary)

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已取消专注' })
    await expect(result.undo?.()).resolves.toEqual({
      ok: true,
      message: '专注已结束或不存在',
    })
    expect(focusCancel).toHaveBeenCalledTimes(2)
  })

  it('专注 0 分钟返回确认回执，不调用主进程', async () => {
    const focusStart = vi.fn()
    const env = createEnv(
      vi.fn(async (): Promise<IpcResult> => ({ ok: false, error: 'unexpected' })),
      { focusStart },
    )

    const result = await executeLocalCommand(command('专注 0 分钟'), env)

    expect(result.ok).toBe(false)
    expect(result.receipt.kind).toBe('confirmation')
    expect(result.receipt.undoable).toBe(false)
    expect(result.confirmation).toBeUndefined()
    expect(focusStart).not.toHaveBeenCalled()
  })
})

describe('LocalCommandExecutor：静默', () => {
  it('安静：进入静默、不 TTS、固定确认句；撤销恢复发声', async () => {
    let silent = false
    const setSilentMode = vi.fn((next: boolean) => {
      silent = next
    })
    const speak = vi.fn()
    const env = createEnv(
      vi.fn(async (): Promise<IpcResult> => ({ ok: false, error: 'unexpected' })),
      {
        setSilentMode,
        isSilentMode: () => silent,
        speak,
      },
    )

    const result = await executeLocalCommand(
      command('安静', { source: 'voice' }),
      env,
      { voiceInput: true },
    )

    expect(result.ok).toBe(true)
    expect(result.receipt.kind).toBe('set_silent')
    expect(result.confirmation).toBe('好的，先安静一会儿。')
    expect(silent).toBe(true)
    expect(speak).not.toHaveBeenCalled()
    expect(setSilentMode).toHaveBeenCalledWith(true)

    await expect(result.undo?.()).resolves.toEqual({ ok: true, message: '已解除静默' })
    expect(silent).toBe(false)
  })

  it('取消静默：恢复发声并可用 TTS 播报摘要', async () => {
    let silent = true
    const setSilentMode = vi.fn((next: boolean) => {
      silent = next
    })
    const speak = vi.fn()
    const env = createEnv(
      vi.fn(async (): Promise<IpcResult> => ({ ok: false, error: 'unexpected' })),
      {
        setSilentMode,
        isSilentMode: () => silent,
        speak,
      },
    )

    const result = await executeLocalCommand(
      command('恢复说话', { source: 'voice' }),
      env,
      { voiceInput: true },
    )

    expect(result.ok).toBe(true)
    expect(result.receipt.kind).toBe('clear_silent')
    expect(silent).toBe(false)
    expect(result.confirmation).toBe('好的，我回来了。')
    expect(speak).toHaveBeenCalledWith(result.receipt.summary)
  })
})
