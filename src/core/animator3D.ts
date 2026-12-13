import {
  AnimationClip,
  AnimationMixer,
  Euler,
  LoopOnce,
  LoopRepeat,
  MathUtils,
  Object3D,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Vector3,
} from 'three'
import type {
  AnimationAction,
  AnimationMixerEventMap,
  Bone,
  Group,
} from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { VRM } from '@pixiv/three-vrm'

/**
 * 3D 动画管理器（Sprint 16 / Step 4）。
 *
 * 核心链路：
 *   FBX（Mixamo 骨骼）→ SkeletonUtils.retargetClip → VRM raw 骨骼 → AnimationMixer
 *
 * 为什么 mixer 的根是「最佳 SkinnedMesh」而不是 vrm.scene：
 * retargetClip 产出的轨道名是 `.bones[骨骼名].quaternion`，Three.js 的
 * PropertyBinding 只有在根节点带 skeleton 时才能把 `bones[...]` 解析成真实骨骼。
 *
 * 为什么要把 autoUpdateHumanBones 关掉：
 * VRM.update() 默认会用 normalized humanoid 的姿势覆盖 raw 骨骼；而重定向
 * 动画直接写 raw 骨骼。关掉之后，动画负责身体，lookAt 仍会驱动眼睛，
 * 二者可以同时工作。
 */

/** Mixamo 源的髋骨名，retargetClip 用它识别根位移轨道 */
const SOURCE_HIP_NAME = 'mixamorigHips'

/** 默认动作 FBX（随安装包内置；Idle 本身使用程序化呼吸动作） */
export const DEFAULT_3D_ANIM_PATH = '/models3d/anims/left-block.fbx'

/** 重定向采样帧率：30fps 足够，且能避免 60fps 采样把 clip 撑大一倍 */
const RETARGET_FPS = 30

/** VRM Humanoid 标准骨骼 → Mixamo 骨骼 */
const HUMAN_TO_MIXAMO: ReadonlyArray<readonly [string, string]> = [
  ['hips', 'mixamorigHips'],
  ['spine', 'mixamorigSpine'],
  ['chest', 'mixamorigSpine1'],
  ['upperChest', 'mixamorigSpine2'],
  ['neck', 'mixamorigNeck'],
  ['head', 'mixamorigHead'],
  ['leftShoulder', 'mixamorigLeftShoulder'],
  ['leftUpperArm', 'mixamorigLeftArm'],
  ['leftLowerArm', 'mixamorigLeftForeArm'],
  ['leftHand', 'mixamorigLeftHand'],
  ['rightShoulder', 'mixamorigRightShoulder'],
  ['rightUpperArm', 'mixamorigRightArm'],
  ['rightLowerArm', 'mixamorigRightForeArm'],
  ['rightHand', 'mixamorigRightHand'],
  ['leftUpperLeg', 'mixamorigLeftUpLeg'],
  ['leftLowerLeg', 'mixamorigLeftLeg'],
  ['leftFoot', 'mixamorigLeftFoot'],
  ['leftToes', 'mixamorigLeftToeBase'],
  ['rightUpperLeg', 'mixamorigRightUpLeg'],
  ['rightLowerLeg', 'mixamorigRightLeg'],
  ['rightFoot', 'mixamorigRightFoot'],
  ['rightToes', 'mixamorigRightToeBase'],
  // 手指：Mixamo 每根手指 4 节，VRM 标准骨骼只有 3 节
  ['leftThumbMetacarpal', 'mixamorigLeftHandThumb1'],
  ['leftThumbProximal', 'mixamorigLeftHandThumb2'],
  ['leftThumbDistal', 'mixamorigLeftHandThumb3'],
  ['leftIndexProximal', 'mixamorigLeftHandIndex1'],
  ['leftIndexIntermediate', 'mixamorigLeftHandIndex2'],
  ['leftIndexDistal', 'mixamorigLeftHandIndex3'],
  ['leftMiddleProximal', 'mixamorigLeftHandMiddle1'],
  ['leftMiddleIntermediate', 'mixamorigLeftHandMiddle2'],
  ['leftMiddleDistal', 'mixamorigLeftHandMiddle3'],
  ['leftRingProximal', 'mixamorigLeftHandRing1'],
  ['leftRingIntermediate', 'mixamorigLeftHandRing2'],
  ['leftRingDistal', 'mixamorigLeftHandRing3'],
  ['leftLittleProximal', 'mixamorigLeftHandPinky1'],
  ['leftLittleIntermediate', 'mixamorigLeftHandPinky2'],
  ['leftLittleDistal', 'mixamorigLeftHandPinky3'],
  ['rightThumbMetacarpal', 'mixamorigRightHandThumb1'],
  ['rightThumbProximal', 'mixamorigRightHandThumb2'],
  ['rightThumbDistal', 'mixamorigRightHandThumb3'],
  ['rightIndexProximal', 'mixamorigRightHandIndex1'],
  ['rightIndexIntermediate', 'mixamorigRightHandIndex2'],
  ['rightIndexDistal', 'mixamorigRightHandIndex3'],
  ['rightMiddleProximal', 'mixamorigRightHandMiddle1'],
  ['rightMiddleIntermediate', 'mixamorigRightHandMiddle2'],
  ['rightMiddleDistal', 'mixamorigRightHandMiddle3'],
  ['rightRingProximal', 'mixamorigRightHandRing1'],
  ['rightRingIntermediate', 'mixamorigRightHandRing2'],
  ['rightRingDistal', 'mixamorigRightHandRing3'],
  ['rightLittleProximal', 'mixamorigRightHandPinky1'],
  ['rightLittleIntermediate', 'mixamorigRightHandPinky2'],
  ['rightLittleDistal', 'mixamorigRightHandPinky3'],
]

interface LoadedFbx {
  root: Group
  skeleton: Skeleton
  clips: AnimationClip[]
}

/**
 * FBX 解析结果按 URL 缓存。
 * 切换动作/重播 Idle 时不应该反复下载、解析 15MB 的 FBX。
 */
const fbxCache = new Map<string, Promise<LoadedFbx>>()

let activeAnimator: Animator3D | null = null

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function findBestSkinnedMesh(root: Object3D): SkinnedMesh | null {
  let best: SkinnedMesh | null = null
  let bestBoneCount = -1
  root.traverse((object) => {
    if (object instanceof SkinnedMesh && object.skeleton.bones.length > bestBoneCount) {
      best = object
      bestBoneCount = object.skeleton.bones.length
    }
  })
  return best
}

function loadFbx(url: string): Promise<LoadedFbx> {
  const cached = fbxCache.get(url)
  if (cached !== undefined) {
    return cached
  }

  const promise = new FBXLoader()
    .loadAsync(url)
    .then((root): LoadedFbx => {
      root.updateMatrixWorld(true)
      const skinned = findBestSkinnedMesh(root)
      if (skinned === null) {
        throw new Error('FBX 中没有可用的 SkinnedMesh，无法重定向')
      }
      if (root.animations.length === 0) {
        throw new Error('FBX 中没有 AnimationClip')
      }
      return {
        root,
        skeleton: skinned.skeleton,
        clips: root.animations,
      }
    })
    .catch((error: unknown) => {
      // 失败结果不能缓存，否则用户换好文件后永远重试不了
      fbxCache.delete(url)
      throw error
    })

  fbxCache.set(url, promise)
  return promise
}

function isIdleMotion(name: string): boolean {
  const normalized = name.trim().toLowerCase().replace(/[\s_-]/g, '')
  return normalized === '' || normalized === 'idle' || normalized === 'wait' || normalized === '待机'
}

/** 骨骼在层级里的深度：用于把 target bones 排成 parent-first */
function boneDepth(bone: Object3D): number {
  let depth = 0
  let current: Object3D | null = bone.parent
  while (current !== null) {
    depth += 1
    current = current.parent
  }
  return depth
}

export class Animator3D {
  private readonly vrm: VRM
  /**
   * VRM normalized humanoid rig。
   *
   * 为什么不用 vrm.scene / SkinnedMesh 当 mixer 根：
   * - 这个 VRM 的 Body 与 Face/Hair 是两套 skeleton，raw 骨骼只覆盖一部分蒙皮；
   * - 服装还有 J_Sec 约束骨，必须在 vrm.update() 里由 humanoid 同步 + 约束求解；
   * - 因此动画写到 normalized 骨骼，再把 autoUpdateHumanBones 打开，
   *   由 VRM 自己把姿势同步到 raw 骨骼，所有网格/约束才会一致。
   */
  private readonly rig: Object3D & { skeleton: Skeleton }
  private readonly boneNameMap: Record<string, string>
  private readonly headBoneName: string
  private readonly idleFbxPath: string
  private readonly mixer: AnimationMixer
  private readonly idleClip: AnimationClip
  private readonly previousAutoUpdateHumanBones: boolean
  private readonly clipCache = new Map<string, AnimationClip>()

  private currentAction: AnimationAction | null = null
  private currentMotionName: string | null = null
  private disposed = false
  private requestId = 0

  constructor(vrm: VRM, idleFbxPath: string) {
    this.vrm = vrm
    this.idleFbxPath = idleFbxPath

    // 构造排序用的 skeleton 前必须保证 normalized/raw 都处于 rest pose
    vrm.humanoid.resetNormalizedPose()
    vrm.humanoid.resetRawPose()
    vrm.scene.updateMatrixWorld(true)

    const normalizedBones = this.collectNormalizedBones(vrm)
    if (normalizedBones.length === 0) {
      throw new Error('VRM normalized humanoid rig 为空')
    }

    this.boneNameMap = this.buildBoneNameMap(vrm)
    this.headBoneName = vrm.humanoid.getNormalizedBoneNode('head')?.name ?? ''

    // parent-first 排序，避免 SkeletonUtils 用未更新的父矩阵算子骨骼
    const sortedBones = [...normalizedBones].sort(
      (left, right) => boneDepth(left) - boneDepth(right),
    )
    const rig = new Object3D() as Object3D & { skeleton: Skeleton }
    rig.skeleton = new Skeleton(sortedBones as Bone[])
    this.rig = rig

    this.mixer = new AnimationMixer(rig)
    this.mixer.addEventListener('finished', this.handleFinished)
    this.idleClip = this.createProceduralIdleClip()

    // 动画写 normalized 骨骼，再由 VRM 同步到 raw；这是 VRM 官方推荐的路径
    this.previousAutoUpdateHumanBones = vrm.humanoid.autoUpdateHumanBones
    vrm.humanoid.autoUpdateHumanBones = true
  }

  /** 创建并播放程序化 Idle；失败时回退 T-pose */
  async prepare(): Promise<boolean> {
    return this.playMotion('Idle')
  }

  /**
   * 播放一个逻辑动作。
   *
   * Idle 使用程序化呼吸 clip；其它名字走 FBX 重定向，只播一次，
   * 结束后自动回到 Idle。以后接多动作时只需传不同的 fbxPath。
   */
  async playMotion(groupName: string, fbxPath = this.idleFbxPath): Promise<boolean> {
    if (this.disposed) {
      return false
    }

    const request = ++this.requestId
    const name = groupName.trim().length > 0 ? groupName.trim() : 'Idle'
    const loop = isIdleMotion(name)

    // Idle 用程序化呼吸动作：Left Block 是战斗动作，直接循环会变成空中格挡。
    // FBX 重定向保留给 Happy / TapHead 等一次性动作。
    if (loop) {
      return this.startAction(name, this.idleClip, true)
    }

    let source: LoadedFbx
    try {
      source = await loadFbx(fbxPath)
    } catch (error: unknown) {
      console.warn(`[animator3D] FBX 加载失败，回退 T-pose：${fbxPath}`, toMessage(error))
      this.resetToRestPose()
      return false
    }

    if (this.disposed || request !== this.requestId) {
      return false
    }

    const clip = source.clips[0]
    if (clip === undefined) {
      console.warn('[animator3D] FBX 中没有可播放的 clip，回退 T-pose')
      this.resetToRestPose()
      return false
    }

    const cacheKey = `${fbxPath}::${clip.name}`
    let retargeted: AnimationClip | null = this.clipCache.get(cacheKey) ?? null
    if (retargeted === null) {
      retargeted = this.retargetClip(source, clip)
      if (retargeted === null) {
        return false
      }
      this.clipCache.set(cacheKey, retargeted)
    }

    if (this.disposed || request !== this.requestId) {
      return false
    }

    return this.startAction(name, retargeted, false)
  }

  private startAction(name: string, clip: AnimationClip, loop: boolean): boolean {
    const action = this.mixer.clipAction(clip)
    const previous = this.currentAction

    if (previous !== null && previous !== action) {
      previous.fadeOut(0.2)
    }

    // 同一条 clip 在 Idle 与一次性动作之间切换时必须先停止，否则权重会叠加
    action.stop()
    action.reset()
    action.clampWhenFinished = !loop
    action.setLoop(loop ? LoopRepeat : LoopOnce, loop ? Infinity : 1)
    action.setEffectiveTimeScale(1)
    action.setEffectiveWeight(1)
    // 同一条 clip 在 Idle / 一次性动作之间切换时不要自我淡入，
    // 否则新动作会从上一帧姿态慢慢「融化」过去，看起来像蒙皮被拉扯。
    if (previous !== null && previous !== action) {
      action.fadeIn(0.15)
    }
    action.play()

    this.currentAction = action
    this.currentMotionName = name
    console.info(`[animator3D] 播放动作：${name}（${loop ? '循环' : '单次'}）`)
    return true
  }

  update(delta: number): void {
    if (this.disposed) {
      return
    }
    this.mixer.update(delta)
  }

  /**
   * 程序化待机：T-pose 基础上把手臂放成自然 A-pose，并叠加轻微呼吸摆动。
   * 之所以不直接用 Left Block：它是空中格挡动作，循环播放会让人物悬空。
   */
  private createProceduralIdleClip(): AnimationClip {
    const times = [0, 2, 4]
    const tracks: QuaternionKeyframeTrack[] = []

    const addTrack = (humanName: string, base: Euler, sway: Euler): void => {
      const node = this.vrm.humanoid.getNormalizedBoneNode(humanName as never)
      if (node === null) {
        return
      }

      const values = new Float32Array(times.length * 4)
      for (let index = 0; index < times.length; index += 1) {
        const phase = index === 1 ? 1 : 0
        const euler = new Euler(
          base.x + sway.x * phase,
          base.y + sway.y * phase,
          base.z + sway.z * phase,
          'YXZ',
        )
        const quaternion = new Quaternion().setFromEuler(euler)
        quaternion.toArray(values, index * 4)
      }

      tracks.push(
        new QuaternionKeyframeTrack(`.bones[${node.name}].quaternion`, times, values),
      )
    }

    // 手臂从 T-pose 放下：左臂朝 +X，绕 Z 负方向落下；右臂相反
    addTrack('leftUpperArm', new Euler(0, 0, -1.12), new Euler(0.02, 0, 0.03))
    addTrack('rightUpperArm', new Euler(0, 0, 1.12), new Euler(0.02, 0, -0.03))
    addTrack('leftLowerArm', new Euler(0, 0, -0.16), new Euler(0.01, 0, 0.015))
    addTrack('rightLowerArm', new Euler(0, 0, 0.16), new Euler(0.01, 0, -0.015))

    // 躯干/头部轻微摆动，避免像蜡像
    addTrack('hips', new Euler(0, 0, 0), new Euler(0, 0.012, 0))
    addTrack('spine', new Euler(0, 0, 0), new Euler(0.012, 0.018, 0))
    addTrack('chest', new Euler(0, 0, 0), new Euler(0.01, 0.014, 0))
    addTrack('neck', new Euler(0, 0, 0), new Euler(0.008, 0.012, 0))
    addTrack('head', new Euler(0, 0, 0), new Euler(0.01, 0.02, 0))

    return new AnimationClip('procedural-idle', 4, tracks)
  }

  isPlaying(): boolean {
    return this.currentAction?.isRunning() === true
  }

  /** 当前 clip 是否真的包含头部轨道（决定是否可以叠加头部视线） */
  hasHeadTrack(): boolean {
    const clip = this.currentAction?.getClip()
    if (clip === undefined || this.headBoneName.length === 0) {
      return false
    }
    return clip.tracks.some((track) => track.name.includes(`[${this.headBoneName}]`))
  }

  getCurrentMotionName(): string | null {
    return this.currentMotionName
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.requestId += 1

    this.mixer.removeEventListener('finished', this.handleFinished)
    this.mixer.stopAllAction()
    for (const clip of this.clipCache.values()) {
      this.mixer.uncacheClip(clip)
    }
    this.clipCache.clear()
    this.mixer.uncacheRoot(this.rig)

    this.currentAction = null
    this.currentMotionName = null

    // 恢复 VRM 默认 humanoid 行为，并回到 T-pose
    this.vrm.humanoid.autoUpdateHumanBones = this.previousAutoUpdateHumanBones
    this.vrm.humanoid.resetNormalizedPose()
    this.vrm.humanoid.resetRawPose()
    this.vrm.scene.updateMatrixWorld(true)
  }

  private readonly handleFinished = (
    event: AnimationMixerEventMap['finished'],
  ): void => {
    if (event.action !== this.currentAction || this.disposed) {
      return
    }
    // 一次性动作播完自动回到待机
    if (!isIdleMotion(this.currentMotionName ?? '')) {
      void this.playMotion('Idle')
    }
  }

  private collectNormalizedBones(vrm: VRM): Object3D[] {
    const bones: Object3D[] = []
    const seen = new Set<string>()
    const humanBones = vrm.humanoid.humanBones as unknown as Record<
      string,
      { node: Object3D } | undefined
    >

    for (const humanName of Object.keys(humanBones)) {
      const node = vrm.humanoid.getNormalizedBoneNode(humanName as never)
      if (node !== null && !seen.has(node.uuid)) {
        bones.push(node)
        seen.add(node.uuid)
      }
    }
    return bones
  }

  private buildBoneNameMap(vrm: VRM): Record<string, string> {
    const map: Record<string, string> = {}
    for (const [humanName, mixamoName] of HUMAN_TO_MIXAMO) {
      const node = vrm.humanoid.getNormalizedBoneNode(humanName as never)
      if (node !== null && node.name.length > 0) {
        map[node.name] = mixamoName
      }
    }
    return map
  }

  /**
   * 把 Mixamo clip 重定向到 VRM 骨架。
   * 失败/数据异常时回退 T-pose，并在控制台打印骨骼映射诊断。
   */
  private retargetClip(source: LoadedFbx, clip: AnimationClip): AnimationClip | null {
    const sourceHip = source.skeleton.bones.find((bone) => bone.name === SOURCE_HIP_NAME)
    const targetHip = this.vrm.humanoid.getNormalizedBoneNode('hips')
    if (targetHip === null) {
      console.warn('[animator3D] VRM 缺少 normalized hips，无法重定向；回退 T-pose')
      this.resetToRestPose()
      return null
    }
    if (sourceHip === undefined) {
      console.warn('[animator3D] 源 FBX 缺少 mixamorigHips，无法重定向；回退 T-pose')
      this.resetToRestPose()
      return null
    }

    source.root.updateMatrixWorld(true)
    this.vrm.scene.updateMatrixWorld(true)

    // 自动判断厘米/米：Mixamo 髋高约 105（cm），VRM 约 0.9（m）→ scale=0.01
    const sourceHipWorld = new Vector3()
    const targetHipWorld = new Vector3()
    sourceHip.getWorldPosition(sourceHipWorld)
    targetHip.getWorldPosition(targetHipWorld)
    const ratio = sourceHipWorld.y > 0 ? targetHipWorld.y / sourceHipWorld.y : 0.01
    const scale = Number.isFinite(ratio) && ratio > 0
      ? MathUtils.clamp(Math.pow(10, Math.round(Math.log10(ratio))), 0.001, 1)
      : 0.01

    const missingSourceBones = HUMAN_TO_MIXAMO
      .filter(([, mixamoName]) => !source.skeleton.bones.some((bone) => bone.name === mixamoName))
      .map(([, mixamoName]) => mixamoName)
    if (missingSourceBones.length > 0) {
      console.warn(
        `[animator3D] 源 FBX 缺少 ${String(missingSourceBones.length)} 根 Mixamo 骨骼：`,
        missingSourceBones,
      )
    }

    let retargeted: AnimationClip
    try {
      retargeted = SkeletonUtils.retargetClip(this.rig, source.skeleton, clip, {
        useFirstFramePosition: false,
        preserveBoneMatrix: true,
        hip: SOURCE_HIP_NAME,
        // 忽略 Mixamo 的 x/z 根位移，避免待机时人物慢慢走出画面；保留 y 轴起伏
        hipInfluence: new Vector3(0, 1, 0),
        scale,
        fps: RETARGET_FPS,
        getBoneName: (bone: Bone) => this.boneNameMap[bone.name] ?? bone.name,
      })
    } catch (error: unknown) {
      console.warn('[animator3D] retargetClip 抛错，回退 T-pose：', toMessage(error))
      this.resetToRestPose()
      return null
    }

    // retargetClip 采样时会把目标骨架停在最后一帧，先恢复 rest，再交给 mixer
    this.vrm.humanoid.resetNormalizedPose()
    this.vrm.humanoid.resetRawPose()
    this.vrm.scene.updateMatrixWorld(true)

    if (!this.validateRetargetedClip(retargeted)) {
      this.resetToRestPose()
      return null
    }

    // Mixamo 的根位移/单位换算经常把髋部抬到 2m 以上；桌面宠物不能飞出画面。
    // 保留 ±8cm 的上下起伏，横向位移锁死，让动作看起来仍然有呼吸感。
    this.limitHipTranslation(retargeted)

    console.info(
      `[animator3D] 重定向完成：${retargeted.tracks.length} 条轨道，` +
        `缩放 ${scale.toFixed(4)}，映射骨骼 ${String(Object.keys(this.boneNameMap).length)} 根`,
    )
    return retargeted
  }

  /** 把髋部平移轨道限制在目标骨架 rest 位置附近，避免根位移把人抬飞 */
  private limitHipTranslation(clip: AnimationClip): void {
    const hipName = this.vrm.humanoid.getNormalizedBoneNode('hips')?.name ?? ''
    const track = clip.tracks.find(
      (item) => item.name === `.bones[${hipName}].position`,
    )
    if (track === undefined) {
      return
    }

    const normalizedHips = this.vrm.humanoid.getNormalizedBoneNode('hips')
    if (normalizedHips === null) {
      return
    }
    const rest = normalizedHips.position
    const maxVerticalOffset = 0.08
    let clampedFrames = 0

    for (let index = 0; index + 2 < track.values.length; index += 3) {
      const rawY = track.values[index + 1] ?? rest.y
      const limitedY = MathUtils.clamp(
        rawY,
        rest.y - maxVerticalOffset,
        rest.y + maxVerticalOffset,
      )
      if (limitedY !== rawY) {
        clampedFrames += 1
      }
      track.values[index] = rest.x
      track.values[index + 1] = limitedY
      track.values[index + 2] = rest.z
    }

    if (clampedFrames > 0) {
      console.warn(
        `[animator3D] 髋部根位移超出 ±${maxVerticalOffset.toFixed(2)}m（${String(clampedFrames)} 帧），` +
          '已限制以防模型飞出画面',
      )
    }
  }

  /** 基本体检：NaN、零长度四元数、髋部高度异常都视为重定向失败 */
  private validateRetargetedClip(clip: AnimationClip): boolean {
    if (clip.tracks.length === 0) {
      console.warn('[animator3D] 重定向结果没有轨道，回退 T-pose')
      return false
    }

    let quaternionTrackCount = 0
    for (const track of clip.tracks) {
      const values = track.values
      for (let index = 0; index < values.length; index += 1) {
        if (!Number.isFinite(values[index])) {
          console.warn(`[animator3D] 轨道 ${track.name} 含非法数值，回退 T-pose`)
          return false
        }
      }

      if (track.name.endsWith('.quaternion')) {
        quaternionTrackCount += 1
        for (let index = 0; index + 3 < values.length; index += 4) {
          const length = Math.hypot(
            values[index] ?? 0,
            values[index + 1] ?? 0,
            values[index + 2] ?? 0,
            values[index + 3] ?? 0,
          )
          if (length < 0.5 || length > 1.5) {
            console.warn(
              `[animator3D] 轨道 ${track.name} 的四元数长度异常 (${length.toFixed(3)})，回退 T-pose`,
            )
            return false
          }
        }
      }
    }

    if (quaternionTrackCount < 8) {
      console.warn(
        `[animator3D] 只映射到 ${String(quaternionTrackCount)} 条旋转轨道，骨骼映射可能失败；回退 T-pose`,
      )
      return false
    }

    const hipName = this.vrm.humanoid.getNormalizedBoneNode('hips')?.name ?? ''
    const hipTrack = clip.tracks.find(
      (track) => track.name === `.bones[${hipName}].position`,
    )
    if (hipTrack !== undefined) {
      let minY = Number.POSITIVE_INFINITY
      let maxY = Number.NEGATIVE_INFINITY
      for (let index = 1; index < hipTrack.values.length; index += 3) {
        const value = hipTrack.values[index]
        if (value !== undefined) {
          minY = Math.min(minY, value)
          maxY = Math.max(maxY, value)
        }
      }
      if (!Number.isFinite(minY) || !Number.isFinite(maxY) || minY < -1 || maxY > 5) {
        console.warn(
          `[animator3D] 髋部高度异常 (${minY.toFixed(2)} ~ ${maxY.toFixed(2)}m)，` +
            '模型可能飞上天/穿地；回退 T-pose',
        )
        return false
      }
    }

    return true
  }

  private resetToRestPose(): void {
    this.mixer.stopAllAction()
    this.currentAction = null
    this.currentMotionName = null
    this.vrm.humanoid.resetNormalizedPose()
    this.vrm.humanoid.resetRawPose()
    this.vrm.scene.updateMatrixWorld(true)
  }
}

/** ThreeCanvas 挂载/卸载时登记当前可用的 3D 动画器 */
export function setActive3DAnimator(animator: Animator3D | null): void {
  activeAnimator = animator
}

/** 只清除自己，避免 StrictMode / 快速切换时误删新实例 */
export function release3DAnimator(animator: Animator3D): void {
  if (activeAnimator === animator) {
    activeAnimator = null
  }
}

/**
 * 全局动作入口：actionRouter 与设置面板调试按钮都走这里。
 * fbxPath 不传时使用当前动画器的默认待机 FBX。
 */
export async function play3DMotion(groupName: string, fbxPath?: string): Promise<boolean> {
  if (activeAnimator === null) {
    console.warn('[animator3D] 3D 动画器尚未就绪，跳过动作:', groupName)
    return false
  }
  return activeAnimator.playMotion(groupName, fbxPath)
}
