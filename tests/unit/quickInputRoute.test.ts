import { describe, expect, it, vi } from 'vitest'
import {
  executeLocalCommand,
  type LocalCommandExecutionResult,
  type LocalCommandEnvironment,
} from '@/core/localCommandExecutor'
import { dispatchQuickInput } from '@/core/quickInputRoute'
import type { LocalCommand } from '@/core/localCommandRouter'
import type { IpcResult } from '../../shared/ipc'

const NOW = new Date(2026, 0, 1, 12, 0)

function context() {
  return { now: NOW, characterName: '小春', source: 'text' as const }
}

describe('快捷输入条路由', () => {
  it('命中本地命令时执行并拿到可撤销回执', async () => {
    const results: LocalCommandExecutionResult[] = []
    const executeLocal = vi.fn(async (command: LocalCommand): Promise<void> => {
      const env: LocalCommandEnvironment = {
        dbOperation: async (action, payload): Promise<IpcResult> => {
          if (action === 'add_expense') {
            expect(payload).toMatchObject({ amount: 35, desc: '午饭' })
            return { ok: true, data: { id: 1, amount: 35 } }
          }
          return { ok: false, error: 'unexpected action' }
        },
        now: () => NOW.getTime(),
      }
      results.push(await executeLocalCommand(command, env))
    })

    const result = await dispatchQuickInput('记一笔 35 午饭', context(), { executeLocal })

    expect(result).toBe('local')
    expect(executeLocal).toHaveBeenCalledTimes(1)
    expect(results[0]?.receipt.kind).toBe('add_expense')
    expect(results[0]?.receipt.summary).toContain('已记账：午饭')
    expect(results[0]?.receipt.undoable).toBe(true)
    expect(typeof results[0]?.undo).toBe('function')
  })

  it('未命中只返回 draft，不执行命令也不调用任何 LLM 路由', async () => {
    const executeLocal = vi.fn(async (): Promise<void> => undefined)
    const result = await dispatchQuickInput('今天天气怎么样', context(), { executeLocal })

    expect(result).toBe('draft')
    expect(executeLocal).not.toHaveBeenCalled()
  })

  it('空文本返回 draft', async () => {
    const executeLocal = vi.fn(async (): Promise<void> => undefined)
    await expect(dispatchQuickInput('   ', context(), { executeLocal })).resolves.toBe('draft')
    expect(executeLocal).not.toHaveBeenCalled()
  })
})
