import { ipcMain } from 'electron'
import log from 'electron-log/main'
import { IPC_CHANNELS, type ProactivitySyncPayload } from '../shared/ipc'
import {
  adoptPersistedProactiveTimestamp,
  createDefaultProactiveConfig,
  createProactivityState,
  evaluateProactivityRequest,
  isProactivityKind,
  recordProactivityUserInteraction,
  sanitizeProactiveConfig,
  type ProactiveConfig,
  type ProactivityDecision,
  type ProactivityKind,
  type ProactivitySignals,
  type ProactivityState,
} from '../shared/proactivity'
import { getFocusTimerState } from './focusTimer'
import { getFullscreenDetection } from './fullscreenDetector'

/**
 * ProactivityGovernor（Batch F）主进程运行态。
 *
 * 配置由渲染层设置同步；这里只维护本进程内的计数、连续忽略和暂停状态。
 * 每日计数按本地日期重置；越接近“拒绝所有行为”的逻辑越早短路。
 */

let config: ProactiveConfig = createDefaultProactiveConfig()
let state: ProactivityState = createProactivityState(Date.now())
let silentMode = false
let ipcRegistered = false
let lastFullscreenDegraded: boolean | null = null
let adoptedPersistedProactiveAtStartup = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return Math.max(0, Math.trunc(value))
}

function parseSyncPayload(raw: unknown): ProactivitySyncPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const silent = raw['silentMode']
  const lastActive = parseTimestamp(raw['lastActiveInteractionTime'])
  const lastProactive = parseTimestamp(raw['lastProactiveGreetingAt'])
  if (typeof silent !== 'boolean' || lastActive === null || lastProactive === null) {
    return null
  }
  return {
    proactive: sanitizeProactiveConfig(raw['proactive']),
    silentMode: silent,
    lastActiveInteractionTime: lastActive,
    lastProactiveGreetingAt: lastProactive,
  }
}

/** 只读：心跳/天气 AI 问候的总开关。 */
export function isHeartbeatEnabled(): boolean {
  return config.enabled
}

/** 供心跳 2 小时冷却使用；主进程内运行态。 */
export function getLastProactiveAt(): number {
  return state.lastProactiveAt ?? 0
}

/** 渲染层同步主动行为配置和抑制信号。 */
export function syncProactivity(raw: unknown): boolean {
  const payload = parseSyncPayload(raw)
  if (payload === null) {
    return false
  }
  config = payload.proactive
  silentMode = payload.silentMode
  state = recordProactivityUserInteraction(
    state,
    payload.lastActiveInteractionTime,
  )
  // 只在启动后的第一次同步恢复持久化问候时间；之后渲染层回传的只是同一次
  // 主动问候的较晚时间戳，不能覆盖主进程的 lastProactive/evaluated 状态。
  if (!adoptedPersistedProactiveAtStartup) {
    adoptedPersistedProactiveAtStartup = true
    state = adoptPersistedProactiveTimestamp(
      state,
      payload.lastProactiveGreetingAt,
    )
  }
  return true
}

function readSignals(): ProactivitySignals {
  const fullscreen = getFullscreenDetection()
  if (fullscreen.degraded !== lastFullscreenDegraded) {
    lastFullscreenDegraded = fullscreen.degraded
    if (fullscreen.degraded) {
      log.warn('[proactivity] fullscreen detection degraded; using Electron approximation', {
        source: fullscreen.source,
      })
    } else {
      log.info('[proactivity] fullscreen detection active', { source: fullscreen.source })
    }
  }
  return {
    silentMode,
    focusActive: getFocusTimerState().active,
    fullscreenActive: fullscreen.active,
  }
}

function logSuppressed(kind: ProactivityKind, decision: ProactivityDecision): void {
  // 只记录 kind/reason 与运行态计数；禁止写入标题、正文、URL、路径或插件文件名。
  log.info('[proactivity] suppressed', {
    kind,
    reason: decision.reason,
    category: decision.category,
    counts: { ...state.counts },
    ignoredStreak: state.ignoredStreak,
  })
}

export function requestProactivity(kind: ProactivityKind): ProactivityDecision {
  const evaluation = evaluateProactivityRequest(
    config,
    state,
    readSignals(),
    kind,
    Date.now(),
  )
  state = evaluation.state
  if (!evaluation.decision.allowed) {
    logSuppressed(kind, evaluation.decision)
  }
  return evaluation.decision
}

export function registerProactivityIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.proactivitySync, (_event, raw: unknown): boolean => {
    return syncProactivity(raw)
  })

  ipcMain.handle(
    IPC_CHANNELS.proactivityRequest,
    (_event, raw: unknown): ProactivityDecision => {
      if (!isProactivityKind(raw)) {
        log.info('[proactivity] suppressed', {
          kind: 'invalid',
          reason: 'invalid_request',
          category: null,
          counts: { ...state.counts },
          ignoredStreak: state.ignoredStreak,
        })
        return { allowed: false, reason: 'invalid_request', category: null }
      }
      return requestProactivity(raw)
    },
  )
}
