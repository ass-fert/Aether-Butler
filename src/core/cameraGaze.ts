import type {
  FaceLandmarker,
  GestureRecognizer,
  NormalizedLandmark,
} from '@mediapipe/tasks-vision'
import type { HandGestureEvent, HandGestureKind } from './gestureTypes'

/**
 * 摄像头视线追踪（Sprint 15）。
 *
 * 职责边界：
 * - 只负责「摄像头 → 归一化视线坐标」这一件事，不碰 Live2D、不碰 Zustand。
 * - 开关状态、失败后回滚、提示文案由调用方（Live2DCanvas / App）决定。
 *
 * 隐私与性能：
 * - 视频只留在本机内存里，不上传、不写盘；video 元素不可见。
 * - stop() 会同步停止所有 MediaStreamTrack、取消 rAF、释放 MediaPipe 任务和 video，
 *   关闭开关后不会继续占用摄像头或 GPU。
 *
 * 失败分类：
 * - 权限拒绝 / 无硬件 / 摄像头被占用 / MediaPipe 加载失败 / 运行中检测异常
 *   都会被包装成 CameraTrackError，调用方据此给出可执行的提示并回滚开关。
 */

export type CameraTrackErrorCode =
  | 'aborted'
  | 'unsupported'
  | 'permission-denied'
  | 'no-camera'
  | 'camera-busy'
  | 'camera-start-failed'
  | 'camera-disconnected'
  | 'mediapipe-load-failed'
  | 'tracking-failed'

export class CameraTrackError extends Error {
  readonly code: CameraTrackErrorCode

  /** 底层原始错误摘要，仅用于日志，不直接展示给用户 */
  readonly detail: string

  constructor(code: CameraTrackErrorCode, message: string, detail = '') {
    super(message)
    this.name = 'CameraTrackError'
    this.code = code
    this.detail = detail
  }
}

/** 归一化视线：x/y 都在 [-1, 1]，0 表示正视前方 */
export interface CameraGazeSample {
  x: number
  y: number
}

export interface CameraGazeOptions {
  /** 由调用方的 useEffect cleanup 传入；中止后 startCameraGaze 会拒绝并释放全部资源 */
  signal?: AbortSignal
  /** 运行期间摄像头断开 / MediaPipe 连续报错等「异步致命错误」 */
  onFatalError?: (error: CameraTrackError) => void
  /** 手势识别结果回调（只在 enableGestures=true 且识别到目标手势时触发） */
  onGesture?: (event: HandGestureEvent) => void
  /** 是否同时加载手势模型；默认 true */
  enableGestures?: boolean
}

export interface CameraGazeHandle {
  stop: () => void
  /** 暂停/恢复分析循环（窗口失焦、系统休眠时调用）；摄像头流保持，避免重新授权 */
  setPaused: (paused: boolean) => void
}

/** MediaPipe 资源放在 public/ 下，打包后由 app:// 协议从 dist 提供 */
const WASM_BASE_PATH = './mediapipe/wasm'
const MODEL_ASSET_PATH = './mediapipe/face_landmarker.task'
const GESTURE_MODEL_ASSET_PATH = './mediapipe/gesture_recognizer.task'

/** 640×480 足够驱动 478 点人脸网格，又不会让 CPU delegate 过载 */
const VIDEO_WIDTH = 640
const VIDEO_HEIGHT = 480

/** 检测节流：约 30fps。rAF 仍按屏幕刷新率跑，但推理不必 60 次/秒 */
const DETECT_INTERVAL_MS = 33

/** 摄像头迟迟没有画面时的兜底超时 */
const VIDEO_READY_TIMEOUT_MS = 8000

/** 人脸丢失后多久把视线平滑收回正前方 */
const FACE_LOST_RETURN_MS = 700

/** 指数平滑系数：越小越稳，但跟随越迟钝 */
const SMOOTHING_FACTOR = 0.28

/** 注视死区：轻微抖动不驱动模型，避免眼珠高频颤动 */
const GAZE_DEADZONE = 0.04

/** 连续检测异常达到该次数后认为 MediaPipe 已不可用 */
const MAX_CONSECUTIVE_DETECT_ERRORS = 5

/** 手势识别不需要 30fps：约 6~7fps，足够触发 1.5 秒防抖的动作 */
const GESTURE_DETECT_INTERVAL_MS = 150
/** 低于该置信度不当作手势 */
const GESTURE_MIN_SCORE = 0.65
/** 同一手势连续命中这么久才上报，过滤单帧误判 */
const GESTURE_STABLE_MS = 220
/** 手势模型连续失败多少次后放弃（不影响视线追踪） */
const MAX_CONSECUTIVE_GESTURE_ERRORS = 5

/** MediaPipe FaceMesh 关键点索引（478 点版本，含虹膜） */
const NOSE_TIP = 1
const FACE_TOP = 10
const FACE_CHIN = 152
const FACE_LEFT = 234
const FACE_RIGHT = 454
const RIGHT_EYE_OUTER = 33
const RIGHT_EYE_INNER = 133
const RIGHT_EYE_TOP = 159
const RIGHT_EYE_BOTTOM = 145
const RIGHT_IRIS_CENTER = 468
const LEFT_EYE_INNER = 362
const LEFT_EYE_OUTER = 263
const LEFT_EYE_TOP = 386
const LEFT_EYE_BOTTOM = 374
const LEFT_IRIS_CENTER = 473

interface EyeGaze {
  x: number
  y: number
}

function toDetail(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }
  return String(error)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** MediaPipe 的 categoryName → 业务手势；未识别的标签返回 null */
function mapGestureLabel(label: string): HandGestureKind | null {
  switch (label) {
    case 'Victory':
      return 'victory'
    case 'Thumb_Up':
      return 'thumbs_up'
    case 'Open_Palm':
      return 'open_palm'
    default:
      return null
  }
}

/** 相对 public/ 的资源地址：开发环境是 Vite 根，生产环境是 app://local */
function publicAssetUrl(relativePath: string): string {
  return new URL(relativePath, document.baseURI).href
}

/** 把 getUserMedia 的 DOMException 翻译成可区分业务含义的错误 */
function mapGetUserMediaError(error: unknown): CameraTrackError {
  const name =
    error instanceof DOMException || error instanceof Error ? error.name : ''
  const detail = toDetail(error)

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return new CameraTrackError('permission-denied', '未获得摄像头权限', detail)
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new CameraTrackError('no-camera', '未检测到摄像头硬件', detail)
    case 'NotReadableError':
    case 'TrackStartError':
      return new CameraTrackError('camera-busy', '摄像头被其他程序占用', detail)
    case 'AbortError':
      return new CameraTrackError('aborted', '摄像头启动已取消', detail)
    default:
      return new CameraTrackError('camera-start-failed', '摄像头启动失败', detail)
  }
}

function landmark(
  landmarks: NormalizedLandmark[],
  index: number,
): NormalizedLandmark | null {
  return landmarks[index] ?? null
}

/**
 * 单只眼睛的虹膜相对位置：
 * 以内外眼角为水平基准、上下眼睑为垂直基准，得到 [-1, 1] 的归一化偏移。
 */
function computeEyeGaze(
  landmarks: NormalizedLandmark[],
  irisIndex: number,
  outerIndex: number,
  innerIndex: number,
  topIndex: number,
  bottomIndex: number,
): EyeGaze | null {
  const iris = landmark(landmarks, irisIndex)
  const outer = landmark(landmarks, outerIndex)
  const inner = landmark(landmarks, innerIndex)
  const top = landmark(landmarks, topIndex)
  const bottom = landmark(landmarks, bottomIndex)
  if (iris === null || outer === null || inner === null || top === null || bottom === null) {
    return null
  }

  const halfWidth = Math.abs(inner.x - outer.x) / 2
  const halfHeight = Math.abs(bottom.y - top.y) / 2
  if (halfWidth < 1e-5 || halfHeight < 1e-5) {
    return null
  }

  const centerX = (outer.x + inner.x) / 2
  const centerY = (top.y + bottom.y) / 2

  return {
    x: clamp((iris.x - centerX) / halfWidth, -1, 1),
    y: clamp((iris.y - centerY) / halfHeight, -1, 1),
  }
}

/**
 * 没有虹膜点时的降级方案：用鼻尖相对脸部轮廓的位置估计头部朝向。
 * FaceLandmarker 正常会输出 478 点；这里只是防止模型被替换成 468 点版本。
 */
function computeHeadGaze(landmarks: NormalizedLandmark[]): EyeGaze {
  const nose = landmark(landmarks, NOSE_TIP)
  const left = landmark(landmarks, FACE_LEFT)
  const right = landmark(landmarks, FACE_RIGHT)
  const top = landmark(landmarks, FACE_TOP)
  const chin = landmark(landmarks, FACE_CHIN)
  if (nose === null || left === null || right === null || top === null || chin === null) {
    return { x: 0, y: 0 }
  }

  const faceWidth = Math.abs(right.x - left.x)
  const faceHeight = Math.abs(chin.y - top.y)
  if (faceWidth < 1e-5 || faceHeight < 1e-5) {
    return { x: 0, y: 0 }
  }

  const faceCenterX = (left.x + right.x) / 2
  const rightEye = landmark(landmarks, RIGHT_EYE_OUTER)
  const leftEye = landmark(landmarks, LEFT_EYE_OUTER)
  const eyeY =
    rightEye !== null && leftEye !== null
      ? (rightEye.y + leftEye.y) / 2
      : top.y + faceHeight * 0.32

  return {
    x: clamp((nose.x - faceCenterX) / (faceWidth * 0.25), -1, 1),
    y: clamp((nose.y - eyeY) / (faceHeight * 0.25), -1, 1),
  }
}

function applyDeadzone(value: number): number {
  if (Math.abs(value) <= GAZE_DEADZONE) {
    return 0
  }
  return (value - Math.sign(value) * GAZE_DEADZONE) / (1 - GAZE_DEADZONE)
}

/**
 * 从一帧人脸网格计算视线。
 *
 * 注意 x 取反：前置摄像头画面没有镜像，用户往自己右侧看时虹膜在图像里向左移；
 * 取反后模型才会跟着用户看向屏幕右侧。y 保持原方向（图像向下 = 视线向下）。
 */
function computeGaze(face: NormalizedLandmark[] | undefined): EyeGaze | null {
  if (face === undefined || face.length < 400) {
    return null
  }

  const head = computeHeadGaze(face)
  const rightEye =
    face.length > RIGHT_IRIS_CENTER
      ? computeEyeGaze(
          face,
          RIGHT_IRIS_CENTER,
          RIGHT_EYE_OUTER,
          RIGHT_EYE_INNER,
          RIGHT_EYE_TOP,
          RIGHT_EYE_BOTTOM,
        )
      : null
  const leftEye =
    face.length > LEFT_IRIS_CENTER
      ? computeEyeGaze(
          face,
          LEFT_IRIS_CENTER,
          LEFT_EYE_OUTER,
          LEFT_EYE_INNER,
          LEFT_EYE_TOP,
          LEFT_EYE_BOTTOM,
        )
      : null

  let eyeX = 0
  let eyeY = 0
  let eyeCount = 0
  if (rightEye !== null) {
    eyeX += rightEye.x
    eyeY += rightEye.y
    eyeCount += 1
  }
  if (leftEye !== null) {
    eyeX += leftEye.x
    eyeY += leftEye.y
    eyeCount += 1
  }

  if (eyeCount === 0) {
    return {
      x: applyDeadzone(-head.x),
      y: applyDeadzone(head.y),
    }
  }

  eyeX /= eyeCount
  eyeY /= eyeCount

  return {
    x: applyDeadzone(clamp(-(eyeX * 1.6 + head.x * 0.45), -1, 1)),
    y: applyDeadzone(clamp(eyeY * 1.35 + head.y * 0.45, -1, 1)),
  }
}

/** 等待 video 真正开始出帧；超时/报错/中止都会 reject 成 CameraTrackError */
function waitForPlayback(
  video: HTMLVideoElement,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false

    const finish = (error?: CameraTrackError): void => {
      if (settled) {
        return
      }
      settled = true
      window.clearTimeout(timer)
      video.removeEventListener('error', handleError)
      signal?.removeEventListener('abort', handleAbort)
      if (error === undefined) {
        resolve()
      } else {
        reject(error)
      }
    }

    const timer = window.setTimeout(() => {
      finish(
        new CameraTrackError(
          'camera-start-failed',
          '摄像头画面迟迟没有就绪',
          `${VIDEO_READY_TIMEOUT_MS}ms 内 video 未开始播放`,
        ),
      )
    }, VIDEO_READY_TIMEOUT_MS)

    function handleError(): void {
      finish(new CameraTrackError('camera-start-failed', '摄像头画面加载失败'))
    }

    function handleAbort(): void {
      finish(new CameraTrackError('aborted', '摄像头启动已取消'))
    }

    video.addEventListener('error', handleError, { once: true })
    signal?.addEventListener('abort', handleAbort, { once: true })

    if (signal?.aborted === true) {
      handleAbort()
      return
    }

    void video
      .play()
      .then(() => {
        finish()
      })
      .catch((error: unknown) => {
        finish(
          error instanceof CameraTrackError
            ? error
            : new CameraTrackError('camera-start-failed', '摄像头无法开始播放', toDetail(error)),
        )
      })
  })
}

/**
 * 启动摄像头 + MediaPipe，并开始 rAF 检测循环。
 *
 * 解析成功只代表「摄像头与模型都就绪、循环已启动」；后续任何致命异常
 * 会通过 onFatalError 回调通知调用方，而循环自身会停止并释放资源。
 */
export async function startCameraGaze(
  onGaze: (sample: CameraGazeSample) => void,
  options: CameraGazeOptions = {},
): Promise<CameraGazeHandle> {
  const { signal, onFatalError, onGesture, enableGestures = true } = options

  if (signal?.aborted === true) {
    throw new CameraTrackError('aborted', '摄像头启动已取消')
  }

  if (
    typeof navigator === 'undefined' ||
    navigator.mediaDevices === undefined ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new CameraTrackError('unsupported', '当前环境不支持摄像头访问')
  }

  let stream: MediaStream | null = null
  let video: HTMLVideoElement | null = null
  let landmarker: FaceLandmarker | null = null
  let gestureRecognizer: GestureRecognizer | null = null
  let rafId: number | null = null
  let stopped = false
  let paused = false
  let fatalReported = false
  let gestureWarned = false

  let lastTimestamp = 0
  let lastVideoTime = -1
  let lastDetectAt = 0
  let consecutiveErrors = 0
  let lastGestureDetectAt = 0
  let lastGestureVideoTime = -1
  let consecutiveGestureErrors = 0
  let pendingGesture: HandGestureKind | null = null
  let pendingGestureSince = 0

  let smoothedX = 0
  let smoothedY = 0
  let hasSample = false
  let faceLostSince: number | null = null
  let recentered = false

  /**
   * 幂等释放：即使「先 abort、后 getUserMedia 才 resolve」这种极端竞态，
   * 后到的 stream 也会被下一次 cleanup 停止（catch / abort 都会再调一次）。
   */
  function cleanup(): void {
    stopped = true

    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }

    signal?.removeEventListener('abort', handleAbort)

    if (stream !== null) {
      for (const track of stream.getTracks()) {
        track.removeEventListener('ended', handleTrackEnded)
        try {
          track.stop()
        } catch {
          // 某些平台的 track 已经结束，stop 抛错不影响释放流程
        }
      }
      stream = null
    }

    if (video !== null) {
      try {
        video.pause()
      } catch {
        // 已脱离文档时 pause 可能抛错
      }
      video.srcObject = null
      video.remove()
      video = null
    }

    if (landmarker !== null) {
      try {
        landmarker.close()
      } catch {
        // WASM 任务可能已被释放；关闭失败不应阻断其它资源的清理
      }
      landmarker = null
    }

    if (gestureRecognizer !== null) {
      try {
        // 手势模型是独立的 WebGL/WASM 任务，必须显式关闭，否则会泄漏上下文
        gestureRecognizer.close()
      } catch {
        // 已释放时 close 可能抛错，不影响其它资源清理
      }
      gestureRecognizer = null
    }
  }

  function handleAbort(): void {
    cleanup()
  }

  function handleTrackEnded(): void {
    failFatal(new CameraTrackError('camera-disconnected', '摄像头连接已断开'))
  }

  function failFatal(error: CameraTrackError): void {
    if (stopped || fatalReported) {
      return
    }
    fatalReported = true
    console.error(`[cameraGaze] 运行期异常(${error.code}):`, error.detail)
    cleanup()
    onFatalError?.(error)
  }

  function throwIfAborted(): void {
    if (stopped) {
      throw new CameraTrackError('aborted', '摄像头启动已取消')
    }
  }

  if (signal !== undefined) {
    signal.addEventListener('abort', handleAbort, { once: true })
  }

  try {
    // ---- 1. 硬件体检：没有 videoinput 时直接给「未检测到摄像头」，不用等权限弹窗 ----
    let devices: MediaDeviceInfo[] = []
    try {
      devices = await navigator.mediaDevices.enumerateDevices()
    } catch (error: unknown) {
      console.warn('[cameraGaze] enumerateDevices 失败，继续尝试 getUserMedia:', toDetail(error))
    }
    throwIfAborted()
    if (devices.length > 0 && !devices.some((device) => device.kind === 'videoinput')) {
      throw new CameraTrackError('no-camera', '未检测到摄像头硬件')
    }

    // ---- 2. 申请摄像头 ----
    let acquired: MediaStream
    try {
      acquired = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: VIDEO_WIDTH },
          height: { ideal: VIDEO_HEIGHT },
        },
      })
    } catch (error: unknown) {
      throw mapGetUserMediaError(error)
    }
    stream = acquired
    throwIfAborted()

    for (const track of stream.getTracks()) {
      track.addEventListener('ended', handleTrackEnded, { once: true })
    }

    // ---- 3. 隐藏 video：只作为 MediaPipe 的帧源，不进入任何 UI ----
    const videoElement = document.createElement('video')
    videoElement.muted = true
    videoElement.autoplay = true
    videoElement.playsInline = true
    videoElement.setAttribute('aria-hidden', 'true')
    videoElement.dataset['cameraGazeSource'] = 'true'
    videoElement.style.position = 'fixed'
    videoElement.style.left = '-9999px'
    videoElement.style.top = '0'
    videoElement.style.width = '1px'
    videoElement.style.height = '1px'
    videoElement.style.opacity = '0'
    videoElement.style.pointerEvents = 'none'
    videoElement.srcObject = stream
    document.body.appendChild(videoElement)
    video = videoElement

    throwIfAborted()
    await waitForPlayback(videoElement, signal)
    throwIfAborted()

    // ---- 4. 加载 MediaPipe：GPU 失败自动降级 CPU ----
    let vision: typeof import('@mediapipe/tasks-vision')
    try {
      vision = await import('@mediapipe/tasks-vision')
    } catch (error: unknown) {
      throw new CameraTrackError(
        'mediapipe-load-failed',
        'MediaPipe 运行时加载失败',
        toDetail(error),
      )
    }
    throwIfAborted()

    try {
      const fileset = await vision.FilesetResolver.forVisionTasks(publicAssetUrl(WASM_BASE_PATH))
      throwIfAborted()

      const createLandmarker = (
        delegate: 'GPU' | 'CPU',
      ): Promise<FaceLandmarker> =>
        vision.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: publicAssetUrl(MODEL_ASSET_PATH),
            delegate,
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        })

      try {
        landmarker = await createLandmarker('GPU')
      } catch (gpuError: unknown) {
        console.warn('[cameraGaze] GPU delegate 失败，降级 CPU:', toDetail(gpuError))
        try {
          landmarker = await createLandmarker('CPU')
        } catch (cpuError: unknown) {
          throw new CameraTrackError(
            'mediapipe-load-failed',
            'MediaPipe 模型加载失败',
            `GPU: ${toDetail(gpuError)} / CPU: ${toDetail(cpuError)}`,
          )
        }
      }

      /**
       * 手势模型是可选增强：加载失败只禁用「手势动作」，
       * 视线追踪继续工作（否则用户会以为整个摄像头坏了）。
       */
      if (enableGestures && onGesture !== undefined) {
        const createGesture = (
          delegate: 'GPU' | 'CPU',
        ): Promise<GestureRecognizer> =>
          vision.GestureRecognizer.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: publicAssetUrl(GESTURE_MODEL_ASSET_PATH),
              delegate,
            },
            runningMode: 'VIDEO',
            numHands: 1,
            minHandDetectionConfidence: 0.5,
            minHandPresenceConfidence: 0.5,
            minTrackingConfidence: 0.5,
          })

        try {
          gestureRecognizer = await createGesture('GPU')
        } catch (gpuError: unknown) {
          console.warn('[cameraGaze] 手势模型 GPU delegate 失败，降级 CPU:', toDetail(gpuError))
          try {
            gestureRecognizer = await createGesture('CPU')
          } catch (cpuError: unknown) {
            console.warn(
              '[cameraGaze] 手势模型加载失败，手势识别已禁用（视线追踪不受影响）:',
              `GPU: ${toDetail(gpuError)} / CPU: ${toDetail(cpuError)}`,
            )
            gestureRecognizer = null
          }
        }
      }
    } catch (error: unknown) {
      if (error instanceof CameraTrackError) {
        throw error
      }
      throw new CameraTrackError(
        'mediapipe-load-failed',
        'MediaPipe 模型加载失败',
        toDetail(error),
      )
    }
    throwIfAborted()

    // ---- 5. 检测循环 ----
    const runGestureDetection = (now: number, source: HTMLVideoElement): void => {
      const recognizer = gestureRecognizer
      if (recognizer === null || paused || onGesture === undefined) {
        return
      }
      if (now - lastGestureDetectAt < GESTURE_DETECT_INTERVAL_MS) {
        return
      }
      if (source.currentTime === lastGestureVideoTime) {
        return
      }

      lastGestureDetectAt = now
      lastGestureVideoTime = source.currentTime

      try {
        lastTimestamp = Math.max(now, lastTimestamp + 1)
        const result = recognizer.recognizeForVideo(source, lastTimestamp)
        const category = result.gestures[0]?.[0]
        const kind =
          category === undefined || category.categoryName.length === 0
            ? null
            : mapGestureLabel(category.categoryName)
        const score = category?.score ?? 0

        if (kind === null || score < GESTURE_MIN_SCORE) {
          pendingGesture = null
          pendingGestureSince = 0
          return
        }

        if (pendingGesture === kind) {
          if (now - pendingGestureSince >= GESTURE_STABLE_MS) {
            onGesture({ kind, score, at: Date.now() })
            // 重置稳定计时：后续每 220ms 最多回调一次，上层再做 1.5s 冷却
            pendingGestureSince = now
          }
        } else {
          pendingGesture = kind
          pendingGestureSince = now
        }
        consecutiveGestureErrors = 0
      } catch (error: unknown) {
        consecutiveGestureErrors += 1
        if (!gestureWarned || consecutiveGestureErrors >= MAX_CONSECUTIVE_GESTURE_ERRORS) {
          console.warn('[cameraGaze] 手势识别异常:', toDetail(error))
          gestureWarned = true
        }
        if (consecutiveGestureErrors >= MAX_CONSECUTIVE_GESTURE_ERRORS) {
          try {
            recognizer.close()
          } catch {
            // 已关闭时忽略
          }
          gestureRecognizer = null
          pendingGesture = null
          console.warn('[cameraGaze] 手势识别连续失败，已停用（视线追踪继续）')
        }
      }
    }

    const tick = (now: number): void => {
      if (stopped || paused) {
        return
      }

      rafId = window.requestAnimationFrame(tick)

      const detector = landmarker
      const source = video
      if (detector === null || source === null) {
        return
      }
      if (source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        return
      }
      runGestureDetection(now, source)
      if (now - lastDetectAt < DETECT_INTERVAL_MS) {
        return
      }
      if (source.currentTime === lastVideoTime) {
        return
      }

      lastDetectAt = now
      lastVideoTime = source.currentTime

      let face: NormalizedLandmark[] | undefined
      try {
        lastTimestamp = Math.max(now, lastTimestamp + 1)
        const result = detector.detectForVideo(source, lastTimestamp)
        face = result.faceLandmarks[0]
        consecutiveErrors = 0
      } catch (error: unknown) {
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_CONSECUTIVE_DETECT_ERRORS) {
          failFatal(
            new CameraTrackError(
              'tracking-failed',
              'MediaPipe 视线检测异常',
              toDetail(error),
            ),
          )
        }
        return
      }

      const gaze = computeGaze(face)

      if (gaze === null) {
        if (faceLostSince === null) {
          faceLostSince = now
        }
        // 人脸离开画面：等一小会儿再收回正前方，避免边缘抖动导致视线乱跳
        if (!recentered && now - faceLostSince >= FACE_LOST_RETURN_MS) {
          recentered = true
          smoothedX = 0
          smoothedY = 0
          hasSample = true
          onGaze({ x: 0, y: 0 })
        }
        return
      }

      faceLostSince = null
      recentered = false

      if (!hasSample) {
        // 第一帧直接对齐，避免从 (0,0) 慢慢滑过去
        smoothedX = gaze.x
        smoothedY = gaze.y
        hasSample = true
      } else {
        smoothedX += (gaze.x - smoothedX) * SMOOTHING_FACTOR
        smoothedY += (gaze.y - smoothedY) * SMOOTHING_FACTOR
      }

      onGaze({ x: smoothedX, y: smoothedY })
    }

    /**
     * 性能隔离：窗口失焦/系统休眠时停掉 rAF，但不关闭摄像头轨道。
     * 这样恢复时无需重新申请权限、重新等视频就绪；分析循环本身完全停止。
     */
    const setPaused = (next: boolean): void => {
      if (stopped || paused === next) {
        return
      }
      paused = next
      if (next) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId)
          rafId = null
        }
        pendingGesture = null
        pendingGestureSince = 0
        return
      }
      lastDetectAt = 0
      lastVideoTime = -1
      lastGestureDetectAt = 0
      lastGestureVideoTime = -1
      if (rafId === null) {
        rafId = window.requestAnimationFrame(tick)
      }
    }

    rafId = window.requestAnimationFrame(tick)
    throwIfAborted()

    return { stop: cleanup, setPaused }
  } catch (error: unknown) {
    cleanup()

    if (error instanceof CameraTrackError) {
      throw error
    }
    throw new CameraTrackError('camera-start-failed', '摄像头视线追踪启动失败', toDetail(error))
  }
}

/** 把内部错误翻译成用户能直接读懂的提示（开关回滚后由 App 展示） */
export function cameraTrackErrorMessage(error: unknown): string {
  if (!(error instanceof CameraTrackError)) {
    return `摄像头视线追踪启动失败，已自动关闭：${toDetail(error)}`
  }

  switch (error.code) {
    case 'permission-denied':
      return '未获得摄像头权限，摄像头视线追踪已自动关闭。请在系统隐私设置中允许本应用使用摄像头后重试。'
    case 'no-camera':
      return '未检测到摄像头硬件，摄像头视线追踪已自动关闭。'
    case 'camera-busy':
      return '摄像头被其他程序占用，摄像头视线追踪已自动关闭。请关闭占用摄像头的程序后重试。'
    case 'mediapipe-load-failed':
      return 'MediaPipe 模型加载失败，摄像头视线追踪已自动关闭。请确认 public/mediapipe/face_landmarker.task 存在。'
    case 'tracking-failed':
      return 'MediaPipe 视线检测异常，摄像头视线追踪已自动关闭。请重新开启后再试。'
    case 'camera-disconnected':
      return '摄像头连接已断开，摄像头视线追踪已自动关闭。'
    case 'unsupported':
      return '当前环境不支持摄像头访问，摄像头视线追踪已自动关闭。'
    case 'aborted':
      return '摄像头视线追踪已取消。'
    default:
      return `摄像头视线追踪启动失败，已自动关闭${error.detail.length > 0 ? `：${error.detail}` : '。'}`
  }
}
