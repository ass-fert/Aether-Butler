/**
 * Batch I-4：任务 / 记账 / 提醒的跨端同步契约。
 *
 * 本文件只包含类型、常量和纯校验函数，不引入 Node / Electron 模块。
 * 中继仍只负责路由，服务器不需要理解这些消息。
 */

import type {
  CategoryExpenseTotal,
  RecentExpenseRecord,
  RecordSource,
  TaskPriority,
  TaskType,
} from './ipc'

export const SYNC_CAPABILITY = 'sync' as const

export const SYNC_EVENT_TYPES = {
  pull: 'sync.pull',
  snapshot: 'sync.snapshot',
  write: 'sync.write',
  receipt: 'sync.receipt',
  changed: 'sync.changed',
} as const

export type SyncEventType = (typeof SYNC_EVENT_TYPES)[keyof typeof SYNC_EVENT_TYPES]

export const SYNC_DOMAINS = ['task', 'reminder', 'finance'] as const
export type SyncDomain = (typeof SYNC_DOMAINS)[number]

export const SYNC_WRITE_ACTIONS = ['finance.add', 'task.add', 'reminder.add'] as const
export type SyncWriteAction = (typeof SYNC_WRITE_ACTIONS)[number]

export const SYNC_ERROR_CODES = [
  'invalid_input',
  'event_id_conflict',
  'unsupported_action',
  'db_error',
  'too_large',
] as const
export type SyncErrorCode = (typeof SYNC_ERROR_CODES)[number]

export const SYNC_TASK_LIMIT_DEFAULT = 50
export const SYNC_REMINDER_LIMIT_DEFAULT = 50
export const SYNC_FINANCE_LIMIT_DEFAULT = 20
export const SYNC_PULL_LIMIT_MAX = 50
export const SYNC_WRITE_EVENT_ID_MAX_LENGTH = 60
export const SYNC_REMINDER_ID_PREFIX = 'rem-'
export const SYNC_MAX_AMOUNT = 999_999
export const SYNC_MAX_CATEGORY_LENGTH = 40
export const SYNC_MAX_DESC_LENGTH = 200
export const SYNC_MAX_REMINDER_TITLE_LENGTH = 120
export const SYNC_CHANGED_DEBOUNCE_MS = 500
export const SYNC_OUTBOX_LIMIT = 100
export const SYNC_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000
export const SYNC_IDEMPOTENCY_LIMIT = 500
export const SYNC_SNAPSHOT_PAYLOAD_MAX_BYTES = 63 * 1024

export type SyncTaskStatus = 'pending' | 'completed'
export type SyncReminderStatus = 'pending' | 'snoozed' | 'notified'

export interface SyncTaskItem {
  id: number
  title: string
  type: TaskType
  status: SyncTaskStatus
  dueAt: number | null
  startTime: string
  priority: TaskPriority
  source: RecordSource | null
  updatedAt: number
}

export interface SyncReminderItem {
  id: string
  title: string
  dueAt: number
  status: SyncReminderStatus
  source: RecordSource | null
  updatedAt: number
}

export interface SyncFinanceSnapshot {
  month: string
  total: number
  byCategory: CategoryExpenseTotal[]
  recent: RecentExpenseRecord[]
}

export type SyncPullPayload =
  | { domain: 'task'; limit: number }
  | { domain: 'reminder'; limit: number }
  | { domain: 'finance'; limit: number }

export type SyncWritePayload =
  | {
      action: 'finance.add'
      amount: number
      category?: string
      desc?: string
      date?: string
    }
  | { action: 'task.add'; title: string; dueAt: number | null }
  | { action: 'reminder.add'; title: string; dueAt: number }

export type SyncSnapshotPayload =
  | {
      replyTo: string
      domain: 'task'
      ok: true
      generatedAt: number
      items: SyncTaskItem[]
    }
  | {
      replyTo: string
      domain: 'reminder'
      ok: true
      generatedAt: number
      items: SyncReminderItem[]
    }
  | {
      replyTo: string
      domain: 'finance'
      ok: true
      generatedAt: number
      finance: SyncFinanceSnapshot
    }
  | {
      replyTo: string
      domain: SyncDomain | 'unknown'
      ok: false
      generatedAt: number
      code: SyncErrorCode
      message: string
    }

export type SyncReceiptAction = SyncWriteAction | 'unknown'

export type SyncReceiptPayload =
  | {
      replyTo: string
      action: SyncReceiptAction
      ok: true
      entityId: number | string
      summary: string
      duplicate: boolean
      at: number
    }
  | {
      replyTo: string
      action: SyncReceiptAction
      ok: false
      code: SyncErrorCode
      message: string
      at: number
    }

export interface SyncChangedPayload {
  domain: SyncDomain
  at: number
}

export interface SyncValidationFailure {
  ok: false
  message: string
}

export interface SyncValidationSuccess<T> {
  ok: true
  value: T
}

export type SyncValidationResult<T> =
  | SyncValidationSuccess<T>
  | SyncValidationFailure

const RECORD_SOURCES: readonly RecordSource[] = [
  'text',
  'voice',
  'lan',
  'relay',
  'clipboard',
  'plugin',
  'ai',
]

const TASK_TYPES: readonly TaskType[] = ['todo', 'event']
const TASK_PRIORITIES: readonly TaskPriority[] = ['low', 'normal', 'high']
const TASK_STATUSES: readonly SyncTaskStatus[] = ['pending', 'completed']
const REMINDER_STATUSES: readonly SyncReminderStatus[] = [
  'pending',
  'snoozed',
  'notified',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0
  )
}

function isPositiveInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0
  )
}

function isSyncDomain(value: unknown): value is SyncDomain {
  return typeof value === 'string' && SYNC_DOMAINS.includes(value as SyncDomain)
}

function isSyncWriteAction(value: unknown): value is SyncWriteAction {
  return (
    typeof value === 'string' &&
    SYNC_WRITE_ACTIONS.includes(value as SyncWriteAction)
  )
}

function isSyncErrorCode(value: unknown): value is SyncErrorCode {
  return (
    typeof value === 'string' &&
    SYNC_ERROR_CODES.includes(value as SyncErrorCode)
  )
}

function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && TASK_TYPES.includes(value as TaskType)
}

function isTaskPriority(value: unknown): value is TaskPriority {
  return (
    typeof value === 'string' &&
    TASK_PRIORITIES.includes(value as TaskPriority)
  )
}

function isTaskStatus(value: unknown): value is SyncTaskStatus {
  return (
    typeof value === 'string' &&
    TASK_STATUSES.includes(value as SyncTaskStatus)
  )
}

function isReminderStatus(value: unknown): value is SyncReminderStatus {
  return (
    typeof value === 'string' &&
    REMINDER_STATUSES.includes(value as SyncReminderStatus)
  )
}

function isRecordSource(value: unknown): value is RecordSource {
  return (
    typeof value === 'string' &&
    RECORD_SOURCES.includes(value as RecordSource)
  )
}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function isValidDateString(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) {
    return false
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  )
}

function isValidMonthString(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

function isValidAmount(value: unknown): value is number {
  if (
    !isFiniteNumber(value) ||
    value <= 0 ||
    value > SYNC_MAX_AMOUNT
  ) {
    return false
  }
  const cents = Math.round(value * 100)
  return Math.abs(value * 100 - cents) < 1e-6
}

export function isSyncTaskItem(value: unknown): value is SyncTaskItem {
  if (!isRecord(value)) {
    return false
  }
  const id = value['id']
  const title = value['title']
  const dueAt = value['dueAt']
  const startTime = value['startTime']
  const source = value['source']
  return (
    isPositiveInteger(id) &&
    typeof title === 'string' &&
    isTaskType(value['type']) &&
    isTaskStatus(value['status']) &&
    (dueAt === null || isPositiveInteger(dueAt)) &&
    typeof startTime === 'string' &&
    isTaskPriority(value['priority']) &&
    (source === null || isRecordSource(source)) &&
    isNonNegativeInteger(value['updatedAt'])
  )
}

export function isSyncReminderItem(value: unknown): value is SyncReminderItem {
  if (!isRecord(value)) {
    return false
  }
  const source = value['source']
  return (
    typeof value['id'] === 'string' &&
    value['id'].length > 0 &&
    typeof value['title'] === 'string' &&
    isPositiveInteger(value['dueAt']) &&
    isReminderStatus(value['status']) &&
    (source === null || isRecordSource(source)) &&
    isNonNegativeInteger(value['updatedAt'])
  )
}

function isCategoryExpenseTotal(value: unknown): value is CategoryExpenseTotal {
  if (!isRecord(value)) {
    return false
  }
  return (
    typeof value['category'] === 'string' &&
    isFiniteNumber(value['total']) &&
    value['total'] >= 0
  )
}

function isRecentExpenseRecord(value: unknown): value is RecentExpenseRecord {
  if (!isRecord(value)) {
    return false
  }
  return (
    isPositiveInteger(value['id']) &&
    isFiniteNumber(value['amount']) &&
    value['amount'] >= 0 &&
    typeof value['category'] === 'string' &&
    typeof value['desc'] === 'string' &&
    typeof value['date'] === 'string' &&
    isValidDateString(value['date']) &&
    isNonNegativeInteger(value['createdAt'])
  )
}

function isFinanceSnapshot(value: unknown): value is SyncFinanceSnapshot {
  if (!isRecord(value)) {
    return false
  }
  const byCategory = value['byCategory']
  const recent = value['recent']
  return (
    typeof value['month'] === 'string' &&
    isValidMonthString(value['month']) &&
    isFiniteNumber(value['total']) &&
    value['total'] >= 0 &&
    Array.isArray(byCategory) &&
    byCategory.every(isCategoryExpenseTotal) &&
    Array.isArray(recent) &&
    recent.every(isRecentExpenseRecord)
  )
}

export function isSyncSnapshotPayload(value: unknown): value is SyncSnapshotPayload {
  if (!isRecord(value)) {
    return false
  }
  const replyTo = value['replyTo']
  const generatedAt = value['generatedAt']
  const domain = value['domain']
  const ok = value['ok']
  if (
    typeof replyTo !== 'string' ||
    replyTo.length === 0 ||
    replyTo.length > 128 ||
    !isNonNegativeInteger(generatedAt) ||
    typeof ok !== 'boolean'
  ) {
    return false
  }
  if (!ok) {
    return (
      (isSyncDomain(domain) || domain === 'unknown') &&
      isSyncErrorCode(value['code']) &&
      typeof value['message'] === 'string'
    )
  }
  if (domain === 'task') {
    return Array.isArray(value['items']) && value['items'].every(isSyncTaskItem)
  }
  if (domain === 'reminder') {
    return (
      Array.isArray(value['items']) && value['items'].every(isSyncReminderItem)
    )
  }
  if (domain === 'finance') {
    return isFinanceSnapshot(value['finance'])
  }
  return false
}

export function isSyncReceiptPayload(value: unknown): value is SyncReceiptPayload {
  if (!isRecord(value)) {
    return false
  }
  const replyTo = value['replyTo']
  const action = value['action']
  const ok = value['ok']
  const at = value['at']
  if (
    typeof replyTo !== 'string' ||
    replyTo.length === 0 ||
    replyTo.length > 128 ||
    (action !== 'unknown' && !isSyncWriteAction(action)) ||
    typeof ok !== 'boolean' ||
    !isNonNegativeInteger(at)
  ) {
    return false
  }
  if (ok) {
    const entityId = value['entityId']
    return (
      (isPositiveInteger(entityId) || (typeof entityId === 'string' && entityId.length > 0)) &&
      typeof value['summary'] === 'string' &&
      value['summary'].length > 0 &&
      typeof value['duplicate'] === 'boolean'
    )
  }
  return isSyncErrorCode(value['code']) && typeof value['message'] === 'string'
}

export function isSyncChangedPayload(value: unknown): value is SyncChangedPayload {
  if (!isRecord(value)) {
    return false
  }
  return (
    isSyncDomain(value['domain']) &&
    isNonNegativeInteger(value['at']) &&
    hasOnlyKeys(value, ['domain', 'at'])
  )
}

export function validateSyncPullPayload(
  raw: unknown,
): SyncValidationResult<SyncPullPayload> {
  if (!isRecord(raw)) {
    return { ok: false, message: '拉取参数必须是对象' }
  }
  if (!hasOnlyKeys(raw, ['domain', 'limit'])) {
    return { ok: false, message: '拉取参数包含不支持的字段' }
  }
  const domain = raw['domain']
  if (!isSyncDomain(domain)) {
    return { ok: false, message: 'domain 必须是 task、reminder 或 finance' }
  }
  const rawLimit = raw['limit']
  const defaultLimit =
    domain === 'finance' ? SYNC_FINANCE_LIMIT_DEFAULT : SYNC_TASK_LIMIT_DEFAULT
  let limit = defaultLimit
  if (rawLimit !== undefined) {
    if (
      typeof rawLimit !== 'number' ||
      !Number.isInteger(rawLimit) ||
      rawLimit < 1 ||
      rawLimit > SYNC_PULL_LIMIT_MAX
    ) {
      return {
        ok: false,
        message: `limit 必须是 1~${String(SYNC_PULL_LIMIT_MAX)} 的整数`,
      }
    }
    limit = rawLimit
  }
  if (domain === 'reminder' && rawLimit === undefined) {
    limit = SYNC_REMINDER_LIMIT_DEFAULT
  }
  return { ok: true, value: { domain, limit } }
}

export function validateSyncWriteEventId(
  raw: unknown,
): SyncValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.trim().length === 0 ||
    raw.length > SYNC_WRITE_EVENT_ID_MAX_LENGTH
  ) {
    return {
      ok: false,
      message: `eventId 必须在 1~${String(SYNC_WRITE_EVENT_ID_MAX_LENGTH)} 字符之间`,
    }
  }
  return { ok: true, value: raw }
}

export function validateSyncWritePayload(
  raw: unknown,
): SyncValidationResult<SyncWritePayload> {
  if (!isRecord(raw)) {
    return { ok: false, message: '写命令参数必须是对象' }
  }
  const action = raw['action']
  if (!isSyncWriteAction(action)) {
    return { ok: false, message: '写命令 action 不受支持' }
  }

  if (action === 'finance.add') {
    if (!hasOnlyKeys(raw, ['action', 'amount', 'category', 'desc', 'date'])) {
      return { ok: false, message: 'finance.add 包含不支持的字段' }
    }
    const amount = raw['amount']
    if (!isValidAmount(amount)) {
      return {
        ok: false,
        message: `金额必须是大于 0、最多两位小数且不超过 ${String(SYNC_MAX_AMOUNT)} 的数字`,
      }
    }
    let category: string | undefined
    const rawCategory = raw['category']
    if (rawCategory !== undefined) {
      if (typeof rawCategory !== 'string') {
        return { ok: false, message: 'category 必须是文本' }
      }
      const trimmed = rawCategory.trim()
      if (trimmed.length > 0) {
        if (codePointLength(trimmed) > SYNC_MAX_CATEGORY_LENGTH) {
          return {
            ok: false,
            message: `category 不能超过 ${String(SYNC_MAX_CATEGORY_LENGTH)} 个字符`,
          }
        }
        category = trimmed
      }
    }
    let desc: string | undefined
    const rawDesc = raw['desc']
    if (rawDesc !== undefined) {
      if (typeof rawDesc !== 'string') {
        return { ok: false, message: 'desc 必须是文本' }
      }
      const trimmed = rawDesc.trim()
      if (trimmed.length > 0) {
        if (codePointLength(trimmed) > SYNC_MAX_DESC_LENGTH) {
          return {
            ok: false,
            message: `desc 不能超过 ${String(SYNC_MAX_DESC_LENGTH)} 个字符`,
          }
        }
        desc = trimmed
      }
    }
    let date: string | undefined
    const rawDate = raw['date']
    if (rawDate !== undefined) {
      if (typeof rawDate !== 'string' || !isValidDateString(rawDate)) {
        return { ok: false, message: 'date 必须是合法的 YYYY-MM-DD 日期' }
      }
      date = rawDate
    }
    const value: Extract<SyncWritePayload, { action: 'finance.add' }> = {
      action: 'finance.add',
      amount,
      ...(category === undefined ? {} : { category }),
      ...(desc === undefined ? {} : { desc }),
      ...(date === undefined ? {} : { date }),
    }
    return { ok: true, value }
  }

  if (action === 'task.add') {
    if (!hasOnlyKeys(raw, ['action', 'title', 'dueAt'])) {
      return { ok: false, message: 'task.add 包含不支持的字段' }
    }
    const rawTitle = raw['title']
    if (typeof rawTitle !== 'string') {
      return { ok: false, message: '任务标题必须是文本' }
    }
    const title = rawTitle.trim()
    if (title.length === 0) {
      return { ok: false, message: '任务标题不能为空' }
    }
    let dueAt: number | null = null
    const rawDueAt = raw['dueAt']
    if (rawDueAt !== undefined && rawDueAt !== null) {
      if (!isPositiveInteger(rawDueAt)) {
        return {
          ok: false,
          message: 'dueAt 必须是正整数毫秒时间戳或 null',
        }
      }
      dueAt = rawDueAt
    }
    return { ok: true, value: { action: 'task.add', title, dueAt } }
  }

  if (!hasOnlyKeys(raw, ['action', 'title', 'dueAt'])) {
    return { ok: false, message: 'reminder.add 包含不支持的字段' }
  }
  const rawTitle = raw['title']
  if (typeof rawTitle !== 'string') {
    return { ok: false, message: '提醒标题必须是文本' }
  }
  const title = rawTitle.trim()
  if (title.length === 0) {
    return { ok: false, message: '提醒标题不能为空' }
  }
  if (codePointLength(title) > SYNC_MAX_REMINDER_TITLE_LENGTH) {
    return {
      ok: false,
      message: `提醒标题不能超过 ${String(SYNC_MAX_REMINDER_TITLE_LENGTH)} 个字符`,
    }
  }
  const dueAt = raw['dueAt']
  if (!isPositiveInteger(dueAt)) {
    return { ok: false, message: '提醒时间必须是正整数毫秒时间戳' }
  }
  return { ok: true, value: { action: 'reminder.add', title, dueAt } }
}

export function buildSyncReminderId(eventId: string): string {
  return `${SYNC_REMINDER_ID_PREFIX}${eventId}`
}

/** PC 本地 dbOperation → sync domain；只包含 I-4 约定的写动作。 */
export function syncDomainForDbAction(
  action: string,
): SyncDomain | null {
  switch (action) {
    case 'add_expense':
    case 'delete_expense':
      return 'finance'
    case 'add_task':
    case 'complete_task':
    case 'reopen_task':
    case 'delete_task':
    case 'update_task':
      return 'task'
    case 'add_reminder':
    case 'delete_reminder':
    case 'snooze_reminder':
      return 'reminder'
    default:
      return null
  }
}
