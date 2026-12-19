import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, Loader2, RotateCcw, Search, X } from 'lucide-react'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ComponentType, LazyExoticComponent, ReactElement } from 'react'
import ErrorBoundary from '@/components/ErrorBoundary'
import {
  DEFAULT_SETTINGS_DEBOUNCE_MS,
  useDebouncedValue,
} from '@/hooks/useDebouncedValue'
import { useAppStore } from '@/store/useAppStore'
import { SETTINGS_CATEGORIES, SETTINGS_GROUPS } from './settings/settingsNav'
import type { SettingsTabId } from './settings/settingsNav'
import {
  collectMatchedFieldIds,
  countMatchedFields,
  filterVisibleTabs,
  normalizeSearchQuery,
  resolveEffectiveSearchQuery,
  suggestedSearchTerms,
} from './settings/settingsSearch'
import { SettingsSearchProvider } from './settings/SettingsSearchContext'
import { SectionSkeleton, SettingsCard } from './settings/SettingsUi'
import type { SettingsSectionProps } from './settings/settingsTypes'

export interface SettingsPanelProps {
  open: boolean
  onClose: () => void
  /** 打开时按需定位到指定分类（例如错误卡片的“打开设置” → ai） */
  requestedTab?: SettingsTabId | null
}

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/
const DEFAULT_THEME_COLOR = '#4f46e5'
const SEARCH_INPUT_ID = 'settings-search'
/**
 * 重置前等待所有 300ms 防抖任务落盘的时间。
 * 多留 60ms 余量，避免「clear 之后又有待提交的旧值写回来」。
 */
const RESET_FLUSH_WAIT_MS = 360

/**
 * 每个分类都是独立 chunk：
 * - 首次点击某个分类才下载并挂载对应 Section；
 * - 已加载过的 chunk 会被浏览器缓存，再次切换不重复下载；
 * - Suspense fallback 使用固定结构的骨架，避免内容区高度跳变。
 */
type SettingsComponent = ComponentType<SettingsSectionProps>

const SECTION_COMPONENTS: Record<SettingsTabId, LazyExoticComponent<SettingsComponent>> = {
  ai: lazy(() => import('./settings/sections/AiEngineSection')),
  characters: lazy(() => import('./settings/sections/CharacterModelSection')),
  visual: lazy(() => import('./settings/sections/VisualSection')),
  voice: lazy(() => import('@/components/VoiceSection')),
  environment: lazy(() => import('@/components/EnvironmentSection')),
  proactivity: lazy(() => import('./settings/sections/ProactivitySection')),
  desktop: lazy(() => import('./settings/sections/DesktopSection')),
  services: lazy(() => import('@/components/ServicesSection')),
  reminders: lazy(() => import('@/components/RemindersSection')),
  lan: lazy(() => import('@/components/LanRemoteSection')),
  plugins: lazy(() => import('@/components/PluginSection')),
  health: lazy(() => import('@/components/HealthSection')),
  about: lazy(() => import('@/components/AboutSection')),
}

/**
 * 设置面板（企业级重构版）。
 *
 * 结构：
 * - 左侧：搜索 + 分组导航（基础设定 / 交互感知 / 系统与生态 / 关于）；
 * - 右侧：统一 Card 容器 + 懒加载 Section + 底部恢复默认设置；
 * - 搜索：过滤导航分类，右侧按字段 id 高亮命中的表单项；
 * - 状态：面板只订阅 layout.themeColor，各 Section 自己精确订阅所需字段。
 *
 * 业务逻辑（AI 请求、模型加载、语音、插件、局域网遥控）全部保持原样，
 * 这里只负责导航、搜索、懒加载与重置编排。
 */
export default function SettingsPanel({
  open,
  onClose,
  requestedTab = null,
}: SettingsPanelProps): ReactElement {
  const rawThemeColor = useAppStore((state) => state.layout.themeColor)
  const resetStore = useAppStore((state) => state.reset)
  const safeThemeColor = HEX_COLOR_PATTERN.test(rawThemeColor)
    ? rawThemeColor
    : DEFAULT_THEME_COLOR

  const [activeTab, setActiveTab] = useState<SettingsTabId>('ai')
  const [query, setQuery] = useState<string>('')
  const [resetOpen, setResetOpen] = useState<boolean>(false)
  const [resetting, setResetting] = useState<boolean>(false)
  const [resetError, setResetError] = useState<string>('')

  const contentRef = useRef<HTMLDivElement | null>(null)
  const tabBeforeSearchRef = useRef<SettingsTabId>(activeTab)
  const wasSearchingRef = useRef<boolean>(false)

  /**
   * 健康中心等 Section 的「去设置」动作：
   * - 清空搜索，避免目标分类不在当前搜索结果里时被自动跳回；
   * - 同步 search 记忆的 ref，保证清空搜索的恢复逻辑不会覆盖目标分类。
   */
  const handleSelectTab = useCallback((tab: SettingsTabId): void => {
    tabBeforeSearchRef.current = tab
    setActiveTab(tab)
    setQuery('')
  }, [])

  const debouncedQuery = useDebouncedValue(query, DEFAULT_SETTINGS_DEBOUNCE_MS)
  const effectiveQuery = resolveEffectiveSearchQuery(query, debouncedQuery)
  const normalizedQuery = normalizeSearchQuery(effectiveQuery)
  const hasSearch = normalizedQuery.length > 0
  const visibleTabIds = useMemo(() => filterVisibleTabs(normalizedQuery), [normalizedQuery])
  const matchedFieldIds = useMemo(
    () => collectMatchedFieldIds(normalizedQuery),
    [normalizedQuery],
  )
  const visibleGroups = useMemo(
    () =>
      SETTINGS_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((tabId) => visibleTabIds.includes(tabId)),
      })).filter((group) => group.items.length > 0),
    [visibleTabIds],
  )

  const activeMeta = SETTINGS_CATEGORIES[activeTab]
  const ActiveSection = SECTION_COMPONENTS[activeTab]
  const activeMatchCount = countMatchedFields(normalizedQuery, activeMeta)
  const resetSearchMatched = hasSearch && matchedFieldIds.has('about-reset')

  // 搜索时：当前分类不在结果里，就自动跳到第一个命中的分类
  const firstVisibleTab = visibleTabIds[0]
  useEffect(() => {
    if (!hasSearch) {
      return
    }
    if (!visibleTabIds.includes(activeTab) && firstVisibleTab !== undefined) {
      setActiveTab(firstVisibleTab)
    }
  }, [hasSearch, visibleTabIds, activeTab, firstVisibleTab])

  // 进入搜索时记住当前分类，清空搜索框后恢复原状
  useEffect(() => {
    if (hasSearch && !wasSearchingRef.current) {
      tabBeforeSearchRef.current = activeTab
    }
    if (!hasSearch && wasSearchingRef.current) {
      setActiveTab(tabBeforeSearchRef.current)
    }
    wasSearchingRef.current = hasSearch
  }, [hasSearch, activeTab])

  // 切换分类时内容区回到顶部，避免从长页面切到短页面后停在半空
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 })
  }, [activeTab])

  // 每次重新打开都从完整导航开始：上一次的搜索词不应该留在输入框里
  useEffect(() => {
    if (open) {
      setQuery('')
    }
  }, [open])

  // 外部请求定位分类（错误卡片“打开设置” → AI 引擎）；只响应 open/requestedTab 变化，
  // 之后用户仍可自由切换分类，不会被反复拉回。
  useEffect(() => {
    if (!open || requestedTab === null) {
      return
    }
    setActiveTab(requestedTab)
  }, [open, requestedTab])

  // Esc：优先关闭确认框，其次关闭面板
  useEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      if (resetOpen) {
        if (!resetting) {
          setResetOpen(false)
        }
        return
      }
      onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onClose, resetOpen, resetting])

  const handleClearSearch = useCallback((): void => {
    setQuery('')
  }, [])

  const handleConfirmReset = useCallback(async (): Promise<void> => {
    if (resetting) {
      return
    }
    setResetting(true)
    setResetError('')
    try {
      // 先把输入框的 onBlur 与所有待提交的防抖任务放出去：
      // 否则 localStorage.clear() 之后，300ms 定时器仍可能把旧设置写回来。
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, RESET_FLUSH_WAIT_MS)
      })

      // 顺序很重要（Batch A）：
      // 1) 等防抖落盘；2) 清除主进程安全存储中的 API Key；3) 清 localStorage；
      // 4) store 回到默认值；5) 重启。API Key 已不在渲染持久化里，必须单独清主进程。
      const api = window.electronAPI
      if (api !== undefined) {
        const cleared = await api.ai.clearKey()
        if (!cleared.ok) {
          setResetting(false)
          setResetError(cleared.error.message)
          return
        }
      }

      window.localStorage.clear()
      resetStore()

      if (api !== undefined && typeof api.relaunchApp === 'function') {
        const relaunched = await api.relaunchApp()
        if (relaunched) {
          // 主进程会在约 120ms 后 relaunch；这里保持 loading 状态，避免用户重复点击
          return
        }
      }
      // 浏览器环境 / 主进程重启失败：退化为刷新页面，至少让内存状态回到默认值
      window.location.reload()
    } catch (error: unknown) {
      setResetting(false)
      setResetError(error instanceof Error ? error.message : String(error))
    }
  }, [resetStore, resetting])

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
            transition={{ type: 'spring', stiffness: 280, damping: 32 }}
            className="absolute right-0 top-0 flex h-full w-[min(1120px,96vw)] flex-col overflow-hidden rounded-l-3xl border-l border-white/60 bg-white/80 shadow-2xl backdrop-blur-xl"
          >
            <ErrorBoundary section="设置面板" variant="panel">
              <div className="flex h-full min-h-0 flex-col">
                <header className="flex shrink-0 items-center justify-between border-b border-white/50 px-5 py-4">
                  <div className="min-w-0">
                    <h2 id="settings-title" className="text-sm font-semibold tracking-wide text-ink">
                      设置中心
                    </h2>
                    <p className="mt-0.5 text-[10px] text-ink-faint">
                      修改即生效 · 输入停止 300ms 后写入本地存储
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭设置"
                    onClick={onClose}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
                  >
                    <X className="h-4 w-4" strokeWidth={2} />
                  </button>
                </header>

                <div className="flex min-h-0 flex-1">
                  {/* ================= 左侧导航 ================= */}
                  <nav
                    aria-label="设置分类"
                    className="flex w-[208px] shrink-0 flex-col border-r border-white/50 bg-white/35 md:w-[248px]"
                  >
                    <div className="shrink-0 p-3">
                      <div className="relative">
                        <Search
                          aria-hidden
                          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint"
                          strokeWidth={2}
                        />
                        <input
                          id={SEARCH_INPUT_ID}
                          type="text"
                          value={query}
                          onChange={(event) => {
                            setQuery(event.target.value)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape' && query.length > 0) {
                              event.stopPropagation()
                              handleClearSearch()
                            }
                          }}
                          placeholder="搜索设置…"
                          aria-label="搜索设置"
                          spellCheck={false}
                          autoComplete="off"
                          className="w-full rounded-xl border border-white/70 bg-white/75 py-2 pl-8 pr-8 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/90"
                        />
                        {query.length > 0 ? (
                          <button
                            type="button"
                            aria-label="清空搜索"
                            onClick={handleClearSearch}
                            className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-white/80 hover:text-ink-soft"
                          >
                            <X className="h-3 w-3" strokeWidth={2} />
                          </button>
                        ) : null}
                      </div>
                      <p className="mt-1.5 text-[9px] leading-relaxed text-ink-faint">
                        {hasSearch
                          ? `${String(visibleTabIds.length)} 个分类 · ${String(matchedFieldIds.size)} 个字段`
                          : '支持 API / 麦克风 / 模型路径 等关键词'}
                      </p>
                    </div>

                    <div className="settings-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                      {visibleGroups.map((group) => (
                        <div key={group.id} className="mb-3">
                          <p className="px-2 py-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-ink-faint">
                            {group.label}
                          </p>
                          <div className="space-y-0.5">
                            {group.items.map((tabId) => {
                              const meta = SETTINGS_CATEGORIES[tabId]
                              const Icon = meta.icon
                              const active = tabId === activeTab
                              const fieldCount = hasSearch
                                ? countMatchedFields(normalizedQuery, meta)
                                : 0
                              return (
                                <button
                                  key={tabId}
                                  type="button"
                                  aria-current={active ? 'page' : undefined}
                                  onClick={() => {
                                    setActiveTab(tabId)
                                  }}
                                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[11px] font-medium tracking-wide transition-colors ${
                                    active
                                      ? 'text-ink shadow-card'
                                      : 'text-ink-soft hover:bg-white/60'
                                  }`}
                                  style={
                                    active
                                      ? {
                                          backgroundColor: `${safeThemeColor}1f`,
                                          boxShadow: `inset 0 0 0 1px ${safeThemeColor}3d`,
                                        }
                                      : undefined
                                  }
                                >
                                  <Icon
                                    className="h-4 w-4 shrink-0"
                                    style={{ color: active ? safeThemeColor : undefined }}
                                    strokeWidth={1.9}
                                  />
                                  <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                                  {hasSearch && fieldCount > 0 ? (
                                    <span className="shrink-0 rounded-full bg-white/70 px-1.5 py-0.5 text-[9px] text-ink-faint">
                                      {fieldCount}
                                    </span>
                                  ) : null}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      ))}

                      {visibleGroups.length === 0 ? (
                        <div className="px-2 py-6 text-center">
                          <p className="text-[11px] font-medium text-ink-soft">没有匹配的分类</p>
                          <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
                            试试更短的关键词，或清空搜索框。
                          </p>
                          <button
                            type="button"
                            onClick={handleClearSearch}
                            className="mt-2 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                          >
                            清空搜索
                          </button>
                        </div>
                      ) : null}
                    </div>

                    <div className="shrink-0 border-t border-white/40 px-3 py-2 text-[9px] leading-relaxed text-ink-faint">
                      分类会按需加载，未打开前不发起 IPC。
                    </div>
                  </nav>

                  {/* ================= 右侧内容 ================= */}
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="shrink-0 border-b border-white/50 px-6 py-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                              style={{ backgroundColor: `${safeThemeColor}1f`, color: safeThemeColor }}
                            >
                              {(() => {
                                const Icon = activeMeta.icon
                                return <Icon className="h-4 w-4" strokeWidth={1.9} />
                              })()}
                            </span>
                            <h3 className="truncate text-sm font-semibold tracking-wide text-ink">
                              {activeMeta.label}
                            </h3>
                          </div>
                          <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
                            {activeMeta.description}
                          </p>
                        </div>
                        {hasSearch ? (
                          <span className="shrink-0 rounded-full border border-amber-300/70 bg-amber-50/80 px-2.5 py-1 text-[10px] text-amber-700">
                            {activeMatchCount > 0
                              ? `命中 ${String(activeMatchCount)} 项`
                              : '分类命中'}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div
                      ref={contentRef}
                      className="settings-scroll min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
                    >
                      {hasSearch && visibleTabIds.length === 0 ? (
                        <div className="mx-auto max-w-md rounded-3xl border border-white/70 bg-white/80 p-8 text-center shadow-glass backdrop-blur-xl">
                          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-white/70 text-ink-faint">
                            <Search className="h-5 w-5" strokeWidth={1.9} />
                          </span>
                          <p className="mt-3 text-sm font-semibold text-ink">
                            没有找到「{effectiveQuery.trim()}」相关的设置
                          </p>
                          <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
                            搜索会同时匹配分类名、字段名与常见别名。
                          </p>
                          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
                            {suggestedSearchTerms().map((term) => (
                              <button
                                key={term}
                                type="button"
                                onClick={() => {
                                  setQuery(term)
                                }}
                                className="rounded-full border border-white/70 bg-white/70 px-2.5 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                              >
                                {term}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <SettingsSearchProvider
                          query={normalizedQuery}
                          matchedFieldIds={matchedFieldIds}
                        >
                          <div className="mx-auto max-w-3xl">
                            <SettingsCard className="relative min-h-[320px]">
                              <ErrorBoundary
                                key={activeTab}
                                section={`设置 · ${activeMeta.label}`}
                                variant="panel"
                              >
                                <Suspense
                                  fallback={
                                    <SectionSkeleton
                                      label={`正在加载${activeMeta.label}…`}
                                    />
                                  }
                                >
                                  <ActiveSection
                                    key={activeTab}
                                    themeColor={safeThemeColor}
                                    active
                                    onSelectTab={handleSelectTab}
                                  />
                                </Suspense>
                              </ErrorBoundary>
                            </SettingsCard>
                          </div>
                        </SettingsSearchProvider>
                      )}
                    </div>

                    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/50 px-6 py-3">
                      <div
                        className={`rounded-xl ${resetSearchMatched ? 'settings-search-hit' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setResetOpen(true)
                            setResetError('')
                          }}
                          className="flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-[11px] font-semibold text-white shadow-card transition-colors hover:bg-rose-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
                          恢复默认设置
                        </button>
                      </div>
                      <p className="text-[9px] leading-relaxed text-ink-faint">
                        AI 与视觉配置写入本地存储；外部服务凭据经 safeStorage 加密后只留在主进程。
                      </p>
                    </footer>
                  </div>
                </div>
              </div>
            </ErrorBoundary>
          </motion.aside>

          {/* ================= 恢复默认设置二次确认 ================= */}
          <AnimatePresence>
            {resetOpen ? (
              <motion.div
                key="settings-reset-confirm"
                className="fixed inset-0 z-[70] flex items-center justify-center p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                <button
                  type="button"
                  aria-label="取消恢复默认设置"
                  disabled={resetting}
                  onClick={() => {
                    setResetOpen(false)
                  }}
                  className="absolute inset-0 h-full w-full cursor-default bg-ink/40 backdrop-blur-sm disabled:cursor-not-allowed"
                />
                <motion.div
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby="settings-reset-title"
                  aria-describedby="settings-reset-description"
                  initial={{ opacity: 0, scale: 0.96, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: 8 }}
                  transition={{ duration: 0.18 }}
                  className="relative w-full max-w-md rounded-3xl border border-rose-200/80 bg-white/95 p-5 shadow-2xl backdrop-blur-xl"
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
                      <AlertTriangle className="h-5 w-5" strokeWidth={2} />
                    </span>
                    <div className="min-w-0">
                      <h3
                        id="settings-reset-title"
                        className="text-sm font-semibold tracking-wide text-ink"
                      >
                        恢复默认设置？
                      </h3>
                      <p
                        id="settings-reset-description"
                        className="mt-1 text-[11px] leading-relaxed text-ink-soft"
                      >
                        这会清空本机保存的全部设置（API Key、角色档案、模型映射、界面偏好等），
                        并自动重启应用。此操作不可撤销。
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl bg-rose-50/80 px-3 py-2 text-[10px] leading-relaxed text-rose-700">
                    会先提交尚未落盘的编辑，再执行 localStorage.clear() → store.reset() →
                    app.relaunch()。重启后所有分类都会回到初始状态。
                  </div>

                  {resetError.length > 0 ? (
                    <p className="mt-3 break-words rounded-lg bg-rose-100/90 px-3 py-2 text-[10px] leading-relaxed text-rose-700">
                      重置失败：{resetError}
                    </p>
                  ) : null}

                  <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      autoFocus
                      disabled={resetting}
                      onClick={() => {
                        setResetOpen(false)
                      }}
                      className="flex flex-1 items-center justify-center rounded-xl border border-white/70 bg-white/80 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => {
                        void handleConfirmReset()
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white shadow-card transition-colors hover:bg-rose-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {resetting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
                      )}
                      {resetting ? '正在重启…' : '确认恢复并重启'}
                    </button>
                  </div>
                </motion.div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
