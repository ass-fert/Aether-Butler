import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAiApiKey,
  importLegacyAiKeyIfAny,
  refreshAiKeyStatus,
  setAiApiKey,
} from '@/core/aiKeyService'
import { LEGACY_AI_KEY_STORAGE_KEY, clearLegacyAiKey } from '@/core/aiKeyMigration'
import { useAppStore } from '@/store/useAppStore'
import type {
  AiApi,
  AiKeyOperationResult,
  AiKeyStatusResult,
} from '../../shared/ipc'

// Zustand 的 createJSONStorage 在模块求值时就会捕获 window.localStorage。
// 因此必须在 store 模块被 import 之前放好 stub，否则之后每个状态更新都会提示
// "storage unavailable"。vi.hoisted 保证这段代码先于所有静态 import 执行。
vi.hoisted(() => {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      data.set(key, value)
    },
    removeItem: (key: string): void => {
      data.delete(key)
    },
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', { localStorage: storage })
})

let baseStorage: ReturnType<typeof createStorage> | null = null

function createStorage(): {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}

function createAiApi(overrides: Partial<AiApi> = {}): AiApi {
  return {
    chat: async () => ({ ok: true }),
    abort: async () => false,
    onStreamChunk: () => () => undefined,
    getKeyStatus: async (): Promise<AiKeyStatusResult> => ({ configured: false }),
    setKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    clearKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    importLegacyKey: async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    ...overrides,
  }
}

function stubBridge(ai: AiApi): void {
  const storage = baseStorage ?? createStorage()
  vi.stubGlobal('window', { localStorage: storage, electronAPI: { ai } })
}

beforeEach(() => {
  // Node 环境没有 localStorage；先放一个可用 stub，避免测试内 store 状态更新触发
  // zustand persist 的 "storage unavailable" 警告。各用例可继续覆盖自己的 storage。
  const storage = createStorage()
  baseStorage = storage
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('window', { localStorage: storage })
})

afterEach(() => {
  clearLegacyAiKey()
  useAppStore.getState().setAiKeyStatus('missing')
  vi.unstubAllGlobals()
  baseStorage = null
})

describe('API Key 服务编排', () => {
  it('旧 Key 导入成功：调用主进程、清除暂存并刷新为 configured', async () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)
    storage.setItem(LEGACY_AI_KEY_STORAGE_KEY, 'sk-legacy-123')

    const importLegacyKey = vi.fn(
      async (_apiKey: string): Promise<AiKeyOperationResult> => ({ ok: true }),
    )
    const getKeyStatus = vi.fn(
      async (): Promise<AiKeyStatusResult> => ({ configured: true }),
    )
    stubBridge(createAiApi({ importLegacyKey, getKeyStatus }))

    const outcome = await importLegacyAiKeyIfAny()

    expect(outcome).toBe('imported')
    expect(importLegacyKey).toHaveBeenCalledWith('sk-legacy-123')
    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBeNull()
    expect(useAppStore.getState().aiKeyStatus).toBe('configured')
  })

  it('旧 Key 导入失败：保留暂存、状态不变', async () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)
    storage.setItem(LEGACY_AI_KEY_STORAGE_KEY, 'sk-legacy-456')

    const importLegacyKey = vi.fn(
      async (): Promise<AiKeyOperationResult> => ({
        ok: false,
        error: { code: 'unknown', message: '保存 API Key 失败，请重试。' },
      }),
    )
    stubBridge(createAiApi({ importLegacyKey }))
    useAppStore.getState().setAiKeyStatus('missing')

    const outcome = await importLegacyAiKeyIfAny()

    expect(outcome).toBe('failed')
    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBe('sk-legacy-456')
    expect(useAppStore.getState().aiKeyStatus).toBe('missing')
    expect(importLegacyKey).toHaveBeenCalledTimes(1)
  })

  it('没有暂存 Key 时不调用主进程，返回 none', async () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)
    const importLegacyKey = vi.fn(
      async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    )
    stubBridge(createAiApi({ importLegacyKey }))

    await expect(importLegacyAiKeyIfAny()).resolves.toBe('none')
    expect(importLegacyKey).not.toHaveBeenCalled()
  })

  it('保存/清除 Key 后按主进程状态刷新 aiKeyStatus', async () => {
    const setKey = vi.fn(
      async (_apiKey: string): Promise<AiKeyOperationResult> => ({ ok: true }),
    )
    const getKeyStatus = vi
      .fn<() => Promise<AiKeyStatusResult>>()
      .mockResolvedValueOnce({ configured: true })
      .mockResolvedValueOnce({ configured: false })
    const clearKey = vi.fn(
      async (): Promise<AiKeyOperationResult> => ({ ok: true }),
    )
    stubBridge(createAiApi({ setKey, getKeyStatus, clearKey }))

    await expect(setAiApiKey('sk-new')).resolves.toEqual({ ok: true })
    expect(setKey).toHaveBeenCalledWith('sk-new')
    expect(useAppStore.getState().aiKeyStatus).toBe('configured')

    await expect(clearAiApiKey()).resolves.toEqual({ ok: true })
    expect(clearKey).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().aiKeyStatus).toBe('missing')
  })

  it('IPC 不可用时刷新状态按 missing 处理', async () => {
    useAppStore.getState().setAiKeyStatus('configured')
    await refreshAiKeyStatus()
    expect(useAppStore.getState().aiKeyStatus).toBe('missing')
  })
})
