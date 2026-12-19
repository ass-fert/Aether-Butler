import * as fs from 'node:fs'
import * as path from 'node:path'
import { app, ipcMain, shell } from 'electron'
import type { BrowserWindow } from 'electron'
import { RunAnywhereMain } from '@runanywhere/electron/main'
import { Sherpa } from '@runanywhere/electron-sherpa'
import {
  IPC_CHANNELS,
  type VoiceModelInspection,
  type VoiceRuntimePaths,
} from '../shared/ipc'

/**
 * 离线语音运行时（Sprint 13）。
 *
 * 职责边界刻意收得很窄：
 * 1. 在主进程登记 Sherpa 后端插件，并启动 RunAnywhere 的 utility 进程宿主；
 * 2. 把宿主和渲染进程用 MessagePort 接起来（推理在 utility 里跑，
 *    主进程和渲染进程都不会被 STT 卡住）；
 * 3. 选定一个「原生库能读」的模型目录，并对模型做体检。
 *
 * 真正的识别逻辑在渲染进程（src/core/useVoiceSession.ts）：麦克风只能在渲染
 * 进程拿，模型注册与识别都走 window.runanywhere 的 RPC。
 */

/** 用户自备模型的子目录名（下挂在选定的 voice 根目录下） */
const MODELS_SUBDIR = path.join('models', 'sherpa')

/** SDK 内部状态（注册表 / 日志 / 安全存储）的子目录名 */
const SDK_SUBDIR = 'sdk'

/**
 * 体检时最多回传多少个文件名给 UI，防止一个塞了几千个文件的目录刷爆 IPC
 */
const MAX_LISTED_FILES = 40

/**
 * 纯 ASCII 路径判定。
 *
 * 这不是洁癖，是本机实测的硬约束：Sherpa-ONNX 后端用窄字符路径判存在性，
 * 路径里一旦有中文（例如 userData 是 `%APPDATA%\AI 管家`），它会直接报
 * "Model path does not exist" —— 文件明明在那里。所以模型目录必须落在纯 ASCII
 * 的位置上，SDK 自己的状态目录同理（它会往下写注册表与日志）。
 */
const ASCII_PATH = /^[\x20-\x7E]*$/

interface VoiceRoots {
  /** <root>/models/sherpa */
  modelsDir: string
  /** <root>/sdk —— 交给 SDK 的 baseDir */
  sdkBaseDir: string
  /** <root>/sdk/secure —— 交给 SDK 的 secureDir */
  sdkSecureDir: string
  /** false 表示连兜底路径都带非 ASCII 字符，此时语音一定加载失败，UI 要直说 */
  unicodeSafe: boolean
}

let runtime: RunAnywhereMain | null = null
let sherpaRegistered = false
let roots: VoiceRoots | null = null

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ensureDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true })
    return true
  } catch (error: unknown) {
    console.warn('[voice] 创建目录失败:', dir, toMessage(error))
    return false
  }
}

/**
 * 选一个「原生库能读」的根目录。
 *
 * 候选顺序就是「越贴近应用越好」：
 * 1. <userData>/voice —— 数据跟着应用走；开发环境下 userData 就是纯 ASCII 的
 *    `%APPDATA%\ai-butler`，正式包因为 productName 是中文而不可用；
 * 2. %ProgramData%\ai-butler\voice —— 机器级、ASCII；用户对自己建的子目录有
 *    写权限，不需要管理员；
 * 3. %PUBLIC%\ai-butler\voice —— 最后的 ASCII 兜底。
 *
 * 选中结果缓存：同一进程内三个入口（路径查询 / 体检 / 打开目录）必须一致。
 */
function resolveRoots(): VoiceRoots {
  if (roots !== null) {
    return roots
  }

  const candidates = [
    path.join(app.getPath('userData'), 'voice'),
    path.join(process.env['ProgramData'] ?? 'C:\\ProgramData', 'ai-butler', 'voice'),
    path.join(process.env['PUBLIC'] ?? 'C:\\Users\\Public', 'ai-butler', 'voice'),
  ]

  for (const root of candidates) {
    if (!ASCII_PATH.test(root)) {
      continue
    }
    const modelsDir = path.join(root, MODELS_SUBDIR)
    const sdkBaseDir = path.join(root, SDK_SUBDIR)
    if (!ensureDir(modelsDir) || !ensureDir(sdkBaseDir)) {
      continue
    }
    roots = {
      modelsDir,
      sdkBaseDir,
      sdkSecureDir: path.join(sdkBaseDir, 'secure'),
      unicodeSafe: true,
    }
    return roots
  }

  // 三个候选都不可用（极少见：连 ProgramData 都写不了且用户名是中文）
  const fallbackRoot = candidates[0]
  ensureDir(path.join(fallbackRoot, MODELS_SUBDIR))
  ensureDir(path.join(fallbackRoot, SDK_SUBDIR))
  roots = {
    modelsDir: path.join(fallbackRoot, MODELS_SUBDIR),
    sdkBaseDir: path.join(fallbackRoot, SDK_SUBDIR),
    sdkSecureDir: path.join(fallbackRoot, SDK_SUBDIR, 'secure'),
    unicodeSafe: false,
  }
  return roots
}

function runtimePaths(): VoiceRuntimePaths {
  const resolved = resolveRoots()
  return {
    voiceModelsDir: resolved.modelsDir,
    sdkModelsDir: path.join(resolved.sdkBaseDir, 'RunAnywhere', 'Models'),
    sdkBaseDir: resolved.sdkBaseDir,
    sdkSecureDir: resolved.sdkSecureDir,
    platform: process.platform,
    arch: process.arch,
    modelPathIsAsciiSafe: resolved.unicodeSafe,
  }
}

/** 只允许字母数字点横线下划线：模型 id 会直接拼进路径，必须挡住路径穿越 */
function isSafeModelId(modelId: string): boolean {
  return /^[A-Za-z0-9._-]{1,120}$/.test(modelId) && modelId !== '.' && modelId !== '..'
}

/**
 * 判断一套文件属于哪种 Sherpa-ONNX 布局。
 *
 * 这个顺序不是随便定的：本 SDK 的 sherpa 后端只带了「离线识别器」，
 * 而流式 zipformer 的文件名（encoder/decoder/joiner）和离线 transducer 完全一样，
 * 唯一可靠的区分点就是 joiner 的存在。先判它，才能把「不支持」说清楚，
 * 而不是让 commons 在加载时去猜（实测会在 native 里直接 abort）。
 */
function detectLayout(files: readonly string[]): VoiceModelInspection['layout'] {
  const hasJoiner = files.some((name) => /joiner.*\.onnx$/i.test(name))
  const hasEncoder = files.some((name) => /encoder.*\.onnx$/i.test(name))
  const hasDecoder = files.some((name) => /decoder.*\.onnx$/i.test(name))
  if (hasJoiner && hasEncoder && hasDecoder) {
    return 'streaming-transducer'
  }
  // whisper 的导出文件名形如 tiny-encoder.int8.onnx / tiny-decoder.int8.onnx
  if (hasEncoder && hasDecoder) {
    return 'whisper'
  }
  // paraformer / sensevoice：一个 model.onnx + tokens.txt
  if (
    files.some((name) => /^model.*\.onnx$/i.test(name)) &&
    files.some((name) => /tokens\.txt$/i.test(name))
  ) {
    return 'paraformer'
  }
  return 'unknown'
}

function inspectModel(modelId: string): VoiceModelInspection {
  const resolved = resolveRoots()
  const dir = path.join(resolved.modelsDir, modelId)
  const result: VoiceModelInspection = {
    modelId,
    dir,
    exists: false,
    ready: false,
    layout: 'unknown',
    files: [],
    message: null,
  }

  if (!isSafeModelId(modelId)) {
    result.message = `模型目录名 "${modelId}" 不合法：只能用字母、数字、点、横线和下划线。`
    return result
  }

  if (!resolved.unicodeSafe) {
    // 原生库读不了非 ASCII 路径：这条原因必须压过「模型放错位置」，
    // 否则用户会把模型搬来搬去也修不好
    result.message =
      '语音模型目录的路径里有非 ASCII 字符，Sherpa-ONNX 的原生库读不了这类路径。\n' +
      `当前目录：${dir}\n` +
      '请把模型放到纯英文路径下（例如 D:\\ai-butler\\models\\sherpa\\<模型名>）。'
    return result
  }

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    result.message =
      `还没有找到语音模型。请把 Sherpa-ONNX 模型解压到这个目录：\n${dir}\n` +
      '（解压后应当是上面这个目录里直接能看到 *.onnx 与 tokens.txt，而不是再多套一层同名文件夹）'
    result.exists = false
    return result
  }

  result.exists = true
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
  result.files = files.slice(0, MAX_LISTED_FILES)
  result.layout = detectLayout(files)

  if (files.length === 0) {
    result.message =
      `模型目录是空的：${dir}\n` + '请把解压出来的 *.onnx 与 tokens.txt 直接放进这个目录。'
    return result
  }

  if (result.layout === 'streaming-transducer') {
    result.message =
      '这个目录里是「流式 transducer / zipformer」模型（同时有 encoder、decoder、joiner）。\n' +
      '本版本的 Sherpa-ONNX 后端只带离线识别器，加载这类模型会让底层直接崩溃，因此已阻止。\n' +
      '请改用离线模型（例如 Whisper）：whisper 的文件名是 *-encoder.onnx / *-decoder.onnx / *-tokens.txt，没有 joiner。'
    return result
  }

  if (result.layout === 'unknown') {
    result.message =
      `在 ${dir} 里没有认出可用的模型文件。\n` +
      '需要的是一套离线模型：Whisper（*-encoder.onnx、*-decoder.onnx、*-tokens.txt）或 Paraformer（model.onnx + tokens.txt）。'
    return result
  }

  if (!files.some((name) => /tokens\.txt$/i.test(name))) {
    result.message = `模型目录里缺少 tokens.txt：${dir}`
    return result
  }

  result.ready = true
  result.message = null
  return result
}

function registerVoiceIpcHandlers(): void {
  ipcMain.handle(IPC_CHANNELS.voiceRuntimePaths, (): VoiceRuntimePaths => runtimePaths())

  ipcMain.handle(
    IPC_CHANNELS.voiceInspectModel,
    (_event, modelId: unknown): VoiceModelInspection => {
      // 渲染进程传来的东西一律不可信：类型不对就当成「没有模型」处理
      if (typeof modelId !== 'string' || modelId.trim().length === 0) {
        return {
          modelId: '',
          dir: resolveRoots().modelsDir,
          exists: false,
          ready: false,
          layout: 'unknown',
          files: [],
          message: '没有配置语音模型目录名。',
        }
      }
      return inspectModel(modelId.trim())
    },
  )

  ipcMain.handle(IPC_CHANNELS.voiceOpenModelDir, async (): Promise<boolean> => {
    const dir = resolveRoots().modelsDir
    try {
      // 目录可能还不存在：先建好再打开，用户看到的始终是「把模型丢这里」的那个位置
      fs.mkdirSync(dir, { recursive: true })
      const error = await shell.openPath(dir)
      if (error.length > 0) {
        console.error('[voice] 打开模型目录失败:', error)
        return false
      }
      return true
    } catch (error: unknown) {
      console.error('[voice] 打开模型目录异常:', toMessage(error))
      return false
    }
  })
}

/**
 * 启动语音运行时。必须在 app.whenReady 之后、创建窗口之前调用。
 *
 * 插件登记放在这里而不是模块顶层：`Sherpa.register()` 会把 DLL 的绝对路径写进
 * `RUNANYWHERE_PLUGIN_PATHS`，而 fork 宿主时才读这个变量 —— 代价是它要求路径
 * 存在（打包后走 app.asar.unpacked，见 electron-builder.json 的 asarUnpack）。
 */
export function initVoiceRuntime(): void {
  try {
    if (!sherpaRegistered) {
      Sherpa.register()
      sherpaRegistered = true
    }

    const resolved = resolveRoots()

    registerVoiceIpcHandlers()

    runtime = new RunAnywhereMain({
      onExit: (code: number) => {
        // 宿主挂了不该让整个应用跟着挂：渲染层的 in-flight 调用会被 reject，
        // 下一次 connect() 会自动重新 fork（SDK 内部实现）。
        console.error(`[voice] RunAnywhere 宿主进程退出（code=${String(code)}）`)
      },
    })
    console.info('[voice] 语音运行时已就绪，模型目录:', resolved.modelsDir)
    if (!resolved.unicodeSafe) {
      console.warn('[voice] 模型目录含非 ASCII 字符，Sherpa 原生库将无法加载模型')
    }
  } catch (error: unknown) {
    // 语音是可选能力：插件缺失/平台不支持时不能让主进程起不来
    runtime = null
    console.error('[voice] 语音运行时初始化失败:', toMessage(error))
  }
}

/**
 * 把窗口和 utility 宿主用 MessagePort 接起来。
 *
 * 每次 did-finish-load 都要调（刷新页面会新建一个渲染进程，旧端口随之作废）。
 * SDK 内部对同一个 webContents 只登记一次销毁清理，重复调用是安全的。
 */
export function attachVoiceRuntime(win: BrowserWindow): void {
  if (runtime === null || win.isDestroyed()) {
    return
  }
  try {
    runtime.connect(win.webContents)
  } catch (error: unknown) {
    console.error('[voice] 连接语音宿主失败:', toMessage(error))
  }
}

/** 退出前杀掉 utility 宿主，避免残留子进程 */
export function disposeVoiceRuntime(): void {
  if (runtime === null) {
    return
  }
  try {
    runtime.kill()
  } catch (error: unknown) {
    console.error('[voice] 关闭语音宿主失败:', toMessage(error))
  }
  runtime = null
}

/** 只读：离线语音 utility 宿主是否仍存活。 */
export function isVoiceRuntimeActive(): boolean {
  return runtime !== null
}

/** 只读：Sherpa 后端插件是否已登记（健康中心与原生模块诊断使用）。 */
export function isSherpaPluginRegistered(): boolean {
  return sherpaRegistered
}

/** 只读：健康中心体检当前离线语音模型，不初始化/不重新加载 SDK。 */
export function inspectVoiceModelForHealth(modelId: string): VoiceModelInspection {
  return inspectModel(modelId)
}

/** 只读：诊断包的路径占位符需要 voiceModelsDir / sdkModelsDir 等根目录。 */
export function getVoiceRuntimePathsSnapshot(): VoiceRuntimePaths {
  return runtimePaths()
}
