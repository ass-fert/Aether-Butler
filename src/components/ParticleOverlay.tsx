import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { useSleeping } from '@/core/sleepState'
import { isRenderActive, useWindowFocused } from '@/core/windowFocus'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import type { ParticleConfig, ParticleType } from '@/store/useAppStore'

export interface ParticleOverlayProps {
  config: ParticleConfig
}

/** 硬上限：再高只是烧 CPU，视觉上也不会更细腻 */
const MAX_PARTICLES = 200

/** 速度倍率夹取范围 */
const MIN_SPEED = 0.2
const MAX_SPEED = 3

/** 樱花配色（《碧蓝档案》记忆大厅的粉白基调） */
const SAKURA_COLORS = ['rgba(255, 183, 197, 0.85)', 'rgba(255, 205, 214, 0.75)', 'rgba(255, 240, 244, 0.8)']

/** 星尘配色 */
const STAR_COLORS = ['rgba(255, 255, 255, 0.9)', 'rgba(191, 226, 255, 0.85)', 'rgba(255, 236, 179, 0.8)']

/** 雨丝配色：偏冷的水蓝，透明度压低，避免抢过 Live2D 主体 */
const RAIN_COLORS = ['rgba(174, 207, 255, 0.55)', 'rgba(196, 222, 255, 0.45)']

/** 雪花配色 */
const SNOW_COLORS = ['rgba(255, 255, 255, 0.92)', 'rgba(226, 240, 255, 0.85)']

interface Particle {
  x: number
  y: number
  size: number
  velocityX: number
  velocityY: number
  rotation: number
  rotationSpeed: number
  /** 左右摇摆的相位与幅度（樱花/雪花用） */
  swayPhase: number
  swayAmplitude: number
  swaySpeed: number
  /** 闪烁相位（星尘/雪花用） */
  twinklePhase: number
  color: string
}

interface ParticleRuntime {
  applyConfig: () => void
  /** paused = 系统休眠 或 窗口失焦；恢复时从当前粒子继续，不重新播种 */
  setPaused: (paused: boolean) => void
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

function clampCount(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(MAX_PARTICLES, Math.max(0, Math.round(value)))
}

function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) {
    return 1
  }
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, value))
}

function createSakuraParticle(width: number, height: number): Particle {
  return {
    x: randomBetween(0, width),
    y: randomBetween(-height, 0),
    size: randomBetween(4, 9),
    velocityX: randomBetween(-12, 12),
    velocityY: randomBetween(18, 42),
    rotation: randomBetween(0, Math.PI * 2),
    rotationSpeed: randomBetween(-1.2, 1.2),
    swayPhase: randomBetween(0, Math.PI * 2),
    swayAmplitude: randomBetween(6, 18),
    swaySpeed: randomBetween(0.6, 1.6),
    twinklePhase: 0,
    color: SAKURA_COLORS[Math.floor(Math.random() * SAKURA_COLORS.length)] ?? SAKURA_COLORS[0],
  }
}

function createStarParticle(width: number, height: number): Particle {
  return {
    x: randomBetween(0, width),
    y: randomBetween(0, height),
    size: randomBetween(1, 2.6),
    velocityX: randomBetween(-6, 6),
    velocityY: randomBetween(-26, -10),
    rotation: 0,
    rotationSpeed: 0,
    swayPhase: randomBetween(0, Math.PI * 2),
    swayAmplitude: randomBetween(2, 8),
    swaySpeed: randomBetween(0.4, 1.1),
    twinklePhase: randomBetween(0, Math.PI * 2),
    color: STAR_COLORS[Math.floor(Math.random() * STAR_COLORS.length)] ?? STAR_COLORS[0],
  }
}

/** 雨丝：size 复用为线段长度，velocityY 决定雨势 */
function createRainParticle(width: number, height: number): Particle {
  return {
    x: randomBetween(0, width),
    y: randomBetween(-height, height),
    size: randomBetween(9, 22),
    velocityX: randomBetween(-90, -30),
    velocityY: randomBetween(520, 900),
    rotation: 0,
    rotationSpeed: 0,
    swayPhase: 0,
    swayAmplitude: 0,
    swaySpeed: 0,
    twinklePhase: 0,
    color: RAIN_COLORS[Math.floor(Math.random() * RAIN_COLORS.length)] ?? RAIN_COLORS[0],
  }
}

/** 雪花：下落慢、左右摆幅大 */
function createSnowParticle(width: number, height: number): Particle {
  return {
    x: randomBetween(0, width),
    y: randomBetween(-height, 0),
    size: randomBetween(1.4, 3.4),
    velocityX: randomBetween(-10, 10),
    velocityY: randomBetween(18, 46),
    rotation: 0,
    rotationSpeed: 0,
    swayPhase: randomBetween(0, Math.PI * 2),
    swayAmplitude: randomBetween(8, 22),
    swaySpeed: randomBetween(0.6, 1.5),
    twinklePhase: randomBetween(0, Math.PI * 2),
    color: SNOW_COLORS[Math.floor(Math.random() * SNOW_COLORS.length)] ?? SNOW_COLORS[0],
  }
}

function createParticle(type: ParticleType, width: number, height: number): Particle {
  switch (type) {
    case 'sakura':
      return createSakuraParticle(width, height)
    case 'rain':
      return createRainParticle(width, height)
    case 'snow':
      return createSnowParticle(width, height)
    case 'star':
    case 'none':
    default:
      return createStarParticle(width, height)
  }
}

/**
 * 背景 / 前景粒子层（Sprint 8 / Sprint 12）。
 *
 * 性能与稳定性要点：
 * 1. Canvas 只在挂载时创建一次；密度、速度、类型、层级变化都通过 configRef 读取，
 *    **不会因为拖动 slider 而销毁/重建画布**；
 * 2. 数量变化只增减粒子数组，类型变化才重新播种；
 * 3. 速度不写进粒子本身，而是每帧乘速度倍率，滑杆调整立即生效；
 * 4. 系统休眠或窗口失焦时只停 rAF，恢复后原粒子继续；
 * 5. 卸载时 cancelAnimationFrame + 断开 ResizeObserver + 清空画布。
 */
function ParticleOverlayCanvas({ config }: ParticleOverlayProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const configRef = useRef<ParticleConfig>(config)
  configRef.current = config

  const sleeping = useSleeping()
  const focused = useWindowFocused()

  const runtimeRef = useRef<ParticleRuntime | null>(null)

  // 只负责创建一次 Canvas / 粒子运行时
  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) {
      return
    }

    const context = canvas.getContext('2d')
    if (context === null) {
      console.warn('[ParticleOverlay] 无法获取 2D 上下文，特效已禁用')
      return
    }

    let width = 0
    let height = 0
    let particles: Particle[] = []
    let activeType: ParticleType = 'none'
    let frameId: number | null = null
    let lastTimestamp = 0
    let destroyed = false
    /**
     * 暂停状态（Sprint 8.2）：系统休眠或窗口失焦都视为暂停。
     * 放在运行时内部而不是每帧去读 store，避免 rAF 回调里做订阅/状态判断。
     */
    let paused = !isRenderActive()

    const seed = (type: ParticleType, count: number): void => {
      activeType = type
      if (type === 'none' || count <= 0 || width <= 0 || height <= 0) {
        particles = []
        return
      }
      particles = Array.from({ length: count }, () => createParticle(type, width, height))
    }

    /** 类型不变时只增减粒子，避免密度滑杆导致整层闪烁 */
    const applyCount = (type: ParticleType, count: number): void => {
      if (type === 'none' || count <= 0) {
        activeType = type
        particles = []
        return
      }
      if (type !== activeType) {
        seed(type, count)
        return
      }
      if (width <= 0 || height <= 0) {
        return
      }
      while (particles.length < count) {
        particles.push(createParticle(type, width, height))
      }
      if (particles.length > count) {
        particles.length = count
      }
    }

    const resize = (): void => {
      const parent = canvas.parentElement
      if (parent === null) {
        return
      }
      const rect = parent.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      // 以 CSS 像素为坐标系绘制，后面所有数值都不必再乘 dpr
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      // 尺寸变化后重新分布，避免粒子全挤在旧区域
      seed(configRef.current.type, clampCount(configRef.current.count))
    }

    const drawSakura = (particle: Particle): void => {
      context.save()
      context.translate(particle.x, particle.y)
      context.rotate(particle.rotation)
      context.fillStyle = particle.color
      context.beginPath()
      context.ellipse(0, 0, particle.size, particle.size * 0.62, 0, 0, Math.PI * 2)
      context.fill()
      context.restore()
    }

    const drawStar = (particle: Particle): void => {
      context.save()
      const twinkle = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(particle.twinklePhase))
      context.globalAlpha = twinkle
      context.fillStyle = particle.color
      context.beginPath()
      context.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2)
      context.fill()
      context.restore()
    }

    /** 雨丝：一条随速度倾斜的短线，比逐帧画圆便宜得多 */
    const drawRain = (particle: Particle): void => {
      context.save()
      context.strokeStyle = particle.color
      context.lineWidth = 1
      context.beginPath()
      context.moveTo(particle.x, particle.y)
      context.lineTo(particle.x + particle.velocityX * 0.016, particle.y + particle.size)
      context.stroke()
      context.restore()
    }

    const drawSnow = (particle: Particle): void => {
      context.save()
      context.globalAlpha = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(particle.twinklePhase))
      context.fillStyle = particle.color
      context.beginPath()
      context.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2)
      context.fill()
      context.restore()
    }

    const step = (timestamp: number): void => {
      if (destroyed) {
        return
      }
      const deltaMs = lastTimestamp === 0 ? 16 : Math.min(48, timestamp - lastTimestamp)
      lastTimestamp = timestamp
      const deltaSeconds = deltaMs / 1000
      const speed = clampSpeed(configRef.current.speed)
      const type = activeType

      context.clearRect(0, 0, width, height)

      for (const particle of particles) {
        if (type === 'rain') {
          particle.x += particle.velocityX * speed * deltaSeconds
          particle.y += particle.velocityY * speed * deltaSeconds

          if (particle.y - particle.size > height) {
            particle.y = -particle.size
            particle.x = randomBetween(0, width + 40)
          }
          if (particle.x < -30) {
            particle.x = width + 20
          } else if (particle.x > width + 30) {
            particle.x = -20
          }
          drawRain(particle)
        } else if (type === 'snow') {
          particle.swayPhase += particle.swaySpeed * deltaSeconds
          particle.twinklePhase += 1.5 * deltaSeconds
          particle.x +=
            (particle.velocityX + Math.cos(particle.swayPhase) * particle.swayAmplitude) *
            speed *
            deltaSeconds
          particle.y += particle.velocityY * speed * deltaSeconds

          if (particle.y - particle.size > height) {
            particle.y = -particle.size * 2
            particle.x = randomBetween(0, width)
          }
          if (particle.x < -12) {
            particle.x = width + 6
          } else if (particle.x > width + 12) {
            particle.x = -6
          }
          drawSnow(particle)
        } else if (type === 'sakura') {
          particle.swayPhase += particle.swaySpeed * deltaSeconds
          particle.x +=
            (particle.velocityX + Math.cos(particle.swayPhase) * particle.swayAmplitude) *
            speed *
            deltaSeconds
          particle.y += particle.velocityY * speed * deltaSeconds
          particle.rotation += particle.rotationSpeed * speed * deltaSeconds

          // 落到底部就回到顶部，形成连续循环
          if (particle.y - particle.size > height) {
            particle.y = -particle.size * 2
            particle.x = randomBetween(0, width)
          }
          if (particle.x < -particle.size * 2) {
            particle.x = width + particle.size
          } else if (particle.x > width + particle.size * 2) {
            particle.x = -particle.size
          }
          drawSakura(particle)
        } else {
          particle.swayPhase += particle.swaySpeed * deltaSeconds
          particle.twinklePhase += 2.4 * deltaSeconds
          particle.x += Math.cos(particle.swayPhase) * particle.swayAmplitude * speed * deltaSeconds
          particle.y += particle.velocityY * speed * deltaSeconds

          if (particle.y + particle.size < 0) {
            particle.y = height + particle.size
            particle.x = randomBetween(0, width)
          }
          drawStar(particle)
        }
      }

      frameId = requestAnimationFrame(step)
    }

    const stop = (): void => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
        frameId = null
      }
      lastTimestamp = 0
      context.clearRect(0, 0, width, height)
    }

    const start = (): void => {
      if (destroyed || frameId !== null || paused) {
        return
      }
      const configNow = configRef.current
      if (configNow.type === 'none' || clampCount(configNow.count) === 0) {
        return
      }
      frameId = requestAnimationFrame(step)
    }

    const applyConfig = (): void => {
      // 首帧或布局尚未就绪时尺寸可能是 0；补一次 resize，避免粒子播种成空数组后不再重试
      if (width <= 0 || height <= 0) {
        resize()
      }

      const configNow = configRef.current
      const count = clampCount(configNow.count)
      applyCount(configNow.type, count)

      if (configNow.type === 'none' || count === 0 || paused) {
        stop()
        return
      }
      start()
    }

    const setPaused = (next: boolean): void => {
      if (paused === next) {
        return
      }
      paused = next
      if (next) {
        stop()
      } else {
        applyConfig()
      }
    }

    resize()

    let observer: ResizeObserver | null = null
    try {
      observer = new ResizeObserver(() => {
        if (destroyed) {
          return
        }
        resize()
        applyConfig()
      })
      if (canvas.parentElement !== null) {
        observer.observe(canvas.parentElement)
      }
    } catch (error: unknown) {
      console.warn(
        '[ParticleOverlay] ResizeObserver 不可用:',
        error instanceof Error ? error.message : String(error),
      )
    }

    runtimeRef.current = { applyConfig, setPaused }
    applyConfig()

    return () => {
      destroyed = true
      runtimeRef.current = null
      observer?.disconnect()
      observer = null
      stop()
    }
  }, [])

  // 配置变化：只更新 ref 并让运行时增减粒子/改速度，不重建 Canvas
  useEffect(() => {
    configRef.current = config
    runtimeRef.current?.applyConfig()
  }, [config])

  /**
   * 休眠 / 失焦 / 唤醒 / 重新聚焦：统一换算成 paused 后再交给运行时。
   * 优先级由这里显式表达：sleeping 为 true 时，即使 focused 也保持暂停。
   */
  useEffect(() => {
    runtimeRef.current?.setPaused(sleeping || !focused)
  }, [sleeping, focused])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      // 前景层要压在 Live2D 之上、对话面板之下；背景层在 Live2D 之下
      className={`pointer-events-none absolute inset-0 h-full w-full ${
        config.layer === 'foreground' ? 'z-[15]' : 'z-[5]'
      }`}
    />
  )
}

/**
 * 系统要求减少动态效果时不挂载运行时：返回 null 会让上面的运行时卸载，
 * 从而执行 cancelAnimationFrame / 断开 ResizeObserver / 清空画布。
 * 偏好恢复后重新挂载并从头开始绘制。
 */
export default function ParticleOverlay({ config }: ParticleOverlayProps): ReactElement | null {
  const reducedMotion = useReducedMotion()
  if (reducedMotion) {
    return null
  }
  return <ParticleOverlayCanvas config={config} />
}
