import { BrowserWindow, ipcMain, powerMonitor } from 'electron'
import log from 'electron-log/main'
import {
  HEARTBEAT_CHANNEL,
  IPC_CHANNELS,
  WEATHER_CONDITIONS,
  type HeartbeatTrigger,
  type HeartbeatTriggerType,
  type WeatherCondition,
  type WeatherResult,
} from '../shared/ipc'
import { HEARTBEAT_COOLDOWN_MS } from '../shared/proactivity'
import {
  getLastProactiveAt,
  isHeartbeatEnabled,
  requestProactivity,
} from './proactivityGovernor'

/**
 * 主动心跳（Sprint 8.3）。
 *
 * 主进程只负责「什么时候可以打扰」，不负责生成内容：
 * 判定通过后向渲染进程发 heartbeat:trigger，由渲染进程组装关怀 Prompt 并请求 AI。
 * 这样主进程不需要知道 AI 配置、语音状态或聊天记录，边界更干净。
 *
 * 三重触发条件（任意满足其一）：
 * 1. 系统空闲 ≥ 2 小时且窗口全部失焦；
 * 2. 每天 09:00 / 22:00（允许 5 分钟触发窗口，防止定时器被系统休眠拖慢而错过）；
 * 3. 天气从非恶劣突变为 Rain / Thunderstorm / Snow（由渲染进程上报天气）。
 *
 * Batch F：广播前先经 ProactivityGovernor 放行；2 小时冷却保留，但冷却不再单独
 * 决定是否打扰。被 Governor 拒绝时由它记录 suppressed 日志（不含用户内容）。
 */

/** 每分钟检查一次：足够覆盖 2 小时闲置与分钟级定时点 */
const CHECK_INTERVAL_MS = 60_000
/** 闲置阈值：2 小时 */
const IDLE_THRESHOLD_SECONDS = 2 * 60 * 60
/** 固定时间点允许的迟到窗口（分钟）：系统休眠导致定时器晚醒时不至于整天错过 */
const SCHEDULE_WINDOW_MINUTES = 5
/** 天气突变判定的数据新鲜度：超过 2 小时的上报不再当作「突然」 */
const WEATHER_FRESH_MS = 2 * 60 * 60 * 1000

const SCHEDULED_SLOTS: ReadonlyArray<{ hour: number; label: string }> = [
  { hour: 9, label: '现在是早上 9 点' },
  { hour: 22, label: '现在是晚上 10 点' },
]

/** 恶劣天气：只有从非恶劣转成这几类才算「突变」 */
const SEVERE_WEATHER: ReadonlySet<WeatherCondition> = new Set(['Rain', 'Thunderstorm', 'Snow'])

let timer: NodeJS.Timeout | null = null
let ipcRegistered = false
let lastWeather: WeatherResult | null = null
const firedSlots = new Set<string>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWeatherCondition(value: unknown): value is WeatherCondition {
  return typeof value === 'string' && WEATHER_CONDITIONS.some((condition) => condition === value)
}

/** 主进程只广播给还活着的窗口；没有窗口时视为没人可打扰 */
function broadcast(trigger: HeartbeatTrigger): boolean {
  let delivered = false
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(HEARTBEAT_CHANNEL, trigger)
      delivered = true
    }
  }
  return delivered
}

/** 任一窗口处于聚焦状态：说明用户可能正在看，闲置条件不成立 */
function hasFocusedWindow(): boolean {
  return BrowserWindow.getAllWindows().some((win) => !win.isDestroyed() && win.isFocused())
}

/**
 * 发送一次触发。返回是否真的发出去了。
 * 保持原有冷却与触发条件，但广播前必须经 Governor 放行；不允许时调用方保留
 * “今天还没打招呼”的状态，在冷却/抑制结束后的剩余窗口内再试。
 */
function triggerHeartbeat(type: HeartbeatTriggerType, detail: string): boolean {
  const now = Date.now()
  if (!isHeartbeatEnabled()) {
    return false
  }
  const lastProactiveAt = getLastProactiveAt()
  if (lastProactiveAt > 0 && now - lastProactiveAt < HEARTBEAT_COOLDOWN_MS) {
    log.info('[heartbeat] 冷却中，跳过本次触发:', type)
    return false
  }

  const kind = type === 'weather_changed' ? 'weather' : 'heartbeat'
  const decision = requestProactivity(kind)
  if (!decision.allowed) {
    // Governor 负责写 suppressed 日志（只含 kind/reason/计数，不含用户内容）。
    return false
  }

  const trigger: HeartbeatTrigger = { type, detail, at: now }
  if (!broadcast(trigger)) {
    return false
  }

  log.info('[heartbeat] 已发送主动问候触发:', type, detail)
  return true
}

function dateKey(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1)}-${String(date.getDate())}`
}

/** 清理非今天的槽位记录，防止 Set 无限增长 */
function pruneFiredSlots(today: string): void {
  for (const key of firedSlots) {
    if (!key.startsWith(`${today}#`)) {
      firedSlots.delete(key)
    }
  }
}

function checkScheduledSlot(now: Date): void {
  const minuteOfDay = now.getHours() * 60 + now.getMinutes()
  const today = dateKey(now)

  for (const slot of SCHEDULED_SLOTS) {
    const slotMinute = slot.hour * 60
    if (minuteOfDay < slotMinute || minuteOfDay > slotMinute + SCHEDULE_WINDOW_MINUTES) {
      continue
    }
    const key = `${today}#${String(slot.hour)}`
    if (firedSlots.has(key)) {
      continue
    }
    if (triggerHeartbeat('scheduled_time', `${slot.label}，可以主动关心一下主人`)) {
      firedSlots.add(key)
    }
  }

  pruneFiredSlots(today)
}

function checkIdle(now: Date): void {
  let idleSeconds = 0
  try {
    idleSeconds = powerMonitor.getSystemIdleTime()
  } catch (error: unknown) {
    log.warn(
      '[heartbeat] 读取系统空闲时间失败:',
      error instanceof Error ? error.message : String(error),
    )
    return
  }

  if (idleSeconds < IDLE_THRESHOLD_SECONDS || hasFocusedWindow()) {
    return
  }

  const minutes = Math.floor(idleSeconds / 60)
  if (triggerHeartbeat('idle_too_long', `主人已经 ${String(minutes)} 分钟没有操作电脑了`)) {
    // 本次已经触发；后续 2 小时由冷却拦住
    log.info('[heartbeat] 闲置触发:', now.toISOString(), minutes)
  }
}

function tick(): void {
  if (!isHeartbeatEnabled()) {
    return
  }
  const now = new Date()
  checkScheduledSlot(now)
  checkIdle(now)
}

function parseWeatherResult(raw: unknown): WeatherResult | null {
  if (!isRecord(raw)) {
    return null
  }
  const success = raw['success']
  const weather = raw['weather']
  const temp = raw['temp']
  const city = raw['city']
  const description = raw['description']
  const fetchedAt = raw['fetchedAt']

  if (typeof success !== 'boolean' || !isWeatherCondition(weather)) {
    return null
  }
  if (typeof temp !== 'number' || !Number.isFinite(temp)) {
    return null
  }
  if (typeof city !== 'string' || typeof description !== 'string') {
    return null
  }
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) {
    return null
  }
  return { success, weather, temp, city, description, fetchedAt }
}

function handleWeatherReport(raw: unknown): boolean {
  const result = parseWeatherResult(raw)
  if (result === null) {
    return false
  }

  // 失败结果不参与比较：避免网络抖一下把「雨」误判成「晴→雨」的突变
  if (!result.success) {
    return true
  }

  const previous = lastWeather
  lastWeather = result

  if (!isHeartbeatEnabled() || previous === null || !previous.success) {
    return true
  }
  if (Date.now() - previous.fetchedAt > WEATHER_FRESH_MS) {
    return true
  }
  if (previous.weather === result.weather) {
    return true
  }
  if (!SEVERE_WEATHER.has(result.weather)) {
    return true
  }

  triggerHeartbeat('weather_changed', `外面天气突然变成了${result.description}`)
  return true
}

/** 注册主动心跳 IPC；由 electron/ipc.ts 统一调用 */
export function registerHeartbeatIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(
    IPC_CHANNELS.heartbeatReportWeather,
    (_event, raw: unknown): boolean => handleWeatherReport(raw),
  )

}

export function initHeartbeat(): void {
  registerHeartbeatIpc()
  if (timer !== null) {
    return
  }
  timer = setInterval(tick, CHECK_INTERVAL_MS)
  // 心跳不应阻止进程退出；before-quit 里也会显式清理
  timer.unref()
  log.info('[heartbeat] 主进程心跳已启动（每分钟检查一次）')
}

/** 退出时清掉定时器，满足「关闭应用时自动清空定时器」 */
export function disposeHeartbeat(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

/** 只读：心跳定时器是否仍活跃。 */
export function isHeartbeatTimerActive(): boolean {
  return timer !== null
}
