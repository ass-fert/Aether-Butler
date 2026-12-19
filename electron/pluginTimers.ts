/**
 * 每个插件独立的定时器登记表（Batch D）。
 *
 * 沙箱不再直接暴露 Node 的 setTimeout/setInterval；插件创建的所有定时器
 * 都经过这里登记，便于禁用、重载和退出时统一清理。
 */

export type PluginTimerCallback = (...args: unknown[]) => void

export interface PluginTimerScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(callback: () => void, delayMs: number): unknown
  clearInterval(handle: unknown): void
}

export interface PluginTimerRegistry {
  setTimeout: (
    callback: PluginTimerCallback,
    delayMs?: number,
    ...args: unknown[]
  ) => unknown
  clearTimeout: (handle: unknown) => void
  setInterval: (
    callback: PluginTimerCallback,
    delayMs?: number,
    ...args: unknown[]
  ) => unknown
  clearInterval: (handle: unknown) => void
  dispose: () => void
  count: () => number
  isDisposed: () => boolean
}

export interface PluginTimerRegistryOptions {
  scheduler?: PluginTimerScheduler
  onError?: (error: unknown) => void
}

const defaultScheduler: PluginTimerScheduler = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout | undefined)
  },
  setInterval: (callback, delayMs) => setInterval(callback, delayMs),
  clearInterval: (handle) => {
    clearInterval(handle as NodeJS.Timeout | undefined)
  },
}

function defaultOnError(error: unknown): void {
  console.error(
    '[plugin] 定时器回调异常:',
    error instanceof Error ? error.name : 'unknown',
  )
}

export function createPluginTimerRegistry(
  options: PluginTimerRegistryOptions = {},
): PluginTimerRegistry {
  const scheduler = options.scheduler ?? defaultScheduler
  const onError = options.onError ?? defaultOnError
  const timeouts = new Set<unknown>()
  const intervals = new Set<unknown>()
  let disposed = false

  const safeClearTimeout = (handle: unknown): void => {
    try {
      scheduler.clearTimeout(handle)
    } catch {
      // 清理失败不影响撤销其他句柄
    }
  }

  const safeClearInterval = (handle: unknown): void => {
    try {
      scheduler.clearInterval(handle)
    } catch {
      // 清理失败不影响撤销其他句柄
    }
  }

  const invoke = (callback: PluginTimerCallback, args: unknown[]): void => {
    if (disposed) {
      return
    }
    try {
      callback(...args)
    } catch (error: unknown) {
      if (disposed) {
        return
      }
      try {
        onError(error)
      } catch {
        // 日志回调自身抛错也不能打断清理/后续定时器
      }
    }
  }

  const setTimeoutWrapped: PluginTimerRegistry['setTimeout'] = (
    callback,
    delayMs = 0,
    ...args
  ): unknown => {
    if (disposed) {
      return undefined
    }
    if (typeof callback !== 'function') {
      throw new TypeError('setTimeout callback must be a function')
    }
    let handle: unknown
    let fired = false
    const wrapped = (): void => {
      fired = true
      timeouts.delete(handle)
      invoke(callback, args)
    }
    handle = scheduler.setTimeout(wrapped, delayMs)
    if (!fired) {
      timeouts.add(handle)
    }
    return handle
  }

  const setIntervalWrapped: PluginTimerRegistry['setInterval'] = (
    callback,
    delayMs = 0,
    ...args
  ): unknown => {
    if (disposed) {
      return undefined
    }
    if (typeof callback !== 'function') {
      throw new TypeError('setInterval callback must be a function')
    }
    const wrapped = (): void => {
      invoke(callback, args)
    }
    const handle = scheduler.setInterval(wrapped, delayMs)
    intervals.add(handle)
    return handle
  }

  const clearTimeoutWrapped: PluginTimerRegistry['clearTimeout'] = (
    handle,
  ): void => {
    if (timeouts.delete(handle)) {
      safeClearTimeout(handle)
      return
    }
    if (intervals.delete(handle)) {
      safeClearInterval(handle)
      return
    }
    safeClearTimeout(handle)
  }

  const clearIntervalWrapped: PluginTimerRegistry['clearInterval'] = (
    handle,
  ): void => {
    if (intervals.delete(handle)) {
      safeClearInterval(handle)
      return
    }
    if (timeouts.delete(handle)) {
      safeClearTimeout(handle)
      return
    }
    safeClearInterval(handle)
  }

  return {
    setTimeout: setTimeoutWrapped,
    clearTimeout: clearTimeoutWrapped,
    setInterval: setIntervalWrapped,
    clearInterval: clearIntervalWrapped,
    dispose: (): void => {
      if (disposed) {
        return
      }
      disposed = true
      for (const handle of timeouts) {
        safeClearTimeout(handle)
      }
      for (const handle of intervals) {
        safeClearInterval(handle)
      }
      timeouts.clear()
      intervals.clear()
    },
    count: (): number => timeouts.size + intervals.size,
    isDisposed: (): boolean => disposed,
  }
}
