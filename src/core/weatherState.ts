import type { WeatherCondition, WeatherResult } from '../../shared/ipc'
import { requestProactivity } from '@/core/proactivityClient'
import { useAppStore } from '@/store/useAppStore'
import type { ParticleType } from '@/store/useAppStore'

/**
 * 天气 → 界面的联动规则（Sprint 10）。
 *
 * 单独抽一个模块而不是塞进 Hook：设置面板的「立即刷新」和后台轮询
 * 必须走同一套写入逻辑，否则两条路径很容易出现「天气变了但粒子没变」。
 */

/** 30 分钟轮询一次：天气不需要秒级新鲜度 */
export const WEATHER_POLL_INTERVAL_MS = 30 * 60 * 1000

/** 城市输入是逐字写 store 的，延迟这么久再发请求，避免每个按键打一次网络 */
export const WEATHER_FETCH_DEBOUNCE_MS = 700

/** Prompt 里的天气只在这段时间内可信；超过就当没有，防止 AI 播报三天前的天气 */
export const WEATHER_PROMPT_MAX_AGE_MS = 3 * 60 * 60 * 1000

/** 只接受最后一次天气请求的主动建议结果，避免旧请求盖过新天气。 */
let weatherSuggestionRequestSeq = 0

function invalidateWeatherSuggestionRequest(): number {
  weatherSuggestionRequestSeq += 1
  return weatherSuggestionRequestSeq
}

/**
 * 天气 → 粒子特效。
 *
 * 雷雨复用 rain（雨丝 + 更暗的观感已经足够表达）；
 * 多云用 none，晴天用 sakura —— 这是「晴天有花瓣」的默认审美，
 * 用户关掉自动同步后可以完全手动选择。
 */
export function particleEffectForWeather(condition: WeatherCondition): ParticleType {
  switch (condition) {
    case 'Rain':
    case 'Thunderstorm':
      return 'rain'
    case 'Snow':
      return 'snow'
    case 'Clear':
      return 'sakura'
    case 'Cloudy':
      return 'none'
    default:
      return 'none'
  }
}

/**
 * 把一次抓取结果写进 store，并在天气类型变化时同步粒子。
 *
 * 抓取失败（success=false）时只标记兜底与时间，**保留上一次真实天气**：
 * 网络抖一下就把「雨」改成「晴」、把雨丝切回樱花，会让用户以为天气真的变了；
 * Prompt 侧也会因为 isFallback 而跳过注入，不会被假数据带偏。
 *
 * 与手动粒子的冲突处理：
 * - particle.isManualOverride=false：天气变化自动接管；
 * - true：不覆盖，只写一条 weatherSuggestion，由 App 弹 Toast 询问。
 */
export function applyWeatherResult(result: WeatherResult): void {
  const store = useAppStore.getState()

  if (!result.success) {
    store.updateEnvironment({ isFallback: true, updatedAt: result.fetchedAt })
    return
  }

  const changed = store.environment.currentWeather !== result.weather
  // 首次拿到真实天气时也应用一次映射：否则默认 currentWeather='Clear' 会让
  // 「第一次启动正好晴天」永远触发不到 sakura
  const hasRealWeather = store.environment.updatedAt > 0 && !store.environment.isFallback

  store.updateEnvironment({
    currentWeather: result.weather,
    temp: result.temp,
    description: result.description,
    isFallback: false,
    updatedAt: result.fetchedAt,
  })

  /**
   * 把真实天气同步给主进程（Sprint 8.3 天气突变心跳）。
   * 只上报 success=true 的结果：主进程用「上一次真实天气」做突变判断，
   * 若把兜底晴天也报过去，一次网络抖动就会被误判成「雨→晴」。
   */
  if (result.success && typeof window !== 'undefined') {
    const bridge = window.electronAPI
    if (bridge !== undefined) {
      void bridge.reportWeather(result).catch((error: unknown) => {
        console.warn(
          '[weather] 上报天气给主动心跳失败:',
          error instanceof Error ? error.message : String(error),
        )
      })
    }
  }

  if (!changed && hasRealWeather) {
    return
  }

  const target = particleEffectForWeather(result.weather)
  const particle = store.layout.particle

  if (particle.isManualOverride) {
    if (particle.type === target) {
      invalidateWeatherSuggestionRequest()
      if (store.weatherSuggestion !== null) {
        store.setWeatherSuggestion(null)
      }
      return
    }
    // 粒子建议也属于主动行为：先清除旧建议，再向 Governor 申请放行。
    const requestSeq = invalidateWeatherSuggestionRequest()
    if (store.weatherSuggestion !== null) {
      store.setWeatherSuggestion(null)
    }
    const message = buildSuggestionMessage(target, result.description)
    void requestProactivity('weather_suggestion').then((decision) => {
      if (requestSeq !== weatherSuggestionRequestSeq) {
        return
      }
      if (!decision.allowed) {
        console.info('[proactivity] weather suggestion suppressed:', decision.reason)
        return
      }
      const current = useAppStore.getState()
      if (!current.layout.particle.isManualOverride) {
        return
      }
      if (particleEffectForWeather(current.environment.currentWeather) !== target) {
        return
      }
      if (current.layout.particle.type === target) {
        return
      }
      current.setWeatherSuggestion({ type: target, message })
    })
    return
  }

  if (particle.type !== target) {
    invalidateWeatherSuggestionRequest()
    store.updateLayout({ particle: { ...particle, type: target } })
  }
  if (store.weatherSuggestion !== null) {
    invalidateWeatherSuggestionRequest()
    store.setWeatherSuggestion(null)
  }
}

/** 天气 Toast 文案：保持简短，避免在桌面角落写一大段 */
function buildSuggestionMessage(type: ParticleType, description: string): string {
  switch (type) {
    case 'rain':
      return `外面${description}，是否切换为雨滴特效？`
    case 'snow':
      return `外面${description}，是否切换为雪花特效？`
    case 'sakura':
      return '天气放晴了，是否切换为樱花特效？'
    case 'star':
      return `外面${description}，是否切换为星尘特效？`
    case 'none':
      return `天气转为${description}，是否关闭粒子特效？`
    default:
      return `天气变化了，是否调整粒子特效？`
  }
}

/**
 * 构造要注入 System Prompt 的天气行。
 *
 * 以下情况返回 null：
 * - 从未抓取过（updatedAt = 0）；
 * - 抓取失败走兜底（不能让 AI 把假数据当真事播报）；
 * - 数据太旧（超过 3 小时）。
 */
export function buildWeatherPromptLine(): string | null {
  const { environment } = useAppStore.getState()
  if (environment.updatedAt <= 0 || environment.isFallback) {
    return null
  }
  if (Date.now() - environment.updatedAt > WEATHER_PROMPT_MAX_AGE_MS) {
    return null
  }
  return (
    `【环境信息注入】当前天气：${environment.description}，${String(environment.temp)}℃（${environment.city}）。` +
    '注意：除非用户主动询问天气，否则绝对不要在回复中主动播报天气，以免显得啰嗦！'
  )
}
