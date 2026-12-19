import { describe, expect, it } from 'vitest'
import {
  adoptPersistedProactiveTimestamp,
  createDefaultProactiveConfig,
  createProactivityState,
  evaluateProactivityRequest,
  recordProactivityUserInteraction,
  sanitizeProactiveConfig,
  type ProactiveConfig,
  type ProactivitySignals,
} from '../../shared/proactivity'

const NO_SUPPRESSION: ProactivitySignals = {
  silentMode: false,
  focusActive: false,
  fullscreenActive: false,
}

function enabledConfig(overrides: Partial<ProactiveConfig> = {}): ProactiveConfig {
  const base = createDefaultProactiveConfig()
  return {
    ...base,
    enabled: true,
    ignoreDowngradeEnabled: false,
    ...overrides,
    quietHours: {
      ...base.quietHours,
      enabled: false,
      ...overrides.quietHours,
    },
    dailyLimits: {
      ...base.dailyLimits,
      ...overrides.dailyLimits,
    },
  }
}

describe('ProactivityGovernor 纯规则', () => {
  it('勿扰时段支持跨午夜并按时段边界生效', () => {
    const config = enabledConfig({
      quietHours: { enabled: true, start: '23:30', end: '07:30' },
    })
    const state = createProactivityState(new Date(2026, 0, 1, 12, 0).getTime())

    const beforeStart = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      new Date(2026, 0, 1, 23, 29).getTime(),
    )
    expect(beforeStart.decision.allowed).toBe(true)

    const inQuiet = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      new Date(2026, 0, 2, 1, 0).getTime(),
    )
    expect(inQuiet.decision).toMatchObject({ allowed: false, reason: 'quiet_hours' })

    const atEnd = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      new Date(2026, 0, 2, 7, 30).getTime(),
    )
    expect(atEnd.decision.allowed).toBe(true)
  })

  it('静默、专注、全屏分别拒绝，且非 AI 提示同样受抑制', () => {
    const config = enabledConfig()
    const state = createProactivityState(Date.now())
    const now = Date.now()

    expect(
      evaluateProactivityRequest(
        config,
        state,
        { ...NO_SUPPRESSION, silentMode: true },
        'heartbeat',
        now,
      ).decision,
    ).toMatchObject({ allowed: false, reason: 'silent' })
    expect(
      evaluateProactivityRequest(
        config,
        state,
        { ...NO_SUPPRESSION, focusActive: true },
        'weather',
        now,
      ).decision,
    ).toMatchObject({ allowed: false, reason: 'focus' })
    expect(
      evaluateProactivityRequest(
        config,
        state,
        { ...NO_SUPPRESSION, fullscreenActive: true },
        'overspend',
        now,
      ).decision,
    ).toMatchObject({ allowed: false, reason: 'fullscreen' })
  })

  it('主动问候开关只拒绝心跳/天气 AI 问候，不拦截误触类提示', () => {
    const config = enabledConfig({ enabled: false })
    const state = createProactivityState(Date.now())
    const now = Date.now()

    expect(
      evaluateProactivityRequest(config, state, NO_SUPPRESSION, 'heartbeat', now).decision,
    ).toMatchObject({ allowed: false, reason: 'disabled' })
    expect(
      evaluateProactivityRequest(config, state, NO_SUPPRESSION, 'weather', now).decision,
    ).toMatchObject({ allowed: false, reason: 'disabled' })
    expect(
      evaluateProactivityRequest(config, state, NO_SUPPRESSION, 'weather_suggestion', now)
        .decision,
    ).toMatchObject({ allowed: true })
  })

  it('每日上限按类别计数，天气粒子建议不占天气 AI 问候额度', () => {
    const config = enabledConfig({
      dailyLimits: { heartbeat: 3, weather: 1 },
    })
    const t0 = new Date(2026, 0, 1, 12, 0).getTime()
    let state = createProactivityState(t0)

    const first = evaluateProactivityRequest(config, state, NO_SUPPRESSION, 'weather', t0)
    expect(first.decision.allowed).toBe(true)
    state = first.state

    for (let index = 0; index < 3; index += 1) {
      const suggestion = evaluateProactivityRequest(
        config,
        state,
        NO_SUPPRESSION,
        'weather_suggestion',
        t0 + 1000,
      )
      expect(suggestion.decision.allowed).toBe(true)
      state = suggestion.state
    }
    expect(state.counts.weather).toBe(1)
    expect(state.counts.heartbeat).toBe(0)

    const second = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'weather',
      t0 + 2000,
    )
    expect(second.decision).toMatchObject({ allowed: false, reason: 'daily_limit' })
  })

  it('连续两次忽略后暂停 4 小时，用户交互会重置', () => {
    const config = enabledConfig({
      ignoreDowngradeEnabled: true,
      dailyLimits: { heartbeat: 5, weather: 5 },
    })
    const t0 = new Date(2026, 0, 1, 12, 0).getTime()
    let state = createProactivityState(t0)

    const first = evaluateProactivityRequest(config, state, NO_SUPPRESSION, 'heartbeat', t0)
    expect(first.decision.allowed).toBe(true)
    state = first.state

    const second = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      t0 + 60_000,
    )
    expect(second.decision.allowed).toBe(true)
    expect(second.state.ignoredStreak).toBe(1)
    state = second.state

    const third = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      t0 + 120_000,
    )
    expect(third.decision).toMatchObject({
      allowed: false,
      reason: 'ignored_downgrade',
    })
    expect(third.state.ignoredStreak).toBe(2)
    expect(third.state.ignorePauseUntil).toBe(t0 + 120_000 + 4 * 60 * 60 * 1000)

    const interacted = recordProactivityUserInteraction(third.state, t0 + 180_000)
    expect(interacted.ignoredStreak).toBe(0)
    expect(interacted.ignorePauseUntil).toBeNull()

    const afterInteraction = evaluateProactivityRequest(
      config,
      interacted,
      NO_SUPPRESSION,
      'heartbeat',
      t0 + 240_000,
    )
    expect(afterInteraction.decision.allowed).toBe(true)
  })

  it('尚未被评估的旧问候可被恢复并标记为已评估', () => {
    const state = createProactivityState(Date.now())
    const adopted = adoptPersistedProactiveTimestamp(state, 123456)
    expect(adopted.lastProactiveAt).toBe(123456)
    expect(adopted.lastEvaluatedProactiveAt).toBe(123456)
    expect(adopted.ignoredStreak).toBe(0)
  })

  it('每日上限按本地日期 0 点重置', () => {
    const config = enabledConfig({
      dailyLimits: { heartbeat: 1, weather: 2 },
    })
    const beforeMidnight = new Date(2026, 0, 1, 23, 59).getTime()
    let state = createProactivityState(beforeMidnight)

    const first = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      beforeMidnight,
    )
    expect(first.decision.allowed).toBe(true)
    state = first.state

    const blocked = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      new Date(2026, 0, 1, 23, 59, 30).getTime(),
    )
    expect(blocked.decision).toMatchObject({ allowed: false, reason: 'daily_limit' })

    const nextDay = new Date(2026, 0, 2, 0, 0).getTime()
    const afterReset = evaluateProactivityRequest(
      config,
      state,
      NO_SUPPRESSION,
      'heartbeat',
      nextDay,
    )
    expect(afterReset.decision.allowed).toBe(true)
    expect(afterReset.state.dayKey).toBe('2026-01-02')
    expect(afterReset.state.counts.heartbeat).toBe(1)
  })

  it('配置清洗对新旧结构都安全，不合法值回落默认', () => {
    const legacy = sanitizeProactiveConfig({ enabled: true })
    expect(legacy).toEqual({
      enabled: true,
      quietHours: { enabled: true, start: '23:30', end: '07:30' },
      dailyLimits: { heartbeat: 3, weather: 2 },
      ignoreDowngradeEnabled: true,
    })

    const invalid = sanitizeProactiveConfig({
      enabled: 'yes',
      quietHours: { enabled: 'no', start: '24:00', end: 'bad' },
      dailyLimits: { heartbeat: 0, weather: 99 },
      ignoreDowngradeEnabled: 1,
    })
    expect(invalid).toEqual({
      enabled: false,
      quietHours: { enabled: true, start: '23:30', end: '07:30' },
      dailyLimits: { heartbeat: 3, weather: 2 },
      ignoreDowngradeEnabled: true,
    })
  })
})
