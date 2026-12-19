import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamChat } from '@/core/aiService'
import type {
  AiApi,
  AiChatPayload,
  AiChatResult,
  AiKeyOperationResult,
  AiKeyStatusResult,
  AiStreamChunkPayload,
} from '../../shared/ipc'

function createAiApi(overrides: Partial<AiApi>): AiApi {
  return {
    chat: async (): Promise<AiChatResult> => ({ ok: true }),
    abort: async (): Promise<boolean> => false,
    onStreamChunk: () => () => undefined,
    getKeyStatus: async (): Promise<AiKeyStatusResult> => ({ configured: true }),
    setKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    clearKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    importLegacyKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    ...overrides,
  }
}

function stubBridge(ai: AiApi): void {
  vi.stubGlobal('window', { electronAPI: { ai } })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('streamChat × 主进程 IPC', () => {
  it('只累积当前 requestId 的片段，并在结束后取消订阅', async () => {
    const state: { listener: ((payload: AiStreamChunkPayload) => void) | null } = {
      listener: null,
    }
    let captured: AiChatPayload | null = null
    let resolveChat: (result: AiChatResult) => void = () => undefined

    const chat = vi.fn((payload: AiChatPayload): Promise<AiChatResult> => {
      captured = payload
      return new Promise<AiChatResult>((resolve) => {
        resolveChat = resolve
      })
    })
    const unsubscribe = vi.fn(() => {
      state.listener = null
    })
    const ai = createAiApi({
      chat,
      onStreamChunk: (callback) => {
        state.listener = callback
        return unsubscribe
      },
    })
    stubBridge(ai)

    const received: string[] = []
    const promise = streamChat([{ role: 'user', content: '你好' }], (text) => {
      received.push(text)
    })

    const requestId = (captured as AiChatPayload | null)?.requestId ?? ''
    expect(requestId.length).toBeGreaterThan(0)

    // 其它请求的片段必须被忽略（并发请求隔离）
    const listener = state.listener
    expect(listener).not.toBeNull()
    if (listener === null) {
      throw new Error('streamChat 未订阅流式片段')
    }
    listener({ requestId: 'another-request', chunk: '{"text":"不应出现"}' })
    listener({ requestId, chunk: '{"text":"你' })
    listener({ requestId, chunk: '好"}' })

    expect(received).toEqual(['你', '你好'])

    resolveChat({ ok: true })
    await expect(promise).resolves.toBe('{"text":"你好"}')
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(state.listener).toBeNull()
  })

  it('signal.abort 会桥接 ai.abort，并抛出 AbortError 而不是错误卡片', async () => {
    let listener: ((payload: AiStreamChunkPayload) => void) | null = null
    let captured: AiChatPayload | null = null
    let resolveChat: (result: AiChatResult) => void = () => undefined

    const chat = vi.fn((payload: AiChatPayload): Promise<AiChatResult> => {
      captured = payload
      return new Promise<AiChatResult>((resolve) => {
        resolveChat = resolve
      })
    })
    const abort = vi.fn(async (requestId: string): Promise<boolean> => {
      expect(requestId).toBe((captured as AiChatPayload | null)?.requestId)
      resolveChat({
        ok: false,
        error: { code: 'aborted', message: '请求已取消。' },
      })
      return true
    })
    const ai = createAiApi({
      chat,
      abort,
      onStreamChunk: (callback) => {
        listener = callback
        return () => {
          listener = null
        }
      },
    })
    stubBridge(ai)

    const controller = new AbortController()
    const promise = streamChat(
      [{ role: 'user', content: '你好' }],
      () => undefined,
      controller.signal,
    )

    controller.abort()

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    expect(abort).toHaveBeenCalledTimes(1)
    expect(listener).toBeNull()
  })
})
