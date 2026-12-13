import { useAppStore } from '@/store/useAppStore'
import type { BudgetConfig, SavingGoal } from '@/store/useAppStore'
import { formatMoney, roundMoney } from './money'

/**
 * 财务上下文（Sprint 财务中心）。
 *
 * 账单主数据仍在 SQLite；这里只负责：
 * - 汇总本月支出（给 Prompt 和超支检测复用）；
 * - 把预算 / 攒钱目标拼成 AI 可理解的 System 段落。
 */

export interface MonthlyExpenseSummary {
  total: number
  byCategory: Record<string, number>
}

function currentMonthKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

export async function getMonthlyExpenseSummary(): Promise<MonthlyExpenseSummary> {
  const api = window.electronAPI
  if (api === undefined) {
    return { total: 0, byCategory: {} }
  }

  try {
    const rows = await api.getExpensesByCategory(currentMonthKey())
    const byCategory: Record<string, number> = {}
    let total = 0
    for (const row of rows) {
      const amount = roundMoney(row.total)
      if (!Number.isFinite(amount) || amount <= 0) {
        continue
      }
      const category = row.category.trim().slice(0, 40)
      if (
        category.length === 0 ||
        category === '__proto__' ||
        category === 'constructor' ||
        category === 'prototype'
      ) {
        continue
      }
      byCategory[category] = roundMoney((byCategory[category] ?? 0) + amount)
      total = roundMoney(total + amount)
    }
    return { total, byCategory }
  } catch (error: unknown) {
    console.warn(
      '[finance] 汇总本月支出失败:',
      error instanceof Error ? error.message : String(error),
    )
    return { total: 0, byCategory: {} }
  }
}

export async function getMonthlyExpenseTotal(): Promise<number> {
  const summary = await getMonthlyExpenseSummary()
  return summary.total
}

function budgetLine(budgets: BudgetConfig, spent: number): string {
  if (budgets.monthlyTotal > 0) {
    return `本月总预算 ${formatMoney(budgets.monthlyTotal)}，已花费 ${formatMoney(spent)}。`
  }
  return `本月未设置总预算，已花费 ${formatMoney(spent)}。`
}

function categoryLine(budgets: BudgetConfig): string | null {
  const entries = Object.entries(budgets.categoryLimits).filter(([, amount]) => amount > 0)
  if (entries.length === 0) {
    return null
  }
  return `分类预算：${entries.map(([name, amount]) => `${name} ${formatMoney(amount)}`).join('、')}。`
}

function goalsLine(goals: readonly SavingGoal[]): string | null {
  if (goals.length === 0) {
    return null
  }
  const items = goals.map(
    (goal, index) =>
      `${String(index + 1)}. ${goal.title} (已攒 ${formatMoney(goal.savedAmount)}/${formatMoney(goal.targetAmount)})`,
  )
  return `【攒钱目标】${items.join('；')}。`
}

export async function buildFinancePromptLine(): Promise<string | null> {
  const { budgets, savingGoals } = useAppStore.getState()
  const hasBudget = budgets.monthlyTotal > 0 || Object.keys(budgets.categoryLimits).length > 0
  if (!hasBudget && savingGoals.length === 0) {
    return null
  }

  const summary = await getMonthlyExpenseSummary()
  const lines: string[] = [`【财务状况】${budgetLine(budgets, summary.total)}`]
  const categories = categoryLine(budgets)
  if (categories !== null) {
    lines.push(categories)
  }
  const goals = goalsLine(savingGoals)
  if (goals !== null) {
    lines.push(goals)
  }
  lines.push('注意：如果主人要记大额支出，请结合预算和攒钱目标进行温柔劝阻。')
  return lines.join('\n')
}
