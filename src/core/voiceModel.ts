import type { VoiceModelInspection } from '../../shared/ipc'
import type { RunAnywhereBridge } from '@/types/runanywhere'

/**
 * 离线语音模型（Sherpa-ONNX）的目录约定与注册流程（Sprint 13）。
 *
 * 为什么需要「注册」这一步：Sherpa-ONNX 的一模型 = 一个目录（encoder/decoder/
 * tokens 好几个文件），commons 的模型注册表里只有「本地路径」这一种描述方式，
 * 而 `models.register({ path })` 这个便捷入口在本版本只接受 http(s) URL
 * （实测报 "model.download_url must be an http(s) URL"）。
 * 因此走的是 `models.import()`：它是官方文档里「已经放在磁盘上的模型」入口，
 * `copyIntoManagedStorage: false` 表示原地登记，不复制那几百 MB。
 */

/**
 * proto 枚举序号（来自 runanywhere.v1.ModelCategory / InferenceFramework /
 * ModelSource）。这些值由 commons 的 C 枚举固定，SDK 版本升级不会改。
 * 渲染进程不能 import @runanywhere/proto-ts（那是 Node 侧依赖），所以在这里
 * 显式声明，并用 `as const` 保证类型收窄。
 */
const MODEL_CATEGORY_SPEECH_RECOGNITION = 2
const INFERENCE_FRAMEWORK_SHERPA = 12
const MODEL_SOURCE_LOCAL = 2

/** 一次识别的音频采样率：整个语音链路唯一的采样率 */
export const VOICE_SAMPLE_RATE = 16000

/**
 * 推荐模型清单。URL 都指向 k2-fsa/sherpa-onnx 的官方 release（GitHub），
 * 压缩包解开后就是一个以模型名命名的目录 —— 正好对上我们的目录约定。
 *
 * 只列「亲测能在这个 SDK 上加载」的模型：
 * 流式 zipformer 那一类（encoder + decoder + joiner）会被 sherpa 后端误判成
 * 离线 NeMo transducer，加载时在 native 层直接 abort，所以不在推荐里。
 */
export interface VoiceModelPreset {
  /** 同时是 <voiceModelsDir> 下的目录名，也是 SDK 里的模型 id */
  id: string
  label: string
  /** 压缩包大小（MB），用于给用户建立下载预期 */
  sizeMB: number
  /** 解压后要放进 <voiceModelsDir> 的目录名，通常等于 id */
  folder: string
  url: string
  /** 中文可识别；false 表示只认英文 */
  chinese: boolean
  note: string
}

export const VOICE_MODEL_PRESETS: readonly VoiceModelPreset[] = [
  {
    id: 'sherpa-onnx-whisper-small',
    label: 'Whisper small（多语言，推荐）',
    sizeMB: 639,
    folder: 'sherpa-onnx-whisper-small',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-small.tar.bz2',
    chinese: true,
    note: '中文识别质量与体积的平衡点。CPU 上 3 秒语音约 0.6~1.5 秒出字。',
  },
  {
    id: 'sherpa-onnx-whisper-tiny',
    label: 'Whisper tiny（多语言，先跑通）',
    sizeMB: 116,
    folder: 'sherpa-onnx-whisper-tiny',
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-tiny.tar.bz2',
    chinese: true,
    note: '下载最快，但中文错字明显，只适合先验证链路是否通。',
  },
]

/** 默认模型：装上就能用的那个 */
export const DEFAULT_VOICE_MODEL_ID = 'sherpa-onnx-whisper-small'

/** 默认识别语言：中文场景下不指定语言会让 whisper 偶尔猜成粤语/日语 */
export const DEFAULT_VOICE_LANGUAGE = 'zh'

export function findVoiceModelPreset(modelId: string): VoiceModelPreset | null {
  return VOICE_MODEL_PRESETS.find((preset) => preset.id === modelId) ?? null
}

/** 模型目录名 → 绝对路径。主进程给的路径是 Windows 反斜杠，这里跟随它的风格 */
export function joinModelPath(baseDir: string, child: string): string {
  const separator = baseDir.includes('\\') ? '\\' : '/'
  const trimmed = baseDir.endsWith(separator) ? baseDir.slice(0, -1) : baseDir
  return `${trimmed}${separator}${child}`
}

/** 比较两个路径是否指向同一处（只做分隔符归一，不做大小写/短路径解析） */
function samePath(left: string | undefined, right: string): boolean {
  if (left === undefined) {
    return false
  }
  const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '')
  return normalize(left).toLowerCase() === normalize(right).toLowerCase()
}

/**
 * 模型不可用（没下载 / 放错位置 / 布局不支持）。
 *
 * 单独一个类而不是拼字符串，是因为调用方要区分「模型问题」和「麦克风问题」：
 * 前者不该关掉语音开关，只需要提示用户去下载。
 */
export class VoiceModelUnavailableError extends Error {
  /** 用户应该把模型放到哪 */
  readonly dir: string
  /** 当前目录的体检结果，UI 可以直接展示 files / layout */
  readonly inspection: VoiceModelInspection | null
  readonly modelId: string

  constructor(message: string, modelId: string, dir: string, inspection: VoiceModelInspection | null) {
    super(message)
    this.name = 'VoiceModelUnavailableError'
    this.modelId = modelId
    this.dir = dir
    this.inspection = inspection
  }
}

/** 给 UI 用的一段完整提示：路径 + 推荐下载地址 + 解压方式 */
export function describeModelSetup(modelId: string, dir: string): string {
  const preset = findVoiceModelPreset(modelId)
  const lines = [`离线语音需要一个 Sherpa-ONNX 模型，请先下载并解压到：${dir}`]
  if (preset !== null) {
    lines.push(
      `下载（${preset.label}，约 ${preset.sizeMB} MB）：${preset.url}`,
      `解压后应当是 ${dir} 里直接能看到 *.onnx 与 tokens.txt（不要再套一层同名文件夹）。`,
    )
  } else {
    lines.push(
      '模型需要是离线 Whisper（*-encoder.onnx / *-decoder.onnx / *-tokens.txt）或 Paraformer（model.onnx + tokens.txt）。',
    )
  }
  lines.push('注意：模型路径必须是纯英文/数字（Sherpa 的原生库读不了中文路径）。')
  return lines.join('\n')
}

/**
 * 把本地模型目录登记进 SDK 并加载为当前 STT 模型。
 *
 * 幂等：重复调用不会重复导入，也不会重复加载（`models.load` 对已驻留的同一个
 * id 是空操作），所以每次打开语音都可以放心走一遍。
 */
export async function loadVoiceModel(
  ra: RunAnywhereBridge,
  modelId: string,
  modelDir: string,
): Promise<void> {
  let alreadyRegistered = false
  try {
    const existing = await ra.models.get(modelId)
    alreadyRegistered = existing !== null && samePath(existing.localPath, modelDir)
  } catch {
    // 注册表里没有这个 id 时 SDK 会抛，这属于正常情况：继续走导入
    alreadyRegistered = false
  }

  if (!alreadyRegistered) {
    await ra.models.import({
      model: {
        id: modelId,
        name: modelId,
        category: MODEL_CATEGORY_SPEECH_RECOGNITION,
        framework: INFERENCE_FRAMEWORK_SHERPA,
        source: MODEL_SOURCE_LOCAL,
        localPath: modelDir,
      },
      sourcePath: modelDir,
      // 原地登记：用户的模型不必再被复制一份到 SDK 的托管目录
      copyIntoManagedStorage: false,
      overwriteExisting: true,
      // 让 commons 自己校验：我们已经在主进程做过一次体检，这里不重复拦
      validateBeforeRegister: false,
      files: [],
    })
  }

  await ra.models.load(modelId)

  const state = await ra.stt.state()
  if (!state.isReady) {
    throw new Error('语音模型已注册，但 STT 没有进入就绪状态（可能是模型文件与后端不匹配）。')
  }
}
