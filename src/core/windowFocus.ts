import { useSyncExternalStore } from 'react'
import { isSleeping } from '@/core/sleepState'

/**
 * 窗口聚焦状态（Sprint 8.2）。
 *
 * 与 sleepState 分开的原因：
 * - `sleeping` 描述「系统空闲」，由主进程 powerMonitor 驱动；
 * - `focused` 描述「用户是否在看这个窗口」，由渲染进程的 focus / blur 驱动。
 *
 * 渲染优先级（任何消费方都必须遵守）：
 *   sleeping  >  !focused  >  正常渲染
 * 即：系统休眠时即使窗口聚焦也一帧都不跑；只有「醒着且聚焦」才是满帧。
 *
 * 为什么做成模块级 external store：
 * 1. focus / blur 监听只注册一次，不会随组件挂载次数累积；
 * 2. Live2D、粒子层、3D、背景视频可以共享同一份判定，不会出现
 *    「粒子停了但 Live2D 还在 60fps」这种互相矛盾的节流状态。
 */

type FocusListener = () => void

/** 初始值取当前文档状态：应用可能是在后台被拉起的 */
let focused = !document.hidden && document.hasFocus()

const listeners = new Set<FocusListener>()
let installed = false

function notify(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error: unknown) {
      // 单个订阅者抛错不能影响其它消费者
      console.error(
        '[windowFocus] 订阅者抛错:',
        error instanceof Error ? error.message : String(error),
      )
    }
  }
}

function setFocused(next: boolean): void {
  if (focused === next) {
    return
  }
  focused = next
  notify()
}

/** 供非 React 代码（Pixi 创建流程、视频同步）直接读取 */
export function isWindowFocused(): boolean {
  return focused
}

function syncFromDocument(): void {
  setFocused(!document.hidden && document.hasFocus())
}

/** 全局监听只装一次；由第一个订阅者触发 */
function ensureListeners(): void {
  if (installed) {
    return
  }
  installed = true

  window.addEventListener('focus', () => {
    setFocused(true)
  })
  window.addEventListener('blur', () => {
    setFocused(false)
  })
  // 最小化 / 被隐藏时不一定有 blur，visibilitychange 兜底
  document.addEventListener('visibilitychange', syncFromDocument)

  // 模块加载到首次订阅之间窗口可能已经失焦，这里对齐一次
  syncFromDocument()
}

export function subscribeWindowFocus(listener: FocusListener): () => void {
  ensureListeners()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 当前是否「醒着且聚焦」。
 * 注意：它已经把 sleeping 合进来，消费方不需要再单独判断休眠。
 */
export function isRenderActive(): boolean {
  return !isSleeping() && focused
}

/** React 侧订阅：只在窗口聚焦状态真正变化时触发重渲染 */
export function useWindowFocused(): boolean {
  return useSyncExternalStore(subscribeWindowFocus, isWindowFocused, isWindowFocused)
}
