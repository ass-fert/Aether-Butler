/**
 * 中文时间表达解析（Batch B）。
 *
 * 只解析「文本开头」的确定性时间表达，用调用方传入的 now 作为基准：
 * - 相对时间：N 分钟后 / N 分钟之后 / N 小时后 / N 小时之后 / 半小时后 / 半个小时后
 * - 绝对时间：[今天|明天|后天]?[上午|下午|晚上]?H点(半)?
 * - 周几：周X [上午|下午|晚上]? H点(半)?
 *
 * 规则：
 * - 小时与分钟只支持阿拉伯数字；
 * - 无日期前缀的绝对时间默认今天，若已过则顺延到明天；
 * - 显式「今天」且时间已过 → pastExplicitDate=true（由路由层转成确认回执，不排到过去）；
 * - 周X 取最近的该星期；若今天是该星期且时间已过，顺延 7 天；
 * - 下午 12 点 = 12:00；晚上 12 点 → 次日 00:00；
 * - 时间表达必须位于文本开头（调用方可在前面先剥掉可选的“提醒/提醒我”）。
 */

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const RELATIVE_MINUTES = /^(\d+)\s*分钟(?:之)?后/u
const RELATIVE_HOURS = /^(\d+)\s*小时(?:之)?后/u
const RELATIVE_HALF_HOUR = /^半(?:个)?小时(?:之)?后/u
const DATE_PREFIXED = /^(今天|明天|后天)\s*(?:(上午|下午|晚上)\s*)?(\d{1,2})\s*点\s*(半)?/u
const WEEKDAY = /^周([一二三四五六日天])\s*(?:(上午|下午|晚上)\s*)?(\d{1,2})\s*点\s*(半)?/u
const BARE_CLOCK = /^(?:(上午|下午|晚上)\s*)?(\d{1,2})\s*点\s*(半)?/u

const WEEKDAY_INDEX: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
}

const DATE_OFFSET: Record<string, number> = {
  今天: 0,
  明天: 1,
  后天: 2,
}

export type TimeExpressionKind = 'relative' | 'absolute'

export interface ParsedTimeExpression {
  kind: TimeExpressionKind
  /** 解析出的目标时间（本地时区） */
  dueAt: Date
  matchedText: string
  /** 时间表达之后剩余的文本（已去掉开头空白） */
  rest: string
  /** 是否显式写了日期（今天/明天/后天/周X）；相对时间 false */
  explicitDate: boolean
  /** 显式“今天”且目标时刻已到/已过；路由层据此要求确认，不自动顺延 */
  pastExplicitDate: boolean
}

function localDate(now: Date, dayOffset: number, hour: number, minute: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute, 0, 0)
}

function buildResult(
  kind: TimeExpressionKind,
  dueAt: Date,
  matchedText: string,
  input: string,
  explicitDate: boolean,
  pastExplicitDate: boolean,
): ParsedTimeExpression {
  return {
    kind,
    dueAt,
    matchedText,
    rest: input.slice(matchedText.length).replace(/^\s+/u, ''),
    explicitDate,
    pastExplicitDate,
  }
}

/** 规范化 H 点 + 时段到 0–24 小时制；非法返回 null */
function resolveClockHour(hour: number, period: string | undefined): number | null {
  if (!Number.isInteger(hour)) {
    return null
  }
  if (period === undefined) {
    return hour >= 0 && hour <= 23 ? hour : null
  }
  if (period === '上午') {
    return hour >= 0 && hour <= 12 ? hour : null
  }
  if (period === '下午') {
    if (hour < 1 || hour > 12) {
      return null
    }
    return hour === 12 ? 12 : hour + 12
  }
  if (period === '晚上') {
    if (hour < 1 || hour > 12) {
      return null
    }
    return hour === 12 ? 24 : hour + 12
  }
  return null
}

/**
 * 从文本开头解析一个时间表达；不匹配返回 null。
 * 该函数不校验“是否有标题/是否以提醒动词开头”，这些由路由层决定。
 */
export function parseTimeExpression(text: string, now: Date): ParsedTimeExpression | null {
  const input = text.replace(/^\s+/u, '')
  if (input.length === 0) {
    return null
  }

  // ---- 相对时间 ----
  const minutesMatch = RELATIVE_MINUTES.exec(input)
  if (minutesMatch !== null) {
    const count = Number(minutesMatch[1])
    if (!Number.isFinite(count) || count <= 0) {
      return null
    }
    const matchedText = minutesMatch[0]
    return buildResult(
      'relative',
      new Date(now.getTime() + count * MINUTE_MS),
      matchedText,
      input,
      false,
      false,
    )
  }

  const hoursMatch = RELATIVE_HOURS.exec(input)
  if (hoursMatch !== null) {
    const count = Number(hoursMatch[1])
    if (!Number.isFinite(count) || count <= 0) {
      return null
    }
    const matchedText = hoursMatch[0]
    return buildResult(
      'relative',
      new Date(now.getTime() + count * HOUR_MS),
      matchedText,
      input,
      false,
      false,
    )
  }

  const halfHourMatch = RELATIVE_HALF_HOUR.exec(input)
  if (halfHourMatch !== null) {
    return buildResult(
      'relative',
      new Date(now.getTime() + 30 * MINUTE_MS),
      halfHourMatch[0],
      input,
      false,
      false,
    )
  }

  // ---- 今天/明天/后天 + 时段 + H 点 ----
  const dateMatch = DATE_PREFIXED.exec(input)
  if (dateMatch !== null) {
    const dateWord = dateMatch[1] ?? '今天'
    const period = dateMatch[2]
    const hour = resolveClockHour(Number(dateMatch[3]), period)
    if (hour === null) {
      return null
    }
    const minute = dateMatch[4] === '半' ? 30 : 0
    const offset = DATE_OFFSET[dateWord] ?? 0
    const dueAt = localDate(now, offset, hour, minute)
    const pastExplicitDate = dateWord === '今天' && dueAt.getTime() <= now.getTime()
    return buildResult(
      'absolute',
      dueAt,
      dateMatch[0],
      input,
      true,
      pastExplicitDate,
    )
  }

  // ---- 周X + 时段 + H 点 ----
  const weekdayMatch = WEEKDAY.exec(input)
  if (weekdayMatch !== null) {
    const weekdayChar = weekdayMatch[1] ?? ''
    const targetDow = WEEKDAY_INDEX[weekdayChar]
    const period = weekdayMatch[2]
    const hour = resolveClockHour(Number(weekdayMatch[3]), period)
    if (targetDow === undefined || hour === null) {
      return null
    }
    const minute = weekdayMatch[4] === '半' ? 30 : 0
    let daysAhead = (targetDow - now.getDay() + 7) % 7
    let dueAt = localDate(now, daysAhead, hour, minute)
    if (dueAt.getTime() <= now.getTime()) {
      daysAhead += 7
      dueAt = localDate(now, daysAhead, hour, minute)
    }
    return buildResult('absolute', dueAt, weekdayMatch[0], input, true, false)
  }

  // ---- 裸时间（可带时段）：默认今天，已过则明天 ----
  const bareMatch = BARE_CLOCK.exec(input)
  if (bareMatch !== null) {
    const period = bareMatch[1]
    const hour = resolveClockHour(Number(bareMatch[2]), period)
    if (hour === null) {
      return null
    }
    const minute = bareMatch[3] === '半' ? 30 : 0
    let dueAt = localDate(now, 0, hour, minute)
    if (dueAt.getTime() <= now.getTime()) {
      dueAt = localDate(now, 1, hour, minute)
    }
    return buildResult('absolute', dueAt, bareMatch[0], input, false, false)
  }

  return null
}
