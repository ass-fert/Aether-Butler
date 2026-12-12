import { Eye, EyeOff, Image as ImageIcon, Loader2, RotateCcw, ShieldCheck, X } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useState } from 'react'
import type { ChangeEvent, ReactElement, ReactNode } from 'react'
import ServicesSection from '@/components/ServicesSection'
import ModelMappingSection from '@/components/ModelMappingSection'
import EnvironmentSection from '@/components/EnvironmentSection'
import VoiceSection from '@/components/VoiceSection'
import { particleEffectForWeather } from '@/core/weatherState'
import { useAppStore } from '@/store/useAppStore'
import type {
  BackgroundType,
  ParticleLayer,
  ParticleType,
} from '@/store/useAppStore'

export interface SettingsPanelProps {
  open: boolean
  onClose: () => void
}

type SettingsTab = 'ai' | 'visual' | 'environment' | 'voice' | 'services'

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'ai', label: 'AI 引擎' },
  { id: 'visual', label: '视觉与模型' },
  { id: 'environment', label: '环境感知' },
  { id: 'voice', label: '语音识别' },
  { id: 'services', label: '外部服务' },
]

/** 表单标签的统一排版：小号、字距拉宽、淡墨色 */
const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

/** 输入框基础样式：毛玻璃底 + 白色描边 + 聚焦时白色光环 */
const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

const DEFAULT_TEMPERATURE = 0.7

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

const PARTICLE_TYPES: ReadonlyArray<ParticleType> = ['none', 'sakura', 'star', 'rain', 'snow']

function isParticleType(value: string): value is ParticleType {
  return PARTICLE_TYPES.some((type) => type === value)
}

interface FieldProps {
  label: string
  htmlFor: string
  hint?: string
  children: ReactNode
}

function Field({ label, htmlFor, hint, children }: FieldProps): ReactElement {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className={LABEL_CLASS}>
        {label}
      </label>
      {children}
      {hint !== undefined ? (
        <p className="text-[10px] leading-relaxed text-ink-faint">{hint}</p>
      ) : null}
    </div>
  )
}

/**
 * 设置面板（5.2 AI 引擎 / 5.3 视觉与模型 / 6.1 MQTT / 6.2 SMTP / 9 模型库）。
 *
 * 6.2 起把「硬件」Tab 升级为「外部服务」，并把两个外部服务的表单
 * 抽到 ServicesSection —— 那里集中管理瞬时凭据（local useState + Toast），
 * 本文件只负责 AI 与视觉（这些是持久化配置）。
 */
export default function SettingsPanel({ open, onClose }: SettingsPanelProps): ReactElement {
  const ai = useAppStore((state) => state.ai)
  const layout = useAppStore((state) => state.layout)
  const setWeatherSuggestion = useAppStore((state) => state.setWeatherSuggestion)
  const particle = layout.particle

  const [tab, setTab] = useState<SettingsTab>('ai')
  const [keyVisible, setKeyVisible] = useState<boolean>(false)
  /** 选择本地背景时的提示（成功/失败），不弹全局 Toast，就地显示更贴近操作 */
  const [backgroundHint, setBackgroundHint] = useState<string>('')
  const [pickingMedia, setPickingMedia] = useState<boolean>(false)

  // Esc 关闭
  useEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onClose])

  const updateAi = useAppStore.getState().updateAi
  const updateLayout = useAppStore.getState().updateLayout

  // ---------- AI 引擎 ----------
  const handleBaseUrlChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateAi({ baseUrl: event.target.value })
  }

  const handleApiKeyChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateAi({ apiKey: event.target.value })
  }

  const handleModelNameChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateAi({ model: event.target.value })
  }

  const handleTemperatureChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value)
    if (Number.isFinite(next)) {
      updateAi({ temperature: next })
    }
  }

  const handlePromptChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    updateAi({ prompt: event.target.value })
  }

  const handleResetTemperature = (): void => {
    updateAi({ temperature: DEFAULT_TEMPERATURE })
  }

  // ---------- 视觉与模型 ----------
  const handleRatioChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value)
    if (Number.isFinite(next)) {
      updateLayout({ ratio: next })
    }
  }

  const handleThemeColorChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateLayout({ themeColor: event.target.value })
  }

  // ---------- 背景与特效 ----------
  const handleBackgroundImageChange = (event: ChangeEvent<HTMLInputElement>): void => {
    updateLayout({ backgroundImage: event.target.value })
  }

  const handleBackgroundTypeChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (next === 'image' || next === 'video' || next === 'none') {
      updateLayout({ backgroundType: next as BackgroundType })
    }
  }

  const handleParticleTypeChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (!isParticleType(next)) {
      return
    }
    // 用户手动改类型 = 明确接管；天气以后只提示，不直接覆盖
    updateLayout({
      particle: { ...layout.particle, type: next, isManualOverride: true },
    })
    setWeatherSuggestion(null)
  }

  const handleParticleCountChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value)
    if (!Number.isFinite(next)) {
      return
    }
    updateLayout({
      particle: {
        ...layout.particle,
        count: Math.min(200, Math.max(0, Math.round(next))),
      },
    })
  }

  const handleParticleSpeedChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value)
    if (!Number.isFinite(next)) {
      return
    }
    updateLayout({
      particle: {
        ...layout.particle,
        speed: Math.min(3, Math.max(0.2, next)),
      },
    })
  }

  const handleParticleLayerChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (next !== 'background' && next !== 'foreground') {
      return
    }
    const layer: ParticleLayer = next
    updateLayout({ particle: { ...layout.particle, layer } })
  }

  /** 放弃手动锁定，立即按当前天气恢复自动跟随 */
  const handleFollowWeather = (): void => {
    const { environment } = useAppStore.getState()
    updateLayout({
      particle: {
        ...layout.particle,
        type: particleEffectForWeather(environment.currentWeather),
        isManualOverride: false,
      },
    })
    setWeatherSuggestion(null)
  }

  const handlePickMedia = async (): Promise<void> => {
    setPickingMedia(true)
    setBackgroundHint('')
    try {
      const selection = await window.electronAPI.selectMedia()
      if (selection === null) {
        // 用户取消：不提示，避免"点取消也弹个错"
        return
      }
      // 选完自动把类型切到对应的那种，避免"选了视频但类型还是图片"的空窗
      updateLayout({ backgroundImage: selection.url, backgroundType: selection.kind })
      setBackgroundHint(`已选择：${selection.fileName}`)
    } catch (error: unknown) {
      setBackgroundHint(`选择失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPickingMedia(false)
    }
  }

  const handleClearBackground = (): void => {
    updateLayout({ backgroundImage: '', backgroundType: 'none' })
    setBackgroundHint('已清空背景，恢复默认渐变')
  }

  const safeThemeColor = HEX_COLOR_PATTERN.test(layout.themeColor) ? layout.themeColor : '#4f46e5'
  const ratioPercent = Math.round(layout.ratio * 100)

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="settings-layer"
          className="fixed inset-0 z-40"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <button
            type="button"
            aria-label="关闭设置"
            onClick={onClose}
            className="absolute inset-0 h-full w-full cursor-default bg-ink/30 backdrop-blur-sm"
          />

          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            className="absolute right-0 top-0 flex h-full w-[min(430px,92vw)] flex-col overflow-hidden rounded-l-3xl border-l border-white/60 bg-white/80 shadow-2xl backdrop-blur-xl"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-white/50 px-5 py-4">
              <div>
                <h2 id="settings-title" className="text-sm font-semibold tracking-wide text-ink">
                  设置
                </h2>
                <p className="mt-0.5 text-[10px] text-ink-faint">修改即生效，无需保存</p>
              </div>
              <button
                type="button"
                aria-label="关闭设置"
                onClick={onClose}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </header>

            {/* Tab 切换 */}
            <div className="flex shrink-0 gap-1 border-b border-white/40 px-5 py-2">
              {TABS.map((item) => {
                const active = tab === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setTab(item.id)
                    }}
                    className={`rounded-lg px-3 py-1.5 text-[11px] font-medium tracking-wider transition-colors ${
                      active ? 'text-white shadow-card' : 'text-ink-soft hover:bg-white/60'
                    }`}
                    style={active ? { backgroundColor: safeThemeColor } : undefined}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>

            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
              {tab === 'ai' ? (
                <>
                  <Field
                    label="API 地址"
                    htmlFor="settings-base-url"
                    hint="填根地址，不要带 /v1（代码会自动补 /v1/chat/completions）"
                  >
                    <input
                      id="settings-base-url"
                      type="text"
                      autoFocus
                      value={ai.baseUrl}
                      onChange={handleBaseUrlChange}
                      placeholder="https://api.deepseek.com"
                      spellCheck={false}
                      className={INPUT_CLASS}
                    />
                  </Field>

                  <Field label="API Key" htmlFor="settings-api-key">
                    <div className="relative">
                      <input
                        id="settings-api-key"
                        type={keyVisible ? 'text' : 'password'}
                        value={ai.apiKey}
                        onChange={handleApiKeyChange}
                        placeholder="sk-..."
                        spellCheck={false}
                        autoComplete="off"
                        className={`${INPUT_CLASS} pr-11 font-mono`}
                      />
                      <button
                        type="button"
                        aria-label={keyVisible ? '隐藏 API Key' : '显示 API Key'}
                        onClick={() => {
                          setKeyVisible((prev) => !prev)
                        }}
                        className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
                      >
                        {keyVisible ? (
                          <EyeOff className="h-4 w-4" strokeWidth={2} />
                        ) : (
                          <Eye className="h-4 w-4" strokeWidth={2} />
                        )}
                      </button>
                    </div>
                    <div className="flex items-start gap-1.5 pt-1">
                      <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-halo-600" strokeWidth={2} />
                      <p className="text-[10px] leading-relaxed text-ink-faint">
                        Key 仅存本机 localStorage，不上传任何服务器；请求由渲染进程直连你填的 API 地址。
                      </p>
                    </div>
                  </Field>

                  <Field
                    label="模型名称"
                    htmlFor="settings-model"
                    hint="例如 deepseek-chat / deepseek-reasoner"
                  >
                    <input
                      id="settings-model"
                      type="text"
                      value={ai.model}
                      onChange={handleModelNameChange}
                      placeholder="deepseek-chat"
                      spellCheck={false}
                      className={INPUT_CLASS}
                    />
                  </Field>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="settings-temperature" className={LABEL_CLASS}>
                        温度 (temperature)
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-ink-soft">
                          {ai.temperature.toFixed(1)}
                        </span>
                        <button
                          type="button"
                          aria-label="恢复默认温度"
                          onClick={handleResetTemperature}
                          title="恢复默认 0.7"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
                        >
                          <RotateCcw className="h-3 w-3" strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                    <input
                      id="settings-temperature"
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.1}
                      value={ai.temperature}
                      onChange={handleTemperatureChange}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
                    />
                    <p className="text-[10px] text-ink-faint">
                      越低越稳定保守，越高越发散。日常管家建议 0.6 ~ 0.8。
                    </p>
                  </div>

                  <Field
                    label="系统人设"
                    htmlFor="settings-prompt"
                    hint="只写性格与说话方式；JSON 输出协议由程序自动追加，无需你维护"
                  >
                    <textarea
                      id="settings-prompt"
                      value={ai.prompt}
                      onChange={handlePromptChange}
                      rows={5}
                      placeholder="你是主人的 AI 管家…"
                      className={`${INPUT_CLASS} resize-none leading-relaxed`}
                    />
                  </Field>
                </>
              ) : null}

              {tab === 'visual' ? (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="settings-ratio" className={LABEL_CLASS}>
                        分栏比例
                      </label>
                      <span className="font-mono text-[11px] text-ink-soft">
                        左 {ratioPercent}% / 右 {100 - ratioPercent}%
                      </span>
                    </div>
                    <input
                      id="settings-ratio"
                      type="range"
                      min={0.3}
                      max={0.7}
                      step={0.05}
                      value={layout.ratio}
                      onChange={handleRatioChange}
                      className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
                    />
                    <p className="text-[10px] text-ink-faint">
                      拖动时左侧画布会通过 ResizeObserver 实时重排，模型保持居中。
                    </p>
                  </div>

                  <Field
                    label="主题色"
                    htmlFor="settings-theme-color"
                    hint="影响按钮、气泡、光晕与 Tab 高亮"
                  >
                    <div className="flex items-center gap-3">
                      <input
                        id="settings-theme-color"
                        type="color"
                        value={safeThemeColor}
                        onChange={handleThemeColorChange}
                        className="h-9 w-14 shrink-0 cursor-pointer rounded-lg border border-white/70 bg-white/70 p-0.5"
                      />
                      <span className="font-mono text-xs text-ink-soft">{safeThemeColor}</span>
                    </div>
                  </Field>

                  <ModelMappingSection themeColor={safeThemeColor} active={open && tab === 'visual'} />

                  {/* ---------- 背景与动态特效 ---------- */}
                  <div className="space-y-1.5">
                    <label htmlFor="settings-background-type" className={LABEL_CLASS}>
                      背景类型
                    </label>
                    <select
                      id="settings-background-type"
                      value={layout.backgroundType}
                      onChange={handleBackgroundTypeChange}
                      className={`${INPUT_CLASS} cursor-pointer`}
                    >
                      <option value="image">图片</option>
                      <option value="video">视频</option>
                      <option value="none">纯色 / 渐变</option>
                    </select>
                  </div>

                  <Field
                    label="背景地址"
                    htmlFor="settings-background-image"
                    hint="可粘贴网络图片/视频 URL；本地文件请用下面的按钮选择（走 app:// 协议，不需要 base64）"
                  >
                    <input
                      id="settings-background-image"
                      type="text"
                      value={layout.backgroundImage}
                      onChange={handleBackgroundImageChange}
                      placeholder="https://example.com/bg.jpg"
                      spellCheck={false}
                      className={`${INPUT_CLASS} font-mono text-xs`}
                    />
                  </Field>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={pickingMedia}
                      onClick={() => {
                        void handlePickMedia()
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
                      style={{ backgroundColor: safeThemeColor }}
                    >
                      {pickingMedia ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5" strokeWidth={2} />
                      )}
                      选择本地背景
                    </button>
                    <button
                      type="button"
                      onClick={handleClearBackground}
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90"
                    >
                      <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
                      清空
                    </button>
                  </div>

                  {backgroundHint.length > 0 ? (
                    <p className="rounded-lg bg-white/60 px-3 py-2 text-[11px] leading-relaxed text-ink-soft">
                      {backgroundHint}
                    </p>
                  ) : null}

                  <div className="space-y-3.5 rounded-2xl border border-white/60 bg-white/40 p-3.5">
                    <div className="space-y-1.5">
                      <label htmlFor="settings-particle" className={LABEL_CLASS}>
                        粒子类型
                      </label>
                      <select
                        id="settings-particle"
                        value={particle.type}
                        onChange={handleParticleTypeChange}
                        className={`${INPUT_CLASS} cursor-pointer`}
                      >
                        <option value="none">无</option>
                        <option value="sakura">樱花飘落</option>
                        <option value="star">星尘上升</option>
                        <option value="rain">雨丝</option>
                        <option value="snow">雪花</option>
                      </select>
                      <p className="text-[10px] leading-relaxed text-ink-faint">
                        手动修改类型后会锁定粒子，天气变化只弹建议，不再直接覆盖。
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="settings-particle-count" className={LABEL_CLASS}>
                          粒子密度
                        </label>
                        <span className="font-mono text-[11px] text-ink-soft">
                          {particle.count}
                        </span>
                      </div>
                      <input
                        id="settings-particle-count"
                        type="range"
                        min={0}
                        max={200}
                        step={5}
                        value={particle.count}
                        onChange={handleParticleCountChange}
                        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
                      />
                      <p className="text-[10px] leading-relaxed text-ink-faint">
                        0 ~ 200，默认 40。拖动时只增减粒子，Canvas 不会重建，不会闪烁。
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="settings-particle-speed" className={LABEL_CLASS}>
                          粒子速度
                        </label>
                        <span className="font-mono text-[11px] text-ink-soft">
                          {particle.speed.toFixed(1)}x
                        </span>
                      </div>
                      <input
                        id="settings-particle-speed"
                        type="range"
                        min={0.2}
                        max={3}
                        step={0.1}
                        value={particle.speed}
                        onChange={handleParticleSpeedChange}
                        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
                      />
                      <p className="text-[10px] leading-relaxed text-ink-faint">
                        0.2x ~ 3.0x，实时乘到速度和摆动上，不需要重新加载粒子。
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label htmlFor="settings-particle-layer" className={LABEL_CLASS}>
                        粒子图层
                      </label>
                      <select
                        id="settings-particle-layer"
                        value={particle.layer}
                        onChange={handleParticleLayerChange}
                        className={`${INPUT_CLASS} cursor-pointer`}
                      >
                        <option value="background">背景层（模型后方）</option>
                        <option value="foreground">前景层（模型前方）</option>
                      </select>
                    </div>

                    <div className="rounded-xl bg-white/55 px-3 py-2.5">
                      <p className="text-[10px] leading-relaxed text-ink-faint">
                        粒子上限 200，系统休眠时会自动暂停。天气同步开启时，雨/雪/晴会联动。
                      </p>
                      {particle.isManualOverride ? (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <p className="text-[10px] leading-relaxed text-ink-soft">
                            已手动锁定类型，天气变化只提示。
                          </p>
                          <button
                            type="button"
                            onClick={handleFollowWeather}
                            className="shrink-0 rounded-md border border-white/70 bg-white/80 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                          >
                            跟随天气
                          </button>
                        </div>
                      ) : (
                        <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
                          当前跟随天气自动切换。
                        </p>
                      )}
                    </div>
                  </div>
                </>
              ) : null}

              {tab === 'environment' ? (
                <EnvironmentSection themeColor={safeThemeColor} />
              ) : null}

              {tab === 'voice' ? <VoiceSection themeColor={safeThemeColor} /> : null}

              {tab === 'services' ? (
                <ServicesSection themeColor={safeThemeColor} active={open && tab === 'services'} />
              ) : null}
            </div>

            <footer className="shrink-0 border-t border-white/50 px-5 py-3">
              <p className="text-[10px] leading-relaxed text-ink-faint">
                AI 与视觉配置实时写入本地存储；外部服务凭据经 safeStorage 加密后只留在主进程。
              </p>
            </footer>
          </motion.aside>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
