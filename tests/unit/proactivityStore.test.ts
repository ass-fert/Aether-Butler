import { describe, expect, it, vi } from 'vitest'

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

import {
  mergeInteractionTimestamps,
  useAppStore,
} from '@/store/useAppStore'

describe('Batch F 交互时间与主动问候时间分离', () => {
  it('用户交互只更新 lastActiveInteractionTime', () => {
    useAppStore.setState({
      lastActiveInteractionTime: 0,
      lastProactiveGreetingAt: 0,
    })

    useAppStore.getState().markActiveInteraction(1000)
    expect(useAppStore.getState().lastActiveInteractionTime).toBe(1000)
    expect(useAppStore.getState().lastProactiveGreetingAt).toBe(0)
  })

  it('主动问候只更新 lastProactiveGreetingAt，且不回退已有时间', () => {
    useAppStore.setState({
      lastActiveInteractionTime: 1000,
      lastProactiveGreetingAt: 0,
    })

    useAppStore.getState().markProactiveGreeting(2000)
    expect(useAppStore.getState().lastActiveInteractionTime).toBe(1000)
    expect(useAppStore.getState().lastProactiveGreetingAt).toBe(2000)

    useAppStore.getState().markProactiveGreeting(1500)
    expect(useAppStore.getState().lastProactiveGreetingAt).toBe(2000)
  })

  it('主动行为配置更新会清洗非法字段', () => {
    useAppStore.getState().updateProactive({
      quietHours: { enabled: true, start: '24:00', end: '07:30' },
      dailyLimits: { heartbeat: 0, weather: 2 },
    })
    const config = useAppStore.getState().proactive
    expect(config.quietHours.start).toBe('23:30')
    expect(config.dailyLimits.heartbeat).toBe(3)
    expect(config.dailyLimits.weather).toBe(2)
  })

  it('旧存档迁移：旧值承接为上次主动问候，旧交互字段设为迁移时刻 now', () => {
    const legacy = { lastActiveInteractionTime: 123456 }
    const migrated = mergeInteractionTimestamps(legacy, 999999)

    expect(migrated).toEqual({
      lastActiveInteractionTime: 999999,
      lastProactiveGreetingAt: 123456,
    })
    // 调用方传入的对象不被就地修改；旧字段仍保留
    expect(legacy.lastActiveInteractionTime).toBe(123456)
  })

  it('已有新字段的存档按原值读取，不再重复迁移', () => {
    expect(
      mergeInteractionTimestamps(
        { lastActiveInteractionTime: 500, lastProactiveGreetingAt: 400 },
        999999,
      ),
    ).toEqual({ lastActiveInteractionTime: 500, lastProactiveGreetingAt: 400 })
    expect(mergeInteractionTimestamps(undefined, 999999)).toEqual({
      lastActiveInteractionTime: 0,
      lastProactiveGreetingAt: 0,
    })
  })
})
