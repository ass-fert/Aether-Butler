import type { CapabilityStatus } from '../../shared/health'

/**
 * Live2D 缺失降级状态机（Batch E）。
 *
 * 状态：
 * - checking：等待健康检查结果；
 * - ready：运行库与模型都就绪，可以初始化 Pixi / 模型；
 * - guide：缺运行库/模型或检查失败，显示轻量引导卡（不显示红框）；
 * - skipped：用户本会话跳过，不加载模型也不再提示（不持久化）。
 */
export type Live2DFallbackState = 'checking' | 'ready' | 'guide' | 'skipped'

export interface Live2DFallbackDeriveInput {
  cubismCore: CapabilityStatus | null
  live2d: CapabilityStatus | null
  skipped: boolean
  /** 健康 IPC 返回里找不到这两个能力项（例如整体结果异常） */
  checkFailed?: boolean
}

export function deriveLive2DFallbackState(input: Live2DFallbackDeriveInput): Live2DFallbackState {
  if (input.skipped) {
    return 'skipped'
  }
  if (input.checkFailed === true) {
    return 'guide'
  }
  if (
    input.cubismCore === null ||
    input.live2d === null ||
    input.cubismCore === 'loading' ||
    input.live2d === 'loading'
  ) {
    return 'checking'
  }
  if (input.cubismCore === 'ready' && input.live2d === 'ready') {
    return 'ready'
  }
  return 'guide'
}

/**
 * 会话级 skip：模块级运行时变量，不写入 store / localStorage。
 * 同一页面会话内切到 3D 再切回仍保持 skipped；应用重启或渲染层重载会恢复提示。
 */
let sessionSkipped = false

export function isLive2DSkippedInSession(): boolean {
  return sessionSkipped
}

export function markLive2DSkippedInSession(): void {
  sessionSkipped = true
}

/** 仅测试/显式重置使用；正常 UI 不调用，重启应用自然清空。 */
export function resetLive2DSessionSkipForTests(): void {
  sessionSkipped = false
}

const CORE_LOADER_ATTRIBUTE = 'data-app-live2d-core-loader'
const CORE_FILE_NAME = 'live2dcubismcore.min.js'
const CORE_LOAD_TIMEOUT_MS = 4_000

let coreLoadPromise: Promise<boolean> | null = null

function buildCoreScriptUrl(): string {
  const url = new URL(`./${CORE_FILE_NAME}`, window.location.href)
  url.searchParams.set('t', String(Date.now()))
  return url.toString()
}

/**
 * 健康检查确认运行库文件就绪后，如果页面启动时的静态脚本没加载成功，
 * 尝试从同源相对路径动态加载。
 *
 * 约束：
 * - 已有 window.Live2DCubismCore 时直接返回 true，不覆盖已有对象；
 * - 页面内最多复用一个带标记的 script 元素，同一时刻只发一次加载；
 * - 失败或 4s 超时返回 false，调用方保留引导卡；
 * - 再次调用（例如健康中心重检后）复用同一个 script 元素换 src 重试，
 *   不重复追加多个标签。
 */
export function ensureCubismCoreLoaded(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(false)
  }
  if (window.Live2DCubismCore !== undefined) {
    return Promise.resolve(true)
  }
  if (coreLoadPromise !== null) {
    return coreLoadPromise
  }

  const existing = document.querySelector<HTMLScriptElement>(
    `script[${CORE_LOADER_ATTRIBUTE}="true"]`,
  )
  const script = existing ?? document.createElement('script')
  if (existing === null) {
    script.setAttribute(CORE_LOADER_ATTRIBUTE, 'true')
    script.async = true
  }

  coreLoadPromise = new Promise<boolean>((resolve) => {
    let settled = false
    let timeoutId: number | null = null
    const onLoad = (): void => {
      finish(window.Live2DCubismCore !== undefined)
    }
    const onError = (): void => {
      finish(false)
    }
    const finish = (ok: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      script.removeEventListener('load', onLoad)
      script.removeEventListener('error', onError)
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId)
        timeoutId = null
      }
      resolve(ok)
    }

    script.addEventListener('load', onLoad)
    script.addEventListener('error', onError)
    timeoutId = window.setTimeout(() => {
      finish(window.Live2DCubismCore !== undefined)
    }, CORE_LOAD_TIMEOUT_MS)

    try {
      script.src = buildCoreScriptUrl()
      if (existing === null) {
        document.head.appendChild(script)
      }
    } catch {
      finish(false)
    }
  }).finally(() => {
    coreLoadPromise = null
  })
  return coreLoadPromise
}
