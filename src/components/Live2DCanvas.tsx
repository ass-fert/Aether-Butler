import { Application } from 'pixi.js'
// PixiJS 7 用 new Function 动态生成着色器程序，而我们的 CSP 没有（也不该有）'unsafe-eval'。
// 这个包把那段代码换成了求值无关的实现 —— 必须在创建 Application 之前 import。
// 没有它的话，画布初始化会直接抛 "Current environment does not allow unsafe-eval"。
import '@pixi/unsafe-eval'
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { Live2DModel } from 'pixi-live2d-display/cubism4'
import { CameraTrackError, cameraTrackErrorMessage, startCameraGaze } from '@/core/cameraGaze'
import type { CameraGazeHandle, CameraGazeSample } from '@/core/cameraGaze'
import type { HandGestureEvent } from '@/core/gestureTypes'
import { startMicAmplitude } from '@/core/micAmplitude'
import type { MicAmplitudeHandle } from '@/core/micAmplitude'
import type { Live2DControlApi } from '@/types/live2d'
import { DEFAULT_MODEL_URL } from '@/core/modelDefaults'
import { isSleeping, useSleeping } from '@/core/sleepState'
import { isWindowFocused, useWindowFocused } from '@/core/windowFocus'
import { useAppStore } from '@/store/useAppStore'
import type { ModelDescriptor } from '../../shared/ipc'
import type { CapabilityStatus } from '../../shared/health'
import { LIVE2D_DOWNLOAD_URL } from '../../shared/health'
import {
  collectHealthRendererContext,
  HEALTH_REFRESH_EVENT,
} from '@/core/healthContext'
import {
  deriveLive2DFallbackState,
  ensureCubismCoreLoaded,
  isLive2DSkippedInSession,
  markLive2DSkippedInSession,
} from '@/core/live2dFallback'

/**
 * Live2D 画布（3.1 生命周期 / 3.2 加载 / 3.3 视线 / 5.1 动作注入 / 5.3 容器自适应）。
 *
 * Live2DModel 用动态 import 而不是顶部静态 import：
 * 1. 代码分割：这个库压缩后 146 kB，不该进首屏主包。
 * 2. 失败隔离：Core 缺失 / 路径错 / CSP 拦截时，异常被限制在本组件的 try/catch 内。
 */

/** 模型最多占画布短边的比例，留一点呼吸空间 */
const FIT_RATIO = 0.85

/** 尺寸取不到时的兜底缩放值 */
const FALLBACK_SCALE = 0.25

/** 兜底动作组名。必须大写：库内部 groups.idle 的值就是字面量 'Idle' */
const FALLBACK_MOTION = 'Idle'

/** Cubism 标准嘴型参数 */
const MOUTH_PARAMETER_ID = 'ParamMouthOpenY'

/** 音乐律动使用的 Cubism 标准参数 */
const BODY_ANGLE_PARAMETER_ID = 'ParamBodyAngleX'
const HEAD_TILT_PARAMETER_ID = 'ParamAngleZ'

/**
 * 嘴型归零后保持 override 的时间。
 * 立即释放的话，下一帧动作/物理可能又把嘴拉开；保持一小段时间再交还控制权，
 * 既保证「打断即闭嘴」，也不会永久冻结模型自身的待机口型。
 */
const MOUTH_RELEASE_DELAY_MS = 180

/** 手势阈值：与需求一致，位移小于 10 视为点击，水平大于 30 且 500ms 内视为滑动 */
const TAP_MAX_DISTANCE = 10
const SWIPE_MIN_DISTANCE = 30
const SWIPE_MAX_DURATION_MS = 500

/** 全局互动冷却，防止连续点击刷屏/动作队列卡死 */
const INTERACTION_COOLDOWN_MS = 1500

/** 窗口聚焦时的目标帧率 */
const ACTIVE_FPS = 60

/**
 * 窗口失焦时的目标帧率（Sprint 8.2）。
 * 15fps 仍能维持呼吸/眨眼/待机动作，肉眼几乎无感，但 GPU 占用会显著下降。
 */
const BACKGROUND_FPS = 15

/** 手势动作冷却：1.5 秒内最多触发一次，防止连续误触 */
const GESTURE_COOLDOWN_MS = 1500

/** 音乐律动的幅度：Cubism 参数单位，值刻意很小，避免看起来像抽搐 */
const RHYTHM_BODY_AMPLITUDE = 3.2
const RHYTHM_HEAD_AMPLITUDE = 2
const RHYTHM_MIC_BODY_BOOST = 4
const RHYTHM_MIC_HEAD_BOOST = 1.2

interface RhythmRuntimeSettings {
  active: boolean
  bpm: number
  useMicrophone: boolean
}

/**
 * 摄像头归一化视线（-1~1）映射到舞台坐标的幅度。
 * 不取满是因为模型眼睛的可转动范围有限，取太满会「翻白眼」。
 */
const CAMERA_GAZE_RANGE_X = 0.42
const CAMERA_GAZE_RANGE_Y = 0.32

export interface Live2DCanvasProps {
  /** 命中后把随机台词交给 App：App 负责落聊天列表与 TTS */
  onInteraction?: (dialogue: string) => void
  /**
   * 摄像头启动/运行失败的通知出口。
   * 画布内部已经负责把 cameraTrack 回滚为 false，这里只把可读原因交给 App，
   * 由 App 同时写入 System 消息与 Toast。
   */
  onCameraTrackError?: (message: string) => void
  /** 识别到目标手势时通知 App，用于右下角的轻量提示 */
  onGestureDetected?: (event: HandGestureEvent) => void
}

type Live2DFallbackState = 'checking' | 'ready' | 'guide' | 'skipped'

interface Live2DFallbackInfo {
  state: Live2DFallbackState
  cubismCore: CapabilityStatus | null
  live2d: CapabilityStatus | null
  checkFailed: boolean
  coreLoadFailed: boolean
}

function createInitialFallbackInfo(): Live2DFallbackInfo {
  return {
    state: isLive2DSkippedInSession() ? 'skipped' : 'checking',
    cubismCore: null,
    live2d: null,
    checkFailed: false,
    coreLoadFailed: false,
  }
}

function describeFallbackGuide(info: Live2DFallbackInfo): string {
  if (info.checkFailed) {
    return '暂时无法读取 Live2D 状态；可在健康中心重试。'
  }
  if (info.coreLoadFailed) {
    return 'Live2D 运行库文件已存在，但脚本加载失败；请重启应用后重试。'
  }
  const coreReady = info.cubismCore === 'ready'
  const liveReady = info.live2d === 'ready'
  if (!coreReady && !liveReady) {
    return '未检测到 Live2D 运行库和可用模型。'
  }
  if (!coreReady) {
    return '未检测到 Live2D 运行库（live2dcubismcore.min.js）。'
  }
  if (!liveReady) {
    return '未检测到可用的 Live2D 模型。'
  }
  return 'Live2D 暂不可用。'
}

/**
 * 归一化模型路径。
 * 只在含空格时才 encodeURI —— 用户可能已经填了 %20，二次编码会变成 %2520 直接 404。
 */
function normalizeModelUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return encodeURI(DEFAULT_MODEL_URL)
  }
  return trimmed.includes(' ') ? encodeURI(trimmed) : trimmed
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Cubism Web Framework 包装层的形状（internalModel.coreModel 并不是 Core 的原始 Model） */
interface CoreModelLike {
  drawables?: { renderOrders?: unknown }
  getDrawableRenderOrders?: () => unknown
  getModel?: () => { drawables?: { renderOrders?: unknown } } | null
}

/**
 * 取 drawables.renderOrders。
 *
 * 关键：pixi-live2d-display 的 internalModel.coreModel 是框架的 CubismModel 包装类，
 * 它没有 drawables 字段；真正的数据在 `_model`（原始 Core Model）里。
 * 框架公开了两条合法路径：getDrawableRenderOrders() 与 getModel()。
 * 直接读 coreModel.drawables 会永远 undefined —— 这正是旧检查误判 Cubism 5 的原因。
 */
function extractRenderOrders(internalModel: unknown): unknown {
  const coreModel = (internalModel as { coreModel?: CoreModelLike }).coreModel
  if (coreModel === undefined) {
    return undefined
  }

  const candidates: unknown[] = []
  try {
    if (typeof coreModel.getDrawableRenderOrders === 'function') {
      candidates.push(coreModel.getDrawableRenderOrders())
    }
  } catch {
    // 包装层尚未初始化时跳过，后面还有两条兜底路径
  }
  try {
    const rawModel = typeof coreModel.getModel === 'function' ? coreModel.getModel() : null
    candidates.push(rawModel?.drawables?.renderOrders)
  } catch {
    // 同上
  }
  candidates.push(coreModel.drawables?.renderOrders)

  return candidates.find((value) => Array.isArray(value) || ArrayBuffer.isView(value))
}

export default function Live2DCanvas({
  onInteraction,
  onCameraTrackError,
  onGestureDetected,
}: Live2DCanvasProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [fallbackInfo, setFallbackInfo] = useState<Live2DFallbackInfo>(
    createInitialFallbackInfo,
  )
  /** 只有为当前 modelUrl 完成健康检查后，才允许启动模型加载 */
  const readyModelUrlRef = useRef<string | null>(null)
  const onInteractionRef = useRef<Live2DCanvasProps['onInteraction']>(onInteraction)
  const onCameraTrackErrorRef =
    useRef<Live2DCanvasProps['onCameraTrackError']>(onCameraTrackError)
  const onGestureDetectedRef =
    useRef<Live2DCanvasProps['onGestureDetected']>(onGestureDetected)
  const lastInteractionAtRef = useRef<number>(0)
  /** 手势动作冷却时间戳（performance.now） */
  const lastGestureAtRef = useRef<number>(0)
  /** 摄像头分析循环句柄：失焦/休眠时暂停 rAF，但不释放摄像头 */
  const cameraGazeHandleRef = useRef<CameraGazeHandle | null>(null)
  /** 麦克风环境音振幅 0~1，由 micAmplitude 更新，供每帧律动读取 */
  const micLevelRef = useRef<number>(0)
  /** 律动运行参数：由 React effect 更新，模型每帧 patch 读取 */
  const rhythmRuntimeRef = useRef<RhythmRuntimeSettings>({
    active: false,
    bpm: 100,
    useMicrophone: false,
  })
  const previousRhythmActiveRef = useRef<boolean>(false)

  onInteractionRef.current = onInteraction
  onCameraTrackErrorRef.current = onCameraTrackError
  onGestureDetectedRef.current = onGestureDetected

  /**
   * PixiJS 实例引用（Sprint 7.1）。
   * 渲染循环的启停由独立的 effect 驱动，那里拿不到创建时局部的 app，
   * 所以必须把实例抬到这里。cleanup 时置空，避免休眠 effect 操作已销毁的实例。
   */
  const appRef = useRef<Application<HTMLCanvasElement> | null>(null)

  /**
   * 模型实例引用。
   * 视线相关的 effect 与模型加载 effect 是分开的：摄像头/鼠标开关变化时
   * 不应该重建画布，所以它们只能通过 ref 拿到「当前这一刻」的模型。
   */
  const modelRef = useRef<Live2DModel | null>(null)

  // 只订阅 model.path：其它配置变化不该重建画布
  const modelPath = useAppStore((state) => state.model.path)
  const modelUrl = normalizeModelUrl(modelPath)

  // 视线控制三态：摄像头 > 鼠标 > 静止
  const cameraTrack = useAppStore((state) => state.model.cameraTrack)
  const mouseTrack = useAppStore((state) => state.model.mouseTrack)
  const updateModel = useAppStore((state) => state.updateModel)
  const rhythm = useAppStore((state) => state.model.rhythm)
  const mediaPlaying = useAppStore((state) => state.currentMedia.isPlaying)

  // 休眠状态：变化时暂停/恢复渲染循环
  const sleeping = useSleeping()
  // 窗口聚焦状态：失焦时降频而不是停表（用户可能只是切去查资料）
  const focused = useWindowFocused()

  /**
   * Batch E：先做只读健康检查，再决定是否启动 Live2D。
   *
   * - 缺运行库/模型时停在 guide，不初始化 Pixi，因此不会出现红框；
   * - 健康中心手动重检会广播 HEALTH_REFRESH_EVENT，这里重新读取（不轮询）；
   * - skip 是模块级会话状态，切换 3D 再切回仍保持 skipped。
   */
  useEffect(() => {
    let active = true
    let checkId = 0

    const markSkipped = (): void => {
      readyModelUrlRef.current = null
      setFallbackInfo((previous) => ({
        ...previous,
        state: 'skipped',
        checkFailed: false,
        coreLoadFailed: false,
      }))
    }

    const runCheck = async (reset: boolean): Promise<void> => {
      const myCheckId = ++checkId
      if (isLive2DSkippedInSession()) {
        if (active && myCheckId === checkId) {
          markSkipped()
        }
        return
      }
      if (reset) {
        readyModelUrlRef.current = null
        if (active) {
          setFallbackInfo((previous) => ({
            ...previous,
            state: 'checking',
            checkFailed: false,
            coreLoadFailed: false,
          }))
        }
      }
      if (!active || myCheckId !== checkId) {
        return
      }

      try {
        const capabilities = await window.electronAPI.getHealthCapabilities(
          collectHealthRendererContext(),
        )
        if (!active || myCheckId !== checkId) {
          return
        }
        const core = capabilities.capabilities.find((item) => item.id === 'cubismCore')
        const live = capabilities.capabilities.find((item) => item.id === 'live2d')
        const checkFailed = core === undefined || live === undefined
        let next = deriveLive2DFallbackState({
          cubismCore: core?.status ?? null,
          live2d: live?.status ?? null,
          skipped: isLive2DSkippedInSession(),
          checkFailed,
        })
        let coreLoadFailed = false
        if (next === 'ready') {
          const loaded = await ensureCubismCoreLoaded()
          if (!active || myCheckId !== checkId) {
            return
          }
          if (isLive2DSkippedInSession()) {
            next = 'skipped'
          } else if (!loaded) {
            next = 'guide'
            coreLoadFailed = true
          }
        }
        if (!active || myCheckId !== checkId) {
          return
        }
        if (next === 'skipped') {
          markSkipped()
          return
        }
        readyModelUrlRef.current = next === 'ready' ? modelUrl : null
        setFallbackInfo({
          state: next,
          cubismCore: core?.status ?? null,
          live2d: live?.status ?? null,
          checkFailed,
          coreLoadFailed,
        })
      } catch (checkError: unknown) {
        if (!active || myCheckId !== checkId) {
          return
        }
        if (isLive2DSkippedInSession()) {
          markSkipped()
          return
        }
        readyModelUrlRef.current = null
        console.warn('[Live2DCanvas] 健康检查失败:', toMessage(checkError))
        setFallbackInfo({
          state: 'guide',
          cubismCore: null,
          live2d: null,
          checkFailed: true,
          coreLoadFailed: false,
        })
      }
    }

    void runCheck(true)
    const handleRefresh = (): void => {
      void runCheck(false)
    }
    window.addEventListener(HEALTH_REFRESH_EVENT, handleRefresh)
    return () => {
      active = false
      window.removeEventListener(HEALTH_REFRESH_EVENT, handleRefresh)
    }
  }, [modelUrl])

  // 非 ready 状态不保留旧红框错误；引导卡/跳过状态只展示对应 UI。
  useEffect(() => {
    if (fallbackInfo.state !== 'ready') {
      setError(null)
      setIsLoading(false)
    }
  }, [fallbackInfo.state])

  /**
   * 渲染节流（Sprint 8.2）。
   *
   * 优先级：系统休眠 > 窗口失焦 > 正常满帧。
   * - 休眠：ticker.stop()，一帧都不跑，唤醒事件到达前不会被 focus 事件拉起来；
   * - 失焦：ticker.maxFPS = 15，继续跑但大幅降频；
   * - 聚焦：maxFPS = 60，start() 对已运行的 ticker 是幂等的。
   *
   * 组件重建（换模型）时，创建流程会读 isSleeping() / isWindowFocused()
   * 决定初始状态，所以不会出现「以为在休眠、其实 ticker 在跑」的错位。
  */
  useEffect(() => {
    // 性能隔离：失焦/休眠时同步暂停摄像头的 Face + Gesture 分析循环。
    // 放在 appRef 判空之前：模型重载期间 appRef 为空，但摄像头循环可能已经在跑。
    cameraGazeHandleRef.current?.setPaused(sleeping || !focused)

    const app = appRef.current
    if (app === null) {
      return
    }

    if (sleeping) {
      app.ticker.stop()
      console.info('[Live2DCanvas] 已暂停渲染（系统休眠，优先级高于窗口焦点）')
      return
    }

    app.ticker.maxFPS = focused ? ACTIVE_FPS : BACKGROUND_FPS
    app.ticker.start()
    console.info(
      focused
        ? `[Live2DCanvas] 窗口聚焦，恢复 ${ACTIVE_FPS}fps`
        : `[Live2DCanvas] 窗口失焦，降频至 ${BACKGROUND_FPS}fps`,
    )
  }, [sleeping, focused])

  /**
   * 音乐律动参数同步（Sprint 8.4）。
   *
   * 只更新「这一刻应该以什么参数运行」，不在 React 里驱动每帧：
   * 真正的正弦计算在模型 update patch 里完成，避免 60fps setState。
   *
   * 性能隔离：失焦或休眠时 active=false，update patch 会把身体/头部角度
   * 平滑归零后停止写入，把参数控制权交还给模型自身的待机动作。
   */
  useEffect(() => {
    const active = rhythm.enabled && mediaPlaying && focused && !sleeping
    rhythmRuntimeRef.current = {
      active,
      bpm: Math.min(180, Math.max(60, Math.round(rhythm.bpm))),
      useMicrophone: rhythm.useMicrophone,
    }
    if (!active) {
      micLevelRef.current = 0
    }
    if (previousRhythmActiveRef.current !== active) {
      previousRhythmActiveRef.current = active
      console.info(
        active
          ? `[Live2DCanvas] 音乐律动已开启（${String(rhythm.bpm)} BPM）`
          : '[Live2DCanvas] 音乐律动已暂停，身体角度将平滑归零',
      )
    }
  }, [rhythm.enabled, rhythm.bpm, rhythm.useMicrophone, mediaPlaying, focused, sleeping])

  /**
   * 麦克风环境音分析（可选支路）。
   * 只在「律动开启 + 用户勾选麦克风 + 媒体正在播放 + 窗口聚焦 + 未休眠」时占用麦克风；
   * 语音识别优先，micLease 会拒绝律动的非抢占申请。
   */
  useEffect(() => {
    const active =
      rhythm.enabled && rhythm.useMicrophone && mediaPlaying && focused && !sleeping
    if (!active) {
      micLevelRef.current = 0
      return
    }

    let disposed = false
    let handle: MicAmplitudeHandle | null = null
    void startMicAmplitude((level) => {
      if (!disposed) {
        micLevelRef.current = level
      }
    })
      .then((created) => {
        if (disposed) {
          created.stop()
          return
        }
        handle = created
        console.info('[Live2DCanvas] 麦克风律动已启用')
      })
      .catch((error: unknown) => {
        console.warn('[Live2DCanvas] 麦克风律动不可用:', toMessage(error))
        micLevelRef.current = 0
      })

    return () => {
      disposed = true
      handle?.stop()
      handle = null
      micLevelRef.current = 0
    }
  }, [rhythm.enabled, rhythm.useMicrophone, mediaPlaying, focused, sleeping])

  /**
   * 鼠标视线跟随（次高优先级）。
   *
   * 三态由一个 effect 统一裁决，依赖数组只有 cameraTrack / mouseTrack：
   * - 摄像头开：直接 return，绝不注册 mousemove；
   * - 摄像头关 + 鼠标开：注册全局 mousemove；
   * - 两者都关：把视线收回模型中心。
   *
   * 上一状态的监听由 React 在 effect 重跑前自动执行 cleanup，removeEventListener
   * 与 addEventListener 用的是同一个函数引用，不会残留「僵尸监听」。
  */
  useEffect(() => {
    const container = containerRef.current
    if (container === null) {
      return
    }

    const focusModelAtCenter = (): void => {
      const model = modelRef.current
      const app = appRef.current
      if (model === null || model.destroyed || app === null) {
        return
      }
      model.focus(app.screen.width / 2, app.screen.height / 2)
    }

    // 最高优先级：摄像头接管。这里不注册任何鼠标监听。
    if (cameraTrack) {
      return
    }

    // 最低优先级：鼠标也关闭，平滑回到正视前方。
    if (!mouseTrack) {
      focusModelAtCenter()
      return
    }

    const handleMouseMove = (event: MouseEvent): void => {
      // 双保险：即使 React 的 cleanup 还没落地，只要摄像头已接管就不再响应鼠标，
      // 避免切换瞬间摄像头与鼠标同时写 focus 造成视线抖动。
      const tracking = useAppStore.getState().model
      if (tracking.cameraTrack || !tracking.mouseTrack) {
        return
      }
      const model = modelRef.current
      if (model === null || model.destroyed) {
        return
      }
      const rect = container.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) {
        return
      }
      model.focus(event.clientX - rect.left, event.clientY - rect.top)
    }

    // 从摄像头切回鼠标时，先把视线从摄像头最后的位置收回中心；
    // 之后第一个 mousemove 会立即接管，不会卡在旧坐标。
    focusModelAtCenter()
    window.addEventListener('mousemove', handleMouseMove, { passive: true })

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
    }
  }, [cameraTrack, mouseTrack])

  /**
   * 摄像头视线追踪（最高优先级）。
   *
   * 开关打开 → 启动摄像头 + MediaPipe 循环；开关关闭 / 组件卸载 → abort 并 stop()。
   * 失败时先把 cameraTrack 回滚为 false（让鼠标或静止逻辑立刻接管），
   * 再把可读文案交给 App。启动过程被 abort 属于正常控制流，不弹错误。
   */
  useEffect(() => {
    if (!cameraTrack) {
      return
    }

    const controller = new AbortController()
    let disposed = false
    let reported = false
    let handle: CameraGazeHandle | null = null

    const applyGaze = (sample: CameraGazeSample): void => {
      // 关闭开关后可能还有一帧 rAF 回调在路上：以 store 的实时值为准，
      // 绝不能让已经关闭的摄像头继续写模型视线。
      if (!useAppStore.getState().model.cameraTrack) {
        return
      }
      const model = modelRef.current
      const app = appRef.current
      if (model === null || model.destroyed || app === null) {
        return
      }
      const stageWidth = app.screen.width
      const stageHeight = app.screen.height
      model.focus(
        stageWidth / 2 + sample.x * stageWidth * CAMERA_GAZE_RANGE_X,
        stageHeight / 2 + sample.y * stageHeight * CAMERA_GAZE_RANGE_Y,
      )
    }

    /**
     * 手势 → 动作（Sprint 8.4）。
     *
     * 1.5 秒全局冷却在这里做：即使摄像头每 220ms 上报一次稳定手势，
     * 也只会每 1.5 秒触发一次动作，避免「比耶一次播十个 Happy」。
     */
    const handleGesture = (event: HandGestureEvent): void => {
      const state = useAppStore.getState()
      if (!state.model.gestures.enabled) {
        return
      }
      const now = performance.now()
      if (now - lastGestureAtRef.current < GESTURE_COOLDOWN_MS) {
        return
      }
      lastGestureAtRef.current = now

      // 手势映射是用户可编辑的动态表：键可能已被删除，不能假设一定存在
      const motion = state.model.gestures.motionMap[event.kind]?.trim() ?? ''
      if (motion.length > 0) {
        const control = window.playLive2D
        if (control !== undefined) {
          void control
            .motion(motion)
            .then((started) => {
              if (started) {
                return
              }
              // 映射组在模型里不存在时退一步播 Idle，至少给用户一个「收到了」的反馈
              console.warn(
                `[Live2DCanvas] 手势动作组「${motion}」不存在，改用 ${FALLBACK_MOTION}`,
              )
              return control.motion(FALLBACK_MOTION).then(() => undefined)
            })
            .catch((motionError: unknown) => {
              console.warn('[Live2DCanvas] 手势动作播放失败:', toMessage(motionError))
            })
        }
      }

      console.info(
        `[Live2DCanvas] 识别到手势 ${event.kind}（${event.score.toFixed(2)}）→ ${
          motion.length > 0 ? motion : '不触发动作'
        }`,
      )
      onGestureDetectedRef.current?.(event)
    }

    const reportFailure = (reason: unknown): void => {
      if (disposed || reported) {
        return
      }
      reported = true
      console.error('[Live2DCanvas] 摄像头视线追踪失败:', reason)
      // 必须先回滚状态：UI 开关、鼠标监听与静止回正都依赖这个布尔
      updateModel({ cameraTrack: false })
      onCameraTrackErrorRef.current?.(cameraTrackErrorMessage(reason))
    }

    // 等第一帧检测结果期间先看正前方，避免停在鼠标最后的位置
    applyGaze({ x: 0, y: 0 })

    void startCameraGaze(applyGaze, {
      signal: controller.signal,
      onFatalError: reportFailure,
      onGesture: handleGesture,
      enableGestures: true,
    })
      .then((created) => {
        if (disposed) {
          created.stop()
          return
        }
        handle = created
        cameraGazeHandleRef.current = created
        // 启动可能发生在失焦/休眠期间：先按当前状态决定是否立即暂停
        created.setPaused(isSleeping() || !isWindowFocused())
      })
      .catch((reason: unknown) => {
        if (reason instanceof CameraTrackError && reason.code === 'aborted') {
          return
        }
        reportFailure(reason)
      })

    return () => {
      disposed = true
      controller.abort()
      cameraGazeHandleRef.current = null
      handle?.stop()
      handle = null
    }
  }, [cameraTrack, updateModel])

  useEffect(() => {
    // 只有健康检查确认当前 modelUrl 的 live2d/core 均 ready 才启动 Pixi。
    // 用 ref 比较 modelUrl，避免换模型时第一个 commit 仍沿用上一个 ready 状态。
    if (fallbackInfo.state !== 'ready' || readyModelUrlRef.current !== modelUrl) {
      return
    }

    const container = containerRef.current
    if (container === null) {
      return
    }

    let disposed = false
    let model: Live2DModel | null = null
    let baseSize: { width: number; height: number } | null = null
    let controlApi: Live2DControlApi | null = null
    let resizeObserver: ResizeObserver | null = null
    let created: Application<HTMLCanvasElement> | null = null
    let detachInteraction: (() => void) | null = null

    /** 嘴型覆写状态：mouthOverride=true 时每帧强制写入 mouthValue */
    let mouthValue = 0
    let mouthOverride = false
    let mouthReleaseTimer: number | null = null

    /** 音乐律动的每帧状态：只在写入/归零期间改参数 */
    let rhythmPhase = 0
    let rhythmBody = 0
    let rhythmHead = 0
    let rhythmWriting = false

    try {
      // PixiJS v7：构造函数同步完成 WebGL 上下文创建，没有 v8 的 await app.init()
      const pixi = new Application<HTMLCanvasElement>({
        backgroundAlpha: 0,
        backgroundColor: 0x000000,
        resizeTo: container,
        antialias: true,
        autoDensity: true,
        resolution: window.devicePixelRatio || 1,
        powerPreference: 'high-performance',
      })
      created = pixi
      container.appendChild(pixi.view)
      appRef.current = pixi

      // 初始帧率按「创建这一刻」的焦点状态决定：
      // 若应用是在后台被拉起，不要先用 60fps 跑一帧再等 focus 事件。
      pixi.ticker.maxFPS = isWindowFocused() ? ACTIVE_FPS : BACKGROUND_FPS

      // 如果画布是在休眠期间创建的，别让构造函数默认启动的 ticker 白跑
      if (isSleeping()) {
        pixi.ticker.stop()
      }
    } catch (pixiError: unknown) {
      console.error('[Live2DCanvas] PixiJS 初始化失败:', toMessage(pixiError))
      setError(`PixiJS 初始化失败：${toMessage(pixiError)}`)
      return
    }

    if (created === null) {
      return
    }

    const app = created

    /** 把模型按比例塞进画布并居中 */
    const layout = (): void => {
      if (model === null || model.destroyed || baseSize === null) {
        return
      }
      const stageWidth = app.screen.width
      const stageHeight = app.screen.height
      const scale = Math.min(stageWidth / baseSize.width, stageHeight / baseSize.height) * FIT_RATIO

      model.scale.set(Number.isFinite(scale) && scale > 0 ? scale : FALLBACK_SCALE)
      model.position.set(stageWidth / 2, stageHeight / 2)
    }

    window.addEventListener('resize', layout)

    /**
     * Sprint 5.3：ResizeObserver。
     *
     * PixiJS 的 resizeTo 插件只监听 `globalThis` 的 resize 事件（我读过
     * ResizePlugin 源码：`globalThis.addEventListener('resize', this.queueResize)`），
     * 所以「拖动分栏比例」这种不改变窗口尺寸的布局变化它完全感知不到，
     * 画布会停在旧尺寸上，模型被拉伸或留白。
     *
     * 这里用 ResizeObserver 兜住容器级变化：只要容器盒子变了就重新渲染尺寸并重排，
     * 与窗口 resize 互为补充（两者都触发也不会出问题，结果幂等）。
     */
    try {
      resizeObserver = new ResizeObserver(() => {
        if (disposed) {
          return
        }
        const rect = container.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) {
          return
        }
        app.renderer.resize(rect.width, rect.height)
        layout()
      })
      resizeObserver.observe(container)
    } catch (observerError: unknown) {
      // 极老的运行时没有 ResizeObserver：降级为只靠 window resize，不影响主流程
      console.warn('[Live2DCanvas] ResizeObserver 不可用，降级为窗口级适配:', toMessage(observerError))
    }

    void (async () => {
      setIsLoading(true)
      setError(null)

      try {
        /**
         * 先体检再 import（Sprint 7.3 补）。
         *
         * pixi-live2d-display 的 cubism4 构建在 `Live2DModel.from()` 时会读全局
         * `window.Live2DCubismCore`，缺失时抛的是
         * "Could not find Cubism 4 runtime. This plugin requires live2dcubismcore.js to be loaded."
         * —— 这句话没告诉你该把文件放哪，用户只能干瞪眼。
         *
         * 我们在 import 之前先判定，给出「放哪个目录」的可执行提示。
         */
        if (window.Live2DCubismCore === undefined) {
          throw new Error(
            '缺少 Live2D Cubism 4 运行时（live2dcubismcore.min.js）。\n' +
              '· 开发环境：放到 public/live2dcubismcore.min.js 后重启 npm run dev\n' +
              '· 打包版：放到 %APPDATA%\\AI 管家\\live2dcubismcore.min.js 后重启应用（无需重新打包）',
          )
        }

        const { Live2DModel: Live2DModelCtor, Cubism4ModelSettings: SettingsCtor } = await import(
          'pixi-live2d-display/cubism4'
        )

        if (disposed) {
          return
        }

        // ---- Sprint 5.1：先取清单，注入散装动作/表情，再交给 loader ----
        const manifestResponse = await fetch(modelUrl)
        if (!manifestResponse.ok) {
          throw new Error(`模型清单加载失败：HTTP ${manifestResponse.status}（${modelUrl}）`)
        }

        const manifest: unknown = await manifestResponse.json()
        if (!SettingsCtor.isValidJSON(manifest)) {
          throw new Error('model3.json 缺少 FileReferences.Moc / Textures，不是合法的 Cubism 4 清单')
        }

        // ---- Sprint 9：动作/表情来自主进程的模型描述，而不是写死的文件名 ----
        let descriptor: ModelDescriptor | null = null
        try {
          descriptor = await window.electronAPI.describeModel(modelUrl)
        } catch (descriptorError: unknown) {
          console.warn(
            '[Live2DCanvas] 读取模型动作清单失败，仅使用清单自带内容:',
            toMessage(descriptorError),
          )
        }

        const fileReferences = manifest.FileReferences
        const existingMotions = fileReferences.Motions
        const existingExpressions = fileReferences.Expressions ?? []
        const hasManifestMotions =
          existingMotions !== undefined && Object.keys(existingMotions).length > 0
        const hasManifestExpressions = existingExpressions.length > 0

        const motionsPatch: Record<string, Array<{ File: string; FadeInTime?: number }>> = {}
        const expressionsPatch: Array<{ Name: string; File: string }> = []

        if (descriptor !== null) {
          /**
           * 只在清单本身没有动作/表情时才注入。
           * 导入净化过的模型，清单里已经是标准路径 —— 再注入一份只会产生重复组/404。
           */
          if (!hasManifestMotions) {
            for (const motion of descriptor.motions) {
              const list = motionsPatch[motion.group] ?? []
              list.push({ File: motion.file, FadeInTime: 0.6 })
              motionsPatch[motion.group] = list
            }
          }
          if (!hasManifestExpressions) {
            const existingNames = new Set(existingExpressions.map((expression) => expression.Name))
            for (const expression of descriptor.expressions) {
              if (!existingNames.has(expression.name)) {
                expressionsPatch.push({ Name: expression.name, File: expression.file })
              }
            }
          }
        }

        manifest.FileReferences.Motions = { ...(existingMotions ?? {}), ...motionsPatch }
        manifest.FileReferences.Expressions = [...existingExpressions, ...expressionsPatch]

        console.info(
          `[Live2DCanvas] 动作清单：manifest ${String(Object.keys(existingMotions ?? {}).length)} 组，` +
            `描述 ${String(descriptor?.motions.length ?? 0)} 个，注入 ${String(Object.keys(motionsPatch).length)} 组；` +
            `表情 ${String(expressionsPatch.length)} 个`,
        )

        // url 必须塞进 JSON：ModelSettings 靠它解析 Moc / Textures / Motion 的相对路径
        const settings = new SettingsCtor({ ...manifest, url: modelUrl })

        const loaded = await Live2DModelCtor.from(settings, {
          ticker: app.ticker,
          autoUpdate: true,
          autoHitTest: false,
          autoFocus: false,
        })

        if (disposed) {
          loaded.destroy({ children: true, texture: true, baseTexture: true })
          return
        }

        // ---- 渲染前体检（Sprint 8 补）----
        // 贴图必须全部就绪，否则 GL 侧会拿到空纹理
        const textureCount = loaded.textures.length
        const brokenTextures = loaded.textures.filter(
          (texture) => texture === undefined || texture.baseTexture === undefined || !texture.baseTexture.valid,
        )
        if (textureCount === 0 || brokenTextures.length > 0) {
          loaded.destroy({ children: true, texture: true, baseTexture: true })
          throw new Error(
            `模型贴图未就绪（共 ${textureCount} 张，异常 ${brokenTextures.length} 张）。` +
              '请检查 model3.json 的 FileReferences.Textures 与实际文件名是否一一对应。',
          )
        }

        /**
         * Cubism Core 版本体检。
         *
         * doDrawModel 会读 `getDrawableRenderOrders()` 并按它排序绘制；该数据缺失时
         * 每一帧都会抛 "Cannot read properties of undefined (reading '0')"。
         * 与其让它在 rAF 里反复炸，不如在挂到舞台之前判定。
         *
         * 注意不要直接读 coreModel.drawables：那是框架包装类，永远没有该字段。
         */
        const renderOrders = extractRenderOrders(loaded.internalModel)
        if (renderOrders === undefined) {
          loaded.destroy({ children: true, texture: true, baseTexture: true })
          throw new Error(
            'Cubism Core 与渲染器不兼容：框架取不到 drawables.renderOrders。' +
              '请确认 live2dcubismcore.min.js 是完整的 Cubism 4/5 Core 文件，' +
              '启动日志里的 "Live2D Cubism Core version" 可确认实际版本。',
          )
        }

        model = loaded
        modelRef.current = loaded
        baseSize = { width: loaded.width, height: loaded.height }

        /**
         * TTS 口型接入：
         * 包装 internalModel.update，在动作/物理参数算完之后覆写 ParamMouthOpenY。
         * 如果只在外部 set 一次，下一帧 motion 会重新覆盖，嘴巴会闪。
         *
         * 注意：coreModel 是 Cubism Web Framework 的包装类，不是 Core 原始 Model，
         * setParameterValueById 是它的公开方法。
         */
        const internalModelHost = loaded.internalModel as unknown as {
          coreModel?: {
            setParameterValueById?: (parameterId: string, value: number, weight?: number) => void
          }
          update?: (dt: number, now?: number) => void
        }
        const mouthCore = internalModelHost.coreModel
        const setParameter = mouthCore?.setParameterValueById
        const originalUpdate = internalModelHost.update

        if (
          mouthCore !== undefined &&
          typeof setParameter === 'function' &&
          typeof originalUpdate === 'function'
        ) {
          /**
           * 音乐律动：在模型自己的 update（动作/物理）之后覆写身体与头部角度。
           * 正弦相位按 BPM 推进；麦克风开启时用环境音振幅调制幅度。
           * 停止播放/关闭开关后，先指数归零再停止写入，避免身体停在歪斜姿态。
           */
          const applyRhythm = (deltaSeconds: number): void => {
            const settings = rhythmRuntimeRef.current
            const dt =
              Number.isFinite(deltaSeconds) && deltaSeconds > 0
                ? Math.min(0.1, deltaSeconds)
                : 1 / 60

            if (settings.active) {
              rhythmPhase += (settings.bpm / 60) * Math.PI * 2 * dt
              const mic = settings.useMicrophone
                ? Math.min(1, Math.max(0, micLevelRef.current))
                : 0
              const bodyTarget =
                Math.sin(rhythmPhase) * (RHYTHM_BODY_AMPLITUDE + mic * RHYTHM_MIC_BODY_BOOST)
              const headTarget =
                Math.sin(rhythmPhase * 0.5 + 0.8) *
                (RHYTHM_HEAD_AMPLITUDE + mic * RHYTHM_MIC_HEAD_BOOST)
              const ease = Math.min(1, dt * 8)
              rhythmBody += (bodyTarget - rhythmBody) * ease
              rhythmHead += (headTarget - rhythmHead) * ease
              rhythmWriting = true
            } else if (rhythmWriting) {
              const ease = Math.min(1, dt * 6)
              rhythmBody += (0 - rhythmBody) * ease
              rhythmHead += (0 - rhythmHead) * ease
              if (Math.abs(rhythmBody) < 0.02 && Math.abs(rhythmHead) < 0.02) {
                rhythmBody = 0
                rhythmHead = 0
                rhythmWriting = false
                console.info('[Live2DCanvas] 音乐律动角度已平滑归零')
                return
              }
            } else {
              return
            }

            try {
              setParameter.call(mouthCore, BODY_ANGLE_PARAMETER_ID, rhythmBody)
              setParameter.call(mouthCore, HEAD_TILT_PARAMETER_ID, rhythmHead)
            } catch {
              // 个别模型没有这两个参数：静默跳过，不影响其它渲染
            }
          }

          internalModelHost.update = function patchedUpdate(
            this: unknown,
            dt: number,
            now?: number,
          ): void {
            originalUpdate.call(this, dt, now)
            if (mouthOverride) {
              try {
                setParameter.call(mouthCore, MOUTH_PARAMETER_ID, mouthValue)
              } catch {
                // 个别模型没有该参数：静默跳过，不能影响渲染循环
              }
            }
            applyRhythm(dt)
          }
        }

        const setMouthOpen = (value: number): void => {
          const clamped = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
          mouthValue = clamped
          mouthOverride = true

          if (mouthReleaseTimer !== null) {
            window.clearTimeout(mouthReleaseTimer)
            mouthReleaseTimer = null
          }

          // 归零后短暂继续覆写，防止动作/物理下一帧又把嘴拉开
          if (clamped === 0) {
            mouthReleaseTimer = window.setTimeout(() => {
              mouthOverride = false
              mouthValue = 0
              mouthReleaseTimer = null
            }, MOUTH_RELEASE_DELAY_MS)
          }
        }

        // ---- 渲染兜底：任何一帧抛错都不能让整页白屏 ----
        const renderHost = loaded as unknown as {
          _render?: (this: unknown, renderer: unknown) => void
        }
        const originalRender = renderHost._render
        if (typeof originalRender === 'function') {
          let renderFailed = false
          renderHost._render = function guardedRender(this: unknown, renderer: unknown): void {
            if (renderFailed) {
              // 已经失败过：直接跳过这一帧，不再重复打日志、不再抛异常
              return
            }
            try {
              originalRender.call(this, renderer)
            } catch (renderError: unknown) {
              renderFailed = true
              const message = toMessage(renderError)
              console.error('[Live2DCanvas] 渲染异常，已跳过后续帧以防止崩溃:', message)
              setError(`渲染异常：${message}`)
            }
          }
        }

        console.info(`[Live2DCanvas] 模型已加载：贴图 ${textureCount} 张`)

        loaded.anchor.set(0.5, 0.5)
        app.stage.addChild(loaded)
        layout()

        // 加载期间用户可能已经进入休眠（网络慢时完全可能）。
        // 这里再确认一次：休眠中就别让 ticker 跑起来，否则「休眠了还在渲染」
        if (isSleeping()) {
          app.ticker.stop()
        }

        // 进房间先播一次待机动作，确认注入生效（失败不影响其它功能）
        void loaded.motion(FALLBACK_MOTION).catch((motionError: unknown) => {
          console.warn('[Live2DCanvas] 待机动作播放失败:', toMessage(motionError))
        })

        // 模型就绪时按当前视线模式决定初始朝向：
        // 摄像头模式等首帧检测、静止模式直接看正前方，都不继承上一个模型的位置。
        const initialTracking = useAppStore.getState().model
        if (initialTracking.cameraTrack || !initialTracking.mouseTrack) {
          loaded.focus(app.screen.width / 2, app.screen.height / 2)
        }

        const api: Live2DControlApi = {
          motion: (name) => loaded.motion(name),
          expression: (id) => loaded.expression(id),
          setMouthOpen,
        }
        controlApi = api
        window.playLive2D = api

        // ---- 点触 / 滑动手势（Sprint 13）----
        const view = app.view
        view.style.touchAction = 'none'
        view.style.pointerEvents = 'auto'

        interface GestureStart {
          x: number
          y: number
          at: number
          pointerId: number
        }

        let gestureStart: GestureStart | null = null
        let gestureMoved = false

        /** 把 client 坐标换算成 Pixi stage 坐标：处理画布偏移与 CSS 缩放 */
        const toStagePoint = (event: PointerEvent): { x: number; y: number } | null => {
          const rect = view.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) {
            return null
          }
          const scaleX = app.screen.width / rect.width
          const scaleY = app.screen.height / rect.height
          return {
            x: (event.clientX - rect.left) * scaleX,
            y: (event.clientY - rect.top) * scaleY,
          }
        }

        /** 点击命中：官方 HitAreas 优先，空结果再按包围盒降级 Head / Body */
        const resolveTapKey = (point: { x: number; y: number }): string | null => {
          const liveModel = model
          if (liveModel === null || liveModel.destroyed) {
            return null
          }

          const interactionMap = useAppStore.getState().model.interactionMap
          let hits: string[] = []
          try {
            hits = liveModel.hitTest(point.x, point.y)
          } catch (hitError: unknown) {
            console.warn('[Live2DCanvas] hitTest 失败，改用包围盒:', toMessage(hitError))
          }

          if (hits.length > 0) {
            // 优先取用户真正配置过的命中区，例如 ['LeftEar','Head']
            const configured = hits.find((name) => interactionMap[name] !== undefined)
            return configured ?? hits[0] ?? null
          }

          try {
            const bounds = liveModel.getBounds()
            if (
              bounds.width <= 0 ||
              bounds.height <= 0 ||
              point.x < bounds.x ||
              point.x > bounds.x + bounds.width ||
              point.y < bounds.y ||
              point.y > bounds.y + bounds.height
            ) {
              return null
            }

            const relativeY = (point.y - bounds.y) / bounds.height
            if (relativeY < 0.35) {
              return 'Head'
            }
            if (relativeY < 0.9) {
              return 'Body'
            }
          } catch (boundsError: unknown) {
            console.warn('[Live2DCanvas] getBounds 失败:', toMessage(boundsError))
          }
          return null
        }

        const triggerInteraction = (key: string): void => {
          const state = useAppStore.getState()
          if (!state.model.enableInteraction) {
            return
          }
          const config = state.model.interactionMap[key]
          if (config === undefined) {
            return
          }

          const motion = config.motion.trim()
          const dialogues = config.dialogues
            .map((dialogue) => dialogue.trim())
            .filter((dialogue) => dialogue.length > 0)
          if (motion.length === 0 && dialogues.length === 0) {
            return
          }

          const now = performance.now()
          if (now - lastInteractionAtRef.current < INTERACTION_COOLDOWN_MS) {
            return
          }
          lastInteractionAtRef.current = now

          if (motion.length > 0) {
            const control = window.playLive2D
            if (control !== undefined) {
              void control.motion(motion).catch((motionError: unknown) => {
                console.warn('[Live2DCanvas] 互动动作播放失败:', toMessage(motionError))
              })
            }
          }

          if (dialogues.length > 0) {
            const index = Math.floor(Math.random() * dialogues.length)
            const line = dialogues[index] ?? ''
            if (line.length > 0) {
              onInteractionRef.current?.(line)
            }
          }
        }

        const handlePointerDown = (event: PointerEvent): void => {
          if (!useAppStore.getState().model.enableInteraction) {
            gestureStart = null
            return
          }
          if (!event.isPrimary) {
            return
          }
          if (event.pointerType === 'mouse' && event.button !== 0) {
            return
          }

          const point = toStagePoint(event)
          if (point === null) {
            return
          }
          gestureStart = {
            x: point.x,
            y: point.y,
            at: performance.now(),
            pointerId: event.pointerId,
          }
          gestureMoved = false
          try {
            view.setPointerCapture(event.pointerId)
          } catch {
            // 某些合成事件没有活跃 pointer，捕获失败不影响坐标记录
          }
        }

        const handlePointerMove = (event: PointerEvent): void => {
          if (!useAppStore.getState().model.enableInteraction) {
            gestureStart = null
            return
          }
          const start = gestureStart
          if (start === null || start.pointerId !== event.pointerId) {
            return
          }
          const point = toStagePoint(event)
          if (point === null) {
            return
          }
          if (Math.hypot(point.x - start.x, point.y - start.y) >= TAP_MAX_DISTANCE) {
            gestureMoved = true
          }
        }

        const handlePointerUp = (event: PointerEvent): void => {
          if (!useAppStore.getState().model.enableInteraction) {
            gestureStart = null
            return
          }

          const start = gestureStart
          gestureStart = null
          if (start === null || start.pointerId !== event.pointerId) {
            return
          }

          const point = toStagePoint(event)
          if (point === null) {
            return
          }

          const dx = point.x - start.x
          const dy = point.y - start.y
          const duration = performance.now() - start.at
          let key: string | null = null

          if (
            duration < SWIPE_MAX_DURATION_MS &&
            Math.abs(dx) > SWIPE_MIN_DISTANCE &&
            Math.abs(dx) > Math.abs(dy)
          ) {
            key = dx < 0 ? 'SwipeLeft' : 'SwipeRight'
          } else if (!gestureMoved && Math.hypot(dx, dy) < TAP_MAX_DISTANCE) {
            key = resolveTapKey(point)
          }

          if (key !== null) {
            triggerInteraction(key)
          }
        }

        const handlePointerCancel = (): void => {
          gestureStart = null
          gestureMoved = false
        }

        view.addEventListener('pointerdown', handlePointerDown)
        view.addEventListener('pointermove', handlePointerMove)
        view.addEventListener('pointerup', handlePointerUp)
        view.addEventListener('pointercancel', handlePointerCancel)

        detachInteraction = () => {
          view.removeEventListener('pointerdown', handlePointerDown)
          view.removeEventListener('pointermove', handlePointerMove)
          view.removeEventListener('pointerup', handlePointerUp)
          view.removeEventListener('pointercancel', handlePointerCancel)
        }
      } catch (loadError: unknown) {
        console.error('[Live2DCanvas] 模型加载失败:', toMessage(loadError))
        if (!disposed) {
          setError(toMessage(loadError))
        }
      } finally {
        if (!disposed) {
          setIsLoading(false)
        }
      }
    })()

    return () => {
      disposed = true

      // 0. 先断开实例引用：休眠 effect / 视线 effect 若在清理后触发，不能操作已销毁的实例
      appRef.current = null
      modelRef.current = null

      // 0.1 嘴型覆写必须一起清理，否则换模型/卸载后 releaseTimer 还会操作旧实例
      if (mouthReleaseTimer !== null) {
        window.clearTimeout(mouthReleaseTimer)
        mouthReleaseTimer = null
      }
      mouthOverride = false
      mouthValue = 0

      // 1. 先断开观察者与监听，避免销毁过程中再收到回调
      resizeObserver?.disconnect()
      resizeObserver = null
      window.removeEventListener('resize', layout)
      detachInteraction?.()
      detachInteraction = null

      // 2. 收掉全局接口，且只在指针仍指向自己时才删
      if (controlApi !== null) {
        if (window.playLive2D === controlApi) {
          delete window.playLive2D
        }
        controlApi = null
      }

      // 3. 销毁模型：内部的 automator 会把自己从 app.ticker 摘掉
      if (model !== null) {
        try {
          if (model.parent !== null) {
            model.parent.removeChild(model)
          }
          model.destroy({ children: true, texture: true, baseTexture: true })
        } catch (destroyError: unknown) {
          console.error('[Live2DCanvas] 模型销毁失败:', toMessage(destroyError))
        }
        model = null
      }

      // 4. 最后销毁 PixiJS：停表 + 摘掉 canvas
      try {
        app.ticker.stop()
        app.destroy(true, { children: true, texture: true, baseTexture: true })
      } catch (destroyError: unknown) {
        console.error('[Live2DCanvas] PixiJS 销毁失败:', toMessage(destroyError))
      }
    }
    // modelUrl 变化 = 用户换了模型路径，fallback ready 后才允许重建画布
  }, [modelUrl, fallbackInfo.state])

  const openFallbackDir = (target: 'cubismCore' | 'live2dModels'): void => {
    void window.electronAPI
      .openHealthDir(target)
      .then((ok) => {
        if (!ok) {
          console.warn('[Live2DCanvas] 打开 Live2D 目录失败:', target)
        }
      })
      .catch((openError: unknown) => {
        console.warn('[Live2DCanvas] 打开 Live2D 目录异常:', toMessage(openError))
      })
  }

  const handleDownloadCore = (): void => {
    void window.electronAPI
      .openExternal(LIVE2D_DOWNLOAD_URL)
      .then((ok) => {
        if (!ok) {
          console.warn('[Live2DCanvas] 无法打开 Live2D 下载指引')
        }
      })
      .catch((openError: unknown) => {
        console.warn('[Live2DCanvas] 打开 Live2D 下载指引异常:', toMessage(openError))
      })
  }

  const handleSkipLive2D = (): void => {
    markLive2DSkippedInSession()
    readyModelUrlRef.current = null
    setFallbackInfo((previous) => ({
      ...previous,
      state: 'skipped',
      checkFailed: false,
      coreLoadFailed: false,
    }))
  }

  const guideHint = fallbackInfo.checkFailed
    ? '可在健康中心重新检查；聊天、记账、提醒与语音仍可正常使用。'
    : fallbackInfo.coreLoadFailed
      ? '请重启应用后重试；聊天、记账、提醒与语音仍可正常使用。'
      : '补齐文件后可重启应用，或在健康中心重新检查；聊天、记账、提醒与语音仍可正常使用。'

  return (
    <div className="pointer-events-auto absolute inset-0 h-full w-full">
      <div ref={containerRef} className="absolute inset-0 h-full w-full" />

      {fallbackInfo.state === 'guide' ? (
        <div className="absolute inset-0 flex items-center justify-center px-6">
          <div className="max-w-[86%] rounded-2xl border border-white/70 bg-white/80 px-5 py-4 text-center shadow-lg backdrop-blur-md">
            <p className="text-sm font-semibold tracking-wide text-ink">Live2D 未就绪</p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-ink-soft">
              {describeFallbackGuide(fallbackInfo)}
            </p>
            <p className="mt-2 text-[10px] leading-relaxed text-ink-faint">
              {guideHint}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  openFallbackDir('live2dModels')
                }}
                className="rounded-xl border border-white/70 bg-white/70 px-3 py-1.5 text-[11px] font-semibold text-ink-soft transition-colors hover:bg-white/90"
              >
                打开模型目录
              </button>
              {fallbackInfo.cubismCore !== 'ready' ? (
                <button
                  type="button"
                  onClick={() => {
                    openFallbackDir('cubismCore')
                  }}
                  className="rounded-xl border border-white/70 bg-white/70 px-3 py-1.5 text-[11px] font-semibold text-ink-soft transition-colors hover:bg-white/90"
                >
                  打开运行库目录
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleDownloadCore}
                className="rounded-xl bg-halo-500 px-3 py-1.5 text-[11px] font-semibold text-white shadow-card transition-opacity hover:bg-halo-600"
              >
                下载指引
              </button>
              <button
                type="button"
                onClick={handleSkipLive2D}
                className="rounded-xl px-2.5 py-1.5 text-[11px] font-semibold text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
              >
                跳过（纯聊天模式）
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {fallbackInfo.state === 'ready' && isLoading ? (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 flex items-center justify-center"
        >
          <span className="rounded-full border border-white/40 bg-white/50 px-4 py-1.5 text-xs tracking-wider text-ink-soft backdrop-blur-sm">
            Loading Live2D...
          </span>
        </div>
      ) : null}

      {fallbackInfo.state === 'ready' && error !== null ? (
        <div className="absolute inset-0 flex items-center justify-center px-6">
          <div className="max-w-[80%] rounded-2xl border border-red-300/70 bg-red-50/90 px-5 py-4 text-center shadow-lg">
            <p className="text-sm font-semibold text-red-600">模型加载失败</p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-red-500">{error}</p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
