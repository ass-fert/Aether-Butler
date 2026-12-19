import { useEffect, useState } from 'react'

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

/**
 * 订阅系统的「减少动态效果」偏好。
 *
 * - 初始值直接读 matchMedia().matches，避免首帧先按「允许动画」渲染再跳变；
 * - 监听 change 事件，跟随系统偏好实时切换；
 * - SSR / 无 window / 无 matchMedia 时回退为 false（允许动画）；
 * - 卸载时移除监听，避免遗留回调。
 */
export function useReducedMotion(): boolean {
  const [reducedMotion, setReducedMotion] = useState<boolean>(readReducedMotion)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY)
    const handleChange = (event: MediaQueryListEvent): void => {
      setReducedMotion(event.matches)
    }
    // matchMedia 对象在首帧与 effect 之间可能已经变化，订阅时再同步一次。
    setReducedMotion(mediaQuery.matches)
    mediaQuery.addEventListener('change', handleChange)
    return () => {
      mediaQuery.removeEventListener('change', handleChange)
    }
  }, [])

  return reducedMotion
}
