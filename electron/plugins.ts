import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import * as vm from 'node:vm'
import log from 'electron-log/main'
import {
  IPC_CHANNELS,
  PLUGIN_EVENT_CHANNEL,
  type PluginDispatchResult,
  type PluginEmitPayload,
  type PluginEventName,
  type PluginHookResult,
  type PluginInfo,
  type PluginListResult,
  type PluginToggleResult,
} from '../shared/ipc'
import {
  createEmptyPluginState,
  isPluginEnabled,
  isValidPluginFileName,
  pluginStatePath,
  readPluginState,
  setPluginEnabledState,
  writePluginState,
  type PluginState,
} from './pluginState'
import {
  createPluginTimerRegistry,
  type PluginTimerRegistry,
} from './pluginTimers'

/**
 * 用户插件系统（Sprint 8.5，Batch D 增加启停与资源清理）。
 *
 * 目录：userData/plugins/*.js（或 .cjs）
 * 状态：userData/plugins-state.json（版本 1，按文件名保存启用状态）
 * 形态：
 *   module.exports = {
 *     name: 'MyPlugin',
 *     onUserInput: async (data, api) => ...,
 *     onAIResponse: async (data, api) => ...,
 *     onActionTriggered: async (data, api) => ...,
 *   }
 *
 * 安全边界：
 * - 插件在独立的 vm context 中执行，不注入 process / require / fs / Buffer；
 * - 只暴露 fetch、URL、编码器、登记版定时器、受限 console 与 api；
 * - 每个 hook 8 秒超时，异常按插件隔离；
 * - vm 不是强安全沙箱，插件应视为用户自己信任的本地代码。
 *
 * 资源边界（Batch D）：
 * - 每个插件的 setTimeout/setInterval 都经过独立登记表；
 * - 禁用、重载、退出时清理句柄并让在途 hook 结果失效；
 * - 禁用插件不执行代码，重载不会重新加载它。
 */

const PLUGIN_DIR_NAME = 'plugins'
const MAX_PLUGIN_FILES = 60
const MAX_PLUGIN_SIZE_BYTES = 512 * 1024
const PLUGIN_TIMEOUT_MS = 8_000
const MAX_RESULTS = 10

const EVENT_NAMES: readonly PluginEventName[] = [
  'onUserInput',
  'onAIResponse',
  'onActionTriggered',
]

type PluginHandler = (data: unknown, api: PluginApi) => unknown
type PluginDisposalReason = 'disabled' | 'reloaded' | 'shutdown' | 'failed'
type DispatchOutcome =
  | { kind: 'value'; value: unknown }
  | { kind: 'error'; error: unknown }
  | { kind: 'inactive' }

interface PluginApi {
  fetch: typeof fetch
  log: (...args: unknown[]) => void
  getVersion: () => string
  getPlatform: () => string
  emit: (event: string, data: unknown) => void
}

interface PluginLifecycle {
  isActive(): boolean
  signal: Promise<void>
  reason(): PluginDisposalReason | null
  dispose(reason: PluginDisposalReason): void
}

interface LoadedPlugin {
  info: PluginInfo
  filePath: string
  hooks: Partial<Record<PluginEventName, PluginHandler>>
  timers: PluginTimerRegistry
  lifecycle: PluginLifecycle
}

interface TimeoutHandle<T> {
  promise: Promise<T>
  cancel: () => void
}

let loadedPlugins: LoadedPlugin[] = []
let loadPromise: Promise<void> | null = null
let pluginState: PluginState = createEmptyPluginState()
let operationChain: Promise<void> = Promise.resolve()
let shuttingDown = false
let ipcRegistered = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPluginEventName(value: unknown): value is PluginEventName {
  return typeof value === 'string' && EVENT_NAMES.some((name) => name === value)
}

function pluginDirectory(): string {
  return path.join(app.getPath('userData'), PLUGIN_DIR_NAME)
}

function stateFilePath(): string {
  return pluginStatePath(app.getPath('userData'))
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 只保留可 JSON 化的 payload，避免函数/循环引用穿过 IPC */
function sanitizePayload(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined
  }
  try {
    const cloned: unknown = JSON.parse(JSON.stringify(value))
    return isRecord(cloned) ? cloned : undefined
  } catch {
    return undefined
  }
}

function normalizeResult(raw: unknown): PluginHookResult | null {
  if (!isRecord(raw)) {
    return null
  }

  const result: PluginHookResult = {}
  if (raw['block'] === true) {
    result.block = true
  }
  if (typeof raw['text'] === 'string') {
    result.text = raw['text'].slice(0, 4_000)
  }
  if (typeof raw['message'] === 'string') {
    result.message = raw['message'].slice(0, 500)
  }
  // 兼容两种写法：
  // 1. { action: 'control_mqtt', payload: {...} }（需求示例）
  // 2. { action: { type: 'control_mqtt', payload: {...} } }
  if (typeof raw['action'] === 'string' && raw['action'].length > 0) {
    const action: { type: string; payload?: Record<string, unknown> } = {
      type: raw['action'].slice(0, 60),
    }
    const payload = sanitizePayload(raw['payload'])
    if (payload !== undefined) {
      action.payload = payload
    }
    result.action = action
  } else if (isRecord(raw['action']) && typeof raw['action']['type'] === 'string') {
    const action: { type: string; payload?: Record<string, unknown> } = {
      type: raw['action']['type'].slice(0, 60),
    }
    const payload = sanitizePayload(raw['action']['payload'])
    if (payload !== undefined) {
      action.payload = payload
    }
    result.action = action
  }

  return Object.keys(result).length > 0 ? result : null
}

function createPluginLifecycle(): PluginLifecycle {
  let active = true
  let disposalReason: PluginDisposalReason | null = null
  let resolveSignal: (() => void) | null = null
  const signal = new Promise<void>((resolve) => {
    resolveSignal = resolve
  })
  return {
    isActive: () => active,
    signal,
    reason: () => disposalReason,
    dispose: (reason) => {
      if (!active) {
        return
      }
      active = false
      disposalReason = reason
      resolveSignal?.()
      resolveSignal = null
    },
  }
}

function isPluginActive(plugin: LoadedPlugin): boolean {
  return (
    plugin.lifecycle.isActive() &&
    plugin.info.enabled &&
    loadedPlugins.includes(plugin)
  )
}

function disposalReasonText(plugin: LoadedPlugin): string {
  switch (plugin.lifecycle.reason()) {
    case 'disabled':
      return '插件已禁用'
    case 'reloaded':
      return '插件已重载'
    case 'shutdown':
      return '应用正在退出'
    default:
      return '插件已失效'
  }
}

function createApi(plugin: LoadedPlugin): PluginApi {
  const name = plugin.info.name
  return Object.freeze({
    fetch: (...args: Parameters<typeof fetch>): ReturnType<typeof fetch> => fetch(...args),
    log: (...args: unknown[]): void => {
      if (!isPluginActive(plugin)) {
        return
      }
      log.info(`[plugin:${name}]`, ...args)
    },
    getVersion: (): string => app.getVersion(),
    getPlatform: (): string => process.platform,
    emit: (event: string, data: unknown): void => {
      if (!isPluginActive(plugin)) {
        return
      }
      if (typeof event !== 'string' || event.length === 0 || event.length > 80) {
        return
      }
      const payload: PluginEmitPayload = { event: event.slice(0, 80), data }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          try {
            win.webContents.send(PLUGIN_EVENT_CHANNEL, payload)
          } catch (error: unknown) {
            log.warn(`[plugin:${name}] emit 失败:`, toMessage(error))
          }
        }
      }
    },
  })
}

/**
 * 8 秒 hook 超时。返回可取消句柄：插件失活时由调用方取消，
 * 避免在途 hook 留下一个 8 秒宿主定时器。
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): TimeoutHandle<T> {
  let timer: NodeJS.Timeout | null = null
  let settled = false
  const result = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      reject(new Error(`插件执行超时（${String(timeoutMs)}ms）`))
    }, timeoutMs)
    promise.then(
      (value) => {
        if (settled) {
          return
        }
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        resolve(value)
      },
      (error: unknown) => {
        if (settled) {
          return
        }
        settled = true
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        reject(error)
      },
    )
  })
  return {
    promise: result,
    cancel: () => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}

/**
 * 用 vm 执行 CommonJS 风格插件。
 * 注意：不要给 sandbox 加 process/require，否则「受限 API」就名存实亡。
 * 定时器必须使用登记版包装，不能再把裸 setTimeout 传进沙箱。
 */
function evaluatePlugin(
  code: string,
  filePath: string,
  timers: PluginTimerRegistry,
  lifecycle: PluginLifecycle,
): { exported: Record<string, unknown> } | { error: string } {
  const pluginLog = (level: 'info' | 'warn' | 'error', ...args: unknown[]): void => {
    if (!lifecycle.isActive()) {
      return
    }
    if (level === 'warn') {
      log.warn(`[plugin:${path.basename(filePath)}]`, ...args)
      return
    }
    if (level === 'error') {
      log.error(`[plugin:${path.basename(filePath)}]`, ...args)
      return
    }
    log.info(`[plugin:${path.basename(filePath)}]`, ...args)
  }
  const pluginModule: { exports: Record<string, unknown> } = { exports: {} }
  const sandbox: Record<string, unknown> = {
    module: pluginModule,
    exports: pluginModule.exports,
    console: {
      log: (...args: unknown[]) => pluginLog('info', ...args),
      info: (...args: unknown[]) => pluginLog('info', ...args),
      warn: (...args: unknown[]) => pluginLog('warn', ...args),
      error: (...args: unknown[]) => pluginLog('error', ...args),
    },
    fetch: (...args: Parameters<typeof fetch>): ReturnType<typeof fetch> => fetch(...args),
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
  }

  const context = vm.createContext(sandbox, {
    name: `plugin:${path.basename(filePath)}`,
    codeGeneration: { strings: false, wasm: false },
  })

  const source = [
    '(function (module, exports, console, fetch, URL, URLSearchParams,',
    '  TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,',
    '  setInterval, clearInterval) {',
    '  "use strict";',
    code,
    '})',
  ].join('\n')

  try {
    const script = new vm.Script(source, { filename: filePath })
    const factory = script.runInContext(context, { timeout: 2_000 })
    if (typeof factory !== 'function') {
      return { error: '插件代码没有导出可执行函数' }
    }
    factory(
      pluginModule,
      pluginModule.exports,
      sandbox['console'],
      sandbox['fetch'],
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      AbortController,
      timers.setTimeout,
      timers.clearTimeout,
      timers.setInterval,
      timers.clearInterval,
    )
  } catch (error: unknown) {
    return { error: toMessage(error) }
  }

  const exported = pluginModule.exports
  if (!isRecord(exported)) {
    return { error: 'module.exports 必须是对象' }
  }
  return { exported }
}

function createDisabledEntry(
  filePath: string,
  previousInfo?: PluginInfo,
): LoadedPlugin {
  const file = path.basename(filePath)
  const lifecycle = createPluginLifecycle()
  lifecycle.dispose('disabled')
  const timers = createPluginTimerRegistry()
  timers.dispose()
  return {
    info: {
      file,
      name: previousInfo?.name ?? file,
      hooks: [],
      error: null,
      enabled: false,
      lastLoadedAt: previousInfo?.lastLoadedAt ?? null,
      timerCount: 0,
    },
    filePath,
    hooks: {},
    timers,
    lifecycle,
  }
}

function disposePluginEntry(
  plugin: LoadedPlugin,
  reason: PluginDisposalReason,
): void {
  plugin.lifecycle.dispose(reason)
  plugin.timers.dispose()
  plugin.hooks = {}
  plugin.info.hooks = []
  plugin.info.timerCount = 0
}

function disposePluginEntries(
  plugins: readonly LoadedPlugin[],
  reason: PluginDisposalReason,
): void {
  for (const plugin of plugins) {
    disposePluginEntry(plugin, reason)
  }
}

async function loadPluginFile(filePath: string): Promise<LoadedPlugin> {
  const file = path.basename(filePath)
  const lastLoadedAt = Date.now()
  const lifecycle = createPluginLifecycle()
  const timers = createPluginTimerRegistry({
    onError: (error) => {
      if (!lifecycle.isActive()) {
        return
      }
      log.warn(`[plugin:${file}] 定时器回调异常:`, toMessage(error))
    },
  })
  const baseInfo: PluginInfo = {
    file,
    name: file,
    hooks: [],
    error: null,
    enabled: true,
    lastLoadedAt,
    timerCount: 0,
  }

  const failure = (error: string): LoadedPlugin => {
    lifecycle.dispose('failed')
    timers.dispose()
    return {
      info: { ...baseInfo, error },
      filePath,
      hooks: {},
      timers,
      lifecycle,
    }
  }

  try {
    const info = await stat(filePath)
    if (info.size > MAX_PLUGIN_SIZE_BYTES) {
      return failure('插件文件超过 512KB 上限')
    }
    const code = await readFile(filePath, 'utf8')
    const evaluated = evaluatePlugin(code, filePath, timers, lifecycle)
    if ('error' in evaluated) {
      return failure(evaluated.error)
    }

    const exported = evaluated.exported
    const name =
      typeof exported['name'] === 'string' && exported['name'].trim().length > 0
        ? exported['name'].trim().slice(0, 80)
        : baseInfo.name

    const hooks: Partial<Record<PluginEventName, PluginHandler>> = {}
    const hookNames: PluginEventName[] = []
    for (const event of EVENT_NAMES) {
      const handler = exported[event]
      if (typeof handler === 'function') {
        hooks[event] = handler as PluginHandler
        hookNames.push(event)
      }
    }

    if (hookNames.length === 0) {
      return failure('没有实现任何已知 hook')
    }

    return {
      info: { ...baseInfo, name, hooks: hookNames },
      filePath,
      hooks,
      timers,
      lifecycle,
    }
  } catch (error: unknown) {
    return failure(toMessage(error))
  }
}

const PLUGIN_README = `# AI 管家插件目录

把 .js / .cjs 文件放在这里，然后在「设置 → 插件」点击「重新加载」。

## 最小示例

\`\`\`js
module.exports = {
  name: 'MyCustomPlugin',
  onAIResponse: async (data, api) => {
    api.log('AI 说：', data.text)
    if (data.text.includes('开灯')) {
      return { action: 'control_mqtt', payload: { topic: 'home/light', msg: 'on' } }
    }
  },
}
\`\`\`

可用事件：onUserInput / onAIResponse / onActionTriggered。
可用 api：api.fetch(url, options)、api.log(...)、api.getVersion()、
api.getPlatform()、api.emit(event, data)。

可在插件中使用 setTimeout / setInterval；禁用、重载和退出时会自动清理。
启用/禁用状态按文件名保存在 userData/plugins-state.json；重命名文件会回到默认启用。

插件以用户自己的权限运行。vm 不是强安全沙箱，请只安装你信任的脚本。
`

async function ensurePluginDirectory(): Promise<void> {
  const dir = pluginDirectory()
  await mkdir(dir, { recursive: true })
  const readme = path.join(dir, 'README.md')
  try {
    await stat(readme)
  } catch {
    await writeFile(readme, PLUGIN_README, 'utf8')
  }
}

async function loadPluginsNow(): Promise<void> {
  if (shuttingDown) {
    return
  }

  const dir = pluginDirectory()
  await ensurePluginDirectory()
  pluginState = await readPluginState(stateFilePath())

  let entries: string[] = []
  try {
    const all = await readdir(dir, { withFileTypes: true })
    entries = all
      .filter((entry) => entry.isFile() && /\.(js|cjs)$/i.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .sort()
      .slice(0, MAX_PLUGIN_FILES)
  } catch (error: unknown) {
    log.warn('[plugin] 读取插件目录失败:', toMessage(error))
    disposePluginEntries(loadedPlugins, 'reloaded')
    loadedPlugins = []
    return
  }

  const previousByFile = new Map(
    loadedPlugins.map((plugin) => [plugin.info.file, plugin.info] as const),
  )
  const next: LoadedPlugin[] = []
  for (const filePath of entries) {
    if (shuttingDown) {
      break
    }
    const file = path.basename(filePath)
    if (!isPluginEnabled(pluginState, file)) {
      next.push(createDisabledEntry(filePath, previousByFile.get(file)))
      continue
    }
    next.push(await loadPluginFile(filePath))
  }

  if (shuttingDown) {
    disposePluginEntries(next, 'shutdown')
    return
  }

  disposePluginEntries(loadedPlugins, 'reloaded')
  loadedPlugins = next
  const okCount = next.filter(
    (plugin) => plugin.info.enabled && plugin.info.error === null,
  ).length
  log.info(
    `[plugin] 已扫描 ${String(next.length)} 个插件，启用 ${String(okCount)} 个`,
  )
}

function ensurePluginsLoaded(): Promise<void> {
  if (shuttingDown) {
    return Promise.resolve()
  }
  if (loadPromise === null) {
    loadPromise = loadPluginsNow().catch((error: unknown) => {
      log.warn('[plugin] 插件加载失败:', toMessage(error))
    })
  }
  return loadPromise
}

function pluginListResult(): PluginListResult {
  return {
    dir: pluginDirectory(),
    plugins: loadedPlugins.map((plugin) => ({
      ...plugin.info,
      timerCount: plugin.timers.count(),
    })),
  }
}

export async function listPlugins(): Promise<PluginListResult> {
  await ensurePluginsLoaded()
  return pluginListResult()
}

function enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationChain.then(operation, operation)
  operationChain = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function reloadPlugins(): Promise<PluginListResult> {
  return enqueueOperation(async () => {
    if (shuttingDown) {
      return pluginListResult()
    }
    await ensurePluginsLoaded()
    if (shuttingDown) {
      return pluginListResult()
    }
    loadPromise = null
    await ensurePluginsLoaded()
    return pluginListResult()
  })
}

export function setPluginEnabled(
  file: string,
  enabled: boolean,
): Promise<PluginToggleResult> {
  return enqueueOperation(async () => {
    await ensurePluginsLoaded()
    if (shuttingDown) {
      return {
        ok: false,
        error: '应用正在退出，无法切换插件状态',
        list: pluginListResult(),
      }
    }
    if (!isValidPluginFileName(file)) {
      return {
        ok: false,
        error: '插件文件名不合法',
        list: pluginListResult(),
      }
    }
    const target = loadedPlugins.find((plugin) => plugin.info.file === file)
    if (target === undefined) {
      return {
        ok: false,
        error: '未找到该插件',
        list: pluginListResult(),
      }
    }
    if (target.info.enabled === enabled) {
      return { ok: true, list: pluginListResult() }
    }

    const nextState = setPluginEnabledState(pluginState, file, enabled)
    try {
      await writePluginState(stateFilePath(), nextState)
    } catch {
      return {
        ok: false,
        error: '保存插件状态失败，请重试',
        list: pluginListResult(),
      }
    }
    pluginState = nextState

    if (enabled) {
      const replacement = await loadPluginFile(target.filePath)
      if (shuttingDown) {
        disposePluginEntry(replacement, 'shutdown')
        return {
          ok: false,
          error: '应用正在退出，无法切换插件状态',
          list: pluginListResult(),
        }
      }
      loadedPlugins = loadedPlugins.map((plugin) =>
        plugin.info.file === file ? replacement : plugin,
      )
    } else {
      const previousInfo = target.info
      disposePluginEntry(target, 'disabled')
      const disabled = createDisabledEntry(target.filePath, previousInfo)
      loadedPlugins = loadedPlugins.map((plugin) =>
        plugin.info.file === file ? disabled : plugin,
      )
    }

    return { ok: true, list: pluginListResult() }
  })
}

export async function dispatchPluginEvent(
  event: PluginEventName,
  data: unknown,
): Promise<PluginDispatchResult> {
  if (shuttingDown) {
    return { results: [], errors: [] }
  }
  await ensurePluginsLoaded()

  const results: PluginHookResult[] = []
  const errors: string[] = []
  const snapshot = [...loadedPlugins]

  for (const plugin of snapshot) {
    if (!plugin.info.enabled) {
      continue
    }
    const handler = plugin.hooks[event]
    if (handler === undefined) {
      continue
    }
    if (!isPluginActive(plugin)) {
      continue
    }

    const api = createApi(plugin)
    const timeout = withTimeout(
      Promise.resolve().then(() => handler(data, api)),
      PLUGIN_TIMEOUT_MS,
    )
    const outcome: DispatchOutcome = await Promise.race<DispatchOutcome>([
      timeout.promise.then(
        (value): DispatchOutcome => ({ kind: 'value', value }),
        (error: unknown): DispatchOutcome => ({ kind: 'error', error }),
      ),
      plugin.lifecycle.signal.then(
        (): DispatchOutcome => ({ kind: 'inactive' }),
      ),
    ])

    if (outcome.kind === 'inactive' || !isPluginActive(plugin)) {
      timeout.cancel()
      log.info(
        `[plugin] 结果已丢弃（${disposalReasonText(plugin)}）: ${plugin.info.name}`,
      )
      continue
    }

    if (outcome.kind === 'error') {
      const message = `${plugin.info.name}: ${toMessage(outcome.error)}`
      errors.push(message.slice(0, 500))
      log.warn(`[plugin] ${event} 执行失败:`, message)
      continue
    }

    const normalized = normalizeResult(outcome.value)
    if (normalized !== null && results.length < MAX_RESULTS) {
      results.push(normalized)
    }
  }

  return { results, errors }
}

export function initPlugins(): void {
  void ensurePluginsLoaded()
}

export interface PluginRuntimeState {
  shuttingDown: boolean
  loadedCount: number
  enabledCount: number
  timerCount: number
}

export function getPluginRuntimeState(): PluginRuntimeState {
  return {
    shuttingDown,
    loadedCount: loadedPlugins.length,
    enabledCount: loadedPlugins.filter((plugin) => plugin.info.enabled).length,
    timerCount: loadedPlugins.reduce(
      (total, plugin) => total + plugin.timers.count(),
      0,
    ),
  }
}

/**
 * 仅供诊断包脱敏：返回已加载插件的文件名，绝不通过 IPC 暴露这份列表。
 * 诊断包只输出插件数量；日志里的插件文件名会在导出时被替换为 [REDACTED]。
 */
export function getPluginFileNamesForRedaction(): string[] {
  const names = new Set<string>()
  for (const plugin of loadedPlugins) {
    const infoFile = plugin.info.file.trim()
    if (infoFile.length > 0) {
      names.add(infoFile)
    }
    const basename = path.basename(plugin.filePath)
    if (basename.length > 0) {
      names.add(basename)
    }
  }
  return [...names]
}

/**
 * 退出清理：阻塞新加载，清理定时器与 hook，并等待在途加载结束。
 * 可重复调用。
 */
export async function disposePlugins(): Promise<void> {
  shuttingDown = true
  disposePluginEntries(loadedPlugins, 'shutdown')
  loadedPlugins = []

  const inFlightLoad = loadPromise
  if (inFlightLoad !== null) {
    try {
      await inFlightLoad
    } catch {
      // loadPluginsNow 内部已记录错误
    }
  }

  try {
    await operationChain
  } catch {
    // operationChain 的拒绝已由具体操作处理
  }

  disposePluginEntries(loadedPlugins, 'shutdown')
  loadedPlugins = []
  loadPromise = null
}

export function registerPluginIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(
    IPC_CHANNELS.pluginDispatch,
    async (_event, raw: unknown): Promise<PluginDispatchResult> => {
      if (!isRecord(raw) || !isPluginEventName(raw['event'])) {
        return { results: [], errors: ['未知的插件事件'] }
      }
      return dispatchPluginEvent(raw['event'], raw['data'])
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.pluginList,
    async (): Promise<PluginListResult> => {
      return listPlugins()
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.pluginReload,
    async (): Promise<PluginListResult> => {
      return reloadPlugins()
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.pluginSetEnabled,
    async (_event, raw: unknown): Promise<PluginToggleResult> => {
      if (
        !isRecord(raw) ||
        typeof raw['file'] !== 'string' ||
        raw['file'].length > 255 ||
        typeof raw['enabled'] !== 'boolean'
      ) {
        return {
          ok: false,
          error: '插件启用参数无效',
          list: await listPlugins(),
        }
      }
      return setPluginEnabled(raw['file'], raw['enabled'])
    },
  )

  ipcMain.handle(IPC_CHANNELS.pluginOpenDir, async (): Promise<boolean> => {
    try {
      await ensurePluginDirectory()
      const error = await shell.openPath(pluginDirectory())
      return error.length === 0
    } catch (error: unknown) {
      log.warn('[plugin] 打开插件目录失败:', toMessage(error))
      return false
    }
  })
}
