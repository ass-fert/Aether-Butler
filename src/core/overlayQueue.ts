import { useSyncExternalStore } from 'react'

/**
 * 左下角即时提示浮层的内存队列（Batch G）。
 *
 * - 最多 2 条可见，其余 FIFO 等待；
 * - info/success 默认 6 秒后缩成胶囊（不自动消失）；warning/error 默认不自动收起；
 * - 悬停/聚焦暂停计时；程序化或用户关闭时触发 onDismiss；
 * - 同 id 再次推送整体替换（含 actions / onDismiss），回调不持久化。
 */

export type OverlayTone = 'info' | 'success' | 'warning' | 'error'
export type OverlayActionTone = 'default' | 'primary' | 'danger'

export interface OverlayAction {
  id: string
  label: string
  tone?: OverlayActionTone
  onSelect: () => void
}

export interface OverlayInput {
  id: string
  kind: string
  title: string
  detail?: string
  tone: OverlayTone
  /** 省略时 info/success=6000，warning/error=不自动收起；显式 0 也视为关闭计时。 */
  autoCollapseMs?: number
  dismissible: boolean
  actions?: readonly OverlayAction[]
  onDismiss?: () => void
}

export interface OverlayItem {
  id: string
  kind: string
  title: string
  detail?: string
  tone: OverlayTone
  autoCollapseMs: number | null
  dismissible: boolean
  actions: readonly OverlayAction[]
  onDismiss?: () => void
  collapsed: boolean
  /** 同 id 更新时自增；组件用它判断内容是否变化、是否需要重新测量溢出。 */
  revision: number
}

export const MAX_VISIBLE_OVERLAYS = 2
export const DEFAULT_OVERLAY_COLLAPSE_MS = 6000

const listeners = new Set<() => void>()
const timers = new Map<
  string,
  {
    remainingMs: number
    expiresAt: number
    timeoutId: ReturnType<typeof setTimeout> | null
  }
>()
const paused = new Set<string>()

let visible: OverlayItem[] = []
let pending: OverlayItem[] = []
let nextRevision = 0

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function resolveOverlayAutoCollapseMs(
  tone: OverlayTone,
  autoCollapseMs: number | undefined,
): number | null {
  if (autoCollapseMs !== undefined) {
    return Number.isFinite(autoCollapseMs) && autoCollapseMs > 0
      ? autoCollapseMs
      : null
  }
  return tone === 'info' || tone === 'success'
    ? DEFAULT_OVERLAY_COLLAPSE_MS
    : null
}

function cloneItem(input: OverlayInput): OverlayItem {
  nextRevision += 1
  return {
    id: input.id,
    kind: input.kind,
    title: input.title,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    tone: input.tone,
    autoCollapseMs: resolveOverlayAutoCollapseMs(
      input.tone,
      input.autoCollapseMs,
    ),
    dismissible: input.dismissible,
    actions: input.actions ?? [],
    ...(input.onDismiss === undefined ? {} : { onDismiss: input.onDismiss }),
    collapsed: false,
    revision: nextRevision,
  }
}

function startTimer(id: string): void {
  const timer = timers.get(id)
  if (timer === undefined || timer.timeoutId !== null || paused.has(id)) {
    return
  }
  timer.expiresAt = Date.now() + timer.remainingMs
  timer.timeoutId = setTimeout(() => {
    const current = timers.get(id)
    if (current !== timer) {
      return
    }
    timers.delete(id)
    const item = visible.find((candidate) => candidate.id === id)
    if (item === undefined || item.collapsed) {
      return
    }
    visible = visible.map((candidate) =>
      candidate.id === id ? { ...candidate, collapsed: true } : candidate,
    )
    notify()
  }, timer.remainingMs)
}

function ensureTimer(item: OverlayItem): void {
  clearTimer(item.id)
  if (item.collapsed || item.autoCollapseMs === null) {
    return
  }
  timers.set(item.id, {
    remainingMs: item.autoCollapseMs,
    expiresAt: 0,
    timeoutId: null,
  })
  startTimer(item.id)
}

function clearTimer(id: string): void {
  const timer = timers.get(id)
  if (timer === undefined) {
    return
  }
  if (timer.timeoutId !== null) {
    clearTimeout(timer.timeoutId)
  }
  timers.delete(id)
}

function promotePending(): void {
  while (visible.length < MAX_VISIBLE_OVERLAYS && pending.length > 0) {
    const next = pending[0]
    pending = pending.slice(1)
    visible = [...visible, next]
    ensureTimer(next)
  }
}

function invokeOnDismiss(item: OverlayItem): void {
  if (item.onDismiss === undefined) {
    return
  }
  try {
    item.onDismiss()
  } catch {
    // 回调来自界面层，失败不应破坏队列
  }
}

/** 新增或同 id 替换；可见项保持原位，替换后重置为展开态。 */
export function pushOverlay(input: OverlayInput): void {
  const item = cloneItem(input)

  const visibleIndex = visible.findIndex((candidate) => candidate.id === input.id)
  if (visibleIndex >= 0) {
    clearTimer(input.id)
    visible = visible.map((candidate, index) =>
      index === visibleIndex ? item : candidate,
    )
    ensureTimer(item)
    notify()
    return
  }

  const pendingIndex = pending.findIndex((candidate) => candidate.id === input.id)
  if (pendingIndex >= 0) {
    pending = pending.map((candidate, index) =>
      index === pendingIndex ? item : candidate,
    )
    notify()
    return
  }

  if (visible.length < MAX_VISIBLE_OVERLAYS) {
    visible = [...visible, item]
    ensureTimer(item)
  } else {
    pending = [...pending, item]
  }
  notify()
}

/** 关闭浮层；用户点 X 和程序化 dismiss 都走这里，并触发 onDismiss。 */
export function dismissOverlay(id: string): void {
  const index = visible.findIndex((item) => item.id === id)
  if (index < 0) {
    const pendingIndex = pending.findIndex((item) => item.id === id)
    if (pendingIndex >= 0) {
      const [removed] = pending.slice(pendingIndex, pendingIndex + 1)
      pending = [...pending.slice(0, pendingIndex), ...pending.slice(pendingIndex + 1)]
      notify()
      invokeOnDismiss(removed)
    }
    return
  }

  const removed = visible[index]
  clearTimer(id)
  paused.delete(id)
  visible = [...visible.slice(0, index), ...visible.slice(index + 1)]
  promotePending()
  notify()
  invokeOnDismiss(removed)
}

/** 展开/收起浮层；展开时按完整 autoCollapseMs 重新计时。 */
export function setOverlayCollapsed(id: string, collapsed: boolean): void {
  const index = visible.findIndex((item) => item.id === id)
  if (index < 0) {
    return
  }
  const current = visible[index]
  if (current.collapsed === collapsed) {
    return
  }
  const next = { ...current, collapsed }
  visible = visible.map((item, itemIndex) => (itemIndex === index ? next : item))
  clearTimer(id)
  if (!collapsed) {
    ensureTimer(next)
  }
  notify()
}

/** 组件在 pointerenter/leave 与 focusin/out 变化时调用；悬停或聚焦任一为真即暂停。 */
export function setOverlayPaused(id: string, isPaused: boolean): void {
  if (!visible.some((item) => item.id === id)) {
    return
  }
  if (isPaused) {
    paused.add(id)
    const timer = timers.get(id)
    if (timer !== undefined && timer.timeoutId !== null) {
      timer.remainingMs = Math.max(0, timer.expiresAt - Date.now())
      clearTimeout(timer.timeoutId)
      timer.timeoutId = null
    }
    return
  }

  paused.delete(id)
  const timer = timers.get(id)
  if (timer !== undefined && timer.timeoutId === null) {
    startTimer(id)
  }
}

export function getOverlaySnapshot(): readonly OverlayItem[] {
  return visible
}

export function subscribeOverlays(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useOverlayQueue(): readonly OverlayItem[] {
  return useSyncExternalStore(subscribeOverlays, getOverlaySnapshot, getOverlaySnapshot)
}

/** 仅测试：清空队列、计时器与暂停状态。 */
export function resetOverlayQueueForTests(): void {
  for (const timer of timers.values()) {
    if (timer.timeoutId !== null) {
      clearTimeout(timer.timeoutId)
    }
  }
  timers.clear()
  paused.clear()
  visible = []
  pending = []
  nextRevision = 0
  notify()
}

/** 测试/诊断用：当前等待展示的队列，不参与 React 快照。 */
export function getPendingOverlayCount(): number {
  return pending.length
}
