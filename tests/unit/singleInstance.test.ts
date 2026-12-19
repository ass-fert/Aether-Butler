import { describe, expect, it, vi } from 'vitest'
import {
  initializeSingleInstance,
  type FocusableWindow,
  type SingleInstanceApp,
} from '../../electron/singleInstance'

function createApp(lockAcquired: boolean): {
  app: SingleInstanceApp
  requestLock: ReturnType<typeof vi.fn<() => boolean>>
  quit: ReturnType<typeof vi.fn<() => void>>
  listeners: Map<string, () => void>
} {
  const listeners = new Map<string, () => void>()
  const requestLock = vi.fn<() => boolean>(() => lockAcquired)
  const quit = vi.fn<() => void>()
  const app: SingleInstanceApp = {
    requestSingleInstanceLock: requestLock,
    quit,
    on: (event, listener) => {
      listeners.set(event, listener)
      return undefined
    },
  }
  return { app, requestLock, quit, listeners }
}

function createWindow(options: { minimized?: boolean; destroyed?: boolean } = {}): {
  window: FocusableWindow
  calls: string[]
} {
  const calls: string[] = []
  const window: FocusableWindow = {
    isDestroyed: () => options.destroyed === true,
    isMinimized: () => options.minimized === true,
    restore: () => {
      calls.push('restore')
    },
    show: () => {
      calls.push('show')
    },
    focus: () => {
      calls.push('focus')
    },
  }
  return { window, calls }
}

describe('单实例守卫', () => {
  it('拿不到锁时立即退出，不注册监听也不启动主流程', () => {
    const { app, requestLock, quit, listeners } = createApp(false)
    const onPrimary = vi.fn<() => void>()
    const { window } = createWindow()

    const result = initializeSingleInstance(app, () => window, onPrimary)

    expect(result).toBe(false)
    expect(requestLock).toHaveBeenCalledTimes(1)
    expect(quit).toHaveBeenCalledTimes(1)
    expect(onPrimary).not.toHaveBeenCalled()
    expect(listeners.size).toBe(0)
  })

  it('拿到锁时注册 second-instance 并启动主流程', () => {
    const { app, quit, listeners } = createApp(true)
    const onPrimary = vi.fn<() => void>()
    const { window } = createWindow()

    const result = initializeSingleInstance(app, () => window, onPrimary)

    expect(result).toBe(true)
    expect(quit).not.toHaveBeenCalled()
    expect(onPrimary).toHaveBeenCalledTimes(1)
    expect(listeners.has('second-instance')).toBe(true)
  })

  it('second-instance 只恢复/显示/聚焦现有窗口', () => {
    const { app, listeners } = createApp(true)
    const onPrimary = vi.fn<() => void>()
    const { window, calls } = createWindow({ minimized: true })

    initializeSingleInstance(app, () => window, onPrimary)
    const listener = listeners.get('second-instance')
    listener?.()

    expect(calls).toEqual(['restore', 'show', 'focus'])
    expect(onPrimary).toHaveBeenCalledTimes(1)
  })

  it('窗口正常或不可聚焦时仍只做 show/focus 或 no-op', () => {
    const normal = createApp(true)
    const normalWindow = createWindow()
    initializeSingleInstance(normal.app, () => normalWindow.window, () => undefined)
    normal.listeners.get('second-instance')?.()
    expect(normalWindow.calls).toEqual(['show', 'focus'])

    const destroyed = createApp(true)
    const destroyedWindow = createWindow({ destroyed: true })
    initializeSingleInstance(destroyed.app, () => destroyedWindow.window, () => undefined)
    destroyed.listeners.get('second-instance')?.()
    expect(destroyedWindow.calls).toEqual([])

    const missing = createApp(true)
    initializeSingleInstance(missing.app, () => null, () => undefined)
    missing.listeners.get('second-instance')?.()
    expect(missing.listeners.size).toBe(1)
  })
})
