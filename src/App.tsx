import {
  Camera,
  CameraOff,
  Hand,
  Loader2,
  Moon,
  PieChart as PieChartIcon,
  Settings,
  Sparkles,
  ThumbsUp,
} from 'lucide-react'
import { MotionConfig } from 'framer-motion'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from 'react'
import ChatArea from '@/components/ChatArea'
import type { ChatAreaHandle } from '@/components/ChatArea'
import CharacterSwitcher from '@/components/CharacterSwitcher'
import ConfettiOverlay from '@/components/ConfettiOverlay'
import ErrorBoundary from '@/components/ErrorBoundary'
import Live2DCanvas from '@/components/Live2DCanvas'
import MediaControlBar from '@/components/MediaControlBar'
import NotificationOverlay from '@/components/NotificationOverlay'
import ParticleOverlay from '@/components/ParticleOverlay'
import QuickInputBar from '@/components/QuickInputBar'
import TodayPanel from '@/components/TodayPanel'
import ToastHost from '@/components/ToastHost'
import { HAND_GESTURE_LABELS } from '@/core/gestureTypes'
import { useChatPipeline } from '@/hooks/useChatPipeline'
import { useSystemIntegration } from '@/hooks/useSystemIntegration'
import { dismissOverlay, pushOverlay } from '@/core/overlayQueue'
import { resolveUiAccent } from '@/core/uiTheme'
import { useAppStore } from '@/store/useAppStore'
import type { SettingsTabId } from '@/components/settings/settingsNav'

/**
 * 大组件按需加载（Sprint 8.2）。
 *
 * - SettingsPanel：framer-motion + 多个设置分区，首屏用不到；
 * - ExpenseChart：recharts + d3 依赖树很大，只有点「财务图表」才需要；
 * - ThreeCanvas：three / three-vrm / three-stdlib 体积最大，且只在 3D 模式用。
 */
const SettingsPanel = lazy(() => import('@/components/SettingsPanel'))
const ExpenseChart = lazy(() => import('@/components/ExpenseChart'))
const ThreeCanvas = lazy(() => import('@/components/ThreeCanvas'))

interface LazyFallbackProps {
  label: string
  /** drawer：右侧抽屉占位；dialog：居中轻提示 */
  variant: 'drawer' | 'dialog'
}

/**
 * 懒加载占位：只有旋转圆圈 + 文案，不能引入任何额外依赖。
 */
function LazyFallback({ label, variant }: LazyFallbackProps): ReactElement {
  if (variant === 'drawer') {
    return (
      <div className="fixed inset-0 z-40 flex justify-end" role="status" aria-live="polite">
        <div className="absolute inset-0 bg-ink/20 backdrop-blur-sm" />
        <div className="relative my-4 mr-4 flex w-[min(430px,92vw)] items-start justify-center rounded-l-3xl border border-white/60 bg-white/80 pt-24 shadow-2xl backdrop-blur-xl">
          <span className="flex items-center gap-2 rounded-full border border-white/60 bg-white/70 px-4 py-2 text-xs tracking-wider text-ink-soft">
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            {label}
          </span>
        </div>
      </div>
    )
  }

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[55] flex items-center justify-center"
      role="status"
      aria-live="polite"
    >
      <span className="flex items-center gap-2 rounded-full border border-white/50 bg-white/80 px-4 py-2 text-xs tracking-wider text-ink-soft shadow-glass backdrop-blur-md">
        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
        {label}
      </span>
    </div>
  )
}

/**
 * UI 壳层（Sprint 1.0 重构）。
 *
 * App 只负责：
 * - 读取 store 里的布局/语音配置；
 * - 拼装 Live2D / 3D / 聊天 / 设置 / 图表 / Toast；
 * - 管理纯 UI 的开关与懒加载挂载标记。
 *
 * 业务逻辑全部在三个 Hook 里：
 * useChatPipeline（对话 / TTS / 语音引擎 / 插件 / 记忆）、
 * useSystemIntegration（IPC / 休眠 / 心跳 / LAN / 摄像头 / 手势）、
 * useMediaPlayback（系统媒体）。
 */
export default function App(): ReactElement {
  const layout = useAppStore((state) => state.layout)
  const { ratio, themeColor, backgroundImage, backgroundType, particle } = layout

  const voice = useAppStore((state) => state.voice)
  const voiceModel = useAppStore((state) => state.voiceModel)
  const cameraTrack = useAppStore((state) => state.model.cameraTrack)
  const mouseTrack = useAppStore((state) => state.model.mouseTrack)
  const renderMode = useAppStore((state) => state.model.renderMode)
  const weatherSuggestion = useAppStore((state) => state.weatherSuggestion)
  const expensePanelOpen = useAppStore((state) => state.expensePanelOpen)
  const setExpensePanelOpen = useAppStore((state) => state.setExpensePanelOpen)
  const openExpensePanel = useAppStore((state) => state.openExpensePanel)

  useEffect(() => {
    document.documentElement.style.setProperty(
      '--ui-accent',
      resolveUiAccent(themeColor),
    )
  }, [themeColor])

  const {
    messages,
    isGenerating,
    streamingMessageId,
    addSystemMessage,
    appendAssistantMessage,
    submitUserInput,
    handleSendMessage,
    handleToggleVoice,
    handleOpenVoiceModelDir,
    handleBargeIn,
    stopGeneration,
    cancelFocus,
    submitQuickLocalCommand,
    undoReceipt,
    handleReceiptAction,
    handleLive2DInteraction,
  } = useChatPipeline()

  const {
    sleeping,
    backgroundVideoRef,
    cameraNotice,
    gestureNotice,
    handleToggleCameraTrack,
    handleCameraTrackError,
    handleGestureDetected,
  } = useSystemIntegration({
    isGenerating,
    addSystemMessage,
    appendAssistantMessage,
    submitUserInput,
    backgroundType,
    backgroundImage,
  })

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)
  /** 打开设置时请求定位的分类（例如错误卡片的“打开设置” → AI 引擎） */
  const [settingsRequestedTab, setSettingsRequestedTab] = useState<SettingsTabId | null>(null)
  /**
   * 懒加载组件的「是否已挂载过」标记。
   * 关闭时需要组件仍在树上才能播放 AnimatePresence 退出动画。
   */
  const [settingsMounted, setSettingsMounted] = useState<boolean>(false)
  const [expenseMounted, setExpenseMounted] = useState<boolean>(false)
  const chatAreaRef = useRef<ChatAreaHandle | null>(null)
  const [quickInputOpen, setQuickInputOpen] = useState<boolean>(false)
  const [quickInputSeed, setQuickInputSeed] = useState<string>('')
  const [composerFooterHeight, setComposerFooterHeight] = useState<number>(96)

  // 财务图表：首次打开才挂载懒加载组件（AI 的 show_expenses 也会把 open 置 true）
  useEffect(() => {
    if (expensePanelOpen) {
      setExpenseMounted(true)
    }
  }, [expensePanelOpen])

  // 用 useCallback 固定引用：SettingsPanel 的 Esc 监听依赖 onClose
  const handleCloseSettings = useCallback((): void => {
    setSettingsOpen(false)
    setSettingsRequestedTab(null)
  }, [])

  const handleOpenQuickInput = useCallback((seed: string): void => {
    useAppStore.getState().markActiveInteraction()
    setQuickInputSeed(seed)
    setQuickInputOpen(true)
  }, [])

  const handleCloseQuickInput = useCallback((): void => {
    setQuickInputOpen(false)
  }, [])

  const handleQuickSubmit = (text: string): void => {
    setQuickInputOpen(false)
    useAppStore.getState().markActiveInteraction()
    const trimmed = text.trim()
    if (trimmed.length === 0) {
      return
    }
    // 让聊天流、回执或未命中写回的输入框立即可见，不被设置/财务弹层挡住。
    handleCloseSettings()
    setExpensePanelOpen(false)
    void submitQuickLocalCommand(trimmed).then((handled) => {
      if (!handled) {
        chatAreaRef.current?.replaceDraftAndFocus(trimmed)
      }
    })
  }

  const handleComposerFooterHeightChange = useCallback((height: number): void => {
    setComposerFooterHeight((previous) => (previous === height ? previous : height))
  }, [])

  /** 打开设置：先挂载懒加载组件，Suspense 会立即显示抽屉占位 */
  const handleOpenSettings = useCallback((requestedTab?: SettingsTabId): void => {
    setSettingsMounted(true)
    setSettingsRequestedTab(requestedTab ?? null)
    setSettingsOpen(true)
  }, [])

  /** 用户在天气 Toast 里确认切换：应用建议类型，并恢复天气自动跟随 */
  const handleAcceptWeatherSuggestion = useCallback((): void => {
    const state = useAppStore.getState()
    const suggestion = state.weatherSuggestion
    if (suggestion === null) {
      return
    }
    state.updateLayout({
      particle: {
        ...state.layout.particle,
        type: suggestion.type,
        isManualOverride: false,
      },
    })
    state.setWeatherSuggestion(null)
  }, [])

  const handleCloseExpensePanel = useCallback((): void => {
    setExpensePanelOpen(false)
  }, [setExpensePanelOpen])

  // 天气建议不属于聊天流：改由左下角浮层承载，带确认动作。
  useEffect(() => {
    if (weatherSuggestion === null) {
      return
    }
    const suggestion = weatherSuggestion
    const overlayId = 'weather-suggestion'
    const dismissIfCurrent = (): void => {
      const state = useAppStore.getState()
      if (state.weatherSuggestion === suggestion) {
        state.setWeatherSuggestion(null)
      }
    }
    pushOverlay({
      id: overlayId,
      kind: 'weather',
      title: '天气变化',
      detail: suggestion.message,
      tone: 'warning',
      dismissible: true,
      actions: [
        {
          id: 'accept',
          label: '切换',
          tone: 'primary',
          onSelect: handleAcceptWeatherSuggestion,
        },
        { id: 'dismiss', label: '保持当前', onSelect: dismissIfCurrent },
      ],
      onDismiss: dismissIfCurrent,
    })
    return () => {
      dismissOverlay(overlayId)
    }
  }, [weatherSuggestion, handleAcceptWeatherSuggestion])

  // 全局快捷键：主进程先显示/聚焦主窗口，再通知这里打开 overlay
  useEffect(() => {
    const bridge = window.electronAPI
    if (bridge === undefined) {
      return
    }
    return bridge.desktop.onQuickInputOpen(() => {
      handleOpenQuickInput('')
    })
  }, [handleOpenQuickInput])

  return (
    <MotionConfig reducedMotion="user">
    <div className="relative flex h-screen w-screen overflow-hidden bg-transparent">
      {/* ============ 背景层：给右侧毛玻璃提供可采样的内容 ============ */}
      <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
        {/* 兜底层：无论有没有自定义背景，都保留记忆大厅的渐变底色，
            这样视频加载失败 / 图片 403 时也不会露出一块死白 */}
        <div
          className="absolute inset-0 h-full w-full"
          style={{
            backgroundColor: 'rgba(212, 231, 252, 0.38)',
            backgroundImage: [
              `radial-gradient(circle at 20% 38%, ${themeColor}4d 0%, transparent 56%)`,
              'radial-gradient(circle at 82% 72%, rgba(142, 212, 255, 0.42) 0%, transparent 54%)',
            ].join(', '),
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
          }}
        />

        {/* 自定义图片背景：空字符串时不渲染 url()，避免非法 CSS */}
        {backgroundType === 'image' && backgroundImage !== '' ? (
          <div
            className="absolute inset-0 h-full w-full bg-cover bg-center bg-no-repeat"
            style={{ backgroundImage: `url("${backgroundImage}")` }}
          />
        ) : null}

        {/* 自定义视频背景：muted + playsInline 是自动播放的前提 */}
        {backgroundType === 'video' && backgroundImage !== '' ? (
          <video
            key={backgroundImage}
            ref={backgroundVideoRef}
            src={backgroundImage}
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : null}
      </div>

      {/* ============ 左侧：Live2D 舞台 ============ */}
      <section
        style={{ width: `${ratio * 100}%` }}
        className="relative z-10 h-full shrink-0 overflow-hidden"
      >
        {/* 无边框窗口拖拽热区：只覆盖左侧舞台顶部，不遮挡右侧可交互控件 */}
        <div className="app-drag absolute inset-x-0 top-0 z-30 h-10" />

        {renderMode === '3d' ? (
          <ErrorBoundary section="3D 渲染画布" variant="panel">
            <Suspense
              fallback={
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="rounded-full border border-white/40 bg-white/50 px-4 py-1.5 text-xs tracking-wider text-ink-soft backdrop-blur-sm">
                    正在加载 3D 引擎…
                  </span>
                </div>
              }
            >
              <ThreeCanvas
                onCameraTrackError={handleCameraTrackError}
                onInteraction={handleLive2DInteraction}
              />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <ErrorBoundary section="Live2D 渲染画布" variant="panel">
            <Live2DCanvas
              onInteraction={handleLive2DInteraction}
              onCameraTrackError={handleCameraTrackError}
              onGestureDetected={handleGestureDetected}
            />
          </ErrorBoundary>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center">
          <span className="rounded-full border border-white/40 bg-white/50 px-3 py-1 text-[11px] tracking-wider text-ink-soft backdrop-blur-sm">
            {isGenerating
              ? 'AI 正在思考…'
              : renderMode === '3d'
                ? `3D · ${
                    cameraTrack
                      ? '摄像头视线追踪中'
                      : mouseTrack
                        ? '鼠标视线跟随'
                        : '视线保持正前方'
                  }`
                : 'PixiJS 画布已挂载'}
          </span>
        </div>

        {/* 左下角状态胶囊：Sprint 7.1 已接 system-sleep / system-wake */}
        <div className="absolute bottom-5 left-5 z-10 flex items-center gap-2 rounded-full border border-white/60 bg-white/60 px-3 py-1.5 backdrop-blur-sm">
          <Moon
            className={`h-3.5 w-3.5 ${sleeping ? 'text-halo-600' : 'text-ink-faint'}`}
            strokeWidth={2}
          />
          <span className="text-[11px] text-ink-soft">
            {sleeping ? '休眠中 · 渲染已暂停' : '待机中 · 空闲 5 分钟自动休眠'}
          </span>
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              sleeping ? 'animate-pulse bg-halo-500' : 'bg-emerald-500'
            }`}
          />
        </div>
      </section>

      {/* 粒子层：background 靠 z-[5] 留在模型后面，foreground 用 z-[15] 压在模型之上、
          对话面板（z-20）之下；pointer-events-none 不挡交互 */}
      <ParticleOverlay config={particle} />
      <ConfettiOverlay />

      {/* ============ 右侧：毛玻璃对话面板 ============ */}
      <section className="relative z-20 flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-l-3xl border-l border-white/50 bg-white/70 shadow-2xl backdrop-blur-xl">
        <header className="flex shrink-0 items-center gap-3 border-b border-white/50 px-6 pb-4 pt-5">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl shadow-card"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-5 w-5 text-white" strokeWidth={1.8} />
          </div>

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold tracking-wide text-ink">AI 管家</p>
            <p className="mt-0.5 truncate text-[11px] text-ink-faint">
              {isGenerating ? '正在回复…' : '在线'} · 左右 {(ratio * 100).toFixed(0)} :{' '}
              {((1 - ratio) * 100).toFixed(0)}
            </p>
          </div>

          <CharacterSwitcher />

          <button
            type="button"
            aria-label="财务图表"
            title="查看财务图表"
            onClick={() => {
              openExpensePanel()
            }}
            className="app-no-drag flex h-9 w-9 items-center justify-center rounded-xl border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
          >
            <PieChartIcon className="h-4 w-4" strokeWidth={2} />
          </button>

          {/* 摄像头快捷开关：高亮 = 追踪中；置灰 = 已关闭 */}
          <button
            type="button"
            aria-label={cameraTrack ? '关闭摄像头视线追踪' : '开启摄像头视线追踪'}
            aria-pressed={cameraTrack}
            title={
              cameraTrack
                ? '摄像头视线追踪中 · 点击关闭'
                : '开启摄像头视线追踪（首次需要摄像头权限）'
            }
            onClick={handleToggleCameraTrack}
            className={`app-no-drag relative flex h-9 w-9 items-center justify-center rounded-xl border transition-colors ${
              cameraTrack
                ? 'border-transparent text-white shadow-md'
                : 'border-white/60 bg-white/50 text-ink-soft hover:bg-white/80'
            }`}
            style={cameraTrack ? { backgroundColor: themeColor } : undefined}
          >
            {cameraTrack ? (
              <Camera className="h-4 w-4" strokeWidth={2} />
            ) : (
              <CameraOff className="h-4 w-4" strokeWidth={2} />
            )}
            {cameraTrack ? (
              <span
                aria-hidden
                className="absolute -right-0.5 -top-0.5 h-2 w-2 animate-pulse rounded-full bg-emerald-400 ring-2 ring-white"
              />
            ) : null}
          </button>

          <button
            type="button"
            aria-label="设置"
            title="打开设置"
            onClick={() => {
              handleOpenSettings()
            }}
            className="app-no-drag flex h-9 w-9 items-center justify-center rounded-xl border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
          >
            <Settings className="h-4 w-4" strokeWidth={2} />
          </button>
        </header>

        <TodayPanel
          themeColor={themeColor}
          onOpenQuickInput={handleOpenQuickInput}
          onRunLocalCommand={(text) => {
            void submitQuickLocalCommand(text)
          }}
          onCancelFocus={() => {
            void cancelFocus()
          }}
        />

        {/* 系统媒体控制条（Sprint 8.4）：无媒体/非 Windows 时组件自己返回 null */}
        <MediaControlBar />

        <ChatArea
          ref={chatAreaRef}
          messages={messages}
          onSendMessage={handleSendMessage}
          isGenerating={isGenerating}
          streamingMessageId={streamingMessageId}
          onComposerFooterHeightChange={handleComposerFooterHeightChange}
          voiceEnabled={voice.enabled}
          voiceState={voice.state}
          voiceInterim={voice.interim}
          voiceError={voice.error}
          voiceEngineLabel={voiceModel.sttEngine === 'offline' ? '离线引擎' : '在线引擎'}
          onToggleVoice={handleToggleVoice}
          // 只有离线引擎的错误才可能和「模型没放好」有关；在线引擎报错时给了这个
          // 按钮反而误导（用户会去翻模型目录，而问题在网络）
          onOpenModelDir={voiceModel.sttEngine === 'offline' ? handleOpenVoiceModelDir : undefined}
          onBargeIn={handleBargeIn}
          onStopGeneration={stopGeneration}
          onOpenSettings={() => {
            handleOpenSettings('ai')
          }}
          onUndoReceipt={(receiptId) => {
            void undoReceipt(receiptId)
          }}
          onReceiptAction={(receiptId, actionId) => {
            void handleReceiptAction(receiptId, actionId)
          }}
        />
      </section>

      {/* 设置抽屉：首次打开才下载并挂载对应 chunk；加载期间显示同尺寸的抽屉占位。
          已挂载后不再卸载，保证 AnimatePresence 的退出动画与面板内部状态不丢。 */}
      {settingsMounted ? (
        <ErrorBoundary section="设置面板" variant="panel">
          <Suspense fallback={<LazyFallback label="正在加载设置面板…" variant="drawer" />}>
            <SettingsPanel
              open={settingsOpen}
              onClose={handleCloseSettings}
              requestedTab={settingsRequestedTab}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 财务图表：z-50 居中弹层；关闭后 DOM 移除，不影响 Live2D 的鼠标跟随。
          recharts 的自动尺寸计算在极端窗口尺寸下可能抛错，单独兜一层，
          避免一张图表把整个对话界面一起带走。首次打开前不挂载，省下 recharts 首包。 */}
      {expenseMounted ? (
        <ErrorBoundary section="财务图表面板" variant="panel">
          <Suspense fallback={<LazyFallback label="正在加载财务图表…" variant="dialog" />}>
            <ExpenseChart open={expensePanelOpen} onClose={handleCloseExpensePanel} />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 左下角浮层：只承载非聊天流的即时提示；聊天回执仍在 ChatArea 内 */}
      <NotificationOverlay />

      {/* 摄像头异常 Toast：开关已经自动回滚，这里只解释「为什么关了」 */}
      {cameraNotice !== null ? (
        <div
          role="status"
          aria-live="assertive"
          className="pointer-events-none fixed left-1/2 top-6 z-[60] flex max-w-[min(560px,86vw)] -translate-x-1/2 items-start gap-2 rounded-2xl border border-rose-200/80 bg-rose-50/95 px-4 py-2.5 text-[12px] leading-relaxed text-rose-700 shadow-xl backdrop-blur-sm"
        >
          <CameraOff className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
          <span>{cameraNotice}</span>
        </div>
      ) : null}

      {/* 摄像头手势识别提示：屏幕右下角的小徽标，2.4 秒自动消失 */}
      {gestureNotice !== null ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-24 right-6 z-[70] flex items-center gap-2 rounded-2xl border border-halo-300/70 bg-white/90 px-3 py-2 shadow-xl backdrop-blur-md"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-halo-100 text-halo-700">
            {gestureNotice.kind === 'thumbs_up' ? (
              <ThumbsUp className="h-3.5 w-3.5" strokeWidth={2} />
            ) : gestureNotice.kind === 'open_palm' ? (
              <Hand className="h-3.5 w-3.5" strokeWidth={2} />
            ) : (
              <Sparkles className="h-3.5 w-3.5" strokeWidth={2} />
            )}
          </span>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold leading-tight text-ink">
              识别到{HAND_GESTURE_LABELS[gestureNotice.kind]}
            </p>
            <p className="mt-0.5 text-[10px] leading-tight text-ink-faint">
              置信度 {Math.round(gestureNotice.score * 100)}%
            </p>
          </div>
        </div>
      ) : null}

      <ToastHost bottomOffset={composerFooterHeight} />

      <QuickInputBar
        open={quickInputOpen}
        initialText={quickInputSeed}
        themeColor={themeColor}
        onClose={handleCloseQuickInput}
        onSubmit={handleQuickSubmit}
      />
    </div>
    </MotionConfig>
  )
}
