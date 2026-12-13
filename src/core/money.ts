/**
 * 金额工具（Sprint 财务中心）。
 *
 * 所有对外金额统一保留两位小数、禁止负数；进度条计算必须显式判断分母。
 * 用 `Number.EPSILON` 修正 0.1 + 0.2 这类浮点误差，避免 59.999999 被显示成 59.99。
 */

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.round((value + Number.EPSILON) * 100) / 100
}

export function clampMoney(value: number): number {
  return Math.max(0, roundMoney(value))
}

export function formatMoney(value: number): string {
  return `¥${clampMoney(value).toFixed(2)}`
}

/** 解析用户输入；非法值回落到 0，避免 NaN 进入 store */
export function parseMoneyInput(value: string): number {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return 0
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? clampMoney(parsed) : 0
}

/** 分母为 0 / 非法时返回 0；结果不封顶，便于 UI 判断超支 */
export function percentOf(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) {
    return 0
  }
  return (value / total) * 100
}

/** 进度条宽度：0~100，防除零 */
export function progressPercent(value: number, total: number): number {
  return Math.max(0, Math.min(100, percentOf(value, total)))
}
