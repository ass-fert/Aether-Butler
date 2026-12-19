import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultProactiveConfig } from '../../shared/proactivity'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}))

vi.mock('electron-log/main', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../../electron/focusTimer', () => ({
  getFocusTimerState: () => ({ active: false }),
}))

vi.mock('../../electron/fullscreenDetector', () => ({
  getFullscreenDetection: () => ({
    active: false,
    degraded: false,
    source: 'powershell',
  }),
}))

const BASE_TIME = new Date(2026, 0, 1, 12, 0, 0).getTime()

function config() {
  const defaults = createDefaultProactiveConfig()
  return {
    ...defaults,
    enabled: true,
    quietHours: { ...defaults.quietHours, enabled: false },
    ignoreDowngradeEnabled: true,
    dailyLimits: { heartbeat: 3, weather: 2 },
  }
}

function payload(lastProactiveGreetingAt: number) {
  return {
    proactive: config(),
    silentMode: false,
    lastActiveInteractionTime: 0,
    lastProactiveGreetingAt,
  }
}

async function loadGovernor() {
  vi.resetModules()
  return import('../../electron/proactivityGovernor')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ProactivityGovernor 主进程运行态', () => {
  it('首次同步恢复持久化问候时间，之后渲染层回传不覆盖', async () => {
    const mod = await loadGovernor()

    expect(mod.syncProactivity(payload(BASE_TIME - 60_000))).toBe(true)
    expect(mod.getLastProactiveAt()).toBe(BASE_TIME - 60_000)

    expect(mod.requestProactivity('heartbeat').allowed).toBe(true)
    expect(mod.getLastProactiveAt()).toBe(BASE_TIME)

    vi.setSystemTime(BASE_TIME + 1000)
    mod.syncProactivity(payload(BASE_TIME + 1500))
    expect(mod.getLastProactiveAt()).toBe(BASE_TIME)
  })

  it('同一次问候的较晚渲染时间戳不会重置连续忽略判断', async () => {
    const mod = await loadGovernor()
    mod.syncProactivity(payload(0))

    expect(mod.requestProactivity('heartbeat').allowed).toBe(true)
    vi.setSystemTime(BASE_TIME + 1000)
    mod.syncProactivity(payload(BASE_TIME + 500))

    vi.setSystemTime(BASE_TIME + 2 * 60 * 60 * 1000)
    expect(mod.requestProactivity('heartbeat').allowed).toBe(true)
    vi.setSystemTime(BASE_TIME + 2 * 60 * 60 * 1000 + 1000)
    mod.syncProactivity(payload(BASE_TIME + 2 * 60 * 60 * 1000 + 500))

    vi.setSystemTime(BASE_TIME + 4 * 60 * 60 * 1000)
    const third = mod.requestProactivity('heartbeat')
    expect(third.allowed).toBe(false)
    expect(third.reason).toBe('ignored_downgrade')
  })
})
