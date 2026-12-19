import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  const registered = new Map<string, () => void>()
  const state = {
    isPackaged: false,
    appPath: process.cwd(),
    registerSuccess: true,
    loginCalls: [] as unknown[],
    menuTemplate: null as unknown,
    trayInstances: [] as unknown[],
  }
  return { state, registered }
})

vi.mock('electron', () => {
  class TrayMock {
    setToolTip = vi.fn()
    setContextMenu = vi.fn()
    on = vi.fn()
    destroy = vi.fn()

    constructor() {
      h.state.trayInstances.push(this)
    }
  }

  return {
    app: {
      get isPackaged(): boolean {
        return h.state.isPackaged
      },
      getAppPath: (): string => h.state.appPath,
      setLoginItemSettings: vi.fn((options: unknown) => {
        h.state.loginCalls.push(options)
      }),
      getFileIcon: vi.fn(async () => ({ isEmpty: (): boolean => false })),
    },
    globalShortcut: {
      register: vi.fn((accelerator: string, callback: () => void): boolean => {
        if (!h.state.registerSuccess) {
          return false
        }
        h.registered.set(accelerator, callback)
        return true
      }),
      unregister: vi.fn((accelerator: string): void => {
        h.registered.delete(accelerator)
      }),
    },
    ipcMain: { handle: vi.fn() },
    Menu: {
      buildFromTemplate: vi.fn((template: unknown) => {
        h.state.menuTemplate = template
        return { template }
      }),
    },
    nativeImage: {
      createFromPath: vi.fn(() => ({ isEmpty: (): boolean => false })),
      createEmpty: vi.fn(() => ({ isEmpty: (): boolean => true })),
    },
    screen: {
      getPrimaryDisplay: vi.fn(() => ({ scaleFactor: 1 })),
    },
    Tray: TrayMock,
  }
})

vi.mock('electron-log/main', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

async function loadDesktopModule() {
  vi.resetModules()
  return import('../../electron/desktopIntegration')
}

beforeEach(() => {
  vi.clearAllMocks()
  h.registered.clear()
  h.state.isPackaged = false
  h.state.appPath = process.cwd()
  h.state.registerSuccess = true
  h.state.loginCalls = []
  h.state.menuTemplate = null
  h.state.trayInstances = []
})

describe('桌面集成纯规则', () => {
  it('合法 accelerator 形状通过，非法形状回落 Alt+Space', async () => {
    const mod = await loadDesktopModule()
    expect(mod.isValidAccelerator('Alt+Space')).toBe(true)
    expect(mod.isValidAccelerator('Control+Alt+K')).toBe(true)
    expect(mod.isValidAccelerator('CommandOrControl+Shift+Space')).toBe(true)
    expect(mod.isValidAccelerator('F5')).toBe(true)
    expect(mod.isValidAccelerator('')).toBe(false)
    expect(mod.isValidAccelerator('Alt')).toBe(false)
    expect(mod.isValidAccelerator('Alt+')).toBe(false)
    expect(mod.isValidAccelerator('Ctrl+Ctrl+K')).toBe(false)
    expect(mod.isValidAccelerator('Hyper+K')).toBe(false)

    expect(mod.normalizeQuickInputAccelerator('Ctrl+Ctrl+K')).toEqual({
      accelerator: 'Alt+Space',
      fallback: true,
    })
    expect(mod.normalizeQuickInputAccelerator('Control+Alt+K')).toEqual({
      accelerator: 'Control+Alt+K',
      fallback: false,
    })
  })

  it('开发模式登录项拼 app 路径，打包版只加 --hidden', async () => {
    const mod = await loadDesktopModule()
    expect(
      mod.buildLoginItemArgs({ isPackaged: true, appPath: 'C:/app', hidden: true }),
    ).toEqual(['--hidden'])
    expect(
      mod.buildLoginItemArgs({ isPackaged: true, appPath: 'C:/app', hidden: false }),
    ).toEqual([])
    expect(
      mod.buildLoginItemArgs({ isPackaged: false, appPath: 'C:/app', hidden: true }),
    ).toEqual(['C:/app', '--hidden'])
    expect(
      mod.buildLoginItemArgs({ isPackaged: false, appPath: 'C:/app', hidden: false }),
    ).toEqual(['C:/app'])
  })
})

describe('快捷键注册与回退', () => {
  it('成功时注册新值并注销旧值；失败保留旧绑定；非法形状回落', async () => {
    const mod = await loadDesktopModule()
    const base = { closeToTray: false, launchAtLogin: false }

    const first = mod.applyDesktopSettings({ ...base, quickInputShortcut: 'Control+Alt+K' })
    expect(first.ok).toBe(true)
    expect(first.settings.quickInputShortcut).toBe('Control+Alt+K')
    expect(h.registered.has('Control+Alt+K')).toBe(true)

    const second = mod.applyDesktopSettings({ ...base, quickInputShortcut: 'Control+Alt+J' })
    expect(second.ok).toBe(true)
    expect(second.settings.quickInputShortcut).toBe('Control+Alt+J')
    expect(h.registered.has('Control+Alt+K')).toBe(false)
    expect(h.registered.has('Control+Alt+J')).toBe(true)

    h.state.registerSuccess = false
    const failed = mod.applyDesktopSettings({ ...base, quickInputShortcut: 'Control+Alt+Z' })
    expect(failed.ok).toBe(false)
    expect(failed.shortcutError).toContain('注册失败')
    expect(failed.settings.quickInputShortcut).toBe('Control+Alt+J')
    expect(h.registered.has('Control+Alt+J')).toBe(true)
    expect(h.registered.has('Control+Alt+Z')).toBe(false)

    h.state.registerSuccess = true
    const fallback = mod.applyDesktopSettings({ ...base, quickInputShortcut: 'Ctrl+Ctrl+K' })
    expect(fallback.ok).toBe(true)
    expect(fallback.settings.quickInputShortcut).toBe('Alt+Space')
    expect(fallback.message).toContain('回落 Alt+Space')
    expect(h.registered.has('Alt+Space')).toBe(true)
    expect(h.registered.has('Control+Alt+J')).toBe(false)
  })

  it('非法设置负载返回可读错误且不改当前绑定', async () => {
    const mod = await loadDesktopModule()
    const result = mod.applyDesktopSettings(null)
    expect(result.ok).toBe(false)
    expect(result.message).toBe('桌面设置格式不合法')
    expect(h.registered.size).toBe(0)
  })

  it('退出清理会注销当前快捷键', async () => {
    const mod = await loadDesktopModule()
    mod.applyDesktopSettings({
      closeToTray: false,
      launchAtLogin: false,
      quickInputShortcut: 'Control+Alt+K',
    })
    expect(h.registered.has('Control+Alt+K')).toBe(true)
    mod.disposeDesktopIntegration()
    expect(h.registered.size).toBe(0)
  })
})

describe('托盘与关闭到托盘', () => {
  it('托盘菜单动作、关闭到托盘状态及退出清理', async () => {
    const mod = await loadDesktopModule()
    const actions = {
      showMainWindow: vi.fn(),
      hideMainWindow: vi.fn(),
      openQuickInput: vi.fn(),
      toggleSilentMode: vi.fn(),
      quitApp: vi.fn(),
    }
    await mod.initDesktopIntegration(actions)

    expect(mod.getDesktopRuntimeState().trayAvailable).toBe(true)
    expect(mod.shouldHideWindowOnClose()).toBe(false)
    expect(h.state.trayInstances).toHaveLength(1)

    const template = (h.state.menuTemplate ?? []) as Array<{
      label?: string
      click?: () => void
    }>
    const labels = template
      .map((item) => item.label)
      .filter((label): label is string => typeof label === 'string')
    expect(labels).toEqual(['显示主窗口', '隐藏', '静默切换', '退出'])

    for (const label of labels) {
      template.find((item) => item.label === label)?.click?.()
    }
    expect(actions.showMainWindow).toHaveBeenCalledTimes(1)
    expect(actions.hideMainWindow).toHaveBeenCalledTimes(1)
    expect(actions.toggleSilentMode).toHaveBeenCalledTimes(1)
    expect(actions.quitApp).toHaveBeenCalledTimes(1)

    mod.applyDesktopSettings({
      closeToTray: true,
      launchAtLogin: false,
      quickInputShortcut: 'Alt+Space',
    })
    expect(mod.shouldHideWindowOnClose()).toBe(true)
    mod.markDesktopQuitting()
    expect(mod.shouldHideWindowOnClose()).toBe(false)

    mod.disposeDesktopIntegration()
    const tray = h.state.trayInstances[0] as { destroy: ReturnType<typeof vi.fn> }
    expect(tray.destroy).toHaveBeenCalledTimes(1)
    expect(h.registered.size).toBe(0)
  })
})

describe.runIf(process.platform === 'win32')('Windows 开机自启参数', () => {
  it('仅自启 + 关闭到托盘同时开启时带 --hidden', async () => {
    const mod = await loadDesktopModule()

    mod.applyDesktopSettings({
      closeToTray: true,
      launchAtLogin: true,
      quickInputShortcut: 'Alt+Space',
    })
    const withHidden = h.state.loginCalls[h.state.loginCalls.length - 1]
    expect(withHidden).toMatchObject({ openAtLogin: true })
    expect((withHidden as { args?: string[] }).args).toContain('--hidden')

    mod.applyDesktopSettings({
      closeToTray: false,
      launchAtLogin: true,
      quickInputShortcut: 'Alt+Space',
    })
    const withoutHidden = h.state.loginCalls[h.state.loginCalls.length - 1]
    expect(withoutHidden).toMatchObject({ openAtLogin: true })
    expect((withoutHidden as { args?: string[] }).args).not.toContain('--hidden')

    mod.applyDesktopSettings({
      closeToTray: true,
      launchAtLogin: false,
      quickInputShortcut: 'Alt+Space',
    })
    const disabled = h.state.loginCalls[h.state.loginCalls.length - 1]
    expect(disabled).toMatchObject({ openAtLogin: false })
    expect((disabled as { args?: string[] }).args).not.toContain('--hidden')
  })
})
