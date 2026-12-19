import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchAction } from '@/core/actionRouter'
import type { IpcResult } from '../../shared/ipc'

function stubBridge(dbOperation: (action: string, payload: unknown) => Promise<IpcResult>) {
  vi.stubGlobal('window', {
    electronAPI: {
      dbOperation,
      dispatchPluginEvent: vi.fn(async () => ({ results: [], errors: [] })),
    },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('dispatchAction：AI 任务动作与共享回执 sink', () => {
  it('add_task 经共享执行器返回回执，交给 sink 而不是 addMessage', async () => {
    const dbOperation = vi.fn(async (action: string, _payload: unknown): Promise<IpcResult> => {
      if (action === 'add_task') {
        return { ok: true, data: { id: 9 } }
      }
      return { ok: false, error: 'unexpected action' }
    })
    stubBridge(dbOperation)
    const addMessage = vi.fn()
    const onReceipt = vi.fn()

    await dispatchAction(
      { text: '', action: { type: 'add_task', payload: { title: '交报表' } } },
      addMessage,
      { onReceipt },
    )

    expect(onReceipt).toHaveBeenCalledTimes(1)
    const result = onReceipt.mock.calls[0]?.[0] as
      | { receipt: { summary: string }; undo?: unknown }
      | undefined
    expect(result?.receipt.summary).toBe('已添加待办：交报表')
    expect(typeof result?.undo).toBe('function')
    expect(addMessage).not.toHaveBeenCalled()
  })

  it('插件来源 create_reminder 写入 source=plugin；非法时间给出回执且不写 DB', async () => {
    const dbOperation = vi.fn(async (action: string, _payload: unknown): Promise<IpcResult> => {
      if (action === 'add_reminder') {
        return { ok: true, data: { id: 'rem-1' } }
      }
      return { ok: false, error: 'unexpected action' }
    })
    stubBridge(dbOperation)
    const addMessage = vi.fn()
    const onReceipt = vi.fn()

    await dispatchAction(
      {
        text: '',
        action: {
          type: 'create_reminder',
          payload: { title: '喝水', dueAt: '2099-01-01 09:00' },
        },
      },
      addMessage,
      { source: 'plugin', onReceipt },
    )
    expect(onReceipt).toHaveBeenCalledTimes(1)
    expect(dbOperation).toHaveBeenCalledWith(
      'add_reminder',
      expect.objectContaining({ title: '喝水', source: 'plugin' }),
    )

    const invalidDb = vi.fn(async (): Promise<IpcResult> => ({ ok: true, data: {} }))
    stubBridge(invalidDb)
    const invalidReceipt = vi.fn()
    await dispatchAction(
      {
        text: '',
        action: {
          type: 'create_reminder',
          payload: { title: '喝水', dueAt: '明天早上九点' },
        },
      },
      addMessage,
      { source: 'plugin', onReceipt: invalidReceipt },
    )
    expect(invalidReceipt).toHaveBeenCalledTimes(1)
    const invalidResult = invalidReceipt.mock.calls[0]?.[0] as
      | { receipt: { kind: string; summary: string } }
      | undefined
    expect(invalidResult?.receipt.kind).toBe('confirmation')
    expect(invalidResult?.receipt.summary).toContain('时间已过或格式无法识别，请重新说明')
    expect(invalidDb).not.toHaveBeenCalled()
  })
})
