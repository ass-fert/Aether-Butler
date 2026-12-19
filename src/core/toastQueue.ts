import { useSyncExternalStore } from 'react'

/**
 * 全局 Toast 队列（Batch G）。
 *
 * 只存在于渲染进程内存：最多 3 条可见，其余 FIFO 等待；不持久化。
 * 可见 Toast 从进入界面开始计时，自动关闭后立即补位。
 */

export type ToastTone = 'info' | 'success' | 'warning' | 'error'

export interface ToastInput {
  tone: ToastTone
  message: string
  durationMs?: number
}

export interface ToastItem {
  id: string
  tone: ToastTone
  message: string
  durationMs: number
  createdAt: number
}

export const MAX_VISIBLE_TOASTS = 3
export const DEFAULT_TOAST_DURATION_MS = 3000
export const ERROR_TOAST_DURATION_MS = 5000

const listeners = new Set<() => void>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
let visible: ToastItem[] = []
let pending: ToastItem[] = []
let nextId = 1

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function defaultToastDurationMs(tone: ToastTone): number {
  return tone === 'warning' || tone === 'error'
    ? ERROR_TOAST_DURATION_MS
    : DEFAULT_TOAST_DURATION_MS
}

function resolveDuration(tone: ToastTone, durationMs: number | undefined): number {
  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    return Math.max(0, durationMs)
  }
  return defaultToastDurationMs(tone)
}

function schedule(id: string, durationMs: number): void {
  const timer = setTimeout(() => {
    timers.delete(id)
    dismissToast(id)
  }, durationMs)
  timers.set(id, timer)
}

function clearTimer(id: string): void {
  const timer = timers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(id)
  }
}

function removePending(id: string): boolean {
  const index = pending.findIndex((item) => item.id === id)
  if (index < 0) {
    return false
  }
  pending = [...pending.slice(0, index), ...pending.slice(index + 1)]
  return true
}

function promotePending(): void {
  while (visible.length < MAX_VISIBLE_TOASTS && pending.length > 0) {
    const next = pending[0]
    pending = pending.slice(1)
    visible = [...visible, next]
    schedule(next.id, next.durationMs)
  }
}

/** 新增一条 Toast；最多 3 条可见。返回内部 id 供需要时手动关闭。 */
export function showToast(input: ToastInput): string {
  nextId += 1
  const item: ToastItem = {
    id: `toast-${String(nextId)}`,
    tone: input.tone,
    message: input.message,
    durationMs: resolveDuration(input.tone, input.durationMs),
    createdAt: Date.now(),
  }

  if (visible.length < MAX_VISIBLE_TOASTS) {
    visible = [...visible, item]
    schedule(item.id, item.durationMs)
  } else {
    pending = [...pending, item]
  }
  notify()
  return item.id
}

/** 手动或计时器关闭；若队列中有等待项，立即补位。 */
export function dismissToast(id: string): void {
  const index = visible.findIndex((item) => item.id === id)
  if (index < 0) {
    if (removePending(id)) {
      notify()
    }
    return
  }
  clearTimer(id)
  visible = [...visible.slice(0, index), ...visible.slice(index + 1)]
  promotePending()
  notify()
}

export function getToastSnapshot(): readonly ToastItem[] {
  return visible
}

export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useToastQueue(): readonly ToastItem[] {
  return useSyncExternalStore(subscribeToasts, getToastSnapshot, getToastSnapshot)
}

/** 仅供测试：清空队列与计时器。 */
export function resetToastQueueForTests(): void {
  for (const timer of timers.values()) {
    clearTimeout(timer)
  }
  timers.clear()
  visible = []
  pending = []
  nextId = 0
  notify()
}
