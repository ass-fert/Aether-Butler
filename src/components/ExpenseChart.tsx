import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  PiggyBank,
  Plus,
  RefreshCw,
  Target,
  Trash2,
  Wallet,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart as RechartsPieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Button, IconButton, Input, Modal, Skeleton } from '@/components/ui'
import { triggerConfetti } from '@/core/celebration'
import {
  buildFinanceCards,
  buildGoalCards,
  FINANCE_RECENT_LIMIT,
  FINANCE_RECENT_PREVIEW_COUNT,
  FINANCE_TREND_DAYS,
  financeMonthOf,
  formatRefreshClock,
} from '@/core/financeCards'
import type {
  FinanceBudgetTone,
  FinanceCardsData,
  FinanceGoalCard,
} from '@/core/financeCards'
import { formatMoney, parseMoneyInput, roundMoney } from '@/core/money'
import { useAppStore } from '@/store/useAppStore'

export interface ExpenseChartProps {
  open: boolean
  onClose: () => void
}

type FinanceTab = 'overview' | 'goals'

interface TooltipEntry {
  color?: string
  name?: string | number
  value?: number | string | ReadonlyArray<number | string>
}

interface FinanceTooltipProps {
  active?: boolean
  payload?: readonly TooltipEntry[]
  label?: string | number
}

/** 最近一次读取的原始结果；预算与目标在 useMemo 里与 store 实时合并 */
interface FinanceLoadSnapshot {
  now: number
  dbOk: boolean
  error: string | null
  dbMessage: string | null
  categories: unknown
  trend: unknown
  recentExpenses: unknown
  lastRefreshedAt: number | null
}

/** 浅色卡片上的坐标轴与网格：用墨色低透明度，保证可读 */
const AXIS_TICK = { fill: 'var(--ui-text-muted)', fontSize: 11 }
const AXIS_LINE = { stroke: 'rgba(27, 42, 65, 0.18)' }
const GRID_STROKE = 'rgba(27, 42, 65, 0.1)'
const CURSOR_STROKE = 'rgba(27, 42, 65, 0.22)'

const BUDGET_BAR_CLASS: Record<FinanceBudgetTone, string> = {
  safe: 'bg-gradient-to-r from-emerald-400 to-sky-400',
  warning: 'bg-gradient-to-r from-amber-400 to-orange-500',
  danger: 'bg-gradient-to-r from-rose-500 to-red-500',
}

const BUDGET_TEXT_CLASS: Record<FinanceBudgetTone, string> = {
  safe: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
}

function tooltipValue(value: unknown): string {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? formatMoney(numeric) : String(value)
}

function FinanceTooltip({ active, payload, label }: FinanceTooltipProps): ReactElement | null {
  if (active !== true || payload === undefined || payload.length === 0) {
    return null
  }
  return (
    <div className="min-w-[160px] rounded-ui-md border border-border bg-surface-strong px-3 py-2.5 text-caption text-main shadow-float backdrop-blur-strong">
      {label !== undefined ? (
        <p className="mb-1.5 text-caption text-muted">{String(label)}</p>
      ) : null}
      {payload.map((entry, index) => (
        <div
          key={`${String(entry.name ?? '')}-${String(index)}`}
          className="flex items-center justify-between gap-4 py-0.5"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-muted">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: entry.color ?? 'var(--ui-accent)' }}
            />
            <span className="truncate">
              {entry.name === 'total' ? '支出' : String(entry.name ?? '支出')}
            </span>
          </span>
          <span className="font-mono text-main">{tooltipValue(entry.value)}</span>
        </div>
      ))}
    </div>
  )
}

function tabButtonClass(active: boolean): string {
  return `flex flex-1 items-center justify-center gap-1.5 rounded-ui-md px-3 py-2 text-caption font-medium transition-colors ${
    active
      ? 'bg-surface-strong text-main shadow-card'
      : 'text-muted hover:bg-surface hover:text-main'
  }`
}

/** 首次读取时的骨架占位；真正的角色由容器上的 role=status / aria-busy 声明 */
function OverviewSkeleton(): ReactElement {
  return (
    <div className="space-y-4" role="status" aria-busy="true" aria-label="正在读取账本">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light"
          >
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-6 w-24" />
            <Skeleton className="mt-2 h-3 w-20" />
          </div>
        ))}
      </div>
      <div className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="mt-3 h-2 w-full" />
      </div>
      <div className="grid gap-4 max-[900px]:grid-cols-1 min-[900px]:grid-cols-2">
        {Array.from({ length: 2 }).map((_, index) => (
          <div
            key={index}
            className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light"
          >
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-3 h-44 w-full" />
          </div>
        ))}
      </div>
      <div className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
        <Skeleton className="h-4 w-20" />
        <Skeleton count={3} className="mt-2 h-10 w-full" />
      </div>
    </div>
  )
}

/**
 * 财务控制中心（Sprint 财务重构 + Batch H 浅色卡片流）。
 *
 * 账单仍来自 SQLite；预算与攒钱目标来自 Zustand 持久化。
 * 面板负责展示、编辑和快捷存入，AI 通过 actionRouter 写同一份 store。
 * 读取失败 / DB 降级只在本面板内联提示，不弹全局 Toast。
 */
export default function ExpenseChart({ open, onClose }: ExpenseChartProps): ReactElement {
  const themeColor = useAppStore((state) => state.layout.themeColor)
  const refreshKey = useAppStore((state) => state.expensePanelRefreshKey)
  const budgets = useAppStore((state) => state.budgets)
  const savingGoals = useAppStore((state) => state.savingGoals)
  const updateBudgets = useAppStore((state) => state.updateBudgets)
  const clearBudgets = useAppStore((state) => state.clearBudgets)
  const addSavingGoal = useAppStore((state) => state.addSavingGoal)
  const depositToGoal = useAppStore((state) => state.depositToGoal)
  const deleteSavingGoal = useAppStore((state) => state.deleteSavingGoal)

  const [tab, setTab] = useState<FinanceTab>('overview')
  const [snapshot, setSnapshot] = useState<FinanceLoadSnapshot | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [reloadKey, setReloadKey] = useState<number>(0)
  const [recentExpanded, setRecentExpanded] = useState<boolean>(false)

  const [budgetEditing, setBudgetEditing] = useState<boolean>(false)
  const [totalDraft, setTotalDraft] = useState<string>('')
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string>>({})
  const [budgetHint, setBudgetHint] = useState<string>('')

  const [goalFormOpen, setGoalFormOpen] = useState<boolean>(false)
  const [goalTitle, setGoalTitle] = useState<string>('')
  const [goalTarget, setGoalTarget] = useState<string>('')
  const [goalHint, setGoalHint] = useState<string>('')

  const lastRefreshedAtRef = useRef<number | null>(null)
  const headingRef = useRef<HTMLHeadingElement | null>(null)

  // 每次打开、AI 触发 show_expenses、手动重试都重新取数
  useEffect(() => {
    if (!open) {
      return
    }

    let disposed = false
    const requestNow = Date.now()
    const month = financeMonthOf(requestNow)
    setLoading(true)
    setRecentExpanded(false)

    void (async () => {
      try {
        const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
        if (bridge === undefined) {
          throw new Error('无法与主进程通信，请稍后重试。')
        }

        const status = await bridge.dbStatus()
        if (disposed) {
          return
        }
        if (!status.ok) {
          setSnapshot({
            now: requestNow,
            dbOk: false,
            error: null,
            dbMessage: status.message,
            categories: [],
            trend: [],
            recentExpenses: [],
            lastRefreshedAt: lastRefreshedAtRef.current,
          })
          return
        }

        const [categoryData, trendData, recentResult] = await Promise.all([
          bridge.getExpensesByCategory(month.key),
          bridge.getRecentExpensesTrend(FINANCE_TREND_DAYS),
          bridge.dbOperation('list_recent_expenses', { limit: FINANCE_RECENT_LIMIT }),
        ])
        if (disposed) {
          return
        }
        if (!recentResult.ok) {
          throw new Error(recentResult.error ?? '读取最近记账失败')
        }

        const refreshedAt = Date.now()
        lastRefreshedAtRef.current = refreshedAt
        setSnapshot({
          now: requestNow,
          dbOk: true,
          error: null,
          dbMessage: null,
          categories: categoryData,
          trend: trendData,
          recentExpenses: recentResult.data,
          lastRefreshedAt: refreshedAt,
        })
      } catch (caught: unknown) {
        if (disposed) {
          return
        }
        const rawMessage = caught instanceof Error ? caught.message : String(caught)
        const message = rawMessage.trim()
        setSnapshot({
          now: requestNow,
          dbOk: true,
          error: message.length > 0 ? message : '读取账本失败，请稍后重试。',
          dbMessage: null,
          categories: [],
          trend: [],
          recentExpenses: [],
          lastRefreshedAt: lastRefreshedAtRef.current,
        })
      } finally {
        if (!disposed) {
          setLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
    }
  }, [open, refreshKey, reloadKey])

  // 预算 / 目标来自本地 store：编辑、存入后数据立即重算，无需重新读库
  const data = useMemo<FinanceCardsData | null>(() => {
    if (snapshot === null) {
      return null
    }
    return buildFinanceCards({
      now: snapshot.now,
      themeColor,
      dbOk: snapshot.dbOk,
      error: snapshot.error,
      dbMessage: snapshot.dbMessage,
      lastRefreshedAt: snapshot.lastRefreshedAt,
      budgets,
      goals: savingGoals,
      categories: snapshot.categories,
      trend: snapshot.trend,
      recentExpenses: snapshot.recentExpenses,
    })
  }, [snapshot, themeColor, budgets, savingGoals])

  const goalCards = useMemo<FinanceGoalCard[]>(
    () => data?.goals ?? buildGoalCards(savingGoals),
    [data, savingGoals],
  )
  const goalSavedTotal = roundMoney(
    goalCards.reduce((sum, goal) => sum + goal.savedAmount, 0),
  )

  const monthlyBudget = budgets.monthlyTotal
  const categoryKeys = data?.budget.categoryKeys ?? []

  const openBudgetEditor = (): void => {
    const drafts: Record<string, string> = {}
    for (const key of categoryKeys) {
      const amount = budgets.categoryLimits[key]
      drafts[key] = amount !== undefined && amount > 0 ? String(amount) : ''
    }
    setCategoryDrafts(drafts)
    setTotalDraft(monthlyBudget > 0 ? String(monthlyBudget) : '')
    setBudgetHint('')
    setBudgetEditing(true)
  }

  const saveBudget = (): void => {
    const limits: Record<string, number> = {}
    for (const [key, value] of Object.entries(categoryDrafts)) {
      const amount = parseMoneyInput(value)
      if (amount > 0) {
        limits[key] = amount
      }
    }
    const nextTotal = parseMoneyInput(totalDraft)
    const hadBudget =
      monthlyBudget > 0 || Object.keys(budgets.categoryLimits).length > 0
    if (hadBudget && nextTotal <= 0 && Object.keys(limits).length === 0) {
      if (!window.confirm('保存后会清空全部预算，确定继续吗？')) {
        return
      }
    }
    updateBudgets({
      monthlyTotal: nextTotal,
      categoryLimits: limits,
    })
    setBudgetEditing(false)
    setBudgetHint('预算已更新')
  }

  const handleClearBudget = (): void => {
    if (!window.confirm('确定清空本月总预算和所有分类预算吗？此操作不可撤销。')) {
      return
    }
    clearBudgets()
    setBudgetEditing(false)
    setBudgetHint('预算已清空')
  }

  const handleAddGoal = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const title = goalTitle.trim()
    const targetAmount = parseMoneyInput(goalTarget)
    if (title.length === 0 || targetAmount <= 0) {
      setGoalHint('请填写目标名称和大于 0 的目标金额')
      return
    }
    const goal = addSavingGoal({ title, targetAmount })
    if (goal === null) {
      setGoalHint('目标创建失败：最多保留 50 个目标，请检查输入')
      return
    }
    setGoalTitle('')
    setGoalTarget('')
    setGoalFormOpen(false)
    setGoalHint(`已创建「${goal.title}」，目标 ${formatMoney(goal.targetAmount)}`)
  }

  const handleDeposit = (goal: FinanceGoalCard, amount: number): void => {
    const result = depositToGoal(goal.id, amount)
    setGoalHint(result.message)
    if (result.ok && result.completed && result.deposited > 0) {
      triggerConfetti()
      const control = window.playLive2D
      if (control !== undefined) {
        void control.motion('Happy').catch(() => undefined)
      }
    }
  }

  const handleDeleteGoal = (goal: FinanceGoalCard): void => {
    if (!window.confirm(`确定删除攒钱目标「${goal.title}」吗？已攒金额也会一起移除。`)) {
      return
    }
    deleteSavingGoal(goal.id)
    setGoalHint(`已删除「${goal.title}」`)
  }

  const handleRefresh = (): void => {
    setReloadKey((value) => value + 1)
  }

  const handleRestartApp = (): void => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    if (bridge === undefined) {
      return
    }
    void bridge.relaunchApp().catch(() => false)
  }

  const refreshClock = formatRefreshClock(data?.lastRefreshedAt ?? null)
  const monthLabel = data?.monthLabel ?? financeMonthOf(Date.now()).label

  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabelledBy="expense-chart-title"
      initialFocusRef={headingRef}
      panelClassName="relative max-h-[94vh] w-full max-w-[min(980px,94vw)] overflow-y-auto rounded-ui-xl border border-border bg-surface-strong p-4 text-main shadow-modal backdrop-blur-strong sm:p-6"
    >
      <header className="mb-4 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-ui-md bg-accent text-accent-contrast shadow-panel"
            >
              <Wallet className="h-4 w-4" strokeWidth={2} />
            </span>
            <h2
              id="expense-chart-title"
              ref={headingRef}
              tabIndex={-1}
              className="text-title font-semibold tracking-wide text-main"
            >
              财务控制中心
            </h2>
          </div>
          <p className="mt-1.5 text-caption text-muted">
            {monthLabel} · 本月支出 {formatMoney(data?.kpis.monthlyTotal ?? 0)} · 已攒{' '}
            {formatMoney(goalSavedTotal)}
          </p>
        </div>

        <IconButton
          label="关闭财务图表"
          tooltip="关闭"
          icon={<X className="h-4 w-4" strokeWidth={2} />}
          onClick={onClose}
          variant="ghost"
          size="sm"
          className="shrink-0"
        />
      </header>

      {/* 状态栏：本地读取时间 + 手动刷新 + DB 降级提示，绝不暗示云端同步 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-ui-lg border border-border bg-surface px-3 py-2 text-caption text-muted backdrop-blur-light">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5"
            title="本地读取时间，不会同步云端"
          >
            <Clock className="h-3.5 w-3.5" strokeWidth={2} />
            {refreshClock === null ? '尚未刷新' : `刷新于 ${refreshClock}`}
          </span>
          {data?.status === 'degraded' ? (
            <span className="inline-flex items-center gap-1 rounded-ui-pill border border-amber-200 bg-amber-50 px-2 py-0.5 font-medium text-amber-700">
              <AlertTriangle className="h-3 w-3" strokeWidth={2} />
              数据库不可用
            </span>
          ) : null}
          {loading && data !== null ? <span>正在刷新…</span> : null}
        </div>
        <IconButton
          label="刷新账本"
          tooltip="重新读取本地账本"
          icon={<RefreshCw className="h-4 w-4" strokeWidth={2} />}
          onClick={handleRefresh}
          loading={loading}
          variant="ghost"
          size="sm"
        />
      </div>

      <div
        role="tablist"
        aria-label="财务视图"
        className="mb-4 flex gap-1 rounded-ui-lg border border-border bg-surface-muted p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          onClick={() => setTab('overview')}
          className={tabButtonClass(tab === 'overview')}
        >
          <PiggyBank className="h-3.5 w-3.5" strokeWidth={2} />
          收支图表
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'goals'}
          onClick={() => setTab('goals')}
          className={tabButtonClass(tab === 'goals')}
        >
          <Target className="h-3.5 w-3.5" strokeWidth={2} />
          攒钱目标
        </button>
      </div>

      {tab === 'overview' ? (
        data === null ? (
          <OverviewSkeleton />
        ) : data.status === 'degraded' ? (
          <section className="flex flex-col items-center gap-3 rounded-ui-lg border border-amber-200 bg-amber-50/70 px-4 py-8 text-center">
            <AlertTriangle className="h-7 w-7 text-amber-600" strokeWidth={1.75} />
            <div>
              <p className="text-body font-medium text-amber-800">本地数据库暂不可用</p>
              <p className="mt-1 break-words text-caption leading-relaxed text-amber-700">
                {data.error ?? '本地数据库暂不可用，请重启应用后重试。'}
              </p>
              <p className="mt-1 text-caption text-amber-700/80">
                聊天仍可用；记账、待办与提醒需要数据库恢复。
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={handleRestartApp}>
              重启应用
            </Button>
          </section>
        ) : data.status === 'error' ? (
          <section className="flex flex-col items-center gap-3 rounded-ui-lg border border-rose-200 bg-rose-50/70 px-4 py-8 text-center">
            <AlertTriangle className="h-7 w-7 text-danger" strokeWidth={1.75} />
            <div>
              <p className="text-body font-medium text-danger">读取账本失败</p>
              <p className="mt-1 break-words text-caption leading-relaxed text-rose-700">
                {data.error ?? '读取账本失败，请稍后重试。'}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />}
              loading={loading}
              onClick={handleRefresh}
            >
              重试
            </Button>
          </section>
        ) : (
          <div className="space-y-4">
            <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <article className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                <p className="text-caption tracking-wider text-muted">本月总支出</p>
                <p className="mt-1 font-mono text-heading font-semibold text-main">
                  {formatMoney(data.kpis.monthlyTotal)}
                </p>
                <p className="mt-1 text-caption text-muted">{data.monthLabel}</p>
              </article>
              <article
                className={`rounded-ui-lg border bg-surface p-3.5 shadow-panel backdrop-blur-light ${
                  data.kpis.isOverspent ? 'border-rose-200' : 'border-border'
                }`}
              >
                <p className="text-caption tracking-wider text-muted">
                  {data.kpis.isOverspent ? '本月超支' : '预算剩余'}
                </p>
                <p
                  className={`mt-1 font-mono text-heading font-semibold ${
                    BUDGET_TEXT_CLASS[data.kpis.budgetTone]
                  }`}
                >
                  {data.kpis.budgetRemaining === null
                    ? '—'
                    : data.kpis.budgetRemaining >= 0
                      ? formatMoney(data.kpis.budgetRemaining)
                      : `-${formatMoney(Math.abs(data.kpis.budgetRemaining))}`}
                </p>
                <p className="mt-1 text-caption text-muted">
                  {data.kpis.hasBudget
                    ? `已使用 ${data.kpis.budgetPercent.toFixed(0)}%`
                    : '设置预算后可跟踪'}
                </p>
              </article>
              <article className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                <p className="text-caption tracking-wider text-muted">日均支出</p>
                <p className="mt-1 font-mono text-heading font-semibold text-main">
                  {formatMoney(data.kpis.dailyAverage)}
                </p>
                <p className="mt-1 text-caption text-muted">
                  本月已过 {data.kpis.elapsedDays} 天
                </p>
              </article>
              <article className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                <p className="text-caption tracking-wider text-muted">攒钱总进度</p>
                <p className="mt-1 font-mono text-heading font-semibold text-main">
                  {`${data.kpis.savingsProgress.toFixed(0)}%`}
                </p>
                <p className="mt-1 text-caption text-muted">
                  {data.kpis.savingsGoalCount > 0
                    ? `已攒 ${formatMoney(data.kpis.savingsSavedTotal)} / ${formatMoney(data.kpis.savingsTargetTotal)}`
                    : '还没有攒钱目标'}
                </p>
              </article>
            </section>

            <section className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-body font-medium text-main">预算进度</p>
                  <p className="mt-0.5 text-caption text-muted">
                    {data.budget.hasBudget
                      ? `${formatMoney(data.budget.spent)} / ${formatMoney(data.budget.monthlyTotal)}`
                      : '还没有设置本月预算'}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={openBudgetEditor}>
                    {data.budget.hasBudget ? '调整预算' : '设置预算'}
                  </Button>
                  {data.budget.hasBudget || data.budget.categoryBudgetCount > 0 ? (
                    <Button variant="danger" size="sm" onClick={handleClearBudget}>
                      清空预算
                    </Button>
                  ) : null}
                </div>
              </div>
              {data.budget.hasBudget ? (
                <div className="mt-3 h-2 overflow-hidden rounded-ui-pill bg-surface-muted">
                  <div
                    className={`h-full rounded-ui-pill transition-[width] ${
                      BUDGET_BAR_CLASS[data.budget.tone]
                    }`}
                    style={{
                      width: `${String(Math.min(100, Math.max(0, data.budget.percent)))}%`,
                    }}
                  />
                </div>
              ) : null}
              {data.budget.categoryOverspendCount > 0 ? (
                <p className="mt-2 text-caption font-medium text-danger">
                  {`${String(data.budget.categoryOverspendCount)} 个分类超出预算`}
                </p>
              ) : null}
              {data.budget.isOverspent ? (
                <p className="mt-1 text-caption text-danger">
                  {`本月已超出预算 ${formatMoney(Math.abs(data.budget.remaining ?? 0))}`}
                </p>
              ) : null}
              {budgetHint.length > 0 ? (
                <p className="mt-2 text-caption text-muted">{budgetHint}</p>
              ) : null}
            </section>

            {budgetEditing ? (
              <section className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                <p className="text-body font-medium text-main">编辑预算</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <label className="block text-caption text-muted">
                    本月总预算（0 = 不限制）
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={totalDraft}
                      onChange={(event) => setTotalDraft(event.target.value)}
                      className="mt-1 font-mono"
                    />
                  </label>
                  {categoryKeys.map((key) => (
                    <label key={key} className="block text-caption text-muted">
                      {key} 分类预算
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={categoryDrafts[key] ?? ''}
                        onChange={(event) =>
                          setCategoryDrafts((previous) => ({
                            ...previous,
                            [key]: event.target.value,
                          }))
                        }
                        className="mt-1 font-mono"
                      />
                    </label>
                  ))}
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setBudgetEditing(false)}
                  >
                    取消
                  </Button>
                  <Button variant="primary" size="sm" onClick={saveBudget}>
                    保存预算
                  </Button>
                </div>
              </section>
            ) : null}

            {!data.hasMonthlyData ? (
              <section className="flex flex-col items-center justify-center gap-2 rounded-ui-lg border border-border bg-surface px-4 py-10 text-center shadow-panel backdrop-blur-light">
                <PiggyBank className="h-9 w-9 text-muted opacity-50" strokeWidth={1.5} />
                <p className="text-body font-medium text-main">本月还没有记账</p>
                <p className="text-caption text-muted">
                  对管家说「记一笔 20 块饭钱」就会出现在这里。
                </p>
              </section>
            ) : (
              <section className="grid gap-4 max-[900px]:grid-cols-1 min-[900px]:grid-cols-2">
                <article className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                  <div className="mb-2 flex items-end justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-body font-medium text-main">本月支出分类</h3>
                      <p className="mt-0.5 text-caption text-muted">
                        按类别汇总，悬停查看金额
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-muted">
                      {formatMoney(data.kpis.monthlyTotal)}
                    </span>
                  </div>

                  {data.categories.length > 0 ? (
                    <>
                      <div className="relative h-44 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <RechartsPieChart>
                            <Pie
                              data={data.categories}
                              dataKey="total"
                              nameKey="category"
                              cx="50%"
                              cy="50%"
                              innerRadius={50}
                              outerRadius={74}
                              paddingAngle={3}
                              cornerRadius={5}
                              stroke="rgba(255, 255, 255, 0.9)"
                              strokeWidth={1}
                              isAnimationActive={false}
                            >
                              {data.categories.map((item) => (
                                <Cell key={item.category} fill={item.color} />
                              ))}
                            </Pie>
                            <Tooltip content={<FinanceTooltip />} />
                          </RechartsPieChart>
                        </ResponsiveContainer>
                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                          <span className="text-caption text-muted">本月支出</span>
                          <span className="font-mono text-title font-semibold text-main">
                            {formatMoney(data.kpis.monthlyTotal)}
                          </span>
                        </div>
                      </div>
                      <ul className="mt-2 flex max-h-20 flex-wrap items-center gap-x-3 gap-y-1.5 overflow-y-auto text-caption text-muted">
                        {data.categories.map((item) => (
                          <li
                            key={item.category}
                            className="flex min-w-0 items-center gap-1.5"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: item.color }}
                            />
                            <span className="max-w-[7rem] truncate">{item.category}</span>
                            <span className="font-mono text-main">
                              {`${item.percent.toFixed(0)}%`}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <div className="flex h-44 items-center justify-center rounded-ui-md border border-border bg-surface-muted text-caption text-muted">
                      本月还没有分类支出
                    </div>
                  )}
                </article>

                <article className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
                  <div className="mb-2 flex items-end justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-body font-medium text-main">近 7 天支出趋势</h3>
                      <p className="mt-0.5 text-caption text-muted">
                        没有支出的日期以 0 补齐
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-caption text-muted">
                      {formatMoney(
                        roundMoney(
                          data.trend.reduce((sum, item) => sum + item.total, 0),
                        ),
                      )}
                    </span>
                  </div>

                  {data.trend.length > 0 ? (
                    <div className="h-44 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={data.trend}
                          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                        >
                          <defs>
                            <linearGradient
                              id="expense-area-gradient"
                              x1="0"
                              y1="0"
                              x2="0"
                              y2="1"
                            >
                              <stop offset="0%" stopColor={themeColor} stopOpacity={0.35} />
                              <stop offset="100%" stopColor={themeColor} stopOpacity={0.02} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid
                            strokeDasharray="3 3"
                            stroke={GRID_STROKE}
                            vertical={false}
                          />
                          <XAxis
                            dataKey="date"
                            tick={AXIS_TICK}
                            axisLine={AXIS_LINE}
                            tickLine={false}
                            minTickGap={10}
                          />
                          <YAxis
                            width={44}
                            tick={AXIS_TICK}
                            axisLine={false}
                            tickLine={false}
                            domain={[
                              0,
                              (dataMax: number) =>
                                Math.max(dataMax, data.budget.monthlyTotal, 1),
                            ]}
                          />
                          <Tooltip
                            content={<FinanceTooltip />}
                            cursor={{ stroke: CURSOR_STROKE }}
                          />
                          {data.budget.monthlyTotal > 0 ? (
                            <ReferenceLine
                              y={data.budget.monthlyTotal}
                              stroke="var(--ui-danger)"
                              strokeDasharray="6 4"
                              strokeWidth={1.5}
                              label={{
                                value: '月预算',
                                position: 'insideTopRight',
                                fill: 'var(--ui-danger)',
                                fontSize: 10,
                              }}
                            />
                          ) : null}
                          <Area
                            type="monotone"
                            dataKey="total"
                            stroke={themeColor}
                            strokeWidth={2.5}
                            fill="url(#expense-area-gradient)"
                            activeDot={{ r: 4, strokeWidth: 0, fill: themeColor }}
                            isAnimationActive={false}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  ) : (
                    <div className="flex h-44 items-center justify-center rounded-ui-md border border-border bg-surface-muted text-caption text-muted">
                      最近 7 天还没有支出
                    </div>
                  )}
                </article>
              </section>
            )}

            <section className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light">
              <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-body font-medium text-main">最近记录</h3>
                  <p className="mt-0.5 text-caption text-muted">
                    {data.recentLoadedCount > 0
                      ? `最近读取到 ${String(data.recentLoadedCount)} 笔（按日期倒序）`
                      : '暂无记录'}
                  </p>
                </div>
                {data.recentLoadedCount > FINANCE_RECENT_PREVIEW_COUNT ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={
                      recentExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" strokeWidth={2} />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                      )
                    }
                    onClick={() => setRecentExpanded((value) => !value)}
                  >
                    {recentExpanded ? '收起' : '查看全部'}
                  </Button>
                ) : null}
              </div>
              {data.recentLoadedCount === 0 ? (
                <div className="flex h-24 flex-col items-center justify-center gap-1 rounded-ui-md border border-border bg-surface-muted px-3 text-center">
                  <p className="text-caption text-muted">还没有记账记录</p>
                  <p className="text-caption text-muted">
                    对管家说「记一笔 20 块饭钱」就会出现在这里。
                  </p>
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {(recentExpanded ? data.recentExpenses : data.recentRecords).map(
                    (record) => (
                      <li
                        key={record.id}
                        className="flex items-center justify-between gap-3 rounded-ui-md border border-border bg-surface-muted px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span className="shrink-0 font-mono text-caption text-muted">
                            {record.date}
                          </span>
                          <span className="shrink-0 rounded-ui-pill border border-border bg-surface px-2 py-0.5 text-caption text-muted">
                            {record.category}
                          </span>
                          <span
                            className="truncate text-body text-main"
                            title={record.desc}
                          >
                            {record.desc.length > 0 ? record.desc : '（无备注）'}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-body font-semibold text-main">
                          {formatMoney(record.amount)}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </section>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {data?.status === 'degraded' ? (
            <section className="flex flex-wrap items-center justify-between gap-2 rounded-ui-lg border border-amber-200 bg-amber-50/70 px-3 py-2.5 text-caption text-amber-800">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
                <p className="min-w-0 break-words">
                  {data.error ?? '本地数据库暂不可用，请重启应用后重试。'}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={handleRestartApp}>
                重启应用
              </Button>
            </section>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-body font-medium text-main">攒钱目标</h3>
              <p className="mt-0.5 text-caption text-muted">
                共 {goalCards.length} 个目标，已攒 {formatMoney(goalSavedTotal)}
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              icon={<Plus className="h-3.5 w-3.5" strokeWidth={2} />}
              onClick={() => setGoalFormOpen((previous) => !previous)}
            >
              设定新目标
            </Button>
          </div>

          {goalFormOpen ? (
            <form
              onSubmit={handleAddGoal}
              className="rounded-ui-lg border border-border bg-surface p-3.5 shadow-panel backdrop-blur-light"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-caption text-muted">
                  目标名称
                  <Input
                    type="text"
                    value={goalTitle}
                    maxLength={40}
                    placeholder="例如：换新手机"
                    onChange={(event) => setGoalTitle(event.target.value)}
                    className="mt-1"
                  />
                </label>
                <label className="block text-caption text-muted">
                  目标金额
                  <Input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={goalTarget}
                    placeholder="6000"
                    onChange={(event) => setGoalTarget(event.target.value)}
                    className="mt-1 font-mono"
                  />
                </label>
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setGoalFormOpen(false)}
                >
                  取消
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  创建目标
                </Button>
              </div>
            </form>
          ) : null}

          {goalHint.length > 0 ? (
            <p className="rounded-ui-md border border-border bg-surface px-3 py-2 text-caption text-muted">
              {goalHint}
            </p>
          ) : null}

          {goalCards.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-ui-lg border border-border bg-surface px-4 py-10 text-center shadow-panel backdrop-blur-light">
              <Target className="h-9 w-9 text-muted opacity-50" strokeWidth={1.5} />
              <p className="text-body font-medium text-main">还没有攒钱目标</p>
              <p className="text-caption text-muted">
                点「设定新目标」，或者对管家说「帮我攒钱买手机，目标 6000」。
              </p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {goalCards.map((goal) => (
                <article
                  key={goal.id}
                  className={`flex flex-col gap-3 rounded-ui-lg border p-3.5 shadow-panel backdrop-blur-light ${
                    goal.achieved
                      ? 'border-amber-200 bg-amber-50/70'
                      : 'border-border bg-surface'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4 className="truncate text-body font-medium text-main">
                          {goal.title}
                        </h4>
                        {goal.achieved ? (
                          <span className="flex shrink-0 items-center gap-1 rounded-ui-pill border border-amber-200 bg-amber-50 px-2 py-0.5 text-caption text-amber-700">
                            <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                            目标达成
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 font-mono text-caption text-muted">
                        {formatMoney(goal.savedAmount)} / {formatMoney(goal.targetAmount)}
                      </p>
                    </div>
                    <IconButton
                      label={`删除目标 ${goal.title}`}
                      tooltip="删除目标"
                      icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={2} />}
                      onClick={() => handleDeleteGoal(goal)}
                      variant="ghost"
                      size="sm"
                      className="shrink-0"
                    />
                  </div>

                  <div>
                    <div className="h-2 overflow-hidden rounded-ui-pill bg-surface-muted">
                      <div
                        className={`h-full rounded-ui-pill ${
                          goal.achieved
                            ? 'bg-gradient-to-r from-amber-300 to-yellow-500'
                            : 'bg-gradient-to-r from-sky-400 to-indigo-400'
                        }`}
                        style={{ width: `${String(goal.progress)}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-caption text-muted">
                      <span>{`${goal.progress.toFixed(0)}%`}</span>
                      <span>还差 {formatMoney(goal.remaining)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      disabled={goal.achieved}
                      onClick={() => handleDeposit(goal, 50)}
                    >
                      +50
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1"
                      disabled={goal.achieved}
                      onClick={() => handleDeposit(goal, 100)}
                    >
                      +100
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
