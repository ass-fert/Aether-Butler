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
} from '../shared/ipc'

/**
 * 用户插件系统（Sprint 8.5）。
 *
 * 目录：userData/plugins/*.js（或 .cjs）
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
 * - 只暴露 fetch、URL、编码器、定时器、受限 console 与 api；
 * - 每个 hook 8 秒超时，异常按插件隔离；
 * - vm 不是绝对安全沙箱，插件应视为用户自己信任的本地代码。
 *
 * 事件总线：
 * - 渲染进程通过 plugin:dispatch 发事件，主进程调用对应 hook；
 * - 插件可以调用 api.emit(event, data) 主动向所有窗口广播自定义事件；
 * - 渲染进程的 eventBus 负责订阅与归一化。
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

interface PluginApi {
  fetch: typeof fetch
  log: (...args: unknown[]) => void
  getVersion: () => string
  getPlatform: () => string
  emit: (event: string, data: unknown) => void
}

interface LoadedPlugin {
  info: PluginInfo
  filePath: string
  mtimeMs: number
  hooks: Partial<Record<PluginEventName, PluginHandler>>
}

let loadedPlugins: LoadedPlugin[] = []
let loadPromise: Promise<void> | null = null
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

function createApi(name: string): PluginApi {
  return Object.freeze({
    fetch: (...args: Parameters<typeof fetch>): ReturnType<typeof fetch> => fetch(...args),
    log: (...args: unknown[]): void => {
      log.info(`[plugin:${name}]`, ...args)
    },
    getVersion: (): string => app.getVersion(),
    getPlatform: (): string => process.platform,
    emit: (event: string, data: unknown): void => {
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

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`插件执行超时（${String(timeoutMs)}ms）`))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * 用 vm 执行 CommonJS 风格插件。
 * 注意：不要给 sandbox 加 process/require，否则「受限 API」就名存实亡。
 */
function evaluatePlugin(
  code: string,
  filePath: string,
): { exported: Record<string, unknown> } | { error: string } {
  const pluginModule: { exports: Record<string, unknown> } = { exports: {} }
  const sandbox: Record<string, unknown> = {
    module: pluginModule,
    exports: pluginModule.exports,
    console: {
      log: (...args: unknown[]) => log.info(`[plugin:${path.basename(filePath)}]`, ...args),
      info: (...args: unknown[]) => log.info(`[plugin:${path.basename(filePath)}]`, ...args),
      warn: (...args: unknown[]) => log.warn(`[plugin:${path.basename(filePath)}]`, ...args),
      error: (...args: unknown[]) => log.error(`[plugin:${path.basename(filePath)}]`, ...args),
    },
    fetch: (...args: Parameters<typeof fetch>): ReturnType<typeof fetch> => fetch(...args),
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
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
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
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

async function loadPluginFile(filePath: string): Promise<LoadedPlugin> {
  const baseInfo: PluginInfo = {
    file: path.basename(filePath),
    name: path.basename(filePath),
    hooks: [],
    error: null,
  }

  try {
    const info = await stat(filePath)
    if (info.size > MAX_PLUGIN_SIZE_BYTES) {
      return {
        info: { ...baseInfo, error: '插件文件超过 512KB 上限' },
        filePath,
        mtimeMs: info.mtimeMs,
        hooks: {},
      }
    }
    const code = await readFile(filePath, 'utf8')
    const evaluated = evaluatePlugin(code, filePath)
    if ('error' in evaluated) {
      return {
        info: { ...baseInfo, error: evaluated.error },
        filePath,
        mtimeMs: info.mtimeMs,
        hooks: {},
      }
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
      return {
        info: { ...baseInfo, name, error: '没有实现任何已知 hook' },
        filePath,
        mtimeMs: info.mtimeMs,
        hooks: {},
      }
    }

    return {
      info: { ...baseInfo, name, hooks: hookNames },
      filePath,
      mtimeMs: info.mtimeMs,
      hooks,
    }
  } catch (error: unknown) {
    return {
      info: { ...baseInfo, error: toMessage(error) },
      filePath,
      mtimeMs: 0,
      hooks: {},
    }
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

插件以用户自己的权限运行，请只安装你信任的脚本。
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
  const dir = pluginDirectory()
  await ensurePluginDirectory()

  let entries: string[] = []
  try {
    const all = await readdir(dir, { withFileTypes: true })
    entries = all
      .filter((entry) => entry.isFile() && /\.(js|cjs)$/i.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
      .slice(0, MAX_PLUGIN_FILES)
  } catch (error: unknown) {
    log.warn('[plugin] 读取插件目录失败:', toMessage(error))
    loadedPlugins = []
    return
  }

  const previous = new Map(loadedPlugins.map((plugin) => [plugin.filePath, plugin]))
  const next: LoadedPlugin[] = []
  for (const filePath of entries) {
    const cached = previous.get(filePath)
    try {
      const info = await stat(filePath)
      if (cached !== undefined && cached.mtimeMs === info.mtimeMs) {
        next.push(cached)
        continue
      }
    } catch {
      // 文件刚被删除：走重新加载，最终会得到错误项
    }
    next.push(await loadPluginFile(filePath))
  }

  loadedPlugins = next
  const okCount = next.filter((plugin) => plugin.info.error === null).length
  log.info(`[plugin] 已扫描 ${String(next.length)} 个插件，成功 ${String(okCount)} 个`)
}

function ensurePluginsLoaded(): Promise<void> {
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
    plugins: loadedPlugins.map((plugin) => ({ ...plugin.info })),
  }
}

async function dispatchToPlugins(
  event: PluginEventName,
  data: unknown,
): Promise<PluginDispatchResult> {
  await ensurePluginsLoaded()

  const results: PluginHookResult[] = []
  const errors: string[] = []

  for (const plugin of loadedPlugins) {
    const handler = plugin.hooks[event]
    if (handler === undefined) {
      continue
    }
    try {
      const api = createApi(plugin.info.name)
      const raw = await withTimeout(
        Promise.resolve(handler(data, api)),
        PLUGIN_TIMEOUT_MS,
      )
      const normalized = normalizeResult(raw)
      if (normalized !== null && results.length < MAX_RESULTS) {
        results.push(normalized)
      }
    } catch (error: unknown) {
      const message = `${plugin.info.name}: ${toMessage(error)}`
      errors.push(message.slice(0, 500))
      log.warn(`[plugin] ${event} 执行失败:`, message)
    }
  }

  return { results, errors }
}

export function initPlugins(): void {
  void ensurePluginsLoaded()
}

export function registerPluginIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.pluginDispatch, async (_event, raw: unknown): Promise<PluginDispatchResult> => {
    if (!isRecord(raw) || !isPluginEventName(raw['event'])) {
      return { results: [], errors: ['未知的插件事件'] }
    }
    return dispatchToPlugins(raw['event'], raw['data'])
  })

  ipcMain.handle(IPC_CHANNELS.pluginList, async (): Promise<PluginListResult> => {
    await ensurePluginsLoaded()
    return pluginListResult()
  })

  ipcMain.handle(IPC_CHANNELS.pluginReload, async (): Promise<PluginListResult> => {
    await ensurePluginDirectory()
    loadPromise = null
    loadedPlugins = []
    await ensurePluginsLoaded()
    return pluginListResult()
  })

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
