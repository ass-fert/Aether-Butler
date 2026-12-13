import {
  CheckCircle2,
  Loader2,
  PiggyBank,
  Plus,
  RefreshCw,
  Target,
  Trash2,
  Wallet,
  X,
} from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart as RechartsPieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { triggerConfetti } from '@/core/celebration'
import { formatMoney, parseMoneyInput, percentOf, progressPercent, roundMoney } from '@/core/money'
import { useAppStore } from '@/store/useAppStore'
import type { SavingGoal } from '@/store/useAppStore'
import type { CategoryExpenseTotal, DailyExpenseTotal } from '../../shared/ipc'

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

const TREND_DAYS = 7

/** 坐标轴与网格：白/浅灰 + 低透明度，叠在深色毛玻璃上 */
const AXIS_TICK = { fill: 'rgba(255, 255, 255, 0.72)', fontSize: 11 }
const AXIS_LINE = { stroke: 'rgba(255, 255, 255, 0.22)' }
const GRID_STROKE = 'rgba(255, 255, 255, 0.8)'

interface RgbColor {
  r: number
  g: number
  b: number
}

interface HslColor {
  h: number
  s: number
  l: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 解析 #rgb / #rrggbb / rgb() / rgba()；失败返回 null */
function parseColor(value: string): RgbColor | null {
  const input = value.trim()
  const shortHex = /^#([0-9a-f]{3})$/i.exec(input)
  if (shortHex !== null) {
    const digits = shortHex[1] ?? ''
    return {
      r: Number.parseInt(`${digits[0]}${digits[0]}`, 16),
      g: Number.parseInt(`${digits[1]}${digits[1]}`, 16),
      b: Number.parseInt(`${digits[2]}${digits[2]}`, 16),
    }
  }

  const fullHex = /^#([0-9a-f]{6})$/i.exec(input)
  if (fullHex !== null) {
    const digits = fullHex[1] ?? ''
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
    }
  }

  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(input)
  if (rgb !== null) {
    return {
      r: clamp(Number(rgb[1] ?? 0), 0, 255),
      g: clamp(Number(rgb[2] ?? 0), 0, 255),
      b: clamp(Number(rgb[3] ?? 0), 0, 255),
    }
  }

  return null
}

function rgbToHsl(color: RgbColor): HslColor {
  const r = color.r / 255
  const g = color.g / 255
  const b = color.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min

  let h = 0
  if (delta > 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6
    } else if (max === g) {
      h = (b - r) / delta + 2
    } else {
      h = (r - g) / delta + 4
    }
  }

  const lightness = (max + min) / 2
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1))

  return {
    h: (h * 60 + 360) % 360,
    s: saturation * 100,
    l: lightness * 100,
  }
}

/**
 * 以主题色为基准，沿色相环左右偏移生成 7 个分类颜色。
 * 同时把亮度限制在 42%~70%，保证暗色毛玻璃上的扇区仍然清晰。
 */
function buildPiePalette(themeColor: string): string[] {
  const base = parseColor(themeColor) ?? { r: 79, g: 70, b: 229 }
  const hsl = rgbToHsl(base)
  const baseHue = hsl.s < 5 ? 230 : hsl.h
  const offsets = [0, 22, -22, 44, -44, 66, -66]

  return offsets.map((offset, index) => {
    const hue = (baseHue + offset + 360) % 360
    const saturation = clamp(hsl.s + (index === 0 ? 0 : 8), 40, 85)
    const lightness = clamp(hsl.l + (index % 2 === 0 ? 4 : -4), 42, 70)
    return `hsl(${Math.round(hue)} ${Math.round(saturation)}% ${Math.round(lightness)}%)`
  })
}

function currentMonth(): { key: string; label: string } {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return {
    key: `${now.getFullYear()}-${month}`,
    label: `${now.getFullYear()} 年 ${now.getMonth() + 1} 月`,
  }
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
    <div className="min-w-[160px] rounded-xl border border-white/15 bg-slate-800/80 px-3 py-2.5 text-[11px] shadow-2xl backdrop-blur-md">
      {label !== undefined ? (
        <p className="mb-1.5 text-[10px] text-white/45">{String(label)}</p>
      ) : null}
      {payload.map((entry, index) => (
        <div
          key={`${String(entry.name ?? '')}-${String(index)}`}
          className="flex items-center justify-between gap-4 py-0.5"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-white/65">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: entry.color ?? '#93c5fd' }}
            />
            <span className="truncate">
              {entry.name === 'total' ? '支出' : String(entry.name ?? '支出')}
            </span>
          </span>
          <span className="font-mono text-white/90">{tooltipValue(entry.value)}</span>
        </div>
      ))}
    </div>
  )
}

function budgetTone(percent: number): { bar: string; text: string; border: string } {
  if (percent > 90) {
    return {
      bar: 'from-rose-500 to-red-500',
      text: 'text-rose-200',
      border: 'border-rose-300/30',
    }
  }
  if (percent >= 70) {
    return {
      bar: 'from-amber-400 to-orange-500',
      text: 'text-amber-200',
      border: 'border-amber-300/30',
    }
  }
  return {
    bar: 'from-emerald-400 to-sky-400',
    text: 'text-emerald-200',
    border: 'border-emerald-300/25',
  }
}

/**
 * 财务控制中心（Sprint 财务重构）。
 *
 * 账单仍来自 SQLite；预算与攒钱目标来自 Zustand 持久化。
 * 面板负责展示、编辑和快捷存入，AI 通过 actionRouter 写同一份 store。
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
  const [month, setMonth] = useState<{ key: string; label: string }>(currentMonth)
  const [categories, setCategories] = useState<CategoryExpenseTotal[]>([])
  const [trend, setTrend] = useState<DailyExpenseTotal[]>([])
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState<number>(0)

  const [budgetEditing, setBudgetEditing] = useState<boolean>(false)
  const [totalDraft, setTotalDraft] = useState<string>('')
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string>>({})
  const [budgetHint, setBudgetHint] = useState<string>('')

  const [goalFormOpen, setGoalFormOpen] = useState<boolean>(false)
  const [goalTitle, setGoalTitle] = useState<string>('')
  const [goalTarget, setGoalTarget] = useState<string>('')
  const [goalHint, setGoalHint] = useState<string>('')

  // 每次打开、AI 触发 show_expenses、手动重试都重新取数
  useEffect(() => {
    if (!open) {
      return
    }

    let disposed = false
    const nextMonth = currentMonth()
    setMonth(nextMonth)
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const [categoryData, trendData] = await Promise.all([
          window.electronAPI.getExpensesByCategory(nextMonth.key),
          window.electronAPI.getRecentExpensesTrend(TREND_DAYS),
        ])
        if (disposed) {
          return
        }
        setCategories(categoryData)
        setTrend(trendData)
      } catch (loadError: unknown) {
        if (disposed) {
          return
        }
        setCategories([])
        setTrend([])
        setError(loadError instanceof Error ? loadError.message : String(loadError))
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

  // Esc 关闭；只在打开时挂监听，关闭后不占用键盘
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

  const total = roundMoney(categories.reduce((sum, item) => sum + item.total, 0))
  const hasData = categories.length > 0 || trend.some((item) => item.total > 0)
  const pieColors = useMemo(() => buildPiePalette(themeColor), [themeColor])

  const monthlyBudget = budgets.monthlyTotal
  const rawBudgetPercent = percentOf(total, monthlyBudget)
  const tone = budgetTone(rawBudgetPercent)
  const remaining = monthlyBudget > 0 ? roundMoney(monthlyBudget - total) : null
  const goalSavedTotal = roundMoney(
    savingGoals.reduce((sum, goal) => sum + goal.savedAmount, 0),
  )

  const categoryKeys = useMemo(
    () =>
      Array.from(
        new Set([
          ...categories.map((item) => item.category),
          ...Object.keys(budgets.categoryLimits),
        ]),
      ),
    [categories, budgets.categoryLimits],
  )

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

  const handleDeposit = (goal: SavingGoal, amount: number): void => {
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

  const handleDeleteGoal = (goal: SavingGoal): void => {
    if (!window.confirm(`确定删除攒钱目标「${goal.title}」吗？已攒金额也会一起移除。`)) {
      return
    }
    deleteSavingGoal(goal.id)
    setGoalHint(`已删除「${goal.title}」`)
  }

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="expense-chart-layer"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <button
            type="button"
            aria-label="关闭财务图表"
            onClick={onClose}
            className="absolute inset-0 h-full w-full cursor-default bg-ink/35 backdrop-blur-sm"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="expense-chart-title"
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 260, damping: 26 }}
            className="relative max-h-[94vh] w-[min(980px,94vw)] overflow-y-auto rounded-3xl border border-white/20 bg-slate-900/60 p-6 text-white shadow-2xl backdrop-blur-2xl"
          >
            <header className="mb-4 flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className="flex h-8 w-8 items-center justify-center rounded-xl"
                    style={{ backgroundColor: `${themeColor}33`, color: '#fff' }}
                  >
                    <Wallet className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <h2 id="expense-chart-title" className="text-base font-semibold tracking-wide">
                    财务控制中心
                  </h2>
                </div>
                <p className="mt-1.5 text-[11px] text-white/55">
                  {month.label} · 本月支出 {formatMoney(total)} · 已攒 {formatMoney(goalSavedTotal)}
                </p>
              </div>

              <button
                type="button"
                aria-label="关闭财务图表"
                onClick={onClose}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white/70 transition-colors hover:bg-white/20 hover:text-white"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </header>

            <div
              role="tablist"
              aria-label="财务视图"
              className="mb-4 flex gap-1 rounded-2xl border border-white/10 bg-white/5 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'overview'}
                onClick={() => setTab('overview')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-medium transition-colors ${
                  tab === 'overview'
                    ? 'bg-white/15 text-white shadow-card'
                    : 'text-white/50 hover:bg-white/10 hover:text-white/80'
                }`}
              >
                <PiggyBank className="h-3.5 w-3.5" strokeWidth={2} />
                收支图表
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'goals'}
                onClick={() => setTab('goals')}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-medium transition-colors ${
                  tab === 'goals'
                    ? 'bg-white/15 text-white shadow-card'
                    : 'text-white/50 hover:bg-white/10 hover:text-white/80'
                }`}
              >
                <Target className="h-3.5 w-3.5" strokeWidth={2} />
                攒钱目标
              </button>
            </div>

            {tab === 'overview' ? (
              <div className="space-y-5">
                <section className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                    <p className="text-[10px] tracking-wider text-white/45">本月总支出</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-white">
                      {formatMoney(total)}
                    </p>
                    <p className="mt-1 text-[10px] text-white/40">{month.label}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                    <p className="text-[10px] tracking-wider text-white/45">本月总预算</p>
                    <p className="mt-1 font-mono text-xl font-semibold text-white">
                      {monthlyBudget > 0 ? formatMoney(monthlyBudget) : '未设置'}
                    </p>
                    <p className="mt-1 text-[10px] text-white/40">
                      {Object.keys(budgets.categoryLimits).length > 0
                        ? `${String(Object.keys(budgets.categoryLimits).length)} 个分类预算`
                        : '0 表示不限制'}
                    </p>
                  </div>
                  <div className={`rounded-2xl border bg-white/5 p-3.5 ${tone.border}`}>
                    <p className="text-[10px] tracking-wider text-white/45">
                      {remaining !== null && remaining < 0 ? '本月超支' : '本月剩余'}
                    </p>
                    <p className={`mt-1 font-mono text-xl font-semibold ${tone.text}`}>
                      {remaining === null
                        ? '—'
                        : remaining >= 0
                          ? formatMoney(remaining)
                          : `-${formatMoney(Math.abs(remaining))}`}
                    </p>
                    <p className="mt-1 text-[10px] text-white/40">
                      {monthlyBudget > 0
                        ? `已使用 ${rawBudgetPercent.toFixed(0)}%`
                        : '设置预算后可跟踪'}
                    </p>
                  </div>
                </section>

                <section className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-medium text-white/80">预算进度</p>
                      <p className="mt-0.5 text-[10px] text-white/40">
                        {monthlyBudget > 0
                          ? `${formatMoney(total)} / ${formatMoney(monthlyBudget)}`
                          : '还没有设置本月预算'}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={openBudgetEditor}
                        className="rounded-lg border border-white/15 bg-white/10 px-2.5 py-1.5 text-[10px] text-white/75 transition-colors hover:bg-white/20"
                      >
                        {monthlyBudget > 0 ? '调整预算' : '设置预算'}
                      </button>
                      {monthlyBudget > 0 || Object.keys(budgets.categoryLimits).length > 0 ? (
                        <button
                          type="button"
                          onClick={handleClearBudget}
                          className="rounded-lg border border-rose-300/25 bg-rose-400/10 px-2.5 py-1.5 text-[10px] text-rose-200 transition-colors hover:bg-rose-400/20"
                        >
                          清空预算
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {monthlyBudget > 0 ? (
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full bg-gradient-to-r ${tone.bar} transition-[width]`}
                        style={{ width: `${String(progressPercent(total, monthlyBudget))}%` }}
                      />
                    </div>
                  ) : null}
                  {budgetHint.length > 0 ? (
                    <p className="mt-2 text-[10px] text-white/55">{budgetHint}</p>
                  ) : null}
                </section>

                {budgetEditing ? (
                  <section className="rounded-2xl border border-white/10 bg-white/5 p-3.5">
                    <p className="text-[11px] font-medium text-white/80">编辑预算</p>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <label className="block text-[10px] text-white/50">
                        本月总预算（0 = 不限制）
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={totalDraft}
                          onChange={(event) => setTotalDraft(event.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-slate-950/30 px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-white/35"
                        />
                      </label>
                      {categoryKeys.map((key) => (
                        <label key={key} className="block text-[10px] text-white/50">
                          {key} 分类预算
                          <input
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
                            className="mt-1 w-full rounded-lg border border-white/15 bg-slate-950/30 px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-white/35"
                          />
                        </label>
                      ))}
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setBudgetEditing(false)}
                        className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[10px] text-white/60"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={saveBudget}
                        className="rounded-lg bg-white/90 px-3 py-1.5 text-[10px] font-medium text-slate-900"
                      >
                        保存预算
                      </button>
                    </div>
                  </section>
                ) : null}

                {loading ? (
                  <div className="flex h-[22rem] flex-col items-center justify-center gap-3 text-white/70">
                    <Loader2 className="h-6 w-6 animate-spin" strokeWidth={2} />
                    <p className="text-xs tracking-wider">正在读取账单…</p>
                  </div>
                ) : error !== null ? (
                  <div className="flex h-[22rem] flex-col items-center justify-center gap-3 text-center">
                    <p className="text-sm text-rose-200">读取账单失败：{error}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setReloadKey((value) => value + 1)
                      }}
                      className="flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-[11px] text-white/80 transition-colors hover:bg-white/20"
                    >
                      <RefreshCw className="h-3 w-3" strokeWidth={2} />
                      重试
                    </button>
                  </div>
                ) : !hasData ? (
                  <div className="flex h-[22rem] flex-col items-center justify-center gap-2 text-center">
                    <PiggyBank className="h-9 w-9 text-white/25" strokeWidth={1.5} />
                    <p className="text-sm text-white/80">主人，最近还没有记账哦~</p>
                    <p className="text-[11px] text-white/40">
                      对管家说「记一笔 20 块饭钱」就会出现在这里。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <section>
                      <div className="mb-2 flex items-end justify-between">
                        <div>
                          <h3 className="text-sm font-medium text-white/90">本月支出分类</h3>
                          <p className="mt-0.5 text-[10px] text-white/40">
                            按类别汇总，悬停查看金额
                          </p>
                        </div>
                        <span className="font-mono text-xs text-white/60">
                          {formatMoney(total)}
                        </span>
                      </div>

                      {categories.length > 0 ? (
                        <div className="h-64 w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <RechartsPieChart>
                              <Pie
                                data={categories}
                                dataKey="total"
                                nameKey="category"
                                cx="50%"
                                cy="46%"
                                innerRadius={56}
                                outerRadius={90}
                                paddingAngle={4}
                                cornerRadius={6}
                                stroke="rgba(255, 255, 255, 0.16)"
                                strokeWidth={1}
                                isAnimationActive={false}
                              >
                                {categories.map((item, index) => (
                                  <Cell
                                    key={item.category}
                                    fill={pieColors[index % pieColors.length]}
                                  />
                                ))}
                              </Pie>
                              <Tooltip content={<FinanceTooltip />} />
                              <Legend
                                verticalAlign="bottom"
                                height={24}
                                iconType="circle"
                                iconSize={7}
                                wrapperStyle={{ color: 'rgba(255, 255, 255, 0.62)', fontSize: 11 }}
                              />
                            </RechartsPieChart>
                          </ResponsiveContainer>
                        </div>
                      ) : (
                        <div className="flex h-64 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-xs text-white/45">
                          本月还没有分类支出
                        </div>
                      )}
                    </section>

                    <section>
                      <div className="mb-2 flex items-end justify-between">
                        <div>
                          <h3 className="text-sm font-medium text-white/90">近 7 天支出趋势</h3>
                          <p className="mt-0.5 text-[10px] text-white/40">
                            没有支出的日期以 0 补齐
                          </p>
                        </div>
                        <span className="font-mono text-xs text-white/60">
                          {formatMoney(trend.reduce((sum, item) => sum + item.total, 0))}
                        </span>
                      </div>

                      <div className="h-64 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <AreaChart
                            data={trend}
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
                                <stop offset="0%" stopColor={themeColor} stopOpacity={0.5} />
                                <stop offset="100%" stopColor={themeColor} stopOpacity={0.02} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke={GRID_STROKE}
                              strokeOpacity={0.1}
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
                                (dataMax: number) => Math.max(dataMax, monthlyBudget, 1),
                              ]}
                            />
                            <Tooltip
                              content={<FinanceTooltip />}
                              cursor={{ stroke: 'rgba(255, 255, 255, 0.2)' }}
                            />
                            {monthlyBudget > 0 ? (
                              <ReferenceLine
                                y={monthlyBudget}
                                stroke="#f87171"
                                strokeDasharray="6 4"
                                strokeWidth={1.5}
                                label={{
                                  value: '月预算',
                                  position: 'insideTopRight',
                                  fill: '#fca5a5',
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
                              activeDot={{ r: 4, strokeWidth: 0, fill: '#fff' }}
                              isAnimationActive={false}
                            />
                          </AreaChart>
                        </ResponsiveContainer>
                      </div>
                    </section>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium text-white/90">攒钱目标</h3>
                    <p className="mt-0.5 text-[10px] text-white/40">
                      共 {savingGoals.length} 个目标，已攒 {formatMoney(goalSavedTotal)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setGoalFormOpen((previous) => !previous)}
                    className="flex items-center gap-1.5 rounded-xl bg-white/90 px-3 py-2 text-[11px] font-medium text-slate-900 transition-opacity hover:opacity-90"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                    设定新目标
                  </button>
                </div>

                {goalFormOpen ? (
                  <form
                    onSubmit={handleAddGoal}
                    className="rounded-2xl border border-white/10 bg-white/5 p-3.5"
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block text-[10px] text-white/50">
                        目标名称
                        <input
                          type="text"
                          value={goalTitle}
                          maxLength={40}
                          placeholder="例如：换新手机"
                          onChange={(event) => setGoalTitle(event.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-slate-950/30 px-2.5 py-2 text-xs text-white placeholder:text-white/25 outline-none focus:border-white/35"
                        />
                      </label>
                      <label className="block text-[10px] text-white/50">
                        目标金额
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={goalTarget}
                          placeholder="6000"
                          onChange={(event) => setGoalTarget(event.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-slate-950/30 px-2.5 py-2 font-mono text-xs text-white placeholder:text-white/25 outline-none focus:border-white/35"
                        />
                      </label>
                    </div>
                    <div className="mt-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setGoalFormOpen(false)}
                        className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[10px] text-white/60"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="rounded-lg bg-white/90 px-3 py-1.5 text-[10px] font-medium text-slate-900"
                      >
                        创建目标
                      </button>
                    </div>
                  </form>
                ) : null}

                {goalHint.length > 0 ? (
                  <p className="rounded-xl bg-white/10 px-3 py-2 text-[10px] text-white/65">
                    {goalHint}
                  </p>
                ) : null}

                {savingGoals.length === 0 ? (
                  <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/5 text-center">
                    <Target className="h-9 w-9 text-white/25" strokeWidth={1.5} />
                    <p className="text-sm text-white/80">还没有攒钱目标</p>
                    <p className="text-[11px] text-white/40">
                      点「设定新目标」，或者对管家说「帮我攒钱买手机，目标 6000」。
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {savingGoals.map((goal) => {
                      const progress = Math.min(
                        100,
                        percentOf(goal.savedAmount, goal.targetAmount),
                      )
                      const achieved = goal.savedAmount >= goal.targetAmount
                      return (
                        <article
                          key={goal.id}
                          className={`flex flex-col gap-3 rounded-2xl border p-3.5 ${
                            achieved
                              ? 'border-amber-300/40 bg-amber-300/10'
                              : 'border-white/10 bg-white/5'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <h4 className="truncate text-sm font-medium text-white/90">
                                  {goal.title}
                                </h4>
                                {achieved ? (
                                  <span className="flex shrink-0 items-center gap-1 rounded-full border border-amber-300/40 bg-amber-300/15 px-2 py-0.5 text-[9px] text-amber-200">
                                    <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                                    🎉 目标达成
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1 font-mono text-[10px] text-white/45">
                                {formatMoney(goal.savedAmount)} / {formatMoney(goal.targetAmount)}
                              </p>
                            </div>
                            <button
                              type="button"
                              aria-label={`删除目标 ${goal.title}`}
                              title="删除目标"
                              onClick={() => handleDeleteGoal(goal)}
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-white/45 transition-colors hover:bg-rose-400/15 hover:text-rose-200"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                          </div>

                          <div>
                            <div className="h-2 overflow-hidden rounded-full bg-white/10">
                              <div
                                className={`h-full rounded-full ${
                                  achieved
                                    ? 'bg-gradient-to-r from-amber-300 to-yellow-500'
                                    : 'bg-gradient-to-r from-sky-400 to-indigo-400'
                                }`}
                                style={{ width: `${String(progress)}%` }}
                              />
                            </div>
                            <div className="mt-1.5 flex items-center justify-between text-[10px] text-white/45">
                              <span>{progress.toFixed(0)}%</span>
                              <span>
                                还差 {formatMoney(Math.max(0, goal.targetAmount - goal.savedAmount))}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={achieved}
                              onClick={() => handleDeposit(goal, 50)}
                              className="flex-1 rounded-lg border border-white/15 bg-white/10 px-2 py-1.5 text-[10px] text-white/75 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              +50
                            </button>
                            <button
                              type="button"
                              disabled={achieved}
                              onClick={() => handleDeposit(goal, 100)}
                              className="flex-1 rounded-lg border border-white/15 bg-white/10 px-2 py-1.5 text-[10px] text-white/75 transition-colors hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              +100
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
