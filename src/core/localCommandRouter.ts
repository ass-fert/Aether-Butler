import { parseTimeExpression } from './timeParser'
import type { TaskPriority, TaskType } from '../../shared/ipc'

/**
 * 本地优先指令路由（Batch B）。
 *
 * 纯函数：只在 LLM 之前识别少数明确的高频句式，不执行任何副作用。
 * 命中规则的原则是“宁可交给 LLM，也不误触”：
 * - 文本必须命中下方明确句式之一，才返回 LocalCommand；
 * - 仅带金额/时间、或指令词出现在句中的普通聊天返回 null；
 * - 命中句式但关键参数缺失/越界时返回 requiresConfirmation=true，
 *   由 executor 出确认回执，而不是写入或调用 LLM。
 *
 * 注意：这里不做“三个条件的或”宽松匹配——动词开头/金额/时间只是
 * 进入人工模式判断的线索，最终仍必须命中明确句式。
 */

export type LocalCommandSource =
  | 'text'
  | 'voice'
  | 'lan'
  | 'relay'
  | 'clipboard'
  | 'plugin'

export const LOCAL_COMMAND_SOURCES: readonly LocalCommandSource[] = [
  'text',
  'voice',
  'lan',
  'relay',
  'clipboard',
  'plugin',
]

export function isLocalCommandSource(value: unknown): value is LocalCommandSource {
  return (
    typeof value === 'string' &&
    LOCAL_COMMAND_SOURCES.some((source) => source === value)
  )
}

export type LocalCommandKind =
  | 'add_expense'
  | 'add_todo'
  | 'complete_todo'
  | 'query_today_expense'
  | 'query_today_todo'
  | 'create_reminder'
  | 'start_focus'
  | 'set_silent'
  | 'clear_silent'

export interface LocalCommandContext {
  now: Date
  characterName?: string
  source?: LocalCommandSource
}

interface LocalCommandBase {
  rawText: string
  source?: LocalCommandSource
  /** 解析时的当前角色名，用于生成角色化确认句（空名时缺省） */
  characterName?: string
  /** 命中句式但参数缺失/越界：executor 只出确认回执，不写入 */
  requiresConfirmation?: boolean
}

export type LocalCommand =
  | (LocalCommandBase & {
      kind: 'add_expense'
      amount: number | null
      desc: string
      category: string
    })
  | (LocalCommandBase & {
      kind: 'add_todo'
      title: string
      /** 以下字段只由 AI 动作适配器填充；本地解析保持只传 title */
      taskType?: TaskType
      dueAt?: number | null
      priority?: TaskPriority
    })
  | (LocalCommandBase & { kind: 'complete_todo'; title: string })
  | (LocalCommandBase & { kind: 'query_today_expense' })
  | (LocalCommandBase & { kind: 'query_today_todo' })
  | (LocalCommandBase & { kind: 'create_reminder'; title: string; dueAt: number | null })
  | (LocalCommandBase & { kind: 'start_focus'; minutes: number | null })
  | (LocalCommandBase & { kind: 'set_silent' })
  | (LocalCommandBase & { kind: 'clear_silent' })

const TRAILING_PUNCTUATION = /[\s。.!！?？,，;；]+$/u
const REMINDER_PREFIX = /^提醒我?\s*[:：]?\s*/u
const MAX_TEXT_LENGTH = 120
const FOCUS_MIN_MINUTES = 1
const FOCUS_MAX_MINUTES = 180
const DEFAULT_FOCUS_MINUTES = 25

function clampText(value: string, max = MAX_TEXT_LENGTH): string {
  return Array.from(value).slice(0, max).join('')
}

function normalizeForMatch(rawText: string): string {
  return rawText.trim().replace(TRAILING_PUNCTUATION, '').trim()
}

function normalizeTextPart(value: string): string {
  return clampText(value.replace(/^[\s:：,，]+/u, '').replace(TRAILING_PUNCTUATION, '').trim())
}

function createBase(rawText: string, context: LocalCommandContext): LocalCommandBase {
  const characterName = context.characterName?.trim()
  return {
    rawText,
    ...(context.source === undefined ? {} : { source: context.source }),
    ...(characterName === undefined || characterName.length === 0
      ? {}
      : { characterName: Array.from(characterName).slice(0, 40).join('') }),
  }
}

function confirmation<T extends LocalCommand>(command: T): T {
  return { ...command, requiresConfirmation: true }
}

function parseFocusMinutes(value: string | undefined, allowDefault: boolean): number | null {
  if (value === undefined) {
    return allowDefault ? DEFAULT_FOCUS_MINUTES : null
  }
  const minutes = Number(value)
  if (!Number.isFinite(minutes) || !Number.isInteger(minutes)) {
    return null
  }
  if (minutes < FOCUS_MIN_MINUTES || minutes > FOCUS_MAX_MINUTES) {
    return null
  }
  return minutes
}

function parseExpense(
  matchText: string,
  base: LocalCommandBase,
): LocalCommand | null {
  // 指令动词开头：记一笔 / 记账 / 记一下 + [金额] + [描述]
  const prefixMatch = /^(记一笔|记账|记一下)\s*(.*)$/u.exec(matchText)
  if (prefixMatch !== null) {
    const rest = prefixMatch[2] ?? ''
    const amountMatch = /^(\d+(?:\.\d+)?)\s*(?:元|块|块钱)?\s*(.*)$/u.exec(rest)
    if (amountMatch === null) {
      return confirmation({
        ...base,
        kind: 'add_expense',
        amount: null,
        desc: normalizeTextPart(rest),
        category: '其他',
      })
    }
    const amount = Number(amountMatch[1])
    const desc = normalizeTextPart(amountMatch[2] ?? '')
    if (!Number.isFinite(amount) || amount <= 0) {
      return confirmation({
        ...base,
        kind: 'add_expense',
        amount: null,
        desc,
        category: '其他',
      })
    }
    return { ...base, kind: 'add_expense', amount, desc, category: '其他' }
  }

  // 花 20 打车 / 花了 20 打车（必须带金额，避免“花钱…”误触）
  const spendMatch = /^花(?:了)?\s*(\d+(?:\.\d+)?)\s*(?:元|块|块钱)?\s*(.*)$/u.exec(matchText)
  if (spendMatch !== null) {
    const amount = Number(spendMatch[1])
    const desc = normalizeTextPart(spendMatch[2] ?? '')
    if (!Number.isFinite(amount) || amount <= 0) {
      return confirmation({
        ...base,
        kind: 'add_expense',
        amount: null,
        desc,
        category: '其他',
      })
    }
    return { ...base, kind: 'add_expense', amount, desc, category: '其他' }
  }

  // 描述在前：午饭 35 记一下
  const suffixMatch = /^(.+?)\s*(\d+(?:\.\d+)?)\s*(?:元|块|块钱)?\s*记一下$/u.exec(matchText)
  if (suffixMatch !== null) {
    const desc = normalizeTextPart(suffixMatch[1] ?? '')
    if (desc.length === 0) {
      return null
    }
    const amount = Number(suffixMatch[2])
    if (!Number.isFinite(amount) || amount <= 0) {
      return confirmation({
        ...base,
        kind: 'add_expense',
        amount: null,
        desc,
        category: '其他',
      })
    }
    return { ...base, kind: 'add_expense', amount, desc, category: '其他' }
  }

  return null
}

function parseReminder(
  matchText: string,
  context: LocalCommandContext,
  base: LocalCommandBase,
): LocalCommand | null {
  let remainder = matchText
  let leadingReminder = false

  const leadingWithMe = /^提醒我\s*[:：]?\s*/u.exec(remainder)
  if (leadingWithMe !== null) {
    leadingReminder = true
    remainder = remainder.slice(leadingWithMe[0].length)
  } else {
    // 允许“提醒 10 分钟后喝水”，但“提醒他明天来”不能误判为给自己的提醒
    const leadingBare = /^提醒\s*[:：]?\s*/u.exec(remainder)
    if (leadingBare !== null) {
      const candidate = remainder.slice(leadingBare[0].length)
      if (parseTimeExpression(candidate, context.now) !== null) {
        leadingReminder = true
        remainder = candidate
      }
    }
  }

  const parsedTime = remainder.length > 0 ? parseTimeExpression(remainder, context.now) : null

  if (parsedTime !== null) {
    let rest = parsedTime.rest
    let trailingReminder = false
    const afterPrefix = REMINDER_PREFIX.exec(rest)
    if (afterPrefix !== null) {
      trailingReminder = true
      rest = rest.slice(afterPrefix[0].length)
    }

    // 相对时间必须带提醒动词（提醒/提醒我），否则视为普通聊天（如“10 分钟后见”）
    if (parsedTime.kind === 'relative' && !leadingReminder && !trailingReminder) {
      return null
    }

    const title = normalizeTextPart(rest)

    // 显式“今天”且时间已过：不排到过去，交给确认回执
    if (parsedTime.pastExplicitDate) {
      return confirmation({
        ...base,
        kind: 'create_reminder',
        title,
        dueAt: null,
      })
    }

    if (title.length === 0) {
      return confirmation({
        ...base,
        kind: 'create_reminder',
        title: '',
        dueAt: parsedTime.dueAt.getTime(),
      })
    }

    return {
      ...base,
      kind: 'create_reminder',
      title,
      dueAt: parsedTime.dueAt.getTime(),
    }
  }

  // 指令动词开头但没有时间：确认回执（“提醒我喝水”“提醒我”）
  if (leadingReminder) {
    return confirmation({
      ...base,
      kind: 'create_reminder',
      title: normalizeTextPart(remainder),
      dueAt: null,
    })
  }

  return null
}

/**
 * 解析本地命令；不命中返回 null（调用方应继续走 LLM）。
 * 只读取 context.now，不修改任何状态。
 */
export function parseLocalCommand(
  text: string,
  context: LocalCommandContext,
): LocalCommand | null {
  const rawText = text.trim()
  if (rawText.length === 0) {
    return null
  }
  const matchText = normalizeForMatch(rawText)
  if (matchText.length === 0) {
    return null
  }
  const base = createBase(rawText, context)

  // ---- 静默 / 解除静默（完整匹配，避免句中“安静”误触） ----
  if (
    matchText === '安静' ||
    matchText === '闭嘴' ||
    matchText === '静音' ||
    matchText === '别说话'
  ) {
    return { ...base, kind: 'set_silent' }
  }
  if (matchText === '恢复说话' || matchText === '取消静默') {
    return { ...base, kind: 'clear_silent' }
  }

  // ---- 本地查询（完整匹配） ----
  if (/^今天\s*(?:总共\s*)?(?:花了多少|花费多少)\s*钱?$/u.test(matchText)) {
    return { ...base, kind: 'query_today_expense' }
  }
  if (/^(?:今天\s*)?(?:还\s*)?有什么待办$/u.test(matchText)) {
    return { ...base, kind: 'query_today_todo' }
  }

  // ---- 专注 ----
  const focusMatch = /^(?:专注|番茄钟)\s*(\d+)\s*分钟$/u.exec(matchText)
  if (focusMatch !== null) {
    const minutes = parseFocusMinutes(focusMatch[1], false)
    if (minutes === null) {
      return confirmation({ ...base, kind: 'start_focus', minutes: null })
    }
    return { ...base, kind: 'start_focus', minutes }
  }
  const startFocusMatch = /^开始专注(?:\s*(\d+)\s*分钟)?$/u.exec(matchText)
  if (startFocusMatch !== null) {
    const minutes = parseFocusMinutes(startFocusMatch[1], true)
    if (minutes === null) {
      return confirmation({ ...base, kind: 'start_focus', minutes: null })
    }
    return { ...base, kind: 'start_focus', minutes }
  }

  // ---- 记账 ----
  const expense = parseExpense(matchText, base)
  if (expense !== null) {
    return expense
  }

  // ---- 待办 ----
  const todoMatch = /^(?:记个待办|加个待办|记待办|添加待办|新增待办)\s*(.*)$/u.exec(matchText)
  if (todoMatch !== null) {
    const title = normalizeTextPart(todoMatch[1] ?? '')
    if (title.length === 0) {
      return confirmation({ ...base, kind: 'add_todo', title: '' })
    }
    return { ...base, kind: 'add_todo', title }
  }

  // ---- 完成待办 ----
  const completeMatch = /^(?:完成任务|完成待办)\s*(.*)$/u.exec(matchText)
  if (completeMatch !== null) {
    const title = normalizeTextPart(completeMatch[1] ?? '')
    if (title.length === 0) {
      return confirmation({ ...base, kind: 'complete_todo', title: '' })
    }
    return { ...base, kind: 'complete_todo', title }
  }

  // ---- 提醒 / 日程（时间表达必须在开头，或先剥“提醒我”前缀） ----
  return parseReminder(matchText, context, base)
}
