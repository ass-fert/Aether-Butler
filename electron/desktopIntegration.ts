import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  app,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron'
import type { NativeImage } from 'electron'
import log from 'electron-log/main'
import {
  DEFAULT_DESKTOP_SETTINGS,
  IPC_CHANNELS,
  type DesktopApplyResult,
  type DesktopRuntimeState,
  type DesktopSettings,
} from '../shared/ipc'

/**
 * 桌面集成（Batch F）：托盘、关闭到托盘、开机自启与快捷输入全局快捷键。
 *
 * 状态由主进程持有；渲染层的桌面设置通过 IPC 同步。主窗口的 close 拦截由 main.ts
 * 调用 shouldHideWindowOnClose() 决定，这样系统注销/关机/更新重启进入 before-quit 后
 * 会先 markDesktopQuitting()，不会被误拦截为“隐藏到托盘”。
 */

export interface DesktopActions {
  showMainWindow: () => void
  hideMainWindow: () => void
  openQuickInput: () => void
  toggleSilentMode: () => void
  quitApp: () => void
}

export interface NormalizedAccelerator {
  accelerator: string
  fallback: boolean
}

export interface LoginItemArgsInput {
  isPackaged: boolean
  appPath: string
  hidden: boolean
}

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'commandorcontrol',
  'cmdorctrl',
  'command',
  'cmd',
  'control',
  'ctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta',
])

const NAMED_KEYS: ReadonlySet<string> = new Set([
  'space',
  'tab',
  'enter',
  'return',
  'escape',
  'esc',
  'backspace',
  'delete',
  'insert',
  'home',
  'end',
  'pageup',
  'pagedown',
  'up',
  'down',
  'left',
  'right',
  'capslock',
  'numlock',
  'scrolllock',
  'printscreen',
  'pause',
  'volumeup',
  'volumedown',
  'volumemute',
  'medianexttrack',
  'mediaprevioustrack',
  'mediastop',
  'mediaplaypause',
  'plus',
  'comma',
  'period',
  'slash',
  'backslash',
  'semicolon',
  'quote',
  'bracketleft',
  'bracketright',
  'minus',
  'equal',
])

function isNamedOrFunctionKey(key: string): boolean {
  if (/^[a-zA-Z0-9]$/u.test(key)) {
    return true
  }
  if (/^f(?:[1-9]|1[0-9]|2[0-4])$/iu.test(key)) {
    return true
  }
  return NAMED_KEYS.has(key.toLowerCase())
}

/** 只接受 electron accelerator 形状：修饰键 + 单键；不合法由调用方回落默认值。 */
export function isValidAccelerator(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return false
  }
  const parts = trimmed.split('+').map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part.length === 0)) {
    return false
  }
  const key = parts[parts.length - 1]
  if (key === undefined || !isNamedOrFunctionKey(key)) {
    return false
  }
  const modifiers = parts.slice(0, -1).map((part) => part.toLowerCase())
  if (new Set(modifiers).size !== modifiers.length) {
    return false
  }
  return modifiers.every((modifier) => MODIFIER_KEYS.has(modifier))
}

/** 非法快捷键统一回落默认值，并告知调用方发生回落（用于提示）。 */
export function normalizeQuickInputAccelerator(raw: unknown): NormalizedAccelerator {
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  if (candidate.length > 0 && isValidAccelerator(candidate)) {
    return { accelerator: candidate, fallback: false }
  }
  return {
    accelerator: DEFAULT_DESKTOP_SETTINGS.quickInputShortcut,
    fallback: true,
  }
}

/** 开发模式要拼 app 路径，否则只启动 Electron；打包版直接加 --hidden。 */
export function buildLoginItemArgs(input: LoginItemArgsInput): string[] {
  const args: string[] = []
  if (!input.isPackaged) {
    args.push(input.appPath)
  }
  if (input.hidden) {
    args.push('--hidden')
  }
  return args
}

function parseDesktopSettings(raw: unknown): DesktopSettings | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const record = raw as Record<string, unknown>
  if (
    typeof record['closeToTray'] !== 'boolean' ||
    typeof record['launchAtLogin'] !== 'boolean' ||
    typeof record['quickInputShortcut'] !== 'string'
  ) {
    return null
  }
  return {
    closeToTray: record['closeToTray'],
    launchAtLogin: record['launchAtLogin'],
    quickInputShortcut: record['quickInputShortcut'],
  }
}

let actions: DesktopActions | null = null
let tray: Tray | null = null
let trayAvailable = false
let initialized = false
let ipcRegistered = false
let isQuitting = false
let closeToTray = false
let launchAtLogin = false
let quickInputShortcut = DEFAULT_DESKTOP_SETTINGS.quickInputShortcut
let registeredShortcut: string | null = null
let shortcutError: string | null = null

function readScaleFactor(): number {
  try {
    return screen.getPrimaryDisplay().scaleFactor
  } catch {
    return 1
  }
}

function trayAssetCandidates(fileName: string): string[] {
  const candidates: string[] = []
  if (typeof __dirname === 'string') {
    candidates.push(path.join(__dirname, '../dist/assets', fileName))
  }
  candidates.push(
    path.join(app.getAppPath(), 'public', 'assets', fileName),
    path.join(process.cwd(), 'public', 'assets', fileName),
  )
  return candidates
}

function findTrayAsset(fileName: string): string | null {
  for (const candidate of trayAssetCandidates(fileName)) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate
      }
    } catch {
      // 继续尝试下一个路径
    }
  }
  return null
}

async function loadTrayIcon(): Promise<NativeImage> {
  const preferred = readScaleFactor() >= 1.5 ? 'tray@2x.png' : 'tray.png'
  const files = preferred === 'tray@2x.png' ? ['tray@2x.png', 'tray.png'] : ['tray.png', 'tray@2x.png']
  for (const fileName of files) {
    const assetPath = findTrayAsset(fileName)
    if (assetPath === null) {
      continue
    }
    const image = nativeImage.createFromPath(assetPath)
    if (!image.isEmpty()) {
      return image
    }
  }

  log.warn('[desktop] 托盘图标资源不可用，回落到可执行文件当前图标')
  try {
    const fallback = await app.getFileIcon(process.execPath, { size: 'small' })
    if (!fallback.isEmpty()) {
      return fallback
    }
  } catch (error: unknown) {
    log.warn(
      '[desktop] 读取可执行文件图标失败:',
      error instanceof Error ? error.message : String(error),
    )
  }
  return nativeImage.createEmpty()
}

function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: (): void => {
        actions?.showMainWindow()
      },
    },
    {
      label: '隐藏',
      click: (): void => {
        actions?.hideMainWindow()
      },
    },
    { type: 'separator' },
    {
      label: '静默切换',
      click: (): void => {
        actions?.toggleSilentMode()
      },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: (): void => {
        actions?.quitApp()
      },
    },
  ])
}

async function createTray(): Promise<void> {
  if (tray !== null) {
    return
  }
  try {
    const icon = await loadTrayIcon()
    const nextTray = new Tray(icon)
    nextTray.setToolTip('AI 管家')
    nextTray.setContextMenu(buildTrayMenu())
    nextTray.on('click', () => {
      actions?.showMainWindow()
    })
    tray = nextTray
    trayAvailable = true
    log.info('[desktop] 托盘已创建')
  } catch (error: unknown) {
    tray = null
    trayAvailable = false
    log.warn(
      '[desktop] 托盘创建失败:',
      error instanceof Error ? error.message : String(error),
    )
  }
}

export async function initDesktopIntegration(nextActions: DesktopActions): Promise<void> {
  actions = nextActions
  if (initialized) {
    return
  }
  initialized = true
  await createTray()
}

/** 主窗口 close 事件调用；before-quit 期间和没有托盘时绝不隐藏。 */
export function shouldHideWindowOnClose(): boolean {
  return closeToTray && trayAvailable && !isQuitting
}

export function isTrayAvailable(): boolean {
  return trayAvailable
}

export function isStartupHiddenRequested(): boolean {
  return process.argv.includes('--hidden')
}

export function markDesktopQuitting(): void {
  isQuitting = true
}

/** 仅用于更新安装发起失败时回滚“正在退出”标记，恢复关闭到托盘行为。 */
export function clearDesktopQuitting(): void {
  isQuitting = false
}

function failureResult(message: string): DesktopApplyResult {
  return {
    ok: false,
    settings: { closeToTray, launchAtLogin, quickInputShortcut },
    shortcutRegistered: registeredShortcut !== null,
    shortcutError,
    message,
  }
}

function applyLoginItem(nextLaunchAtLogin: boolean, nextCloseToTray: boolean): string | null {
  if (process.platform !== 'win32') {
    return nextLaunchAtLogin ? '当前系统不支持开机自启（F 仅 Windows 实现）' : null
  }
  try {
    const args = buildLoginItemArgs({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      hidden: nextLaunchAtLogin && nextCloseToTray,
    })
    app.setLoginItemSettings({
      openAtLogin: nextLaunchAtLogin,
      path: process.execPath,
      args,
    })
    return null
  } catch (error: unknown) {
    return `更新开机自启失败：${error instanceof Error ? error.message : String(error)}`
  }
}

function applyQuickInputShortcut(
  requested: unknown,
): { warning: string | null; error: string | null } {
  const normalized = normalizeQuickInputAccelerator(requested)
  const candidate = normalized.accelerator
  let warning: string | null = normalized.fallback
    ? '快捷键格式无效，已回落 Alt+Space'
    : null

  if (registeredShortcut === candidate) {
    shortcutError = null
    return { warning, error: null }
  }

  const previousRegistered = registeredShortcut
  let registered = false
  try {
    registered = globalShortcut.register(candidate, () => {
      actions?.openQuickInput()
    })
  } catch {
    registered = false
  }

  if (!registered) {
    shortcutError =
      previousRegistered === null
        ? `快捷键 ${candidate} 注册失败，可能被系统或其他应用占用；当前未注册快捷输入`
        : `快捷键 ${candidate} 注册失败，可能被系统或其他应用占用；当前仍使用 ${previousRegistered}`
    quickInputShortcut = previousRegistered ?? candidate
    if (normalized.fallback) {
      warning = '快捷键格式无效，已回落 Alt+Space'
    }
    return { warning, error: shortcutError }
  }

  if (previousRegistered !== null) {
    try {
      globalShortcut.unregister(previousRegistered)
    } catch {
      log.warn('[desktop] 注销旧全局快捷键失败:', previousRegistered)
    }
  }
  registeredShortcut = candidate
  quickInputShortcut = candidate
  shortcutError = null
  return { warning, error: null }
}

export function applyDesktopSettings(raw: unknown): DesktopApplyResult {
  const parsed = parseDesktopSettings(raw)
  if (parsed === null) {
    return failureResult('桌面设置格式不合法')
  }

  const loginWarning = applyLoginItem(parsed.launchAtLogin, parsed.closeToTray)
  const shortcutResult = applyQuickInputShortcut(parsed.quickInputShortcut)

  closeToTray = parsed.closeToTray
  if (loginWarning === null) {
    launchAtLogin = parsed.launchAtLogin
  } else {
    launchAtLogin = false
  }

  const messages: string[] = []
  if (loginWarning !== null) {
    messages.push(loginWarning)
  }
  if (shortcutResult.warning !== null) {
    messages.push(shortcutResult.warning)
  }
  return {
    ok: shortcutResult.error === null && loginWarning === null,
    settings: { closeToTray, launchAtLogin, quickInputShortcut },
    shortcutRegistered: registeredShortcut !== null,
    shortcutError: shortcutResult.error,
    message: messages.length > 0 ? messages.join('；') : null,
  }
}

export function getDesktopRuntimeState(): DesktopRuntimeState {
  return {
    settings: { closeToTray, launchAtLogin, quickInputShortcut },
    platform: process.platform,
    supportsAutostart: process.platform === 'win32',
    shortcutRegistered: registeredShortcut !== null,
    shortcutError,
    trayAvailable,
  }
}

export function registerDesktopIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.desktopGetState, (): DesktopRuntimeState => {
    return getDesktopRuntimeState()
  })

  ipcMain.handle(IPC_CHANNELS.desktopApply, (_event, raw: unknown): DesktopApplyResult => {
    return applyDesktopSettings(raw)
  })
}

export function disposeDesktopIntegration(): void {
  markDesktopQuitting()
  if (registeredShortcut !== null) {
    try {
      globalShortcut.unregister(registeredShortcut)
    } catch {
      // 进程即将退出，注销失败已无补救意义
    }
    registeredShortcut = null
  }
  if (tray !== null) {
    try {
      tray.destroy()
    } catch {
      // 托盘可能已被系统销毁
    }
    tray = null
  }
  trayAvailable = false
  actions = null
}
