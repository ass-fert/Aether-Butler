import type {
  CategoryExpenseTotal,
  DailyExpenseTotal,
  RecentExpenseRecord,
} from '../../shared/ipc'
import { percentOf, progressPercent, roundMoney } from './money'

/**
 * 财务卡片流的纯聚合模型（Batch H）。
 *
 * 只消费 DB 只读查询与外部传入的本地预算 / 攒钱目标：
 * - getExpensesByCategory：本月分类支出；
 * - getRecentExpensesTrend：最近 7 天每日支出；
 * - list_recent_expenses：最近 50 条记账记录（可能早于本月）；
 * - budgets / savingGoals：Zustand 本地持久化配置，不随 DB 可用性变化。
 *
 * 不写库、不调用 AI、不发起网络请求，也不依赖 React，便于单测。
 */

export const FINANCE_RECENT_LIMIT = 50
export const FINANCE_RECENT_PREVIEW_COUNT = 5
export const FINANCE_TREND_DAYS = 7
export const FINANCE_BUDGET_WARNING_PERCENT = 70
export const FINANCE_BUDGET_DANGER_PERCENT = 90

export type FinanceCardsStatus = 'ready' | 'degraded' | 'error'
export type FinanceBudgetTone = 'safe' | 'warning' | 'danger'

export interface FinanceMonthInfo {
  /** YYYY-MM */
  key: string
  /** YYYY 年 M 月 */
  label: string
}

export interface FinanceCardsBudgetInput {
  monthlyTotal: number
  categoryLimits: Record<string, number>
}

export interface FinanceCardsGoalInput {
  id: string
  title: string
  targetAmount: number
  savedAmount: number
  deadline?: string
}

export interface FinanceCardsInput {
  /** 注入的本地时间（毫秒），用于月份与已过天数计算 */
  now: number
  themeColor: string
  /** DB 是否可用；缺省视为可用 */
  dbOk?: boolean
  /** 查询错误信息；存在时 status='error' */
  error?: string | null
  /** DB 降级说明；dbOk=false 时展示 */
  dbMessage?: string | null
  /** 上一次成功读取的本地时间；失败时保留旧值 */
  lastRefreshedAt?: number | null
  budgets?: FinanceCardsBudgetInput
  goals?: readonly FinanceCardsGoalInput[]
  /** IPC 原始结果：getExpensesByCategory */
  categories?: unknown
  /** IPC 原始结果：getRecentExpensesTrend */
  trend?: unknown
  /** IPC 原始结果：dbOperation('list_recent_expenses') 的 data */
  recentExpenses?: unknown
}

export interface FinanceKpis {
  monthlyTotal: number
  hasBudget: boolean
  /** 未设置月预算时为 null */
  budgetRemaining: number | null
  /** 原始百分比，可能超过 100 */
  budgetPercent: number
  budgetTone: FinanceBudgetTone
  /** 仅 remaining < 0 时为 true */
  isOverspent: boolean
  elapsedDays: number
  dailyAverage: number
  savingsSavedTotal: number
  savingsTargetTotal: number
  /** 0~100；没有目标或目标总额为 0 时为 0 */
  savingsProgress: number
  savingsGoalCount: number
}

export interface FinanceBudgetCard {
  monthlyTotal: number
  spent: number
  remaining: number | null
  percent: number
  tone: FinanceBudgetTone
  hasBudget: boolean
  isOverspent: boolean
  categoryBudgetCount: number
  /** 分类预算 > 0 且分类支出 > 分类预算的分类数 */
  categoryOverspendCount: number
  /** 预算编辑器的分类全集：账单分类 ∪ 已配置分类预算 */
  categoryKeys: string[]
}

export interface FinanceCategoryCard {
  category: string
  total: number
  /** 占本月总支出的比例（0~100） */
  percent: number
  color: string
}

export interface FinanceGoalCard {
  id: string
  title: string
  targetAmount: number
  savedAmount: number
  remaining: number
  progress: number
  achieved: boolean
}

export interface FinanceCardsData {
  status: FinanceCardsStatus
  /** 用户可读错误；仅 degraded / error 状态非空 */
  error: string | null
  lastRefreshedAt: number | null
  /** 仅用于本月图表：分类非空或 7 日趋势存在 > 0 的支出 */
  hasMonthlyData: boolean
  monthKey: string
  monthLabel: string
  kpis: FinanceKpis
  budget: FinanceBudgetCard
  categories: FinanceCategoryCard[]
  trend: DailyExpenseTotal[]
  goals: FinanceGoalCard[]
  /** 已读取的全部最近记录（最多 50 条，按日期倒序、id 倒序） */
  recentExpenses: RecentExpenseRecord[]
  /** 卡片默认展示的前 5 条 */
  recentRecords: RecentExpenseRecord[]
  /** 实际读取到的记录数（最多 50） */
  recentLoadedCount: number
}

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

const PROTECTED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function cleanMessage(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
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
 * 同时把亮度限制在 42%~70%，保证浅色卡片上的扇区仍然清晰。
 */
export function buildPiePalette(themeColor: string): string[] {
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

/** 本地月份标识；非法时间回落到固定的 1970-01，保证确定性 */
export function financeMonthOf(now: number): FinanceMonthInfo {
  const date = new Date(now)
  if (!Number.isFinite(now) || Number.isNaN(date.getTime())) {
    return { key: '1970-01', label: '1970 年 1 月' }
  }
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  return {
    key: `${year}-${pad2(month)}`,
    label: `${year} 年 ${month} 月`,
  }
}

/** 本月已过天数（按本地日期，至少 1） */
export function elapsedDaysOfMonth(now: number): number {
  const date = new Date(now)
  if (Number.isNaN(date.getTime())) {
    return 1
  }
  return Math.max(1, date.getDate())
}

/** 本地读取时间的 HH:mm；无有效时间返回 null */
export function formatRefreshClock(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) {
    return null
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 预算进度色调：与原组件一致，>90 危险、>=70 警告，其余安全 */
export function budgetToneLevel(percent: number): FinanceBudgetTone {
  if (percent > FINANCE_BUDGET_DANGER_PERCENT) {
    return 'danger'
  }
  if (percent >= FINANCE_BUDGET_WARNING_PERCENT) {
    return 'warning'
  }
  return 'safe'
}

/** 本月分类支出：丢弃非法行、合并同名分类、忽略非正数 */
export function normalizeExpenseCategories(raw: unknown): CategoryExpenseTotal[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const order: string[] = []
  const totals = new Map<string, number>()
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const rawCategory = item['category']
    const rawTotal = finiteNumber(item['total'])
    if (typeof rawCategory !== 'string' || rawTotal === null) {
      continue
    }
    const category = rawCategory.trim().slice(0, 40)
    if (category.length === 0 || PROTECTED_KEYS.has(category) || !(rawTotal > 0)) {
      continue
    }
    const previous = totals.get(category)
    if (previous === undefined) {
      order.push(category)
      totals.set(category, roundMoney(rawTotal))
      continue
    }
    totals.set(category, roundMoney(previous + rawTotal))
  }
  return order.map((category) => ({ category, total: totals.get(category) ?? 0 }))
}

/** 最近 N 天每日支出：保留合法日期，负数归零 */
export function normalizeExpenseTrend(raw: unknown): DailyExpenseTotal[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const points: DailyExpenseTotal[] = []
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const rawDate = item['date']
    const rawTotal = finiteNumber(item['total'])
    if (typeof rawDate !== 'string' || rawTotal === null) {
      continue
    }
    const date = rawDate.trim()
    if (date.length === 0) {
      continue
    }
    points.push({ date, total: roundMoney(Math.max(0, rawTotal)) })
  }
  return points
}

/** 最近记账记录：丢弃非法行，按 date DESC, id DESC 排序并限制在 50 条内 */
export function normalizeRecentExpenses(raw: unknown): RecentExpenseRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const records: RecentExpenseRecord[] = []
  for (const item of raw) {
    if (!isRecord(item)) {
      continue
    }
    const id = finiteNumber(item['id'])
    const amount = finiteNumber(item['amount'])
    const rawCategory = item['category']
    const desc = item['desc']
    const rawDate = item['date']
    const createdAt = finiteNumber(item['createdAt'])
    if (
      id === null ||
      amount === null ||
      createdAt === null ||
      typeof rawCategory !== 'string' ||
      typeof desc !== 'string' ||
      typeof rawDate !== 'string'
    ) {
      continue
    }
    const date = rawDate.trim()
    if (date.length === 0) {
      continue
    }
    const category = rawCategory.trim().slice(0, 40)
    records.push({
      id: Math.trunc(id),
      amount: roundMoney(Math.max(0, amount)),
      category:
        category.length > 0 && !PROTECTED_KEYS.has(category) ? category : '未分类',
      desc,
      date,
      createdAt,
    })
  }
  records.sort((left, right) => {
    if (left.date !== right.date) {
      return left.date < right.date ? 1 : -1
    }
    return right.id - left.id
  })
  return records.slice(0, FINANCE_RECENT_LIMIT)
}

function normalizeCategoryLimits(
  raw: Record<string, number>,
): Record<string, number> {
  const limits: Record<string, number> = {}
  for (const [rawKey, rawAmount] of Object.entries(raw)) {
    const key = rawKey.trim().slice(0, 40)
    if (key.length === 0 || PROTECTED_KEYS.has(key)) {
      continue
    }
    const amount = finiteNumber(rawAmount)
    if (amount === null || amount <= 0) {
      continue
    }
    limits[key] = roundMoney(amount)
  }
  return limits
}

/** 攒钱目标卡片：进度封顶 100，达成以已攒 >= 目标判定（沿用原组件语义） */
export function buildGoalCards(
  goals: readonly FinanceCardsGoalInput[],
): FinanceGoalCard[] {
  return goals.map((goal) => {
    const targetAmount = roundMoney(Math.max(0, finiteNumber(goal.targetAmount) ?? 0))
    const savedAmount = roundMoney(Math.max(0, finiteNumber(goal.savedAmount) ?? 0))
    return {
      id: goal.id,
      title: goal.title,
      targetAmount,
      savedAmount,
      remaining: roundMoney(Math.max(0, targetAmount - savedAmount)),
      progress: Math.min(100, percentOf(savedAmount, targetAmount)),
      achieved: savedAmount >= targetAmount,
    }
  })
}

/**
 * 构建财务卡片数据。
 *
 * 注意：DB 降级 / 查询错误时本月图表与最近记录一律视为空（不采用不完整的
 * IPC 数据），但预算与攒钱目标来自本地 store，仍然参与计算，保证目标页可用。
 */
export function buildFinanceCards(input: FinanceCardsInput): FinanceCardsData {
  const now = input.now
  const month = financeMonthOf(now)
  const palette = buildPiePalette(input.themeColor)
  const goals = buildGoalCards(input.goals ?? [])
  const elapsedDays = elapsedDaysOfMonth(now)
  const budgets = input.budgets ?? { monthlyTotal: 0, categoryLimits: {} }

  const errorText = cleanMessage(input.error)
  const dbMessage = cleanMessage(input.dbMessage)
  const status: FinanceCardsStatus = !(input.dbOk ?? true)
    ? 'degraded'
    : errorText !== null
      ? 'error'
      : 'ready'

  // 未显式传入时：成功读取即用注入的 now；失败时保持 null（由调用方传入旧值）
  const lastRefreshedAt =
    input.lastRefreshedAt !== undefined
      ? finiteNumber(input.lastRefreshedAt)
      : status === 'ready' && Number.isFinite(now)
        ? now
        : null

  const rawCategories =
    status === 'ready' ? normalizeExpenseCategories(input.categories) : []
  const trend = status === 'ready' ? normalizeExpenseTrend(input.trend) : []
  const recentExpenses =
    status === 'ready' ? normalizeRecentExpenses(input.recentExpenses) : []

  const monthlyTotal = roundMoney(
    rawCategories.reduce((sum, item) => sum + item.total, 0),
  )
  const categories: FinanceCategoryCard[] = rawCategories.map((item, index) => ({
    category: item.category,
    total: item.total,
    percent: percentOf(item.total, monthlyTotal),
    color: palette[index % palette.length] ?? '#4f46e5',
  }))
  const hasMonthlyData =
    categories.length > 0 || trend.some((point) => point.total > 0)

  const monthlyBudget = roundMoney(
    Math.max(0, finiteNumber(budgets.monthlyTotal) ?? 0),
  )
  const categoryLimits = normalizeCategoryLimits(budgets.categoryLimits)
  const hasBudget = monthlyBudget > 0
  const budgetPercent = percentOf(monthlyTotal, monthlyBudget)
  const remaining = hasBudget ? roundMoney(monthlyBudget - monthlyTotal) : null
  const tone = budgetToneLevel(budgetPercent)
  const isOverspent = remaining !== null && remaining < 0

  let categoryOverspendCount = 0
  for (const item of rawCategories) {
    const limit = categoryLimits[item.category]
    if (limit !== undefined && limit > 0 && item.total > limit) {
      categoryOverspendCount += 1
    }
  }
  const categoryKeys = Array.from(
    new Set([
      ...categories.map((item) => item.category),
      ...Object.keys(categoryLimits),
    ]),
  )

  // 日均按“本月已过天数”摊薄，天数至少 1，绝不出现除以 0 / NaN
  const dailyAverage = roundMoney(monthlyTotal / elapsedDays)

  const savingsSavedTotal = roundMoney(
    goals.reduce((sum, goal) => sum + goal.savedAmount, 0),
  )
  const savingsTargetTotal = roundMoney(
    goals.reduce((sum, goal) => sum + goal.targetAmount, 0),
  )
  const savingsProgress =
    savingsTargetTotal > 0
      ? progressPercent(savingsSavedTotal, savingsTargetTotal)
      : 0

  const error =
    status === 'degraded'
      ? (dbMessage ?? errorText ?? '本地数据库暂不可用，请重启应用后重试。')
      : status === 'error'
        ? (errorText ?? '读取账本失败，请稍后重试。')
        : null

  return {
    status,
    error,
    lastRefreshedAt,
    hasMonthlyData,
    monthKey: month.key,
    monthLabel: month.label,
    kpis: {
      monthlyTotal,
      hasBudget,
      budgetRemaining: remaining,
      budgetPercent,
      budgetTone: tone,
      isOverspent,
      elapsedDays,
      dailyAverage,
      savingsSavedTotal,
      savingsTargetTotal,
      savingsProgress,
      savingsGoalCount: goals.length,
    },
    budget: {
      monthlyTotal: monthlyBudget,
      spent: monthlyTotal,
      remaining,
      percent: budgetPercent,
      tone,
      hasBudget,
      isOverspent,
      categoryBudgetCount: Object.keys(categoryLimits).length,
      categoryOverspendCount,
      categoryKeys,
    },
    categories,
    trend,
    goals,
    recentExpenses,
    recentRecords: recentExpenses.slice(0, FINANCE_RECENT_PREVIEW_COUNT),
    recentLoadedCount: recentExpenses.length,
  }
}
