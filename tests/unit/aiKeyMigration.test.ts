import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LEGACY_AI_KEY_STORAGE_KEY,
  clearLegacyAiKey,
  hasLegacyAiKey,
  readLegacyAiKey,
  stashLegacyAiKey,
} from '@/core/aiKeyMigration'

function createStorage(onSet?: (key: string, value: string) => void): {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
} {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      onSet?.(key, value)
      data.set(key, value)
    },
    removeItem: (key: string) => {
      data.delete(key)
    },
  }
}

afterEach(() => {
  clearLegacyAiKey()
  vi.unstubAllGlobals()
})

describe('旧 API Key 暂存', () => {
  it('使用独立的 localStorage 键，去空白后写入', () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)

    stashLegacyAiKey('  sk-legacy-abc  ')

    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBe('sk-legacy-abc')
    expect(readLegacyAiKey()).toBe('sk-legacy-abc')
    expect(hasLegacyAiKey()).toBe(true)
  })

  it('已有非空暂存时不覆盖，空值被忽略', () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)

    stashLegacyAiKey('sk-first')
    stashLegacyAiKey('sk-second')
    stashLegacyAiKey('   ')
    stashLegacyAiKey(undefined)

    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBe('sk-first')
    expect(readLegacyAiKey()).toBe('sk-first')
  })

  it('清除后读取为 null', () => {
    const storage = createStorage()
    vi.stubGlobal('localStorage', storage)

    stashLegacyAiKey('sk-to-clear')
    clearLegacyAiKey()

    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBeNull()
    expect(readLegacyAiKey()).toBeNull()
    expect(hasLegacyAiKey()).toBe(false)
  })

  it('localStorage 写入失败时退回同进程内存暂存，不抛错', () => {
    const storage = createStorage(() => {
      throw new Error('quota exceeded')
    })
    vi.stubGlobal('localStorage', storage)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(() => stashLegacyAiKey('sk-memory')).not.toThrow()
    expect(readLegacyAiKey()).toBe('sk-memory')
    expect(warn).toHaveBeenCalled()
  })
})
