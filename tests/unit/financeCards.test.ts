import { describe, expect, it } from 'vitest'
import {
  buildFinanceCards,
  buildGoalCards,
  budgetToneLevel,
  elapsedDaysOfMonth,
  FINANCE_RECENT_LIMIT,
  financeMonthOf,
  formatRefreshClock,
  normalizeExpenseCategories,
  normalizeExpenseTrend,
  normalizeRecentExpenses,
} from '@/core/financeCards'
import type { FinanceCardsInput } from '@/core/financeCards'
import type { RecentExpenseRecord } from '../../shared/ipc'

const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime()

function input(overrides: Partial<FinanceCardsInput> = {}): FinanceCardsInput {
  return {
    now: NOW,
    themeColor: '#4f46e5',
    dbOk: true,
    categories: [],
    trend: [],
    recentExpenses: [],
    budgets: { monthlyTotal: 0, categoryLimits: {} },
    goals: [],
    ...overrides,
  }
}

function recentRecord(
  id: number,
  date = '2026-12-19',
  desc = `第 ${String(id)} 笔`,
): RecentExpenseRecord {
  return {
    id,
    amount: id,
    category: '餐饮',
    desc,
    date,
    createdAt: 1_700_000_000_000 + id,
  }
}

describe('预算阈值与超支语义', () => {
  it('70 与 90 为警告，超过 90 为危险', () => {
    expect(budgetToneLevel(0)).toBe('safe')
    expect(budgetToneLevel(69.99)).toBe('safe')
    expect(budgetToneLevel(70)).toBe('warning')
    expect(budgetToneLevel(89.99)).toBe('warning')
    expect(budgetToneLevel(90)).toBe('warning')
    expect(budgetToneLevel(90.01)).toBe('danger')
    expect(budgetToneLevel(100)).toBe('danger')
    expect(budgetToneLevel(150)).toBe('danger')
  })

  it('builder 按 70/90 阈值设置 tone，只有 remaining < 0 才算超支', () => {
    const at70 = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 1000, categoryLimits: {} },
        categories: [{ category: '餐饮', total: 700 }],
      }),
    )
    expect(at70.budget.percent).toBeCloseTo(70)
    expect(at70.budget.tone).toBe('warning')
    expect(at70.budget.remaining).toBe(300)
    expect(at70.budget.isOverspent).toBe(false)
    expect(at70.kpis.isOverspent).toBe(false)

    const at90 = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 1000, categoryLimits: {} },
        categories: [{ category: '餐饮', total: 900 }],
      }),
    )
    expect(at90.budget.percent).toBeCloseTo(90)
    expect(at90.budget.tone).toBe('warning')
    expect(at90.budget.remaining).toBe(100)
    expect(at90.budget.isOverspent).toBe(false)
    expect(at90.kpis.isOverspent).toBe(false)

    const over90 = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 1000, categoryLimits: {} },
        categories: [{ category: '餐饮', total: 901 }],
      }),
    )
    expect(over90.budget.percent).toBeCloseTo(90.1)
    expect(over90.budget.tone).toBe('danger')
    expect(over90.budget.remaining).toBe(99)
    expect(over90.budget.isOverspent).toBe(false)

    const overBudget = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 1000, categoryLimits: {} },
        categories: [{ category: '餐饮', total: 1100 }],
      }),
    )
    expect(overBudget.budget.percent).toBeCloseTo(110)
    expect(overBudget.budget.tone).toBe('danger')
    expect(overBudget.budget.remaining).toBe(-100)
    expect(overBudget.budget.isOverspent).toBe(true)
    expect(overBudget.kpis.isOverspent).toBe(true)
  })

  it('分类超支只在 limit > 0 且 total > limit 时计数，且不等同于月度超支', () => {
    const monthlySafe = buildFinanceCards(
      input({
        budgets: {
          monthlyTotal: 1000,
          categoryLimits: { 餐饮: 100, 交通: 800, 购物: 10 },
        },
        categories: [
          { category: '餐饮', total: 200 },
          { category: '交通', total: 700 },
        ],
      }),
    )
    expect(monthlySafe.budget.percent).toBeCloseTo(90)
    expect(monthlySafe.budget.remaining).toBe(100)
    expect(monthlySafe.budget.isOverspent).toBe(false)
    expect(monthlySafe.budget.categoryOverspendCount).toBe(1)
    expect(monthlySafe.budget.categoryBudgetCount).toBe(3)
    expect(monthlySafe.budget.categoryKeys).toEqual(['餐饮', '交通', '购物'])

    const monthlyOver = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 1000, categoryLimits: { 餐饮: 100 } },
        categories: [
          { category: '餐饮', total: 200 },
          { category: '交通', total: 900 },
        ],
      }),
    )
    expect(monthlyOver.budget.remaining).toBe(-100)
    expect(monthlyOver.budget.isOverspent).toBe(true)
    expect(monthlyOver.budget.categoryOverspendCount).toBe(1)
  })

  it('未设置月预算时 remaining 为 null、不判定月度超支，但分类超支仍计数', () => {
    const noMonthly = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 0, categoryLimits: { 餐饮: 100 } },
        categories: [{ category: '餐饮', total: 150 }],
      }),
    )
    expect(noMonthly.budget.hasBudget).toBe(false)
    expect(noMonthly.budget.remaining).toBeNull()
    expect(noMonthly.kpis.budgetRemaining).toBeNull()
    expect(noMonthly.budget.percent).toBe(0)
    expect(noMonthly.budget.isOverspent).toBe(false)
    expect(noMonthly.kpis.isOverspent).toBe(false)
    expect(noMonthly.budget.categoryOverspendCount).toBe(1)

    const zeroLimit = buildFinanceCards(
      input({
        budgets: { monthlyTotal: 0, categoryLimits: { 餐饮: 0 } },
        categories: [{ category: '餐饮', total: 150 }],
      }),
    )
    expect(zeroLimit.budget.categoryOverspendCount).toBe(0)
    expect(zeroLimit.budget.categoryBudgetCount).toBe(0)
  })
})

describe('月度 KPI', () => {
  it('日均支出 = 本月总支出 / 本月已过天数（至少 1，且不产生 NaN）', () => {
    const data = buildFinanceCards(
      input({
        now: new Date(2026, 11, 19, 12, 0, 0).getTime(),
        categories: [{ category: '餐饮', total: 190 }],
      }),
    )
    expect(data.kpis.elapsedDays).toBe(19)
    expect(data.kpis.dailyAverage).toBe(10)
    expect(data.monthKey).toBe('2026-12')

    const firstDay = buildFinanceCards(
      input({
        now: new Date(2026, 11, 1, 8, 0, 0).getTime(),
        categories: [{ category: '餐饮', total: 50 }],
      }),
    )
    expect(firstDay.kpis.elapsedDays).toBe(1)
    expect(firstDay.kpis.dailyAverage).toBe(50)

    const invalidNow = buildFinanceCards(
      input({
        now: Number.NaN,
        categories: [{ category: '餐饮', total: 100 }],
      }),
    )
    expect(invalidNow.kpis.elapsedDays).toBe(1)
    expect(invalidNow.kpis.dailyAverage).toBe(100)

    const empty = buildFinanceCards(input())
    expect(empty.kpis.dailyAverage).toBe(0)
    expect(elapsedDaysOfMonth(Number.NaN)).toBe(1)
  })

  it('攒钱总进度：没有目标时为 0，有目标时按 已攒/目标 汇总', () => {
    const noGoals = buildFinanceCards(input())
    expect(noGoals.kpis.savingsProgress).toBe(0)
    expect(noGoals.kpis.savingsSavedTotal).toBe(0)
    expect(noGoals.kpis.savingsTargetTotal).toBe(0)
    expect(noGoals.kpis.savingsGoalCount).toBe(0)
    expect(noGoals.goals).toEqual([])

    const withGoals = buildFinanceCards(
      input({
        goals: [
          { id: 'a', title: '手机', targetAmount: 200, savedAmount: 100 },
          { id: 'b', title: '旅行', targetAmount: 100, savedAmount: 50 },
        ],
      }),
    )
    expect(withGoals.kpis.savingsSavedTotal).toBe(150)
    expect(withGoals.kpis.savingsTargetTotal).toBe(300)
    expect(withGoals.kpis.savingsProgress).toBe(50)
    expect(withGoals.kpis.savingsGoalCount).toBe(2)
    expect(withGoals.goals).toHaveLength(2)
    expect(withGoals.goals[0]).toMatchObject({
      id: 'a',
      savedAmount: 100,
      targetAmount: 200,
      remaining: 100,
      progress: 50,
      achieved: false,
    })
  })

  it('目标进度封顶 100，达成按 已攒 >= 目标 判定', () => {
    const cards = buildGoalCards([
      { id: 'a', title: '手机', targetAmount: 100, savedAmount: 50 },
      { id: 'b', title: '达成', targetAmount: 100, savedAmount: 120 },
      { id: 'c', title: '零目标', targetAmount: 0, savedAmount: 0 },
    ])
    expect(cards[0]).toMatchObject({ progress: 50, remaining: 50, achieved: false })
    expect(cards[1]).toMatchObject({ progress: 100, remaining: 0, achieved: true })
    expect(cards[2]).toMatchObject({ progress: 0, achieved: true })
  })
})

describe('最近记录 5 / 50', () => {
  it('默认只给前 5 条，全部记录最多保留 50 条', () => {
    const fifty = Array.from({ length: FINANCE_RECENT_LIMIT }, (_, index) =>
      recentRecord(index + 1),
    )
    const data = buildFinanceCards(input({ recentExpenses: fifty }))
    expect(data.recentLoadedCount).toBe(50)
    expect(data.recentExpenses).toHaveLength(50)
    expect(data.recentRecords).toHaveLength(5)
    expect(data.recentRecords.map((record) => record.id)).toEqual([50, 49, 48, 47, 46])
    expect(data.recentExpenses[0]?.id).toBe(50)
    expect(data.recentExpenses[49]?.id).toBe(1)

    const sixty = Array.from({ length: 60 }, (_, index) => recentRecord(index + 1))
    const clamped = buildFinanceCards(input({ recentExpenses: sixty }))
    expect(clamped.recentLoadedCount).toBe(50)
    expect(clamped.recentExpenses).toHaveLength(50)
    expect(clamped.recentRecords.map((record) => record.id)).toEqual([60, 59, 58, 57, 56])

    const three = buildFinanceCards(
      input({ recentExpenses: [recentRecord(1), recentRecord(2), recentRecord(3)] }),
    )
    expect(three.recentLoadedCount).toBe(3)
    expect(three.recentLoadedCount).toBeLessThanOrEqual(FINANCE_RECENT_LIMIT)
    expect(three.recentRecords).toHaveLength(3)
    expect(three.recentRecords.map((record) => record.id)).toEqual([3, 2, 1])
  })

  it('按日期倒序并保留早于本月的记录，但旧记录不算本月图表数据', () => {
    const data = buildFinanceCards(
      input({
        recentExpenses: [
          recentRecord(1, '2025-01-01', '去年的'),
          recentRecord(2, '2026-12-19', '今天的'),
          recentRecord(3, '2026-12-18', '昨天的'),
        ],
      }),
    )
    expect(data.recentRecords.map((record) => record.desc)).toEqual([
      '今天的',
      '昨天的',
      '去年的',
    ])
    expect(data.recentLoadedCount).toBe(3)
    expect(data.hasMonthlyData).toBe(false)
  })
})

describe('空 / 降级 / 错误状态', () => {
  it('空数据 ready：无错误，图表为空', () => {
    const data = buildFinanceCards(input())
    expect(data.status).toBe('ready')
    expect(data.error).toBeNull()
    expect(data.lastRefreshedAt).toBe(NOW)
    expect(data.hasMonthlyData).toBe(false)
    expect(data.categories).toEqual([])
    expect(data.trend).toEqual([])
    expect(data.recentRecords).toEqual([])
    expect(data.recentLoadedCount).toBe(0)
    expect(data.kpis.monthlyTotal).toBe(0)
    expect(data.kpis.dailyAverage).toBe(0)
  })

  it('DB 降级：不采用 IPC 数据，保留本地目标与上次刷新时间', () => {
    const data = buildFinanceCards(
      input({
        dbOk: false,
        dbMessage: '迁移失败',
        lastRefreshedAt: 123,
        categories: [{ category: '餐饮', total: 100 }],
        trend: [{ date: '12-19', total: 100 }],
        recentExpenses: [recentRecord(1)],
        goals: [{ id: 'g', title: '目标', targetAmount: 100, savedAmount: 10 }],
      }),
    )
    expect(data.status).toBe('degraded')
    expect(data.error).toBe('迁移失败')
    expect(data.hasMonthlyData).toBe(false)
    expect(data.categories).toEqual([])
    expect(data.trend).toEqual([])
    expect(data.recentExpenses).toEqual([])
    expect(data.recentRecords).toEqual([])
    expect(data.recentLoadedCount).toBe(0)
    expect(data.kpis.monthlyTotal).toBe(0)
    expect(data.goals).toHaveLength(1)
    expect(data.lastRefreshedAt).toBe(123)

    const noMessage = buildFinanceCards(input({ dbOk: false }))
    expect(noMessage.status).toBe('degraded')
    expect(noMessage.error).not.toBeNull()
  })

  it('查询错误：status=error、不采用不完整数据、保留上次刷新时间', () => {
    const data = buildFinanceCards(
      input({
        error: '读取账单失败',
        lastRefreshedAt: NOW,
        categories: [{ category: '餐饮', total: 100 }],
        trend: [{ date: '12-19', total: 100 }],
        recentExpenses: [recentRecord(1)],
      }),
    )
    expect(data.status).toBe('error')
    expect(data.error).toBe('读取账单失败')
    expect(data.hasMonthlyData).toBe(false)
    expect(data.categories).toEqual([])
    expect(data.trend).toEqual([])
    expect(data.recentExpenses).toEqual([])
    expect(data.recentLoadedCount).toBe(0)
    expect(data.lastRefreshedAt).toBe(NOW)

    const noMessage = buildFinanceCards(input({ error: '   ' }))
    expect(noMessage.status).toBe('ready')
    expect(noMessage.error).toBeNull()
  })
})

describe('hasMonthlyData 语义', () => {
  it('分类非空或 7 日趋势存在正数支出时为 true', () => {
    const categoryOnly = buildFinanceCards(
      input({
        categories: [{ category: '餐饮', total: 10 }],
        trend: [{ date: '12-19', total: 0 }],
      }),
    )
    expect(categoryOnly.hasMonthlyData).toBe(true)

    const trendOnly = buildFinanceCards(
      input({
        trend: [
          { date: '12-18', total: 0 },
          { date: '12-19', total: 5 },
        ],
      }),
    )
    expect(trendOnly.hasMonthlyData).toBe(true)
  })

  it('分类与趋势都为空或全为 0 时为 false，零值分类不算数据', () => {
    const zeros = buildFinanceCards(
      input({
        trend: [
          { date: '12-18', total: 0 },
          { date: '12-19', total: 0 },
        ],
        recentExpenses: [recentRecord(1, '2025-05-01')],
      }),
    )
    expect(zeros.hasMonthlyData).toBe(false)

    const zeroCategory = buildFinanceCards(
      input({ categories: [{ category: '餐饮', total: 0 }] }),
    )
    expect(zeroCategory.categories).toEqual([])
    expect(zeroCategory.hasMonthlyData).toBe(false)
  })
})

describe('防御性归一化与确定性', () => {
  it('分类合并同名、丢弃非法与零值项', () => {
    const categories = normalizeExpenseCategories([
      { category: '餐饮', total: 0.1 },
      { category: '餐饮', total: 0.2 },
      { category: '   ', total: 10 },
      { category: '零', total: 0 },
      { category: '坏', total: 'x' },
      { category: '__proto__', total: 10 },
      null,
      { category: '交通', total: 3 },
    ])
    expect(categories).toEqual([
      { category: '餐饮', total: 0.3 },
      { category: '交通', total: 3 },
    ])
  })

  it('趋势与最近记录丢弃非法行', () => {
    expect(
      normalizeExpenseTrend([
        { date: '12-19', total: 10 },
        { date: '12-18', total: -5 },
        { date: '', total: 5 },
        { date: '12-17', total: 'bad' },
        null,
      ]),
    ).toEqual([
      { date: '12-19', total: 10 },
      { date: '12-18', total: 0 },
    ])

    const records = normalizeRecentExpenses([
      { id: 1, amount: 10, category: '餐饮', desc: '好', date: '2026-12-19', createdAt: 1 },
      { id: 2, amount: 'bad', category: '餐饮', desc: '坏', date: '2026-12-19', createdAt: 2 },
      { id: 3, amount: 5, category: '交通', desc: '好', date: '2026-12-18', createdAt: 3 },
    ])
    expect(records.map((record) => record.id)).toEqual([1, 3])
  })

  it('超大结果集最多保留 50 条', () => {
    const raw = Array.from({ length: 120 }, (_, index) => ({
      id: index + 1,
      amount: 1,
      category: '餐饮',
      desc: 'x',
      date: '2026-12-19',
      createdAt: 1,
    }))
    const records = normalizeRecentExpenses(raw)
    expect(records).toHaveLength(50)
    expect(records[0]?.id).toBe(120)
    expect(records[49]?.id).toBe(71)
  })

  it('分类颜色由 themeColor 确定性生成，重复构建结果一致', () => {
    const build = (themeColor: string): ReturnType<typeof buildFinanceCards> =>
      buildFinanceCards(
        input({
          themeColor,
          categories: [
            { category: 'A', total: 10 },
            { category: 'B', total: 10 },
          ],
        }),
      )
    const first = build('#4f46e5')
    const again = build('#4f46e5')
    expect(first.categories).toEqual(again.categories)
    expect(first.categories[0]?.color).toMatch(/^hsl\(/)
    expect(first.categories[1]?.color).not.toBe(first.categories[0]?.color)
    expect(first.categories[0]?.percent).toBeCloseTo(50)
    expect(first.categories[1]?.percent).toBeCloseTo(50)
    expect(build('#e11d48').categories[0]?.color).not.toBe(first.categories[0]?.color)
  })

  it('月份与刷新时间由注入数据确定', () => {
    expect(financeMonthOf(new Date(2026, 0, 5, 9).getTime())).toEqual({
      key: '2026-01',
      label: '2026 年 1 月',
    })
    const monthData = buildFinanceCards(
      input({ now: new Date(2026, 0, 5, 9).getTime() }),
    )
    expect(monthData.monthKey).toBe('2026-01')
    expect(monthData.monthLabel).toBe('2026 年 1 月')

    expect(formatRefreshClock(new Date(2026, 11, 19, 8, 5).getTime())).toBe('08:05')
    expect(formatRefreshClock(null)).toBeNull()
    expect(formatRefreshClock(Number.NaN)).toBeNull()
  })
})
