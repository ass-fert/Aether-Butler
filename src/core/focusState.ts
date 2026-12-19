import { useSyncExternalStore } from 'react'
import type { LocalCommandReceipt } from './localCommandExecutor'

/**
 * 专注 UI 的渲染层运行态（Batch F）。
 *
 * 主进程才是开始/取消/到点的权威；这里只镜像最近一次 focus:start 结果，
 * 在 focus:ended / cancel 时清空。不持久化，重启或刷新后不恢复。
 */

export interface FocusSessionState {
  startedAt: number
  endsAt: number
  minutes: number
}

type FocusListener = () => void

let session: FocusSessionState | null = null
const listeners = new Set<FocusListener>()

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error: unknown) {
      console.error(
        '[focusState] 订阅者抛错:',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}

export function getFocusSession(): FocusSessionState | null {
  return session
}

export function setFocusSession(next: FocusSessionState): void {
  if (
    session !== null &&
    session.startedAt === next.startedAt &&
    session.endsAt === next.endsAt &&
    session.minutes === next.minutes
  ) {
    return
  }
  session = next
  notify()
}

export function clearFocusSession(): void {
  if (session === null) {
    return
  }
  session = null
  notify()
}

export function subscribeFocusSession(listener: FocusListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useFocusSession(): FocusSessionState | null {
  return useSyncExternalStore(subscribeFocusSession, getFocusSession, getFocusSession)
}

/** 剩余时间显示为 mm:ss；过点后钳到 00:00，真正结束由主进程事件驱动。 */
export function formatFocusRemaining(endsAt: number, now: number): string {
  if (!Number.isFinite(endsAt) || !Number.isFinite(now)) {
    return '00:00'
  }
  const remainingMs = Math.max(0, endsAt - now)
  const totalSeconds = Math.floor(remainingMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export interface FocusEndedFeedback {
  receipt: LocalCommandReceipt
  ttsText: string
}

/** 主进程 focus:ended 到达后的固定回执和播报文案。 */
export function buildFocusEndedFeedback(
  id: string,
  minutes: number,
): FocusEndedFeedback {
  const safeMinutes = Math.max(1, Math.trunc(minutes))
  return {
    receipt: {
      id,
      kind: 'focus_ended',
      summary: `专注结束：已完成 ${String(safeMinutes)} 分钟`,
      tone: 'success',
      undoable: false,
      undone: false,
    },
    ttsText: `专注结束，已完成 ${String(safeMinutes)} 分钟`,
  }
}
