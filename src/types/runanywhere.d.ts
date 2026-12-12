/**
 * `window.runanywhere` 的类型声明（Sprint 13）。
 *
 * 这个对象由 `@runanywhere/electron/preload` 通过 contextBridge 注入（见
 * electron/preload.ts 的第一行 require）。它真实的表面比这里大得多
 * （llm / vlm / tts / rag / storage / logging …），但渲染进程只用到离线语音这
 * 一小块，所以这里只声明我们真正调用的部分 —— 少而准，胜过一大片 any。
 *
 * 注意这里没有 `vad`：0.20.31 的 sherpa VAD 在「渲染进程 → utility 宿主」的
 * RPC 路径上不可用（detect / openStream 都直接回 failed 事件
 * code 804 "Cannot read properties of undefined (reading 'then')"），
 * 语音活动检测因此改在本地做，见 src/core/voiceActivity.ts。
 */

/** 一段音频的统一描述：只用到 16 kHz 单声道 float32 */
export interface RunAnywhereAudioInput {
  samples?: Float32Array
  format: { encoding: string; sampleRate: number; channels?: number }
}

export interface RunAnywhereTranscription {
  text: string
  language?: string
  confidence: number
  durationMs: number
}

export interface RunAnywhereSttState {
  isReady: boolean
  modelId?: string
  supportsStreaming: boolean
  languages: string[]
}

export interface RunAnywhereModelInfo {
  id: string
  name: string
  category: string
  downloaded: boolean
  localPath?: string
}

/** `models.import()` 的入参：proto 消息的 partial，字段名与 proto 一致 */
export interface RunAnywhereModelImportRequest {
  model: {
    id: string
    name?: string
    category: number
    framework?: number
    source?: number
    localPath?: string
  }
  sourcePath: string
  copyIntoManagedStorage: boolean
  overwriteExisting: boolean
  validateBeforeRegister: boolean
  files: unknown[]
}

export interface RunAnywhereModelImportResult {
  registered: boolean
  localPath: string
  importedBytes: number
  warnings: string[]
}

export interface RunAnywhereBridge {
  /** 解析为主进程把 MessagePort 交过来之后（页面一加载就已完成） */
  ready(): Promise<void>
  /** 初始化原生运行时；重复调用是安全的 */
  initialize(secureDir?: string, baseDir?: string): Promise<void>
  /** 卸载全部模型、关闭会话 */
  reset(): Promise<void>
  models: {
    import(request: RunAnywhereModelImportRequest): Promise<RunAnywhereModelImportResult>
    load(id: string): Promise<unknown>
    get(id: string): Promise<RunAnywhereModelInfo | null>
    list(): Promise<RunAnywhereModelInfo[]>
    unload(id: string): Promise<void>
  }
  stt: {
    transcribe(
      input: RunAnywhereAudioInput,
      options?: { language?: string },
    ): Promise<RunAnywhereTranscription>
    state(): Promise<RunAnywhereSttState>
  }
  audio: {
    float32(samples: Float32Array, sampleRate?: number): RunAnywhereAudioInput
  }
}

declare global {
  interface Window {
    /** preload 注入；极端情况下（插件加载失败）会是 undefined */
    runanywhere?: RunAnywhereBridge
  }
}

export {}
