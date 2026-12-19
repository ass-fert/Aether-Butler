/**
 * 主动行为治理（Batch F）。
 *
 * 这个模块只包含类型、默认值与纯规则，不依赖 Electron。
 * 主进程持有运行态并调用 evaluateProactivityRequest；渲染层共享配置类型。
 * 所有时间规则使用本地时间（勿扰时段、每日上限按本地日期）。
 */

export type ProactivityKind =
  | 'heartbeat'
  | 'weather'
  | 'weather_suggestion'
  | 'overspend'
  | 'plugin_message'
  | 'media_comment'
  | 'interaction_invite'

/** 只有 AI 主动问候类参与连续忽略、每日上限和心跳冷却。 */
export type ProactivityCategory = 'heartbeat' | 'weather'

export type ProactivityDenialReason =
  | 'disabled'
  | 'quiet_hours'
  | 'silent'
  | 'focus'
  | 'fullscreen'
  | 'ignored_downgrade'
  | 'daily_limit'
  | 'invalid_request'

export const PROACTIVITY_DENIAL_REASONS: readonly ProactivityDenialReason[] = [
  'disabled',
  'quiet_hours',
  'silent',
  'focus',
  'fullscreen',
  'ignored_downgrade',
  'daily_limit',
  'invalid_request',
]

export interface ProactiveQuietHours {
  enabled: boolean
  /** 本地时间 HH:mm */
  start: string
  /** 本地时间 HH:mm */
  end: string
}

export interface ProactiveDailyLimits {
  heartbeat: number
  weather: number
}

export interface ProactiveConfig {
  /** 现有「主动问候」总开关；只控制 AI 主动问候类，不控制误触类提示。 */
  enabled: boolean
  quietHours: ProactiveQuietHours
  dailyLimits: ProactiveDailyLimits
  ignoreDowngradeEnabled: boolean
}

export const PROACTIVITY_KINDS: readonly ProactivityKind[] = [
  'heartbeat',
  'weather',
  'weather_suggestion',
  'overspend',
  'plugin_message',
  'media_comment',
  'interaction_invite',
]

export const DEFAULT_QUIET_HOURS: Readonly<ProactiveQuietHours> = {
  enabled: true,
  start: '23:30',
  end: '07:30',
}

export const DEFAULT_DAILY_LIMITS: Readonly<ProactiveDailyLimits> = {
  heartbeat: 3,
  weather: 2,
}

export const MIN_DAILY_LIMIT = 1
export const MAX_DAILY_LIMIT = 20
/** 连续忽略达到 N 次后暂停；降频开关可关闭。 */
export const IGNORE_DOWNGRADE_THRESHOLD = 2
export const IGNORE_PAUSE_MS = 4 * 60 * 60 * 1000
/** 心跳原有 2 小时冷却保留。 */
export const HEARTBEAT_COOLDOWN_MS = 2 * 60 * 60 * 1000

export interface ProactivitySignals {
  silentMode: boolean
  focusActive: boolean
  fullscreenActive: boolean
}

export interface ProactivityState {
  /** 本地日期 YYYY-MM-DD；跨日重置 counts。 */
  dayKey: string
  counts: Record<ProactivityCategory, number>
  /** 最近一次实际放行的 AI 主动问候时间；未发送过为 null。 */
  lastProactiveAt: number | null
  /** 已用于评估“是否被忽略”的最近问候时间，防止同一问候重复计数。 */
  lastEvaluatedProactiveAt: number | null
  ignoredStreak: number
  ignorePauseUntil: number | null
  lastUserInteractionAt: number
}

export interface ProactivityDecision {
  allowed: boolean
  reason: ProactivityDenialReason | null
  category: ProactivityCategory | null
}

export interface ProactivityEvaluation {
  decision: ProactivityDecision
  state: ProactivityState
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function pickLimit(value: unknown, fallback: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_DAILY_LIMIT ||
    value > MAX_DAILY_LIMIT
  ) {
    return fallback
  }
  return value
}

export function isProactivityKind(value: unknown): value is ProactivityKind {
  return (
    typeof value === 'string' &&
    PROACTIVITY_KINDS.some((kind) => kind === value)
  )
}

export function isProactivityDenialReason(
  value: unknown,
): value is ProactivityDenialReason {
  return (
    typeof value === 'string' &&
    PROACTIVITY_DENIAL_REASONS.some((reason) => reason === value)
  )
}

export function proactivityCategory(kind: ProactivityKind): ProactivityCategory | null {
  if (kind === 'heartbeat') {
    return 'heartbeat'
  }
  if (kind === 'weather') {
    return 'weather'
  }
  return null
}

export function createDefaultProactiveConfig(): ProactiveConfig {
  return {
    enabled: false,
    quietHours: { ...DEFAULT_QUIET_HOURS },
    dailyLimits: { ...DEFAULT_DAILY_LIMITS },
    ignoreDowngradeEnabled: true,
  }
}

export function isClockTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)
  )
}

/**
 * 兼容旧存档和 IPC 输入。旧 proactive 只有 enabled，其余字段全部回落默认值。
 */
export function sanitizeProactiveConfig(raw: unknown): ProactiveConfig {
  const defaults = createDefaultProactiveConfig()
  if (!isRecord(raw)) {
    return defaults
  }

  const quietRaw = raw['quietHours']
  const quietRecord = isRecord(quietRaw) ? quietRaw : {}
  const limitsRaw = raw['dailyLimits']
  const limitsRecord = isRecord(limitsRaw) ? limitsRaw : {}

  return {
    enabled: pickBoolean(raw['enabled'], defaults.enabled),
    quietHours: {
      enabled: pickBoolean(quietRecord['enabled'], defaults.quietHours.enabled),
      start: isClockTime(quietRecord['start'])
        ? quietRecord['start']
        : defaults.quietHours.start,
      end: isClockTime(quietRecord['end'])
        ? quietRecord['end']
        : defaults.quietHours.end,
    },
    dailyLimits: {
      heartbeat: pickLimit(limitsRecord['heartbeat'], defaults.dailyLimits.heartbeat),
      weather: pickLimit(limitsRecord['weather'], defaults.dailyLimits.weather),
    },
    ignoreDowngradeEnabled: pickBoolean(
      raw['ignoreDowngradeEnabled'],
      defaults.ignoreDowngradeEnabled,
    ),
  }
}

function parseClockMinutes(value: string): number | null {
  if (!isClockTime(value)) {
    return null
  }
  const [hoursPart, minutesPart] = value.split(':')
  const hours = Number(hoursPart)
  const minutes = Number(minutesPart)
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) {
    return null
  }
  return hours * 60 + minutes
}

/** 勿扰时段；start === end 视为未配置（不是全天勿扰）。 */
export function isWithinQuietHours(quietHours: ProactiveQuietHours, now: number): boolean {
  if (!quietHours.enabled) {
    return false
  }
  const start = parseClockMinutes(quietHours.start)
  const end = parseClockMinutes(quietHours.end)
  if (start === null || end === null || start === end) {
    return false
  }
  const date = new Date(now)
  if (Number.isNaN(date.getTime())) {
    return false
  }
  const current = date.getHours() * 60 + date.getMinutes()
  if (start < end) {
    return current >= start && current < end
  }
  return current >= start || current < end
}

export function localDayKey(now: number): string {
  const date = new Date(now)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${String(year)}-${month}-${day}`
}

export function createProactivityState(now: number, lastUserInteractionAt = 0): ProactivityState {
  return {
    dayKey: localDayKey(now),
    counts: { heartbeat: 0, weather: 0 },
    lastProactiveAt: null,
    lastEvaluatedProactiveAt: null,
    ignoredStreak: 0,
    ignorePauseUntil: null,
    lastUserInteractionAt: Math.max(0, Math.trunc(lastUserInteractionAt)),
  }
}

function resetDailyCountsIfNeeded(state: ProactivityState, now: number): ProactivityState {
  const dayKey = localDayKey(now)
  if (state.dayKey === dayKey) {
    return state
  }
  return {
    ...state,
    dayKey,
    counts: { heartbeat: 0, weather: 0 },
  }
}

/**
 * 用户真实交互：刷新时间；若发生在最近一次主动问候之后，重置忽略/暂停。
 * 传入的 at 不是递增时保持原状态，避免旧事件乱序覆盖。
 */
export function recordProactivityUserInteraction(
  state: ProactivityState,
  at: number,
): ProactivityState {
  const timestamp = Number.isFinite(at) ? Math.max(0, Math.trunc(at)) : 0
  if (timestamp <= state.lastUserInteractionAt) {
    return state
  }
  const respondedToLastProactive =
    state.lastProactiveAt !== null && timestamp > state.lastProactiveAt
  const next: ProactivityState = {
    ...state,
    lastUserInteractionAt: timestamp,
  }
  if (respondedToLastProactive) {
    next.ignoredStreak = 0
    next.ignorePauseUntil = null
  }
  return next
}

/**
 * 从持久化的“上次主动问候”恢复主进程运行态。
 * 只认比主进程已有值更新的时间，并标记为已评估，避免升级/重启后把旧问候重复算作忽略。
 */
export function adoptPersistedProactiveTimestamp(
  state: ProactivityState,
  at: number,
): ProactivityState {
  const timestamp = Number.isFinite(at) ? Math.max(0, Math.trunc(at)) : 0
  if (timestamp <= 0) {
    return state
  }
  if (state.lastProactiveAt !== null && state.lastProactiveAt >= timestamp) {
    return state
  }
  return {
    ...state,
    lastProactiveAt: timestamp,
    lastEvaluatedProactiveAt: timestamp,
    ignoredStreak: 0,
    ignorePauseUntil: null,
  }
}

function evaluateIgnoredState(
  config: ProactiveConfig,
  state: ProactivityState,
  now: number,
): ProactivityState {
  let next = state
  const lastProactiveAt = next.lastProactiveAt
  if (lastProactiveAt !== null && lastProactiveAt !== next.lastEvaluatedProactiveAt) {
    const wasIgnored = next.lastUserInteractionAt <= lastProactiveAt
    const ignoredStreak = wasIgnored ? next.ignoredStreak + 1 : 0
    next = {
      ...next,
      lastEvaluatedProactiveAt: lastProactiveAt,
      ignoredStreak,
    }
    if (config.ignoreDowngradeEnabled && wasIgnored) {
      if (ignoredStreak >= IGNORE_DOWNGRADE_THRESHOLD) {
        next.ignorePauseUntil = now + IGNORE_PAUSE_MS
      }
    } else if (!wasIgnored || !config.ignoreDowngradeEnabled) {
      next.ignorePauseUntil = null
    }
  }
  if (!config.ignoreDowngradeEnabled) {
    next = { ...next, ignorePauseUntil: null }
  }
  return next
}

/**
 * 纯放行判定。不会修改传入的 state；返回新的 state 与 decision。
 * 顺序：开关 → 勿扰 → 静默 → 专注 → 全屏 → 忽略降频 → 每日上限。
 */
export function evaluateProactivityRequest(
  config: ProactiveConfig,
  state: ProactivityState,
  signals: ProactivitySignals,
  kind: ProactivityKind,
  now: number,
): ProactivityEvaluation {
  let next = resetDailyCountsIfNeeded(state, now)
  const category = proactivityCategory(kind)

  const deny = (reason: ProactivityDenialReason): ProactivityEvaluation => ({
    decision: { allowed: false, reason, category },
    state: next,
  })

  if (category !== null && !config.enabled) {
    return deny('disabled')
  }
  if (isWithinQuietHours(config.quietHours, now)) {
    return deny('quiet_hours')
  }
  if (signals.silentMode) {
    return deny('silent')
  }
  if (signals.focusActive) {
    return deny('focus')
  }
  if (signals.fullscreenActive) {
    return deny('fullscreen')
  }

  if (category === null) {
    return {
      decision: { allowed: true, reason: null, category: null },
      state: next,
    }
  }

  next = evaluateIgnoredState(config, next, now)
  if (
    config.ignoreDowngradeEnabled &&
    next.ignorePauseUntil !== null &&
    now < next.ignorePauseUntil
  ) {
    return {
      decision: { allowed: false, reason: 'ignored_downgrade', category },
      state: next,
    }
  }

  if (next.counts[category] >= config.dailyLimits[category]) {
    return {
      decision: { allowed: false, reason: 'daily_limit', category },
      state: next,
    }
  }

  next = {
    ...next,
    counts: {
      ...next.counts,
      [category]: next.counts[category] + 1,
    },
    lastProactiveAt: now,
  }

  return {
    decision: { allowed: true, reason: null, category },
    state: next,
  }
}
