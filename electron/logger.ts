import { app, ipcMain } from 'electron'
import log from 'electron-log/main'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  IPC_CHANNELS,
  type AppInfo,
  type RendererLogPayload,
} from '../shared/ipc'
import { redactSensitiveText } from '../shared/redaction'
import { getAiKeyForRedaction } from './aiClient'
import { getLanTokenForRedaction } from './lanRemote'

/**
 * 本地崩溃日志（Sprint 8.1 任务二）。
 *
 * 分工：
 * - 主进程：console.* / uncaughtException / unhandledRejection → userData/logs/main.log
 * - 渲染进程：ErrorBoundary、window.onerror、unhandledrejection → userData/logs/renderer.log
 *
 * 为什么必须自己指定 resolvePathFn：
 * electron-log 的默认目录在 Windows 上是 userData/logs，在 macOS 上是
 * ~/Library/Logs/<appName> —— 跨平台行为不一致，用户按文档找不到文件。
 * 这里统一到 app.getPath('userData')/logs，设置面板展示的路径也是同一个。
 */

/** 主日志轮转阈值：5MB，超过后 electron-log 会改名成 main.old.log 再开新文件 */
const MAX_MAIN_LOG_SIZE = 5 * 1024 * 1024
/** 渲染进程日志轮转阈值：2MB；错误日志通常远小于主日志 */
const MAX_RENDERER_LOG_SIZE = 2 * 1024 * 1024
/** 单条日志正文上限：防止某次异常把整个 DOM 序列化进来 */
const MAX_MESSAGE_LENGTH = 8_000
/** 单次堆栈上限 */
const MAX_STACK_LENGTH = 20_000
/** 来源标记上限 */
const MAX_SOURCE_LENGTH = 80

const LOG_DIR_NAME = 'logs'
const MAIN_LOG_FILE_NAME = 'main.log'
const RENDERER_LOG_FILE_NAME = 'renderer.log'

let initialized = false
let logDirPath = ''
let mainLogPath = ''
let rendererLogPath = ''
/**
 * 渲染进程专用 logger：独立的文件 transport，写入 renderer.log。
 * 不设置 console transport（level=false），否则每条前端错误都会在终端再刷一遍。
 */
let rendererLogger: ReturnType<typeof log.create> | null = null

/** 导出/写入日志前需要替换掉的当前秘密值：API Key、局域网 Token */
function collectLogSecrets(): string[] {
  const secrets: string[] = []
  try {
    const key = getAiKeyForRedaction()
    if (key !== null && key.length > 0) {
      secrets.push(key)
    }
  } catch {
    // 读取失败时仍按通用模式脱敏，不影响导出
  }
  try {
    const token = getLanTokenForRedaction()
    if (token !== null && token.length > 0) {
      secrets.push(token)
    }
  } catch {
    // 同上
  }
  return secrets
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ensureLogDirectory(): void {
  fs.mkdirSync(logDirPath, { recursive: true })
}

/**
 * 接管 console.*。
 *
 * 安全性说明：electron-log 的 console transport 在**模块加载时**就把原始
 * console 方法捕获进了 `consoleMethods` 常量（见 electron-log/src/node/transports/console.js），
 * 所以这里改写 console 不会形成 console.log → log.info → console.log 的无限递归。
 * 本函数必须在 import 之后调用（initLogger 由 main.ts 在启动时调用，满足这个前提）。
 */
function patchConsole(): void {
  console.log = (...args: unknown[]): void => {
    log.info(...args)
  }
  console.info = (...args: unknown[]): void => {
    log.info(...args)
  }
  console.warn = (...args: unknown[]): void => {
    log.warn(...args)
  }
  console.error = (...args: unknown[]): void => {
    log.error(...args)
  }
  console.debug = (...args: unknown[]): void => {
    log.debug(...args)
  }
}

/**
 * 初始化日志系统。必须在 app ready 之前调用：
 * bootstrap 里更早抛出的异常同样要落盘，否则用户只能看到「应用没起来」。
 */
export function initLogger(): void {
  if (initialized) {
    return
  }
  initialized = true

  logDirPath = path.join(app.getPath('userData'), LOG_DIR_NAME)
  mainLogPath = path.join(logDirPath, MAIN_LOG_FILE_NAME)
  rendererLogPath = path.join(logDirPath, RENDERER_LOG_FILE_NAME)

  try {
    ensureLogDirectory()
  } catch (error: unknown) {
    // 目录都建不出来时保持应用可启动：日志能力降级，但不能成为启动失败的原因
    console.error('[logger] 创建日志目录失败:', error instanceof Error ? error.message : String(error))
  }

  log.transports.file.resolvePathFn = (): string => mainLogPath
  log.transports.file.level = 'info'
  log.transports.file.maxSize = MAX_MAIN_LOG_SIZE
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'

  // 开发期把 debug 打到终端；生产只保留 info 以上，避免刷屏
  log.transports.console.level = app.isPackaged ? 'info' : 'debug'

  patchConsole()

  rendererLogger = log.create({ logId: 'renderer' })
  rendererLogger.transports.file.resolvePathFn = (): string => rendererLogPath
  rendererLogger.transports.file.level = 'info'
  rendererLogger.transports.file.maxSize = MAX_RENDERER_LOG_SIZE
  rendererLogger.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'
  rendererLogger.transports.console.level = false
  // 渲染进程日志只应该由我们自己的 IPC 写入，不接 electron-log 的 renderer 通道
  rendererLogger.transports.ipc.level = false

  /**
   * 未捕获异常 / 未处理的 Promise rejection。
   * showDialog=false：崩溃要留证据，但不应在用户面前弹一个只有堆栈的英文对话框；
   * 渲染层已经有降级卡片，主进程启动失败也在 bootstrap 的 catch 里处理。
   */
  log.errorHandler.startCatching({ showDialog: false })

  log.info('[logger] 日志系统已初始化', {
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    file: mainLogPath,
  })
}

/** 校验来自渲染进程的日志负载；非法数据一律丢弃，不让它污染日志文件 */
export function parseRendererLogPayload(raw: unknown): RendererLogPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const level = raw['level']
  const message = raw['message']
  const source = raw['source']
  const at = raw['at']

  if (level !== 'info' && level !== 'warn' && level !== 'error') {
    return null
  }
  if (typeof message !== 'string' || typeof source !== 'string') {
    return null
  }
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    return null
  }

  const payload: RendererLogPayload = {
    level,
    message: message.slice(0, MAX_MESSAGE_LENGTH),
    source: source.slice(0, MAX_SOURCE_LENGTH),
    at: Math.trunc(at),
  }

  const stack = raw['stack']
  if (typeof stack === 'string' && stack.trim().length > 0) {
    payload.stack = stack.slice(0, MAX_STACK_LENGTH)
  }
  return payload
}

/** 把一条渲染进程异常写进 renderer.log */
export function writeRendererLog(
  payload: RendererLogPayload,
  knownSecrets: readonly string[] = collectLogSecrets(),
): void {
  if (rendererLogger === null) {
    return
  }
  const head = `[${payload.source}] ${redactSensitiveText(payload.message, knownSecrets)}`
  const stack =
    payload.stack === undefined || payload.stack.length === 0
      ? ''
      : redactSensitiveText(payload.stack, knownSecrets)
  const text = stack.length === 0 ? head : `${head}\n${stack}`

  switch (payload.level) {
    case 'error':
      rendererLogger.error(text)
      break
    case 'warn':
      rendererLogger.warn(text)
      break
    case 'info':
      rendererLogger.info(text)
      break
  }
}

/** 供「关于」面板展示的运行时信息 */
export function getAppInfo(): AppInfo {
  return {
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron ?? 'unknown',
    chrome: process.versions.chrome ?? 'unknown',
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    logPath: mainLogPath,
  }
}

export interface LogFilePaths {
  dir: string
  main: string
  mainOld: string
  renderer: string
  rendererOld: string
}

/**
 * 只读：诊断包读取 electron-log 当前文件与上一份轮转文件。
 * electron-log 的轮转命名是 `<name>.old.<ext>`（main.log → main.old.log）。
 */
export function getLogFilePaths(): LogFilePaths {
  const rotateOldName = (filePath: string): string => {
    if (filePath.length === 0) {
      return ''
    }
    const parsed = path.parse(filePath)
    return path.join(parsed.dir, `${parsed.name}.old${parsed.ext}`)
  }
  return {
    dir: logDirPath,
    main: mainLogPath,
    mainOld: rotateOldName(mainLogPath),
    renderer: rendererLogPath,
    rendererOld: rotateOldName(rendererLogPath),
  }
}

/** 注册日志相关 IPC；由 electron/ipc.ts 的 registerIpcHandlers 统一调用 */
export function registerLoggerIpc(): void {
  ipcMain.handle(IPC_CHANNELS.rendererError, (_event, raw: unknown): boolean => {
    const payload = parseRendererLogPayload(raw)
    if (payload === null) {
      log.warn('[logger] 收到非法的渲染进程日志负载，已丢弃')
      return false
    }
    writeRendererLog(payload)
    return true
  })

  ipcMain.handle(IPC_CHANNELS.appInfo, (): AppInfo => getAppInfo())
}
