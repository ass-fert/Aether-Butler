import { CloudLightning, CloudRain, CloudSun, Loader2, RefreshCw, Snowflake, Sun } from 'lucide-react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import type { WeatherCondition } from '../../shared/ipc'
import { HighlightField } from '@/components/settings/SettingsSearchContext'
import { applyWeatherResult } from '@/core/weatherState'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useAppStore } from '@/store/useAppStore'

export interface EnvironmentSectionProps {
  themeColor: string
}

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

/** 每种天气在 UI 里的图标与短标签 */
const WEATHER_META: Record<WeatherCondition, { label: string; icon: ReactElement }> = {
  Clear: { label: '晴', icon: <Sun className="h-5 w-5 text-amber-500" strokeWidth={1.8} /> },
  Cloudy: { label: '多云', icon: <CloudSun className="h-5 w-5 text-sky-500" strokeWidth={1.8} /> },
  Rain: { label: '雨', icon: <CloudRain className="h-5 w-5 text-blue-500" strokeWidth={1.8} /> },
  Snow: { label: '雪', icon: <Snowflake className="h-5 w-5 text-cyan-500" strokeWidth={1.8} /> },
  Thunderstorm: {
    label: '雷雨',
    icon: <CloudLightning className="h-5 w-5 text-indigo-500" strokeWidth={1.8} />,
  },
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatTime(timestamp: number): string {
  if (timestamp <= 0) {
    return '尚未同步'
  }
  return new Date(timestamp).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatDateTime(timestamp: number): string {
  if (timestamp <= 0) {
    return '尚未触发过'
  }
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * 环境感知面板（Sprint 10）。
 *
 * 只负责展示与写入 Zustand；真正的定时请求在 useWeather 里。
 * 「立即刷新」保留为手动入口：自动同步关闭、或刚改完城市不想等 700ms 时都能用。
 */
export default function EnvironmentSection({ themeColor }: EnvironmentSectionProps): ReactElement {
  const city = useAppStore((state) => state.environment.city)
  const autoWeather = useAppStore((state) => state.environment.autoWeather)
  const currentWeather = useAppStore((state) => state.environment.currentWeather)
  const temp = useAppStore((state) => state.environment.temp)
  const description = useAppStore((state) => state.environment.description)
  const isFallback = useAppStore((state) => state.environment.isFallback)
  const updatedAt = useAppStore((state) => state.environment.updatedAt)
  const updateEnvironment = useAppStore((state) => state.updateEnvironment)
  const proactiveEnabled = useAppStore((state) => state.proactive.enabled)
  const updateProactive = useAppStore((state) => state.updateProactive)
  const lastActiveInteractionTime = useAppStore(
    (state) => state.lastActiveInteractionTime,
  )

  const [refreshing, setRefreshing] = useState<boolean>(false)
  const [hint, setHint] = useState<string>('')

  const cityField = useDebouncedField<string>(city, (next) => {
    updateEnvironment({ city: next })
  })

  const meta = WEATHER_META[currentWeather]

  const handleAutoWeatherToggle = (): void => {
    updateEnvironment({ autoWeather: !autoWeather })
    setHint(
      autoWeather
        ? '已关闭自动同步，天气与粒子将保持当前状态'
        : '已开启自动同步，每 30 分钟刷新一次',
    )
  }

  const handleCityBlur = (): void => {
    cityField.flush()
    const trimmed = cityField.value.trim()
    if (trimmed.length === 0) {
      cityField.replace('Beijing')
      updateEnvironment({ city: 'Beijing' })
      setHint('城市不能为空，已恢复默认 Beijing')
      return
    }
    if (trimmed !== city) {
      cityField.replace(trimmed)
      updateEnvironment({ city: trimmed })
    }
  }

  /** 主动问候开关（Sprint 8.3）：写入 Zustand 并同步给主进程心跳 */
  const handleProactiveToggle = (): void => {
    const next = !proactiveEnabled
    updateProactive({ enabled: next })
    void window.electronAPI.syncHeartbeatState({
      enabled: next,
      lastInteractionAt: lastActiveInteractionTime,
    })
    setHint(
      next
        ? '已开启主动问候：闲置 2 小时、每天 9:00/22:00 或天气突变时会主动搭话，2 小时内最多一次'
        : '已关闭主动问候，应用不会再主动发起对话',
    )
  }

  const handleRefresh = async (): Promise<void> => {
    if (refreshing) {
      return
    }
    const normalizedCity = cityField.value.trim()
    if (normalizedCity.length === 0) {
      setHint('请先填写城市')
      return
    }

    setRefreshing(true)
    setHint('')
    try {
      const result = await window.electronAPI.fetchWeather(normalizedCity)
      applyWeatherResult(result)
      setHint(
        result.success
          ? `已同步：${result.description}，${String(result.temp)}℃`
          : '天气服务暂不可用，已使用兜底晴天',
      )
    } catch (error: unknown) {
      setHint(`刷新失败：${toMessage(error)}`)
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="space-y-4">
      <HighlightField fieldId="env-auto-weather">
        <div className="rounded-2xl border border-white/60 bg-white/45 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-ink">自动天气同步</p>
              <p className="mt-0.5 text-[10px] text-ink-faint">
                每 30 分钟向主进程请求一次，失败自动降级为晴天
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoWeather}
              aria-label="自动天气同步"
              onClick={handleAutoWeatherToggle}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                autoWeather ? '' : 'bg-ink-faint/40'
              }`}
              style={autoWeather ? { backgroundColor: themeColor } : undefined}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  autoWeather ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>
      </HighlightField>

      {/* 主动问候开关（Sprint 8.3）：默认关闭，避免未经同意消耗 Token */}
      <HighlightField fieldId="env-proactive">
        <div className="rounded-2xl border border-white/60 bg-white/45 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">开启主动问候</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
                闲置 2 小时且窗口失焦、每天 9:00 / 22:00、或天气突然转雨雪时，
                她会主动说一句关怀的话；2 小时内最多触发一次。
              </p>
              <p className="mt-1 text-[10px] text-ink-faint">
                上次主动问候：{formatDateTime(lastActiveInteractionTime)}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={proactiveEnabled}
              aria-label="开启主动问候"
              onClick={handleProactiveToggle}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                proactiveEnabled ? '' : 'bg-ink-faint/40'
              }`}
              style={proactiveEnabled ? { backgroundColor: themeColor } : undefined}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  proactiveEnabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-ink-faint">
            主动问候只在已配置 API Key、且没有正在生成回复时发起；失败不会弹错，
            也不会重复打扰。
          </p>
        </div>
      </HighlightField>

      <HighlightField fieldId="env-city">
        <div className="space-y-1.5">
          <label htmlFor="settings-weather-city" className={LABEL_CLASS}>
            所在城市
          </label>
          <input
            id="settings-weather-city"
            type="text"
            value={cityField.value}
            onChange={(event) => {
              cityField.setValue(event.target.value)
            }}
            onBlur={handleCityBlur}
            placeholder="Beijing / 上海 / Tokyo"
            spellCheck={false}
            className={INPUT_CLASS}
          />
          <p className="text-[10px] leading-relaxed text-ink-faint">
            支持中文或英文城市名；输入停止 300ms 后写入，天气请求自身再防抖 700ms。
          </p>
        </div>
      </HighlightField>

      <HighlightField fieldId="env-current">
        <div className="flex items-start gap-3 rounded-2xl border border-white/60 bg-white/45 p-4">
          <div className="mt-0.5 shrink-0">{meta.icon}</div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">
              当前天气：{description}，{String(temp)}℃
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              {updatedAt > 0 ? `更新于 ${formatTime(updatedAt)}` : '尚未同步过天气'}
              {isFallback ? ' · 离线兜底数据' : ''}
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              {autoWeather
                ? '自动同步开启时，天气类型变化会联动粒子（雨/雪/晴）。'
                : '自动同步已关闭，可随时点「立即刷新」更新。'}
            </p>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => {
              void handleRefresh()
            }}
            className="flex shrink-0 items-center gap-1 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-[11px] font-medium text-ink-soft transition-colors hover:bg-white/95 disabled:opacity-60"
          >
            {refreshing ? (
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
            ) : (
              <RefreshCw className="h-3 w-3" strokeWidth={2} />
            )}
            立即刷新
          </button>
        </div>
      </HighlightField>

      {hint.length > 0 ? (
        <p className="whitespace-pre-wrap rounded-lg bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-ink-soft">
          {hint}
        </p>
      ) : null}

      <p className="text-[10px] leading-relaxed text-ink-faint">
        天气数据来自 wttr.in，仅用于环境播报与画面氛围，不写入任何本地日志。
      </p>
    </div>
  )
}
