import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDefaultEmptyReplyFallback } from '@/core/characterFallback'
import { LEGACY_AI_KEY_STORAGE_KEY, clearLegacyAiKey } from '@/core/aiKeyMigration'
import { migratePersistedState } from '@/store/useAppStore'

function createMemoryStorage(): {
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

let storage: ReturnType<typeof createMemoryStorage> | null = null

afterEach(() => {
  vi.unstubAllGlobals()
  clearLegacyAiKey()
  storage = null
})

describe('Store 持久化迁移', () => {
  it('v1 → v2：layout.particleEffect 迁移为 layout.particle 并保留其它字段', () => {
    const legacy = {
      ai: { prompt: '旧人设' },
      layout: { particleEffect: 'rain', ratio: 0.4, themeColor: '#123456' },
    }

    const migrated = migratePersistedState(legacy, 1)

    expect(migrated.layout.ratio).toBe(0.4)
    expect(migrated.layout.themeColor).toBe('#123456')
    expect(migrated.layout.particle.type).toBe('rain')
    expect(migrated.layout.particle.count).toBe(40)
    expect(migrated.layout.particle.isManualOverride).toBe(true)
    expect('particleEffect' in migrated.layout).toBe(false)
  })

  it('v1 中未知的旧粒子类型回落到 none，且不算手动覆盖', () => {
    const migrated = migratePersistedState({ layout: { particleEffect: 'unknown' } }, 1)
    expect(migrated.layout.particle.type).toBe('none')
    expect(migrated.layout.particle.isManualOverride).toBe(false)
  })

  it('已经是 v3 的数据原样返回', () => {
    const current = { layout: { particle: { type: 'snow' } } }
    expect(migratePersistedState(current, 3)).toBe(current)
  })

  it('非对象输入回落到带完整分块的初始结构', () => {
    const migrated = migratePersistedState(null, 1)
    expect(migrated.layout).toBeDefined()
    expect(migrated.layout.particle).toBeDefined()
    expect(migrated.characters).toBeDefined()
    expect(migrated.ai).toBeDefined()
  })

  it('v2 → v3：移除 ai.apiKey，暂存旧 Key，并给旧角色补 emptyReplyFallback', () => {
    storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)

    const legacy = {
      ai: {
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-legacy-123',
        model: 'test-model',
        prompt: '旧人设',
        temperature: 0.7,
      },
      characters: {
        default: {
          name: '小春',
          modelPath: '',
          avatar: '',
          systemPrompt: '旧人设',
          voiceId: '',
        },
        second: {
          name: '小夏',
          modelPath: '',
          avatar: '',
          systemPrompt: '',
          voiceId: '',
          emptyReplyFallback: ' 自定义兜底 ',
        },
        auto: {
          name: '小秋',
          modelPath: '',
          avatar: '',
          systemPrompt: '',
          voiceId: '',
          emptyReplyFallback: '   ',
        },
      },
    }

    const migrated = migratePersistedState(legacy, 2)

    expect('apiKey' in migrated.ai).toBe(false)
    expect(migrated.ai.baseUrl).toBe('https://api.example.com')
    expect(migrated.ai.model).toBe('test-model')
    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBe('sk-legacy-123')

    expect(migrated.characters['default'].emptyReplyFallback).toBe(
      buildDefaultEmptyReplyFallback('小春'),
    )
    expect(migrated.characters['second'].emptyReplyFallback).toBe('自定义兜底')
    expect(migrated.characters['auto'].emptyReplyFallback).toBe('')
  })

  it('v2 中空的 ai.apiKey 不会写入暂存键', () => {
    storage = createMemoryStorage()
    vi.stubGlobal('localStorage', storage)

    const migrated = migratePersistedState(
      {
        ai: { baseUrl: 'https://api.example.com', apiKey: '   ', model: 'm', prompt: 'p', temperature: 0.7 },
      },
      2,
    )

    expect('apiKey' in migrated.ai).toBe(false)
    expect(storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)).toBeNull()
  })
})
