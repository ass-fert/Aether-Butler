import { BrowserWindow, ipcMain, Notification } from 'electron'
import {
  IPC_CHANNELS,
  REMINDER_MISSED_CHANNEL,
  REMINDER_TRIGGERED_CHANNEL,
  type ReminderMissedItem,
  type ReminderMissedPayload,
  type ReminderTriggeredPayload,
} from '../shared/ipc'
import {
  getDatabaseStatus,
  listReminders,
  markReminderNotifiedRecord,
} from './db'
import {
  REMINDER_PRECISE_WINDOW_MS,
  getReminderEffectiveAt,
  selectDueReminders,
  selectMissedReminders,
  selectNextReminder,
} from './reminderSchedulerCore'

/**
 * 主进程提醒调度器（Batch C）。
 *
 * - 60s 轮询 + 24h 内最近一条精确 timeout；
 * - 启动首次检查补发错过提醒（5 分钟阈值）；
 * - 处理前先用条件 UPDATE 占用 notified_at，只有 changed=true 的条目才通知/广播；
 * - 静默不抑制系统通知（渲染层只控制 TTS）。
 */

const POLL_INTERVAL_MS = 60_000
const STARTUP_READY_TIMEOUT_MS = 10_000

let initialized = false
let running = false
let rendererReady = false
let ipcRegistered = false
let intervalTimer: NodeJS.Timeout | null = null
let preciseTimer: NodeJS.Timeout | null = null
let startupFallbackTimer: NodeJS.Timeout | null = null

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown'
}

function focusMainWindow(): void {
  const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed())
  if (win === undefined) {
    return
  }
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  win.focus()
}

function showSystemNotification(title: string): void {
  try {
    if (!Notification.isSupported()) {
      console.info('[reminder] 系统通知不可用，仅广播提醒事件')
      return
    }
    const notification = new Notification({
      title: '提醒',
      body: `到点了：${title}`,
    })
    notification.on('click', focusMainWindow)
    notification.show()
  } catch (error: unknown) {
    console.warn('[reminder] 系统通知失败:', errorName(error))
  }
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) {
      continue
    }
    try {
      win.webContents.send(channel, payload)
    } catch (error: unknown) {
      console.warn('[reminder] 广播失败:', errorName(error))
    }
  }
}

function broadcastTriggered(reminder: ReminderTriggeredPayload): void {
  broadcast(REMINDER_TRIGGERED_CHANNEL, reminder)
}

function broadcastMissed(items: readonly ReminderMissedItem[]): void {
  if (items.length === 0) {
    return
  }
  const payload: ReminderMissedPayload = { items: [...items] }
  broadcast(REMINDER_MISSED_CHANNEL, payload)
}

/**
 * 处理到点提醒。
 * markReminderNotifiedRecord 使用条件 UPDATE ... WHERE notified_at IS NULL；
 * changed 为 true 才表示本次调用抢到了处理权，避免轮询与 timeout 重复通知。
 */
function processDueReminders(now: number): void {
  const due = selectDueReminders(now, listReminders())
  for (const reminder of due) {
    let changed = false
    try {
      changed = markReminderNotifiedRecord({ id: reminder.id, notifiedAt: now }).changed
    } catch (error: unknown) {
      console.warn('[reminder] 标记到点提醒失败:', errorName(error))
      continue
    }
    if (!changed) {
      continue
    }
    showSystemNotification(reminder.title)
    broadcastTriggered({
      id: reminder.id,
      title: reminder.title,
      dueAt: reminder.dueAt,
    })
  }
}

/** 启动首次检查：错过聚合 + 正常到点（启动前 5 分钟内） */
function runStartupCycle(now: number): void {
  const missed = selectMissedReminders(now, listReminders())
  const items: ReminderMissedItem[] = []
  for (const reminder of missed) {
    let changed = false
    try {
      changed = markReminderNotifiedRecord({ id: reminder.id, notifiedAt: now }).changed
    } catch (error: unknown) {
      console.warn('[reminder] 标记错过提醒失败:', errorName(error))
      continue
    }
    if (changed) {
      items.push({ id: reminder.id, title: reminder.title, dueAt: reminder.dueAt })
    }
  }
  broadcastMissed(items)
  processDueReminders(now)
  schedulePreciseTimer(now)
}

function schedulePreciseTimer(now: number): void {
  if (preciseTimer !== null) {
    clearTimeout(preciseTimer)
    preciseTimer = null
  }
  if (!running) {
    return
  }
  const next = selectNextReminder(now, listReminders())
  if (next === null) {
    return
  }
  const delay = Math.max(
    0,
    Math.min(getReminderEffectiveAt(next) - now, REMINDER_PRECISE_WINDOW_MS),
  )
  preciseTimer = setTimeout(() => {
    preciseTimer = null
    if (running) {
      runScheduledCycle()
    }
  }, delay)
}

function runScheduledCycle(): void {
  if (!running) {
    return
  }
  const now = Date.now()
  try {
    processDueReminders(now)
  } catch (error: unknown) {
    console.warn('[reminder] 轮询检查失败:', errorName(error))
  }
  try {
    schedulePreciseTimer(now)
  } catch (error: unknown) {
    console.warn('[reminder] 重排精确定时器失败:', errorName(error))
  }
}

function startScheduler(): void {
  if (running) {
    return
  }
  if (!getDatabaseStatus().ok) {
    console.error('[reminder] 数据库不可用，提醒调度器不启动')
    return
  }
  running = true
  if (startupFallbackTimer !== null) {
    clearTimeout(startupFallbackTimer)
    startupFallbackTimer = null
  }
  try {
    runStartupCycle(Date.now())
  } catch (error: unknown) {
    console.warn('[reminder] 启动检查失败:', errorName(error))
  }
  intervalTimer = setInterval(runScheduledCycle, POLL_INTERVAL_MS)
}

/** 渲染层迁移完旧提醒后调用；若调度器尚未初始化，先记住标志 */
export function notifyReminderRendererReady(): void {
  rendererReady = true
  if (!initialized || running) {
    return
  }
  if (!getDatabaseStatus().ok) {
    return
  }
  startScheduler()
}

/** 注册提醒启动就绪 IPC；由 electron/ipc.ts 统一调用 */
export function registerReminderSchedulerIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true
  ipcMain.handle(IPC_CHANNELS.remindersStartupReady, (): boolean => {
    notifyReminderRendererReady()
    return true
  })
}

/** 主进程创建窗口后调用；等渲染层 ready 或 10s 超时后开始首次检查 */
export function initReminderScheduler(): void {
  if (initialized) {
    return
  }
  initialized = true
  if (!getDatabaseStatus().ok) {
    console.error('[reminder] 数据库不可用，提醒调度器不启动')
    return
  }
  if (rendererReady) {
    startScheduler()
    return
  }
  startupFallbackTimer = setTimeout(() => {
    startupFallbackTimer = null
    if (initialized && !running) {
      startScheduler()
    }
  }, STARTUP_READY_TIMEOUT_MS)
}

/** before-quit：清 interval、精确 timeout 与启动兜底 timeout */
export function disposeReminderScheduler(): void {
  if (intervalTimer !== null) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
  if (preciseTimer !== null) {
    clearTimeout(preciseTimer)
    preciseTimer = null
  }
  if (startupFallbackTimer !== null) {
    clearTimeout(startupFallbackTimer)
    startupFallbackTimer = null
  }
  running = false
  initialized = false
  rendererReady = false
}
