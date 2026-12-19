import { describe, expect, it } from 'vitest'
import { migratePersistedState } from '@/store/useAppStore'

describe('Store 持久化迁移（骨架）', () => {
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

  it('已经是 v2 的数据原样返回', () => {
    const current = { layout: { particle: { type: 'snow' } } }
    expect(migratePersistedState(current, 2)).toBe(current)
  })

  it('非对象输入回落到带完整分块的初始结构', () => {
    const migrated = migratePersistedState(null, 1)
    expect(migrated.layout).toBeDefined()
    expect(migrated.layout.particle).toBeDefined()
    expect(migrated.characters).toBeDefined()
    expect(migrated.ai).toBeDefined()
  })
})
