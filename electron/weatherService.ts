import type { WeatherCondition, WeatherResult } from '../shared/ipc'

/**
 * 天气服务（Sprint 10）。
 *
 * 数据源选 wttr.in：免费、无需 Key、返回稳定的 JSON（`?format=j1`）。
 * 它在国内的连通性并不总是理想，因此本模块的核心设计原则是「永不阻塞、永不抛错」：
 * - 8 秒硬超时；
 * - 任何网络 / 解析 / 字段异常都降级为默认晴天；
 * - 返回值始终是完整的 WeatherResult，调用方不需要 try/catch。
 *
 * 主进程只负责抓取与归一化，不做任何缓存与定时器 ——
 * 轮询策略属于渲染层（useWeather），避免主进程在窗口关闭后还在偷偷发请求。
 */

const REQUEST_TIMEOUT_MS = 8_000
const WTTR_BASE_URL = 'https://wttr.in'
const DEFAULT_CITY = 'Beijing'
const FALLBACK_TEMP = 25
const MAX_CITY_LENGTH = 80

/** wttr 的 weatherCode（World Weather Online 编码）分组 */
const THUNDER_CODES = new Set([200, 386, 389, 392, 395])
const SNOW_CODES = new Set([
  179, 182, 185, 227, 230, 317, 320, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374,
  377,
])
const RAIN_CODES = new Set([
  176, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 353, 356, 359,
])
const CLOUDY_CODES = new Set([116, 119, 122, 143, 248, 260])
const CLEAR_CODE = 113

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function parseTemp(raw: unknown): number | null {
  const numeric =
    typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim().length > 0 ? Number(raw) : NaN
  return Number.isFinite(numeric) ? Math.round(numeric) : null
}

function parseWeatherCode(raw: unknown): number | null {
  const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  return Number.isFinite(numeric) ? Math.trunc(numeric) : null
}

function readEnglishDescription(condition: Record<string, unknown>): string {
  const list = condition['weatherDesc']
  if (!Array.isArray(list) || list.length === 0) {
    return ''
  }
  const first = asRecord(list[0])
  return first === null ? '' : (asString(first['value']) ?? '')
}

/**
 * 把 weatherCode 收敛成封闭枚举。
 * 未知 code 时退回英文描述关键词匹配；两者都判不出来才当晴天。
 */
function mapCondition(code: number | null, rawDescription: string): WeatherCondition {
  if (code !== null) {
    if (THUNDER_CODES.has(code)) {
      return 'Thunderstorm'
    }
    if (SNOW_CODES.has(code)) {
      return 'Snow'
    }
    if (RAIN_CODES.has(code)) {
      return 'Rain'
    }
    if (CLOUDY_CODES.has(code)) {
      return 'Cloudy'
    }
    if (code === CLEAR_CODE) {
      return 'Clear'
    }
  }

  const text = rawDescription.toLowerCase()
  if (text.includes('thunder')) {
    return 'Thunderstorm'
  }
  if (
    text.includes('snow') ||
    text.includes('blizzard') ||
    text.includes('sleet') ||
    text.includes('ice pellet') ||
    text.includes('freezing')
  ) {
    return 'Snow'
  }
  if (text.includes('rain') || text.includes('drizzle') || text.includes('shower')) {
    return 'Rain'
  }
  if (
    text.includes('cloud') ||
    text.includes('overcast') ||
    text.includes('fog') ||
    text.includes('mist') ||
    text.includes('haze')
  ) {
    return 'Cloudy'
  }
  return 'Clear'
}

/** 中文短描述：UI 与 Prompt 共用同一份措辞，避免两处各翻一套 */
function describeWeather(condition: WeatherCondition, rawDescription: string): string {
  const text = rawDescription.toLowerCase()
  switch (condition) {
    case 'Thunderstorm':
      return '雷雨'
    case 'Snow':
      if (text.includes('blizzard')) {
        return '暴雪'
      }
      if (text.includes('heavy')) {
        return '大雪'
      }
      if (text.includes('light') || text.includes('patchy')) {
        return '小雪'
      }
      if (text.includes('sleet') || text.includes('freezing')) {
        return '雨夹雪'
      }
      return '雪'
    case 'Rain':
      if (text.includes('torrential') || text.includes('heavy')) {
        return '大雨'
      }
      if (text.includes('moderate')) {
        return '中雨'
      }
      if (text.includes('light')) {
        return '小雨'
      }
      if (text.includes('drizzle')) {
        return '毛毛雨'
      }
      if (text.includes('freezing')) {
        return '冻雨'
      }
      return '雨'
    case 'Cloudy':
      if (text.includes('fog')) {
        return '雾'
      }
      if (text.includes('mist')) {
        return '薄雾'
      }
      if (text.includes('haze')) {
        return '霾'
      }
      if (text.includes('overcast')) {
        return '阴'
      }
      if (text.includes('partly')) {
        return '局部多云'
      }
      return '多云'
    case 'Clear':
      return '晴'
    default:
      return '晴'
  }
}

function fallbackWeather(city: string, reason: string): WeatherResult {
  console.warn(`[weather] ${reason}，已降级为默认晴天`)
  return {
    success: false,
    weather: 'Clear',
    temp: FALLBACK_TEMP,
    city: city.length > 0 ? city : DEFAULT_CITY,
    description: '晴',
    fetchedAt: Date.now(),
  }
}

/**
 * 抓取天气。任何失败都返回 success=false 的默认晴天，绝不抛错。
 *
 * @param city 城市名（支持中文/英文，wttr.in 自行地理编码）
 */
export async function fetchWeather(city: string): Promise<WeatherResult> {
  const trimmed = city.trim().slice(0, MAX_CITY_LENGTH)
  if (trimmed.length === 0) {
    return fallbackWeather(DEFAULT_CITY, '城市为空')
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => {
    controller.abort()
  }, REQUEST_TIMEOUT_MS)

  try {
    const url = `${WTTR_BASE_URL}/${encodeURIComponent(trimmed)}?format=j1`
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        // 少数 CDN 对空 UA 直接 403
        'User-Agent': 'AI-Butler/0.1 (Electron)',
      },
    })

    if (!response.ok) {
      return fallbackWeather(trimmed, `天气接口返回 HTTP ${String(response.status)}`)
    }

    const payload: unknown = JSON.parse(await response.text())
    const root = asRecord(payload)
    const conditions = root === null ? null : root['current_condition']
    const condition = Array.isArray(conditions) && conditions.length > 0 ? asRecord(conditions[0]) : null
    if (condition === null) {
      return fallbackWeather(trimmed, '天气接口返回结构异常')
    }

    const temp = parseTemp(condition['temp_C'])
    if (temp === null) {
      return fallbackWeather(trimmed, '天气接口缺少 temp_C')
    }

    const rawDescription = readEnglishDescription(condition)
    const mapped = mapCondition(parseWeatherCode(condition['weatherCode']), rawDescription)

    return {
      success: true,
      weather: mapped,
      temp,
      city: trimmed,
      description: describeWeather(mapped, rawDescription),
      fetchedAt: Date.now(),
    }
  } catch (error: unknown) {
    const reason =
      error instanceof Error && error.name === 'AbortError'
        ? `请求超过 ${String(REQUEST_TIMEOUT_MS / 1000)} 秒未完成`
        : `天气请求失败：${toMessage(error)}`
    return fallbackWeather(trimmed, reason)
  } finally {
    clearTimeout(timeoutId)
  }
}
