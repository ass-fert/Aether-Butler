import { useEffect, useRef } from 'react'
import type { ButlerApi } from '../../shared/ipc'
import {
  applyWeatherResult,
  WEATHER_FETCH_DEBOUNCE_MS,
  WEATHER_POLL_INTERVAL_MS,
} from '@/core/weatherState'
import { useAppStore } from '@/store/useAppStore'

/**
 * 天气轮询（Sprint 10）。
 *
 * 只在 autoWeather=true 时工作：
 * - 首次启用 / 首次挂载：立刻拉一次，满足「打开就要看到天气」；
 * - 之后城市变化：延迟 700ms（城市输入是逐字的，避免打字时狂打接口）；
 * - 再之后每 30 分钟一次；
 * - 组件卸载 / 关闭自动同步：清掉两个定时器，并用 disposed + 序号丢弃过期响应。
 *
 * 序号锁的意义：网络慢时用户改了城市，旧请求可能后返回；
 * 不做序号校验就会用「上一个城市」的天气覆盖当前状态。
 */
export function useWeather(): void {
  const autoWeather = useAppStore((state) => state.environment.autoWeather)
  const city = useAppStore((state) => state.environment.city)
  /** 是否已经发过至少一次请求：决定首次立刻拉取、后续走防抖 */
  const hasRequestedRef = useRef<boolean>(false)

  useEffect(() => {
    if (!autoWeather) {
      return
    }
    const trimmedCity = city.trim()
    if (trimmedCity.length === 0) {
      return
    }

    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    let disposed = false
    let debounceTimer: number | null = null
    let pollTimer: number | null = null
    let sequence = 0

    const refresh = async (): Promise<void> => {
      sequence += 1
      const requestSequence = sequence

      try {
        const result = await bridge.fetchWeather(trimmedCity)
        if (disposed || requestSequence !== sequence) {
          return
        }
        applyWeatherResult(result)
      } catch (error: unknown) {
        // fetchWeather 正常不会抛；这是主进程 IPC 断开等极端情况的兜底
        console.warn(
          '[useWeather] 天气刷新失败:',
          error instanceof Error ? error.message : String(error),
        )
      }
    }

    // 首次立刻拉取；后续城市变化走 700ms 防抖，避免逐字输入打爆接口
    if (!hasRequestedRef.current) {
      hasRequestedRef.current = true
      void refresh()
    } else {
      debounceTimer = window.setTimeout(() => {
        void refresh()
      }, WEATHER_FETCH_DEBOUNCE_MS)
    }

    pollTimer = window.setInterval(() => {
      void refresh()
    }, WEATHER_POLL_INTERVAL_MS)

    return () => {
      disposed = true
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }
      if (pollTimer !== null) {
        window.clearInterval(pollTimer)
        pollTimer = null
      }
    }
  }, [autoWeather, city])
}
