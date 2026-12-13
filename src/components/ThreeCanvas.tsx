import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  CircleGeometry,
  DirectionalLight,
  Euler,
  GridHelper,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import type { BufferGeometry, Material } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm'
import {
  Animator3D,
  play3DMotion,
  release3DAnimator,
  setActive3DAnimator,
} from '@/core/animator3D'
import { CameraTrackError, cameraTrackErrorMessage, startCameraGaze } from '@/core/cameraGaze'
import type { CameraGazeHandle, CameraGazeSample } from '@/core/cameraGaze'
import { isSleeping, useSleeping } from '@/core/sleepState'
import { isWindowFocused, useWindowFocused } from '@/core/windowFocus'
import { useAppStore } from '@/store/useAppStore'

/**
 * 3D 渲染画布（Sprint 16）。
 *
 * 负责：
 * - Three.js 透明场景 + 光照；
 * - VRM 加载（VRMLoaderPlugin 同时兼容 VRM 0.x / 1.0）；
 * - 根据模型包围盒自动调整相机，保证整个人物在画布内；
 * - 视线优先级与 2D 完全一致：摄像头 > 鼠标 > 正视前方；
 * - system-sleep / 窗口隐藏时停掉 rAF；
 * - 卸载或换模型时释放 VRM、几何体、材质、贴图、renderer 与 WebGL 上下文。
 */

/** 高分屏上限：3D 场景按 3x DPR 渲染的收益很小，显存占用却翻倍 */
const MAX_PIXEL_RATIO = 2

/** 视线目标相对头部的前后/左右/上下范围（米） */
const GAZE_TARGET_DISTANCE = 2.2
const GAZE_HORIZONTAL_RANGE = 1.8
const GAZE_VERTICAL_RANGE = 1.2

/** 目标点插值系数：越大越跟手，越小越稳 */
const GAZE_SMOOTHING = 0.22

/** 模型没有头部骨骼时的兜底高度 */
const DEFAULT_HEAD_HEIGHT = 1.4

/** 头部叠加视线幅度（弧度）：眼睛由 VRM lookAt 负责，头部做自然补足 */
const HEAD_GAZE_YAW = 0.22
const HEAD_GAZE_PITCH = 0.14

/** 点击互动冷却，与 Live2DCanvas 保持一致 */
const INTERACTION_COOLDOWN_MS = 1500

/** 命中点在模型包围盒中的高度比例：超过它算 Head，否则算 Body */
const HEAD_REGION_RATIO = 0.72

/** VRM 1.0 用 aa/ou/oh，VRM 0.x 用 A/U/O；按优先级找第一个存在的 */
const MOUTH_EXPRESSION_CANDIDATES = ['aa', 'ou', 'oh', 'A', 'U', 'O', 'a', 'u', 'o'] as const

export interface ThreeCanvasProps {
  /**
   * 摄像头启动/运行失败的出口。
   * 画布内部已经回滚 cameraTrack，这里只把原因交给 App 弹 Toast + System 消息。
   */
  onCameraTrackError?: (message: string) => void
  /** 点击 3D 模型命中互动区时，把随机台词交给 App */
  onInteraction?: (dialogue: string) => void
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 释放单个材质及其所有贴图槽，避免换模型 / 退出后显存泄漏 */
function disposeMaterial(material: Material): void {
  const values = Object.values(material as unknown as Record<string, unknown>)
  for (const value of values) {
    if (value instanceof Texture) {
      value.dispose()
    }
  }
  material.dispose()
}

/** 递归释放场景里的几何体、材质与贴图 */
function disposeScene(root: Object3D): void {
  root.traverse((object) => {
    const renderable = object as Object3D & {
      geometry?: BufferGeometry
      material?: Material | Material[]
    }

    renderable.geometry?.dispose()

    const material = renderable.material
    if (material === undefined) {
      return
    }
    if (Array.isArray(material)) {
      for (const item of material) {
        disposeMaterial(item)
      }
    } else {
      disposeMaterial(material)
    }
  })
}

/**
 * 归一化 3D 模型地址：
 * - app:// / http(s):// / data: / blob: 原样使用；
 * - '/models3d/x.vrm' 保持根路径；
 * - 'models3d/x.vrm' 自动补前导斜杠。
 * 含空格时 encodeURI，但不会二次编码用户已写的 %20。
 */
function normalize3DModelUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return ''
  }
  if (/^(https?:|app:|data:|blob:)/i.test(trimmed)) {
    return trimmed.includes(' ') ? encodeURI(trimmed) : trimmed
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    // Windows 绝对路径交给外部错误提示，不能直接拼成 URL
    return trimmed
  }
  const withRoot = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withRoot.includes(' ') ? encodeURI(withRoot) : withRoot
}

export default function ThreeCanvas({
  onCameraTrackError,
  onInteraction,
}: ThreeCanvasProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const sceneRef = useRef<Scene | null>(null)
  const cameraRef = useRef<PerspectiveCamera | null>(null)
  const rendererRef = useRef<WebGLRenderer | null>(null)

  const vrmRef = useRef<VRM | null>(null)
  const lookAtTargetRef = useRef<Object3D | null>(null)
  const headBoneRef = useRef<Object3D | null>(null)
  const headRestQuaternionRef = useRef<Quaternion | null>(null)
  const groundRef = useRef<Mesh | null>(null)
  const gridRef = useRef<GridHelper | null>(null)
  const animatorRef = useRef<Animator3D | null>(null)

  /** 只用 VRM 自身的 Mesh 做射线检测，绝不遍历整个场景 */
  const raycastTargetsRef = useRef<Mesh[]>([])
  const raycasterRef = useRef<Raycaster>(new Raycaster())
  const pointerNdcRef = useRef<Vector2>(new Vector2())
  const modelBoundsRef = useRef<{ minY: number; maxY: number } | null>(null)
  const lastInteractionAtRef = useRef<number>(0)

  /** 3D 口型：target 由 TTS 写入，current 每帧平滑逼近 */
  const mouthTargetRef = useRef<number>(0)
  const mouthCurrentRef = useRef<number>(0)
  const mouthExpressionRef = useRef<string | null>(null)

  const frameIdRef = useRef<number | null>(null)
  const lastFrameAtRef = useRef<number>(0)
  const renderFailedRef = useRef<boolean>(false)

  /** 鼠标当前位置，归一化到 [-1, 1]，y 向上为正 */
  const mousePositionRef = useRef<CameraGazeSample>({ x: 0, y: 0 })
  /** 摄像头视线，y 向下为正（与 cameraGaze 模块一致） */
  const cameraGazeRef = useRef<CameraGazeSample>({ x: 0, y: 0 })

  const headWorldRef = useRef<Vector3>(new Vector3())
  const desiredTargetRef = useRef<Vector3>(new Vector3())
  const headOffsetEulerRef = useRef<Euler>(new Euler(0, 0, 0, 'YXZ'))
  const headOffsetQuaternionRef = useRef<Quaternion>(new Quaternion())
  /** 当前归一化视线：x 向右为正，y 向上为正 */
  const gazeLookRef = useRef<CameraGazeSample>({ x: 0, y: 0 })

  const onCameraTrackErrorRef =
    useRef<ThreeCanvasProps['onCameraTrackError']>(onCameraTrackError)
  const onInteractionRef = useRef<ThreeCanvasProps['onInteraction']>(onInteraction)
  onCameraTrackErrorRef.current = onCameraTrackError
  onInteractionRef.current = onInteraction

  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [progress, setProgress] = useState<number>(0)
  /** VRM 加载成功一次就自增，驱动动画器重新绑定 */
  const [vrmRevision, setVrmRevision] = useState<number>(0)

  // 3D 渲染比 Live2D 更吃 GPU：系统休眠时必须停表
  const sleeping = useSleeping()
  // 窗口失焦同样停表：3D 场景没有「低帧率仍有意义」的待机动作
  const focused = useWindowFocused()

  const model3DPath = useAppStore((state) => state.model.model3DPath)
  const model3DAnimPath = useAppStore((state) => state.model.model3DAnimPath)
  const cameraTrack = useAppStore((state) => state.model.cameraTrack)
  const mouseTrack = useAppStore((state) => state.model.mouseTrack)
  const updateModel = useAppStore((state) => state.updateModel)

  const modelUrl = normalize3DModelUrl(model3DPath)
  const animUrl = normalize3DModelUrl(model3DAnimPath)

  const stopLoop = useCallback((): void => {
    if (frameIdRef.current !== null) {
      window.cancelAnimationFrame(frameIdRef.current)
      frameIdRef.current = null
    }
  }, [])

  /** 停止并释放 AnimationMixer / 所有 Action，避免换模型后残留 */
  const disposeAnimator = useCallback((): void => {
    const animator = animatorRef.current
    if (animator === null) {
      return
    }
    animatorRef.current = null
    release3DAnimator(animator)
    animator.dispose()
  }, [])

  /** 移除并释放当前 VRM；重复调用安全 */
  const disposeVrm = useCallback((): void => {
    // 先停动画：Action 还在跑时销毁 VRM，会留下指向已释放骨骼的 mixer
    disposeAnimator()

    const vrm = vrmRef.current
    if (vrm === null) {
      return
    }
    vrmRef.current = null

    if (vrm.lookAt !== undefined) {
      vrm.lookAt.target = null
    }
    vrm.scene.removeFromParent()
    VRMUtils.deepDispose(vrm.scene)

    headBoneRef.current = null
    headRestQuaternionRef.current = null
    raycastTargetsRef.current = []
    modelBoundsRef.current = null
    mouthExpressionRef.current = null
    mouthTargetRef.current = 0
    mouthCurrentRef.current = 0
  }, [disposeAnimator])

  /** 根据模型包围盒自动构图，保证整只 VRM 都在画面内 */
  const fitCameraToModel = useCallback((vrm: VRM): void => {
    const camera = cameraRef.current
    if (camera === null) {
      return
    }

    vrm.scene.updateMatrixWorld(true)
    const box = new Box3().setFromObject(vrm.scene)
    if (box.isEmpty()) {
      return
    }

    const size = box.getSize(new Vector3())
    const center = box.getCenter(new Vector3())
    modelBoundsRef.current = { minY: box.min.y, maxY: box.max.y }
    const height = Math.max(size.y, 0.1)
    const width = Math.max(size.x, 0.1)
    const aspect = camera.aspect > 0 ? camera.aspect : 1
    const fovRadians = (camera.fov * Math.PI) / 180

    const fitHeightDistance = height / (2 * Math.tan(fovRadians / 2))
    const fitWidthDistance = width / (2 * Math.tan(fovRadians / 2) * aspect)
    const distance = Math.max(fitHeightDistance, fitWidthDistance, 1.5) * 1.18

    camera.position.set(center.x, center.y + height * 0.015, center.z + distance)
    camera.near = Math.max(0.05, distance / 100)
    camera.far = Math.max(distance * 10, 50)
    camera.lookAt(center.x, center.y, center.z)
    camera.updateProjectionMatrix()

    // 让地面/网格贴合模型脚底，避免模型悬空或陷进地面
    if (groundRef.current !== null) {
      groundRef.current.position.y = box.min.y - 0.001
    }
    if (gridRef.current !== null) {
      gridRef.current.position.y = box.min.y + 0.002
    }
  }, [])

  /** 每帧更新 VRM 的 lookAt 目标点；摄像头 > 鼠标 > 正视前方 */
  const updateGazeTarget = useCallback((): void => {
    const vrm = vrmRef.current
    const target = lookAtTargetRef.current
    if (vrm === null || target === null) {
      return
    }

    const head = headBoneRef.current
    const headWorld = headWorldRef.current
    if (head !== null) {
      head.getWorldPosition(headWorld)
    } else {
      headWorld.set(0, DEFAULT_HEAD_HEIGHT, 0)
    }

    const tracking = useAppStore.getState().model
    let lookX = 0
    let lookY = 0
    if (tracking.cameraTrack) {
      const gaze = cameraGazeRef.current
      lookX = gaze.x
      lookY = -gaze.y
    } else if (tracking.mouseTrack) {
      const mouse = mousePositionRef.current
      lookX = mouse.x
      lookY = mouse.y
    }
    gazeLookRef.current = { x: lookX, y: lookY }

    if (vrm.lookAt !== undefined) {
      desiredTargetRef.current.set(
        headWorld.x + lookX * GAZE_HORIZONTAL_RANGE,
        headWorld.y + lookY * GAZE_VERTICAL_RANGE,
        headWorld.z + GAZE_TARGET_DISTANCE,
      )
      target.position.lerp(desiredTargetRef.current, GAZE_SMOOTHING)
    }
  }, [])

  /**
   * 头部叠加视线。
   *
   * VRM 的 lookAt 只驱动眼球；如果动作也在播放，头部仍会保持动画姿态。
   * 这里在 mixer 更新之后、vrm.update 之前给 Head 骨骼叠加一个很小的
   * yaw/pitch，让「眼睛 + 头部」一起跟随鼠标/摄像头。
   *
   * 无动画（或当前 clip 没有 Head 轨道）时先把头部恢复到 rest，
   * 避免偏移逐帧累加。
   */
  const applyHeadGazeOffset = useCallback((): void => {
    const head = headBoneRef.current
    if (head === null) {
      return
    }

    const animator = animatorRef.current
    const animatedHead =
      animator !== null && animator.isPlaying() && animator.hasHeadTrack()

    if (!animatedHead) {
      const rest = headRestQuaternionRef.current
      if (rest !== null) {
        head.quaternion.copy(rest)
      }
    }

    const look = gazeLookRef.current
    if (Math.abs(look.x) < 1e-4 && Math.abs(look.y) < 1e-4) {
      return
    }

    headOffsetEulerRef.current.set(
      -look.y * HEAD_GAZE_PITCH,
      look.x * HEAD_GAZE_YAW,
      0,
      'YXZ',
    )
    headOffsetQuaternionRef.current.setFromEuler(headOffsetEulerRef.current)
    head.quaternion.multiply(headOffsetQuaternionRef.current)
  }, [])

  /**
   * 口型平滑：张嘴快、闭嘴慢，避免 TTS 逐词脉冲造成「抽嘴」。
   * expressionManager.setValue 对不存在的表情是静默 no-op，这里再做一层 try/catch。
   */
  const updateMouth = useCallback((delta: number): void => {
    const target = mouthTargetRef.current
    const current = mouthCurrentRef.current
    const tau = target > current ? 0.045 : 0.12
    const alpha = 1 - Math.exp(-Math.max(0, delta) / tau)

    let next = current + (target - current) * alpha
    if (target === 0 && next < 0.02) {
      next = 0
    }
    mouthCurrentRef.current = next

    const manager = vrmRef.current?.expressionManager
    const expression = mouthExpressionRef.current
    if (manager === undefined || expression === null) {
      return
    }
    try {
      manager.setValue(expression, next)
    } catch {
      // 模型没有对应 BlendShape 时静默降级，绝不能中断渲染
    }
  }, [])

  const startLoop = useCallback((): void => {
    if (frameIdRef.current !== null || renderFailedRef.current) {
      return
    }
    // renderer 初始化失败时场景为空，不能拉起一个永远空转的 rAF
    if (
      rendererRef.current === null ||
      sceneRef.current === null ||
      cameraRef.current === null
    ) {
      return
    }

    lastFrameAtRef.current = performance.now()

    const tick = (now: number): void => {
      frameIdRef.current = window.requestAnimationFrame(tick)

      const renderer = rendererRef.current
      const scene = sceneRef.current
      const camera = cameraRef.current
      if (renderer === null || scene === null || camera === null) {
        return
      }

      const delta = Math.min(Math.max((now - lastFrameAtRef.current) / 1000, 0), 0.1)
      lastFrameAtRef.current = now

      try {
        updateGazeTarget()
        const animator = animatorRef.current
        if (animator !== null) {
          // mixer 先写 raw 骨骼，再把头部视线叠加上去
          animator.update(delta)
        }
        applyHeadGazeOffset()
        updateMouth(delta)

        const vrm = vrmRef.current
        if (vrm !== null) {
          // autoUpdateHumanBones 已在 Animator3D 里关闭；这里推进眼睛 lookAt、
          // 表情、spring bone 与材质，不会覆盖动画写好的 raw 骨骼
          vrm.update(delta)
        }
        renderer.render(scene, camera)
      } catch (frameError: unknown) {
        renderFailedRef.current = true
        stopLoop()
        console.error('[ThreeCanvas] 渲染循环异常，已停止:', toMessage(frameError))
        setError(`3D 渲染异常：${toMessage(frameError)}`)
      }
    }

    frameIdRef.current = window.requestAnimationFrame(tick)
  }, [applyHeadGazeOffset, stopLoop, updateGazeTarget, updateMouth])

  /**
   * 场景生命周期：只创建一次。
   * 不能把 sleeping 放进依赖数组，否则每次休眠/唤醒都会重建 WebGL 上下文。
   */
  useEffect(() => {
    const container = containerRef.current
    if (container === null) {
      return
    }

    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
        premultipliedAlpha: true,
      })
    } catch (rendererError: unknown) {
      const message = toMessage(rendererError)
      console.error('[ThreeCanvas] WebGLRenderer 初始化失败:', message)
      setError(`3D 渲染器初始化失败：${message}`)
      setLoading(false)
      return
    }

    renderer.setClearColor(0x000000, 0)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO))
    renderer.outputColorSpace = SRGBColorSpace
    renderer.toneMapping = ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05

    const canvas = renderer.domElement
    canvas.style.display = 'block'
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    canvas.style.outline = 'none'
    container.appendChild(canvas)

    const scene = new Scene()
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    camera.position.set(0, 1.35, 3.4)
    camera.lookAt(0, 1.05, 0)

    const ambient = new AmbientLight(0xffffff, 1.4)
    const keyLight = new DirectionalLight(0xffffff, 2.2)
    keyLight.position.set(2.5, 5, 4)
    const fillLight = new DirectionalLight(0xbcd4ff, 0.9)
    fillLight.position.set(-3, 2.5, -2)
    scene.add(ambient, keyLight, fillLight)

    const ground = new Mesh(
      new CircleGeometry(2.5, 64),
      new MeshStandardMaterial({
        color: 0xe8f1fb,
        roughness: 0.95,
        metalness: 0,
        transparent: true,
        opacity: 0.32,
      }),
    )
    ground.rotation.x = -Math.PI / 2
    ground.position.y = 0

    const grid = new GridHelper(6, 24, 0xaec6df, 0xd7e4f2)
    grid.position.y = 0.002

    // VRM 的 lookAt 目标：固定在模型前方，每帧被 updateGazeTarget 插值移动
    const lookAtTarget = new Object3D()
    lookAtTarget.position.set(0, 1.4, GAZE_TARGET_DISTANCE)

    scene.add(ground, grid, lookAtTarget)

    groundRef.current = ground
    gridRef.current = grid
    lookAtTargetRef.current = lookAtTarget
    sceneRef.current = scene
    cameraRef.current = camera
    rendererRef.current = renderer

    // ---- 点击 3D 模型触发互动（射线检测 + 1.5s 冷却 + Head/Body 分区） ----
    const handleCanvasPointerDown = (event: PointerEvent): void => {
      if (!event.isPrimary) {
        return
      }
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return
      }

      const vrm = vrmRef.current
      const targets = raycastTargetsRef.current
      if (vrm === null || targets.length === 0) {
        return
      }

      const state = useAppStore.getState().model
      if (!state.enableInteraction) {
        return
      }

      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        return
      }

      pointerNdcRef.current.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -(((event.clientY - rect.top) / rect.height) * 2 - 1),
      )

      // 只检测 VRM 的 Mesh，不遍历地面/网格/灯光等场景对象
      raycasterRef.current.setFromCamera(pointerNdcRef.current, camera)
      const hits = raycasterRef.current.intersectObjects(targets, false)
      const hit = hits[0]
      if (hit === undefined) {
        return
      }

      const now = performance.now()
      if (now - lastInteractionAtRef.current < INTERACTION_COOLDOWN_MS) {
        return
      }
      lastInteractionAtRef.current = now

      const bounds = modelBoundsRef.current
      const heightRatio =
        bounds !== null && bounds.maxY > bounds.minY
          ? (hit.point.y - bounds.minY) / (bounds.maxY - bounds.minY)
          : 0.5
      const key = heightRatio >= HEAD_REGION_RATIO ? 'Head' : 'Body'

      const config = state.interactionMap[key]
      if (config === undefined) {
        return
      }

      const motion = config.motion.trim()
      const fallbackMotion = key === 'Head' ? 'TapHead' : 'Happy'
      void play3DMotion(motion.length > 0 ? motion : fallbackMotion)

      const dialogues = config.dialogues
      if (dialogues.length > 0) {
        const line = dialogues[Math.floor(Math.random() * dialogues.length)] ?? ''
        if (line.length > 0) {
          onInteractionRef.current?.(line)
        }
      }
    }
    canvas.addEventListener('pointerdown', handleCanvasPointerDown)

    /** 容器尺寸变化：更新相机宽高比，并按新比例重新构图 */
    const resize = (): void => {
      const width = container.clientWidth
      const height = container.clientHeight
      if (width <= 0 || height <= 0) {
        return
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO))
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()

      const vrm = vrmRef.current
      if (vrm !== null) {
        fitCameraToModel(vrm)
      }

      // 休眠中也要保留一张静止画面，否则窗口尺寸变化后会闪黑
      renderer.render(scene, camera)
    }

    resize()

    let resizeObserver: ResizeObserver | null = null
    try {
      resizeObserver = new ResizeObserver(resize)
      resizeObserver.observe(container)
    } catch (observerError: unknown) {
      console.warn(
        '[ThreeCanvas] ResizeObserver 不可用，降级为窗口级适配:',
        toMessage(observerError),
      )
    }
    window.addEventListener('resize', resize)

    return () => {
      stopLoop()
      resizeObserver?.disconnect()
      resizeObserver = null
      window.removeEventListener('resize', resize)
      canvas.removeEventListener('pointerdown', handleCanvasPointerDown)

      // 先清 VRM，再清场景，避免 deepDispose 与 disposeScene 重复处理同一批资源
      disposeVrm()

      sceneRef.current = null
      cameraRef.current = null
      rendererRef.current = null
      lookAtTargetRef.current = null
      groundRef.current = null
      gridRef.current = null

      disposeScene(scene)
      if (canvas.parentElement === container) {
        container.removeChild(canvas)
      }

      try {
        renderer.dispose()
        renderer.forceContextLoss()
      } catch (disposeError: unknown) {
        console.warn('[ThreeCanvas] renderer 释放异常:', toMessage(disposeError))
      }
    }
  }, [disposeVrm, fitCameraToModel, stopLoop])

  /** 3D 模型加载：路径变化会先释放旧模型，再按新地址重建 */
  useEffect(() => {
    if (modelUrl.length === 0) {
      setLoading(false)
      setError('尚未设置 3D 模型路径。请在“设置 → 视觉与模型”中填写 /models3d/avatar.vrm。')
      return
    }

    if (/^[A-Za-z]:[\\/]/.test(model3DPath.trim())) {
      setLoading(false)
      setError(
        '不能直接加载 Windows 绝对路径。请把 VRM 放到 public/models3d/ 下，' +
          '然后在设置里填写 /models3d/文件名.vrm。',
      )
      return
    }

    const scene = sceneRef.current
    if (scene === null) {
      return
    }

    let disposed = false
    renderFailedRef.current = false
    setLoading(true)
    setProgress(0)
    setError(null)

    const loader = new GLTFLoader()
    loader.register((parser) => new VRMLoaderPlugin(parser))

    loader.load(
      modelUrl,
      (gltf) => {
        if (disposed) {
          // 组件已卸载或路径已切换：不能把模型加进已销毁的 scene
          VRMUtils.deepDispose(gltf.scene)
          return
        }

        const candidate: unknown = gltf.userData['vrm']
        const vrm = candidate instanceof VRM ? candidate : null
        if (vrm === null) {
          VRMUtils.deepDispose(gltf.scene)
          setLoading(false)
          setError('该文件不是有效的 VRM：缺少 VRM 扩展。请选择 .vrm 文件。')
          return
        }

        vrmRef.current = vrm

        try {
          // 兼容 VRM 0.x / 1.0：0.x 的面朝方向与 1.0 相反
          VRMUtils.removeUnnecessaryVertices(vrm.scene)
          VRMUtils.combineSkeletons(vrm.scene)
          VRMUtils.combineMorphs(vrm)
          VRMUtils.rotateVRM0(vrm)

          // VRM 常带很薄的发片/裙摆，关闭视锥剔除避免边缘消失
          vrm.scene.traverse((object) => {
            object.frustumCulled = false
          })

          scene.add(vrm.scene)

          // 动画写的是 normalized rig，头部视线也叠加在 normalized head 上；
          // 之后 vrm.update() 会统一同步到 raw 骨骼。
          const headBone = vrm.humanoid.getNormalizedBoneNode('head')
          headBoneRef.current = headBone
          headRestQuaternionRef.current = headBone?.quaternion.clone() ?? null

          // 只收集 VRM 自身的 Mesh，点击时 intersectObjects 不遍历整个场景
          const raycastTargets: Mesh[] = []
          vrm.scene.traverse((object) => {
            if (object instanceof Mesh && object.visible) {
              raycastTargets.push(object)
            }
          })
          raycastTargetsRef.current = raycastTargets

          // 找到第一个可用的嘴型 BlendShape；没有就静默降级
          const expressionManager = vrm.expressionManager
          let mouthExpression: string | null = null
          for (const candidate of MOUTH_EXPRESSION_CANDIDATES) {
            if (
              expressionManager !== undefined &&
              expressionManager.getExpression(candidate) !== null
            ) {
              mouthExpression = candidate
              break
            }
          }
          mouthExpressionRef.current = mouthExpression

          if (vrm.lookAt !== undefined) {
            vrm.lookAt.autoUpdate = true
            vrm.lookAt.target = lookAtTargetRef.current
          }

          fitCameraToModel(vrm)

          console.info(
            `[ThreeCanvas] VRM 已加载：metaVersion=${vrm.meta.metaVersion}，` +
              `lookAt=${vrm.lookAt !== undefined ? 'yes' : 'no'}，` +
              `headBone=${headBone !== null ? 'yes' : 'no'}，` +
              `mouth=${mouthExpression ?? 'none'}`,
          )

          setLoading(false)
          setProgress(100)
          // 通知动画 effect 重新绑定 AnimationMixer
          setVrmRevision((revision) => revision + 1)

          // 正常启动 / 上一次渲染异常后换模型：确保循环处于运行状态
          if (!isSleeping() && isWindowFocused() && !document.hidden) {
            startLoop()
          }

          // 休眠/隐藏时 rAF 是停的，这里补一帧静止画面
          const renderer = rendererRef.current
          const camera = cameraRef.current
          if (renderer !== null && camera !== null) {
            renderer.render(scene, camera)
          }
        } catch (setupError: unknown) {
          const message = toMessage(setupError)
          console.error('[ThreeCanvas] VRM 初始化失败:', message)
          disposeVrm()
          setLoading(false)
          setError(`VRM 初始化失败：${message}`)
        }
      },
      (progressEvent) => {
        if (disposed || progressEvent.total <= 0) {
          return
        }
        setProgress(Math.min(100, Math.round((progressEvent.loaded / progressEvent.total) * 100)))
      },
      (loadError: unknown) => {
        if (disposed) {
          return
        }
        const message = toMessage(loadError)
        console.error('[ThreeCanvas] VRM 加载失败:', message)
        setLoading(false)
        setError(`3D 模型加载失败：${message}\n请确认文件存在且为单文件 .vrm：${modelUrl}`)
      },
    )

    return () => {
      disposed = true
      disposeVrm()
    }
  }, [disposeVrm, fitCameraToModel, model3DPath, modelUrl, startLoop])

  /**
   * VRM 就绪后绑定 AnimationMixer。
   * 换 VRM（vrmRevision）或换 FBX 路径都会重建动画器；旧实例在 cleanup 里彻底停止。
   */
  useEffect(() => {
    const vrm = vrmRef.current
    if (vrm === null || vrmRevision === 0) {
      return
    }
    if (animUrl.length === 0) {
      console.warn('[ThreeCanvas] 尚未配置 3D 动作路径，保持 T-pose')
      return
    }

    let animator: Animator3D
    try {
      animator = new Animator3D(vrm, animUrl)
    } catch (animatorError: unknown) {
      // 没有可用的 SkinnedMesh / humanoid 时只警告，不拖垮整个 3D 场景
      console.warn('[ThreeCanvas] 3D 动画器创建失败，保持 T-pose:', toMessage(animatorError))
      return
    }

    animatorRef.current = animator
    setActive3DAnimator(animator)

    let disposed = false
    void animator.prepare().then((ok) => {
      if (!ok && !disposed) {
        console.warn('[ThreeCanvas] 待机动画加载失败，保持 T-pose')
      }
    })

    return () => {
      disposed = true
      if (animatorRef.current === animator) {
        animatorRef.current = null
      }
      release3DAnimator(animator)
      animator.dispose()
    }
  }, [animUrl, vrmRevision])

  // 暴露统一的全局动作入口，供 actionRouter / 设置面板调试按钮调用
  useEffect(() => {
    window.play3DMotion = play3DMotion
    return () => {
      if (window.play3DMotion === play3DMotion) {
        delete window.play3DMotion
      }
    }
  }, [])

  const handleMouthOpen = useCallback((value: number): void => {
    mouthTargetRef.current = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
  }, [])

  // TTS 驱动器通过这个 setter 驱动 3D 口型；没有 VRM/BlendShape 时静默降级
  useEffect(() => {
    window.play3DMouthOpen = handleMouthOpen
    return () => {
      if (window.play3DMouthOpen === handleMouthOpen) {
        delete window.play3DMouthOpen
      }
      mouthTargetRef.current = 0
    }
  }, [handleMouthOpen])

  /**
   * 鼠标视线跟随（次高优先级）。
   * 摄像头开启时绝不注册 mousemove，避免两套坐标争夺 lookAt 目标。
   */
  useEffect(() => {
    mousePositionRef.current = { x: 0, y: 0 }

    if (cameraTrack || !mouseTrack) {
      return
    }

    const handleMouseMove = (event: MouseEvent): void => {
      const tracking = useAppStore.getState().model
      if (tracking.cameraTrack || !tracking.mouseTrack) {
        return
      }

      const container = containerRef.current
      if (container === null) {
        return
      }
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        return
      }

      mousePositionRef.current = {
        x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
        y: -(((event.clientY - rect.top) / rect.height) * 2 - 1),
      }
    }

    window.addEventListener('mousemove', handleMouseMove, { passive: true })
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
    }
  }, [cameraTrack, mouseTrack])

  /**
   * 摄像头视线追踪（最高优先级）。
   * 与 Live2DCanvas 共用 cameraGaze 模块，失败时回滚 cameraTrack 并通知 App。
   */
  useEffect(() => {
    if (!cameraTrack) {
      cameraGazeRef.current = { x: 0, y: 0 }
      return
    }

    const controller = new AbortController()
    let disposed = false
    let reported = false
    let handle: CameraGazeHandle | null = null

    const reportFailure = (reason: unknown): void => {
      if (disposed || reported) {
        return
      }
      reported = true
      console.error('[ThreeCanvas] 摄像头视线追踪失败:', reason)
      updateModel({ cameraTrack: false })
      onCameraTrackErrorRef.current?.(cameraTrackErrorMessage(reason))
    }

    cameraGazeRef.current = { x: 0, y: 0 }

    void startCameraGaze(
      (sample) => {
        cameraGazeRef.current = sample
      },
      {
        signal: controller.signal,
        onFatalError: reportFailure,
      },
    )
      .then((created) => {
        if (disposed) {
          created.stop()
          return
        }
        handle = created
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
      handle?.stop()
      handle = null
      cameraGazeRef.current = { x: 0, y: 0 }
    }
  }, [cameraTrack, updateModel])

  /**
   * 渲染循环的启停（Sprint 8.2）。
   *
   * 优先级：系统休眠 > 窗口失焦 > 文档隐藏 > 正常渲染。
   * 3D 与 Live2D 策略不同：失焦时直接停表，而不是降频到 15fps ——
   * 3D 的骨骼/弹簧/材质更新没有「低帧率待机」的必要，停下来最省。
   * 恢复时只需要重新 requestAnimationFrame，不会重建 WebGL 上下文。
   */
  useEffect(() => {
    const syncLoop = (): void => {
      if (sleeping || !focused || document.hidden) {
        stopLoop()
        return
      }
      startLoop()
    }

    syncLoop()
    document.addEventListener('visibilitychange', syncLoop)
    return () => {
      document.removeEventListener('visibilitychange', syncLoop)
      stopLoop()
    }
  }, [sleeping, focused, startLoop, stopLoop])

  return (
    <div className="pointer-events-auto absolute inset-0 h-full w-full">
      <div ref={containerRef} className="absolute inset-0 h-full w-full" />

      {loading ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-6">
          <span className="rounded-full border border-white/40 bg-white/55 px-4 py-1.5 text-xs tracking-wider text-ink-soft backdrop-blur-sm">
            正在加载 3D 模型{progress > 0 ? ` ${progress}%` : '…'}
          </span>
        </div>
      ) : null}

      {error !== null ? (
        <div className="absolute inset-0 flex items-center justify-center px-6">
          <div className="max-w-[80%] rounded-2xl border border-red-300/70 bg-red-50/90 px-5 py-4 text-center shadow-lg">
            <p className="text-sm font-semibold text-red-600">3D 模型加载失败</p>
            <p className="mt-1 whitespace-pre-line break-words text-[11px] leading-relaxed text-red-500">
              {error}
            </p>
          </div>
        </div>
      ) : null}

    </div>
  )
}
