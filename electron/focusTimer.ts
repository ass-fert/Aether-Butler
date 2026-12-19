import { BrowserWindow, ipcMain, Notification } from 'electron'
import {
  FOCUS_ENDED_CHANNEL,
  IPC_CHANNELS,
  type FocusCancelResult,
  type FocusEndedPayload,
  type FocusStartResult,
} from '../shared/ipc'

/**
 * 专注计时（Batch B 最小实现）。
 *
 * - 主进程保存 startedAt / endsAt / minutes 与一次性定时器；
 * - 新专注会取消旧专注并替换；取消/退出只清定时器，不发通知；
 * - 到点：Notification 可用则发系统通知，不可用只写日志；随后向所有窗口广播 focus:ended；
 * - 不持久化，重启不恢复；专注到点系统通知不受 silentMode 影响（静默是渲染层 TTS/主动问候门禁）。
 */

const MIN_FOCUS_MINUTES = 1
const MAX_FOCUS_MINUTES = 180
const MINUTE_MS = 60_000

interface ActiveFocus {
  startedAt: number
  endsAt: number
  minutes: number
  timer: NodeJS.Timeout | null
}

let activeFocus: ActiveFocus | null = null
let ipcRegistered = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMinutes(raw: unknown): number | null {
  if (!isRecord(raw)) {
    return null
  }
  const minutes = raw['minutes']
  if (
    typeof minutes !== 'number' ||
    !Number.isInteger(minutes) ||
    minutes < MIN_FOCUS_MINUTES ||
    minutes > MAX_FOCUS_MINUTES
  ) {
    return null
  }
  return minutes
}

function broadcastEnded(payload: FocusEndedPayload): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) {
      continue
    }
    try {
      win.webContents.send(FOCUS_ENDED_CHANNEL, payload)
    } catch (error: unknown) {
      console.warn('[focus] 广播 focus:ended 失败:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

function notifyEnded(minutes: number): void {
  try {
    if (!Notification.isSupported()) {
      console.info('[focus] 系统通知不可用，跳过通知（仅广播 focus:ended）')
      return
    }
    new Notification({
      title: '专注结束',
      body: `已完成 ${String(minutes)} 分钟专注`,
    }).show()
  } catch (error: unknown) {
    console.warn('[focus] 系统通知失败:', error instanceof Error ? error.name : 'unknown')
  }
}

function finishFocus(session: ActiveFocus): void {
  if (activeFocus !== session) {
    return
  }
  activeFocus = null
  session.timer = null
  const endedAt = Date.now()
  const payload: FocusEndedPayload = {
    startedAt: session.startedAt,
    endedAt,
    minutes: session.minutes,
  }
  console.info('[focus] 专注结束:', session.minutes, '分钟')
  notifyEnded(session.minutes)
  broadcastEnded(payload)
}

function cancelActiveFocus(): boolean {
  if (activeFocus === null) {
    return false
  }
  if (activeFocus.timer !== null) {
    clearTimeout(activeFocus.timer)
    activeFocus.timer = null
  }
  activeFocus = null
  return true
}

function startFocus(raw: unknown): FocusStartResult {
  const minutes = parseMinutes(raw)
  if (minutes === null) {
    return { ok: false, message: '专注时长必须是 1 到 180 分钟的整数。' }
  }

  // 新专注替换旧专注：取消旧定时器，不发送旧会话的完成通知
  cancelActiveFocus()

  const startedAt = Date.now()
  const endsAt = startedAt + minutes * MINUTE_MS
  const session: ActiveFocus = { startedAt, endsAt, minutes, timer: null }
  session.timer = setTimeout(() => {
    finishFocus(session)
  }, minutes * MINUTE_MS)
  activeFocus = session
  console.info('[focus] 专注开始:', minutes, '分钟')
  return { ok: true, startedAt, endsAt, minutes }
}

/** 注册 focus IPC；由 electron/ipc.ts 的 registerIpcHandlers 统一调用 */
export function registerFocusIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.focusStart, (_event, raw: unknown): FocusStartResult => {
    return startFocus(raw)
  })

  ipcMain.handle(IPC_CHANNELS.focusCancel, (): FocusCancelResult => {
    return { ok: true, cancelled: cancelActiveFocus() }
  })
}

/** 退出时清掉定时器；与其它主进程清理一起在 before-quit 调用 */
export function disposeFocusTimer(): void {
  cancelActiveFocus()
}

export interface FocusTimerState {
  active: boolean
  timerActive: boolean
}

/** 只读：当前专注与定时器是否仍活跃，不包含专注标题等用户内容。 */
export function getFocusTimerState(): FocusTimerState {
  return {
    active: activeFocus !== null,
    timerActive: activeFocus !== null && activeFocus.timer !== null,
  }
}
