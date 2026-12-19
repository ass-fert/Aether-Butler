import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import { CONFETTI_EVENT } from '@/core/celebration'
import { useReducedMotion } from '@/hooks/useReducedMotion'

interface ConfettiParticle {
  x: number
  y: number
  vx: number
  vy: number
  rotation: number
  rotationSpeed: number
  width: number
  height: number
  color: string
  age: number
  life: number
}

const COLORS = ['#fbbf24', '#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fb7185', '#fde68a']
const BURST_SIZE = 120
const MAX_AGE_MS = 2_800

function createBurst(width: number, height: number): ConfettiParticle[] {
  const originX = width * (0.35 + Math.random() * 0.3)
  const originY = height * 0.36
  return Array.from({ length: BURST_SIZE }, () => {
    const angle = Math.random() * Math.PI * 2
    const speed = 180 + Math.random() * 420
    return {
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 180,
      rotation: Math.random() * Math.PI * 2,
      rotationSpeed: (Math.random() - 0.5) * 12,
      width: 5 + Math.random() * 6,
      height: 8 + Math.random() * 8,
      color: COLORS[Math.floor(Math.random() * COLORS.length)] ?? '#fbbf24',
      age: 0,
      life: MAX_AGE_MS * (0.65 + Math.random() * 0.35),
    }
  })
}

/**
 * 全屏撒花层（Sprint 财务中心）。
 *
 * 只在收到 CONFETTI_EVENT 时创建粒子；空闲时没有 rAF，也不占交互。
 * 遵循 prefers-reduced-motion：用户要求减少动态效果时不绘制。
 */
export default function ConfettiOverlay(): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) {
      return
    }
    const context = canvas.getContext('2d')
    if (context === null) {
      return
    }

    let particles: ConfettiParticle[] = []
    let frame = 0
    let lastTime = 0
    let disposed = false

    const resize = (): void => {
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.floor(window.innerWidth * ratio)
      canvas.height = Math.floor(window.innerHeight * ratio)
      canvas.style.width = `${window.innerWidth}px`
      canvas.style.height = `${window.innerHeight}px`
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
    }

    const draw = (time: number): void => {
      if (disposed) {
        return
      }
      const delta = lastTime === 0 ? 0 : Math.min(32, time - lastTime)
      lastTime = time
      context.clearRect(0, 0, window.innerWidth, window.innerHeight)

      particles = particles.filter((particle) => {
        particle.age += delta
        particle.vy += 720 * (delta / 1000)
        particle.vx *= 0.996
        particle.x += particle.vx * (delta / 1000)
        particle.y += particle.vy * (delta / 1000)
        particle.rotation += particle.rotationSpeed * (delta / 1000)
        const opacity = Math.max(0, 1 - particle.age / particle.life)
        if (opacity <= 0 || particle.y > window.innerHeight + 40) {
          return false
        }

        context.save()
        context.globalAlpha = opacity
        context.translate(particle.x, particle.y)
        context.rotate(particle.rotation)
        context.fillStyle = particle.color
        context.fillRect(
          -particle.width / 2,
          -particle.height / 2,
          particle.width,
          particle.height,
        )
        context.restore()
        return true
      })

      if (particles.length > 0) {
        frame = window.requestAnimationFrame(draw)
      } else {
        frame = 0
        lastTime = 0
      }
    }

    const handleBurst = (): void => {
      if (reducedMotion) {
        return
      }
      resize()
      particles = [...particles, ...createBurst(window.innerWidth, window.innerHeight)]
      if (frame === 0) {
        lastTime = 0
        frame = window.requestAnimationFrame(draw)
      }
    }

    resize()
    window.addEventListener('resize', resize)
    window.addEventListener(CONFETTI_EVENT, handleBurst)
    return () => {
      disposed = true
      window.removeEventListener('resize', resize)
      window.removeEventListener(CONFETTI_EVENT, handleBurst)
      if (frame !== 0) {
        window.cancelAnimationFrame(frame)
        frame = 0
      }
      // 偏好切换 / 卸载时清空粒子，避免重新允许动画后旧粒子突然出现。
      particles = []
      context.clearRect(0, 0, window.innerWidth, window.innerHeight)
    }
  }, [reducedMotion])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[65] h-full w-full"
    />
  )
}
