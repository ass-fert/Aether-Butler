import { describe, expect, it, vi } from 'vitest'
import {
  createPluginTimerRegistry,
  type PluginTimerScheduler,
} from '../../electron/pluginTimers'

interface FakeScheduler extends PluginTimerScheduler {
  timeoutCallbacks: Map<number, () => void>
  intervalCallbacks: Map<number, () => void>
  clearedTimeouts: number[]
  clearedIntervals: number[]
}

function createFakeScheduler(): FakeScheduler {
  let nextHandle = 1
  const timeoutCallbacks = new Map<number, () => void>()
  const intervalCallbacks = new Map<number, () => void>()
  const clearedTimeouts: number[] = []
  const clearedIntervals: number[] = []

  return {
    timeoutCallbacks,
    intervalCallbacks,
    clearedTimeouts,
    clearedIntervals,
    setTimeout: (callback, _delayMs) => {
      const handle = nextHandle
      nextHandle += 1
      timeoutCallbacks.set(handle, callback)
      return handle
    },
    clearTimeout: (handle) => {
      const numeric = Number(handle)
      clearedTimeouts.push(numeric)
      timeoutCallbacks.delete(numeric)
    },
    setInterval: (callback, _delayMs) => {
      const handle = nextHandle
      nextHandle += 1
      intervalCallbacks.set(handle, callback)
      return handle
    },
    clearInterval: (handle) => {
      const numeric = Number(handle)
      clearedIntervals.push(numeric)
      intervalCallbacks.delete(numeric)
    },
  }
}

describe('插件定时器登记表', () => {
  it('登记 timeout/interval 并转发参数，触发后 timeout 自动移除', () => {
    const scheduler = createFakeScheduler()
    const registry = createPluginTimerRegistry({ scheduler })
    const timeoutCallback = vi.fn<(value: unknown) => void>()
    const intervalCallback = vi.fn<() => void>()

    const timeoutHandle = registry.setTimeout(timeoutCallback, 50, 'hello')
    const intervalHandle = registry.setInterval(intervalCallback, 50)

    expect(registry.count()).toBe(2)
    expect(scheduler.timeoutCallbacks.size).toBe(1)
    expect(scheduler.intervalCallbacks.size).toBe(1)

    const timeout = scheduler.timeoutCallbacks.get(Number(timeoutHandle))
    timeout?.()
    expect(timeoutCallback).toHaveBeenCalledWith('hello')
    expect(registry.count()).toBe(1)

    const interval = scheduler.intervalCallbacks.get(Number(intervalHandle))
    interval?.()
    expect(intervalCallback).toHaveBeenCalledTimes(1)
    expect(registry.count()).toBe(1)

    registry.clearInterval(intervalHandle)
    expect(registry.count()).toBe(0)
    expect(scheduler.clearedIntervals).toContain(Number(intervalHandle))
  })

  it('dispose 清理全部句柄，之后新定时器不排期，迟到回调不执行', () => {
    const scheduler = createFakeScheduler()
    const registry = createPluginTimerRegistry({ scheduler })
    const timeoutCallback = vi.fn<() => void>()
    const intervalCallback = vi.fn<() => void>()

    const timeoutHandle = Number(registry.setTimeout(timeoutCallback, 50))
    const intervalHandle = Number(registry.setInterval(intervalCallback, 50))
    const lateTimeout = scheduler.timeoutCallbacks.get(timeoutHandle)
    const lateInterval = scheduler.intervalCallbacks.get(intervalHandle)

    registry.dispose()

    expect(registry.isDisposed()).toBe(true)
    expect(registry.count()).toBe(0)
    expect(scheduler.clearedTimeouts).toContain(timeoutHandle)
    expect(scheduler.clearedIntervals).toContain(intervalHandle)

    expect(registry.setTimeout(timeoutCallback, 10)).toBeUndefined()
    expect(registry.setInterval(intervalCallback, 10)).toBeUndefined()
    expect(scheduler.timeoutCallbacks.size).toBe(0)
    expect(scheduler.intervalCallbacks.size).toBe(0)

    lateTimeout?.()
    lateInterval?.()
    expect(timeoutCallback).not.toHaveBeenCalled()
    expect(intervalCallback).not.toHaveBeenCalled()
  })

  it('定时器回调异常交给 onError，不打断登记表', () => {
    const scheduler = createFakeScheduler()
    const onError = vi.fn<(error: unknown) => void>()
    const registry = createPluginTimerRegistry({ scheduler, onError })
    registry.setTimeout(() => {
      throw new RangeError('callback failed')
    }, 10)

    const callback = [...scheduler.timeoutCallbacks.values()][0]
    callback?.()

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(RangeError)
    expect(registry.isDisposed()).toBe(false)
  })
})
