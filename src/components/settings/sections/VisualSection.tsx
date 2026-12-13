import { Camera, Image as ImageIcon, Loader2, MousePointer2, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import { particleEffectForWeather } from '@/core/weatherState'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useAppStore } from '@/store/useAppStore'
import type { BackgroundType, ParticleLayer, ParticleType, RenderMode } from '@/store/useAppStore'
import { HighlightField } from '../SettingsSearchContext'
import {
  DebouncedRangeField,
  INPUT_CLASS,
  SettingField,
  SettingsSubCard,
  SettingsToggle,
} from '../SettingsUi'
import type { SettingsSectionProps } from '../settingsTypes'

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

const PARTICLE_TYPES: ReadonlyArray<ParticleType> = ['none', 'sakura', 'star', 'rain', 'snow']

const PARTICLE_LABELS: Record<ParticleType, string> = {
  none: '无',
  sakura: '樱花飘落',
  star: '星尘上升',
  rain: '雨丝',
  snow: '雪花',
}

function isParticleType(value: string): value is ParticleType {
  return PARTICLE_TYPES.some((type) => type === value)
}

function isBackgroundType(value: string): value is BackgroundType {
  return value === 'image' || value === 'video' || value === 'none'
}

function isParticleLayer(value: string): value is ParticleLayer {
  return value === 'background' || value === 'foreground'
}

/**
 * 界面与视觉设置。
 *
 * 2D / 3D、分栏、主题色、背景、粒子与视线追踪都在这里。
 * 所有滑块 / 文本输入都走 300ms 防抖；只有「切换渲染引擎」「开关」这类
 * 离散操作才立即写 store —— 它们没有高频输入问题，延迟反而会让用户困惑。
 */
export default function VisualSection(_props: SettingsSectionProps): ReactElement {
  const ratio = useAppStore((state) => state.layout.ratio)
  const rawThemeColor = useAppStore((state) => state.layout.themeColor)
  const backgroundImage = useAppStore((state) => state.layout.backgroundImage)
  const backgroundType = useAppStore((state) => state.layout.backgroundType)
  const particleType = useAppStore((state) => state.layout.particle.type)
  const particleCount = useAppStore((state) => state.layout.particle.count)
  const particleSpeed = useAppStore((state) => state.layout.particle.speed)
  const particleLayer = useAppStore((state) => state.layout.particle.layer)
  const particleIsManualOverride = useAppStore((state) => state.layout.particle.isManualOverride)
  const renderMode = useAppStore((state) => state.model.renderMode)
  const model3DPath = useAppStore((state) => state.model.model3DPath)
  const model3DAnimPath = useAppStore((state) => state.model.model3DAnimPath)
  const cameraTrack = useAppStore((state) => state.model.cameraTrack)
  const mouseTrack = useAppStore((state) => state.model.mouseTrack)
  const updateLayout = useAppStore((state) => state.updateLayout)
  const updateModel = useAppStore((state) => state.updateModel)
  const setWeatherSuggestion = useAppStore((state) => state.setWeatherSuggestion)

  const safeThemeColor = HEX_COLOR_PATTERN.test(rawThemeColor) ? rawThemeColor : '#4f46e5'

  const themeColorField = useDebouncedField<string>(safeThemeColor, (next) => {
    updateLayout({ themeColor: next })
  })
  const backgroundImageField = useDebouncedField<string>(backgroundImage, (next) => {
    updateLayout({ backgroundImage: next })
  })
  const model3DPathField = useDebouncedField<string>(model3DPath, (next) => {
    updateModel({ model3DPath: next.trim() })
  })
  const model3DAnimPathField = useDebouncedField<string>(model3DAnimPath, (next) => {
    updateModel({ model3DAnimPath: next.trim() })
  })

  const [pickingMedia, setPickingMedia] = useState<boolean>(false)
  const [backgroundHint, setBackgroundHint] = useState<string>('')

  const pending =
    themeColorField.pending ||
    backgroundImageField.pending ||
    model3DPathField.pending ||
    model3DAnimPathField.pending

  const handleRenderModeChange = (next: RenderMode): void => {
    updateModel({ renderMode: next })
  }

  const handleBackgroundTypeChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (isBackgroundType(next)) {
      updateLayout({ backgroundType: next })
    }
  }

  const handleParticleTypeChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (!isParticleType(next)) {
      return
    }
    const current = useAppStore.getState().layout.particle
    // 用户手动改类型 = 明确接管；天气以后只提示，不直接覆盖
    updateLayout({
      particle: { ...current, type: next, isManualOverride: true },
    })
    setWeatherSuggestion(null)
  }

  const handleParticleLayerChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    if (!isParticleLayer(next)) {
      return
    }
    const current = useAppStore.getState().layout.particle
    updateLayout({ particle: { ...current, layer: next } })
  }

  const handleFollowWeather = (): void => {
    const state = useAppStore.getState()
    updateLayout({
      particle: {
        ...state.layout.particle,
        type: particleEffectForWeather(state.environment.currentWeather),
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
        return
      }
      // 文件选择器写入的不是「键入值」：直接替换草稿并立即落库，
      // 避免用户之前输入的 URL 在 300ms 后把选择结果覆盖掉。
      backgroundImageField.replace(selection.url)
      updateLayout({ backgroundImage: selection.url, backgroundType: selection.kind })
      setBackgroundHint(`已选择：${selection.fileName}`)
    } catch (error: unknown) {
      setBackgroundHint(`选择失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPickingMedia(false)
    }
  }

  const handleClearBackground = (): void => {
    backgroundImageField.replace('')
    updateLayout({ backgroundImage: '', backgroundType: 'none' })
    setBackgroundHint('已清空背景，恢复默认渐变')
  }

  return (
    <div className="space-y-5">
      <SettingsSubCard
        title="渲染引擎"
        description="2D 与 3D 画布互斥挂载，切换后立即生效；同一时间只运行一套渲染循环。"
      >
        <SettingField
          fieldId="visual-render-mode"
          label="当前模式"
          hint="Live2D 适合立绘模型；3D 模式加载 VRM / glTF，显存占用更高。"
        >
          <div role="radiogroup" aria-label="渲染引擎" className="grid grid-cols-2 gap-2">
            {(
              [
                { value: 'live2d', label: 'Live2D 模式', hint: '2D 模型' },
                { value: '3d', label: '3D (VRM) 模式', hint: 'VRM / glTF' },
              ] as ReadonlyArray<{ value: RenderMode; label: string; hint: string }>
            ).map((option) => {
              const selected = renderMode === option.value
              return (
                <label
                  key={option.value}
                  className={`flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2 transition-colors ${
                    selected
                      ? 'text-ink shadow-card'
                      : 'border-white/70 bg-white/55 text-ink-soft hover:bg-white/80'
                  }`}
                  style={
                    selected
                      ? {
                          borderColor: safeThemeColor,
                          backgroundColor: `${safeThemeColor}14`,
                        }
                      : undefined
                  }
                >
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <input
                      type="radio"
                      name="settings-render-mode"
                      value={option.value}
                      checked={selected}
                      onChange={() => {
                        handleRenderModeChange(option.value)
                      }}
                      className="h-3.5 w-3.5 shrink-0 cursor-pointer"
                      style={{ accentColor: safeThemeColor }}
                    />
                    {option.label}
                  </span>
                  <span className="pl-5 text-[10px] text-ink-faint">{option.hint}</span>
                </label>
              )
            })}
          </div>
        </SettingField>

        {renderMode === '3d' ? (
          <>
            <SettingField
              fieldId="visual-model3d-path"
              label="3D 模型路径"
              htmlFor="settings-model3d-path"
              hint="默认 /models3d/avatar.vrm；也可以填 app:// 或 http(s) 直链。停止输入 300ms 后生效；路径错误时 3D 画布会显示红色提示，不会白屏。"
            >
              <input
                id="settings-model3d-path"
                type="text"
                value={model3DPathField.value}
                onChange={(event) => {
                  model3DPathField.setValue(event.target.value)
                }}
                onBlur={model3DPathField.flush}
                placeholder="/models3d/avatar.vrm"
                spellCheck={false}
                className={`${INPUT_CLASS} font-mono text-xs`}
              />
            </SettingField>

            <SettingField
              fieldId="visual-model3d-anim"
              label="3D 动作路径 (FBX)"
              htmlFor="settings-model3d-anim-path"
              hint="Idle 为程序化呼吸动作；这里配置 Happy / TapHead 使用的 Mixamo FBX。"
            >
              <input
                id="settings-model3d-anim-path"
                type="text"
                value={model3DAnimPathField.value}
                onChange={(event) => {
                  model3DAnimPathField.setValue(event.target.value)
                }}
                onBlur={model3DAnimPathField.flush}
                placeholder="/models3d/anims/left-block.fbx"
                spellCheck={false}
                className={`${INPUT_CLASS} font-mono text-xs`}
              />
            </SettingField>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  void window.play3DMotion?.('Idle')
                }}
                className="flex-1 rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white/90"
              >
                测试待机 Idle
              </button>
              <button
                type="button"
                onClick={() => {
                  void window.play3DMotion?.('Happy')
                }}
                className="flex-1 rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white/90"
              >
                测试动作 Happy
              </button>
            </div>
          </>
        ) : null}
      </SettingsSubCard>

      <SettingsSubCard title="布局与主题">
        <DebouncedRangeField
          fieldId="visual-ratio"
          label="分栏比例"
          htmlFor="settings-ratio"
          hint="拖动时左侧画布会通过 ResizeObserver 实时重排，模型保持居中。"
          value={ratio}
          min={0.3}
          max={0.7}
          step={0.05}
          onCommit={(next) => {
            updateLayout({ ratio: next })
          }}
          formatValue={(next) => {
            const percent = Math.round(next * 100)
            return `左 ${String(percent)}% / 右 ${String(100 - percent)}%`
          }}
        />

        <SettingField
          fieldId="visual-theme-color"
          label="主题色"
          htmlFor="settings-theme-color"
          hint="影响按钮、气泡、光晕与导航高亮；取色器拖动同样有 300ms 防抖。"
        >
          <div className="flex items-center gap-3">
            <input
              id="settings-theme-color"
              type="color"
              value={safeThemeColor}
              onChange={(event) => {
                themeColorField.setValue(event.target.value)
              }}
              onBlur={themeColorField.flush}
              className="h-9 w-14 shrink-0 cursor-pointer rounded-lg border border-white/70 bg-white/70 p-0.5"
            />
            <span className="font-mono text-xs text-ink-soft">{themeColorField.value}</span>
          </div>
        </SettingField>
      </SettingsSubCard>

      <SettingsSubCard
        title="视线追踪"
        description="摄像头优先级最高：开启后由摄像头接管视线，鼠标跟随自动暂停；关闭摄像头后按鼠标开关恢复。"
      >
        <HighlightField fieldId="visual-camera-track">
          <div className="flex items-center justify-between gap-3 rounded-xl bg-white/55 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Camera
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: cameraTrack ? safeThemeColor : undefined }}
                  strokeWidth={2}
                />
                <span className="truncate text-xs font-medium text-ink">摄像头视线追踪</span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-ink-soft">
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    cameraTrack ? 'animate-pulse bg-emerald-500' : 'bg-ink-faint'
                  }`}
                />
                <span className="truncate">
                  {cameraTrack
                    ? '正在追踪您的视线…'
                    : mouseTrack
                      ? '使用鼠标跟随'
                      : '视线保持正前方'}
                </span>
              </div>
            </div>
            <SettingsToggle
              id="settings-camera-track"
              label="开启摄像头视线追踪"
              checked={cameraTrack}
              accentColor={safeThemeColor}
              onChange={(next) => {
                updateModel({ cameraTrack: next })
              }}
            />
          </div>
        </HighlightField>

        <HighlightField fieldId="visual-mouse-track">
          <div
            className={`flex items-center justify-between gap-3 rounded-xl bg-white/55 px-3 py-2.5 ${
              cameraTrack ? 'opacity-60' : ''
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <MousePointer2
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: !cameraTrack && mouseTrack ? safeThemeColor : undefined }}
                  strokeWidth={2}
                />
                <span className="truncate text-xs font-medium text-ink">鼠标视线跟随</span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-ink-soft">
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    cameraTrack ? 'bg-ink-faint' : mouseTrack ? 'bg-emerald-500' : 'bg-ink-faint'
                  }`}
                />
                <span className="truncate">
                  {cameraTrack
                    ? '已被摄像头追踪接管'
                    : mouseTrack
                      ? '鼠标移动时视线跟随'
                      : '视线保持静止'}
                </span>
              </div>
            </div>
            <SettingsToggle
              id="settings-mouse-track"
              label="鼠标视线跟随"
              checked={mouseTrack}
              disabled={cameraTrack}
              accentColor={safeThemeColor}
              onChange={(next) => {
                updateModel({ mouseTrack: next })
              }}
            />
          </div>
        </HighlightField>

        {cameraTrack ? (
          <p className="rounded-lg bg-emerald-50/80 px-3 py-2 text-[10px] leading-relaxed text-emerald-700">
            摄像头已接管视线：鼠标跟随开关暂时禁用，避免两套坐标同时驱动模型。
          </p>
        ) : null}

        <p className="text-[10px] leading-relaxed text-ink-faint">
          首次开启会申请摄像头权限；拒绝授权、未检测到摄像头或 MediaPipe
          模型加载失败时，开关会自动关闭并提示。画面只在本机内存中处理，不会上传。
        </p>
      </SettingsSubCard>

      <HighlightField fieldId="visual-background">
        <SettingsSubCard title="背景与媒体">
          <SettingField label="背景类型" htmlFor="settings-background-type">
            <select
              id="settings-background-type"
              value={backgroundType}
              onChange={handleBackgroundTypeChange}
              className={`${INPUT_CLASS} cursor-pointer`}
            >
              <option value="image">图片</option>
              <option value="video">视频</option>
              <option value="none">纯色 / 渐变</option>
            </select>
          </SettingField>

          <SettingField
            label="背景地址"
            htmlFor="settings-background-image"
            hint="可粘贴网络图片/视频 URL；本地文件请用下面的按钮选择（走 app:// 协议，不需要 base64）"
          >
            <input
              id="settings-background-image"
              type="text"
              value={backgroundImageField.value}
              onChange={(event) => {
                backgroundImageField.setValue(event.target.value)
              }}
              onBlur={backgroundImageField.flush}
              placeholder="https://example.com/bg.jpg"
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
          </SettingField>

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
        </SettingsSubCard>
      </HighlightField>

      <HighlightField fieldId="visual-particle">
        <SettingsSubCard title="动态粒子">
          <SettingField
            label="粒子类型"
            htmlFor="settings-particle"
            hint="手动修改类型后会锁定粒子，天气变化只弹建议，不再直接覆盖。"
          >
            <select
              id="settings-particle"
              value={particleType}
              onChange={handleParticleTypeChange}
              className={`${INPUT_CLASS} cursor-pointer`}
            >
              {PARTICLE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {PARTICLE_LABELS[type]}
                </option>
              ))}
            </select>
          </SettingField>

          <DebouncedRangeField
            label="粒子密度"
            htmlFor="settings-particle-count"
            hint="0 ~ 200，默认 40。拖动时只增减粒子，Canvas 不会重建，不会闪烁。"
            value={particleCount}
            min={0}
            max={200}
            step={5}
            onCommit={(next) => {
              const current = useAppStore.getState().layout.particle
              updateLayout({
                particle: {
                  ...current,
                  count: Math.min(200, Math.max(0, Math.round(next))),
                },
              })
            }}
          />

          <DebouncedRangeField
            label="粒子速度"
            htmlFor="settings-particle-speed"
            hint="0.2x ~ 3.0x，实时乘到速度和摆动上，不需要重新加载粒子。"
            value={particleSpeed}
            min={0.2}
            max={3}
            step={0.1}
            onCommit={(next) => {
              const current = useAppStore.getState().layout.particle
              updateLayout({
                particle: {
                  ...current,
                  speed: Math.min(3, Math.max(0.2, next)),
                },
              })
            }}
            formatValue={(next) => `${next.toFixed(1)}x`}
          />

          <SettingField label="粒子图层" htmlFor="settings-particle-layer">
            <select
              id="settings-particle-layer"
              value={particleLayer}
              onChange={handleParticleLayerChange}
              className={`${INPUT_CLASS} cursor-pointer`}
            >
              <option value="background">背景层（模型后方）</option>
              <option value="foreground">前景层（模型前方）</option>
            </select>
          </SettingField>

          <div className="rounded-xl bg-white/55 px-3 py-2.5">
            <p className="text-[10px] leading-relaxed text-ink-faint">
              粒子上限 200，系统休眠时会自动暂停。天气同步开启时，雨/雪/晴会联动。
            </p>
            {particleIsManualOverride ? (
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
              <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">当前跟随天气自动切换。</p>
            )}
          </div>
        </SettingsSubCard>
      </HighlightField>

      <p className="flex items-center gap-1.5 text-[10px] text-ink-faint">
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${pending ? 'animate-pulse bg-amber-400' : 'bg-emerald-500'}`}
        />
        {pending ? '正在保存…（停止输入 300ms 后自动写入）' : '输入停止 300ms 后自动保存'}
      </p>
    </div>
  )
}
