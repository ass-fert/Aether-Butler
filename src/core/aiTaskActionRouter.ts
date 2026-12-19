import type { AIAction } from './aiService'
import type { TaskPriority, TaskType } from '../../shared/ipc'
import {
  createCommandConfirmationResult,
  createCommandFailureResult,
  executeLocalCommand,
  type LocalCommandEnvironment,
  type LocalCommandExecutionResult,
} from './localCommandExecutor'
import type { LocalCommand } from './localCommandRouter'

/**
 * AI 任务/提醒动作 → 现有 LocalCommand 执行器（Batch C）。
 *
 * 与本地命令共用同一套 DB 写入、回执与幂等撤销逻辑；本模块只做 payload 校验与时间格式转换。
 * dueAt 主格式：本地时间字符串 YYYY-MM-DD HH:mm；容错输入：epoch 毫秒整数。
 */

export type TaskActionSource = 'ai' | 'plugin'

const DUE_AT_ERROR = '时间已过或格式无法识别，请重新说明。'
const LOCAL_DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readTitle(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const title = value.trim()
  return title.length === 0 ? null : title
}

function parseLocalDateTimeString(value: string): number | null {
  const match = LOCAL_DATETIME_PATTERN.exec(value.trim())
  if (match === null) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  if (
    year < 1000 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null
  }
  const date = new Date(year, month - 1, day, hour, minute, 0, 0)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null
  }
  return date.getTime()
}

type DueAtParseResult =
  | { ok: true; value: number | null }
  | { ok: false }

function parseDueAtValue(value: unknown): DueAtParseResult {
  if (value === undefined || value === null) {
    return { ok: true, value: null }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
      return { ok: false }
    }
    return { ok: true, value }
  }
  if (typeof value === 'string') {
    const parsed = parseLocalDateTimeString(value)
    return parsed === null ? { ok: false } : { ok: true, value: parsed }
  }
  return { ok: false }
}

function readDueAt(payload: Record<string, unknown>): DueAtParseResult {
  return parseDueAtValue(payload['dueAt'])
}

function readTaskType(value: unknown): { ok: true; value: TaskType | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined }
  }
  if (value === 'todo' || value === 'event') {
    return { ok: true, value }
  }
  return { ok: false }
}

function readPriority(
  value: unknown,
): { ok: true; value: TaskPriority | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined }
  }
  if (value === 'low' || value === 'normal' || value === 'high') {
    return { ok: true, value }
  }
  return { ok: false }
}

async function routeAddTask(
  action: AIAction,
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult> {
  const payload = isRecord(action.payload) ? action.payload : {}
  const title = readTitle(payload['title'])
  if (title === null) {
    return createCommandFailureResult('待办标题不能为空，未写入。')
  }
  const dueAt = readDueAt(payload)
  if (!dueAt.ok) {
    return createCommandFailureResult('待办时间格式无法识别，请重新说明。')
  }
  const taskType = readTaskType(payload['type'])
  if (!taskType.ok) {
    return createCommandFailureResult('待办参数无效，未写入。')
  }
  const priority = readPriority(payload['priority'])
  if (!priority.ok) {
    return createCommandFailureResult('待办参数无效，未写入。')
  }
  const command: LocalCommand = {
    kind: 'add_todo',
    rawText: '',
    title,
    ...(taskType.value === undefined ? {} : { taskType: taskType.value }),
    ...(dueAt.value === null ? {} : { dueAt: dueAt.value }),
    ...(priority.value === undefined ? {} : { priority: priority.value }),
  }
  return executeLocalCommand(command, env, { dbSource: source })
}

async function routeCompleteTask(
  action: AIAction,
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult> {
  const payload = isRecord(action.payload) ? action.payload : {}
  const title = readTitle(payload['title'])
  if (title === null) {
    return createCommandFailureResult('要完成的待办标题不能为空，未写入。')
  }
  return executeLocalCommand(
    { kind: 'complete_todo', rawText: '', title },
    env,
    { dbSource: source },
  )
}

async function routeCreateReminder(
  action: AIAction,
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult> {
  const payload = isRecord(action.payload) ? action.payload : {}
  const title = readTitle(payload['title'])
  if (title === null) {
    return createCommandFailureResult('提醒内容不能为空，未写入。')
  }
  const dueAt = readDueAt(payload)
  if (!dueAt.ok || dueAt.value === null || dueAt.value <= env.now()) {
    return createCommandConfirmationResult(DUE_AT_ERROR)
  }
  return executeLocalCommand(
    { kind: 'create_reminder', rawText: '', title, dueAt: dueAt.value },
    env,
    { dbSource: source },
  )
}

async function routeQueryTodayTodo(
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult> {
  return executeLocalCommand(
    { kind: 'query_today_todo', rawText: '' },
    env,
    { dbSource: source },
  )
}

async function routeQueryTodayExpense(
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult> {
  return executeLocalCommand(
    { kind: 'query_today_expense', rawText: '' },
    env,
    { dbSource: source },
  )
}

/** 非任务/提醒类 AI 动作返回 null（由 actionRouter 继续走既有处理器） */
export async function routeAiTaskAction(
  action: AIAction,
  env: LocalCommandEnvironment,
  source: TaskActionSource,
): Promise<LocalCommandExecutionResult | null> {
  switch (action.type) {
    case 'add_task':
      return routeAddTask(action, env, source)
    case 'complete_task':
      return routeCompleteTask(action, env, source)
    case 'create_reminder':
      return routeCreateReminder(action, env, source)
    case 'query_today_todo':
      return routeQueryTodayTodo(env, source)
    case 'query_today_expense':
      return routeQueryTodayExpense(env, source)
    default:
      return null
  }
}
