import { app } from 'electron'
import Database from 'better-sqlite3'
import * as path from 'node:path'
import type {
  CategoryExpenseTotal,
  DailyExpenseTotal,
  DbAction,
  DbStatus,
  IpcResult,
  RecordSource,
  ReminderRecord,
  TaskPriority,
  TaskRecord,
  TaskType,
} from '../shared/ipc'
import { migrateDatabase } from './dbMigrations'

/**
 * 本地数据库（Sprint 6.3）。
 *
 * 使用 better-sqlite3：同步 API、无连接池、单文件，适合桌面端这种「一个进程、
 * 一次只写一条账」的场景。代价是原生模块，必须针对 Electron 的 ABI 重建
 * （见 package.json 的 rebuild 脚本）。
 *
 * 位置原则同 MQTT/SMTP：数据库只在主进程打开，渲染进程通过 IPC 白名单访问。
 */

const DB_FILE_NAME = 'butler.db'

/** better-sqlite3 的实例类型 */
type SqliteDatabase = Database.Database

let db: SqliteDatabase | null = null
/**
 * Batch E：better-sqlite3 原生模块是否成功构造过至少一个 Database。
 * 只在现有初始化路径里记录，不重新加载模块；迁移失败时仍为 true。
 */
let sqliteNativeAvailable = false

/** 数据库运行状态：迁移/打开失败时保持不可用，但不阻塞应用其它功能 */
let databaseStatus: DbStatus = {
  ok: false,
  schemaVersion: 0,
  message: '数据库尚未初始化。',
}

const DB_BACKUP_DIR_NAME = 'backups'

/** 记一笔账 */
export interface ExpenseInput {
  amount: number
  category?: string
  desc?: string
  /** YYYY-MM-DD；缺省用今天 */
  date?: string
}

export interface ExpenseRecord {
  id: number
  amount: number
  category: string
  desc: string
  date: string
  createdAt: number
}

/** 加一条日程 */
export interface TaskInput {
  title: string
  /** ISO 字符串或 HH:mm；缺省用当前时间 */
  startTime?: string
  type?: TaskType
  /** 到期时间（毫秒）；C 只做存储/展示，不参与提醒调度 */
  dueAt?: number | null
  priority?: TaskPriority
  source?: RecordSource
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const TASK_TYPES: readonly TaskType[] = ['todo', 'event']
const TASK_PRIORITIES: readonly TaskPriority[] = ['low', 'normal', 'high']
const RECORD_SOURCES: readonly RecordSource[] = [
  'text',
  'voice',
  'lan',
  'relay',
  'clipboard',
  'plugin',
  'ai',
]

function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && TASK_TYPES.some((candidate) => candidate === value)
}

function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === 'string' && TASK_PRIORITIES.some((candidate) => candidate === value)
}

function isRecordSource(value: unknown): value is RecordSource {
  return typeof value === 'string' && RECORD_SOURCES.some((candidate) => candidate === value)
}

function parseOptionalTaskType(value: unknown): TaskType {
  if (value === undefined || value === null) {
    return 'todo'
  }
  if (!isTaskType(value)) {
    throw new Error('待办类型必须是 todo 或 event')
  }
  return value
}

function parseOptionalTaskPriority(value: unknown): TaskPriority {
  if (value === undefined || value === null) {
    return 'normal'
  }
  if (!isTaskPriority(value)) {
    throw new Error('待办优先级必须是 low / normal / high')
  }
  return value
}

function parseOptionalDueAt(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    throw new Error('dueAt 必须是正整数毫秒时间戳')
  }
  return value
}

function parseOptionalSource(value: unknown): RecordSource | null {
  if (value === undefined || value === null) {
    return null
  }
  if (!isRecordSource(value)) {
    throw new Error('source 不是受支持的来源')
  }
  return value
}

function parseOptionalCreatedAt(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new Error('createdAt 必须是非负整数毫秒时间戳')
  }
  return value
}

function parsePositiveTimestamp(value: unknown, field: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    throw new Error(`${field} 必须是正整数毫秒时间戳`)
  }
  return value
}

function parseReminderId(input: unknown): string {
  if (!isRecord(input)) {
    throw new Error('提醒参数必须是对象')
  }
  const rawId = input['id']
  if (typeof rawId !== 'string') {
    throw new Error('提醒 id 必须是字符串')
  }
  const id = rawId.trim()
  if (id.length === 0 || id.length > 80) {
    throw new Error('提醒 id 长度必须在 1~80 之间')
  }
  return id
}

function parseReminderTitle(input: Record<string, unknown>): string {
  const rawTitle = input['title']
  if (typeof rawTitle !== 'string') {
    throw new Error('提醒标题必须是字符串')
  }
  const title = rawTitle.trim()
  const length = Array.from(title).length
  if (length === 0) {
    throw new Error('提醒标题不能为空')
  }
  if (length > 120) {
    throw new Error('提醒标题不能超过 120 个字符')
  }
  return title
}

function parseReminderDueAt(input: Record<string, unknown>): number {
  const dueAt = parseOptionalDueAt(input['dueAt'])
  if (dueAt === null) {
    throw new Error('提醒时间不能为空')
  }
  return dueAt
}

function parseNotifiedAt(input: Record<string, unknown>): number {
  const raw = input['notifiedAt']
  if (raw === undefined || raw === null) {
    return Date.now()
  }
  return parsePositiveTimestamp(raw, 'notifiedAt')
}

/** 本地日期 YYYY-MM-DD（不能用 toISOString：那是 UTC，东八区凌晨会串到前一天） */
export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

function requireDb(): SqliteDatabase {
  if (db === null) {
    throw new Error(
      databaseStatus.ok
        ? '[db] 数据库尚未初始化，请先调用 initDatabase()'
        : databaseStatus.message,
    )
  }
  return db
}

export function getDatabaseStatus(): DbStatus {
  return { ...databaseStatus }
}

/** 只读：数据库连接是否仍持有，供退出日志和测试确认 closeDatabase 已生效。 */
export function isDatabaseOpen(): boolean {
  return db !== null
}

/** 只读：健康中心用于判断 better-sqlite3 原生模块是否可用。 */
export function isBetterSqlite3Available(): boolean {
  return sqliteNativeAvailable
}

export interface DatabaseDiagnostics {
  /** 当前是否持有数据库连接（内部使用；诊断包 JSON 不导出该字段） */
  open: boolean
  userVersion: number
  degraded: boolean
  counts: {
    expenses: number
    tasks: number
    reminders: number
  } | null
}

/**
 * 只读诊断计数：PRAGMA user_version + expenses/tasks/reminders 的 COUNT(*)。
 * 不读取任何标题、备注或内容；查询失败时 counts=null 并标记降级。
 */
export function getDatabaseDiagnostics(): DatabaseDiagnostics {
  const status = getDatabaseStatus()
  if (db === null) {
    return {
      open: false,
      userVersion: status.schemaVersion,
      degraded: !status.ok,
      counts: null,
    }
  }

  try {
    const rawVersion = db.pragma('user_version', { simple: true })
    const userVersion =
      typeof rawVersion === 'number' && Number.isFinite(rawVersion)
        ? Math.trunc(rawVersion)
        : status.schemaVersion
    const countRows = (table: 'expenses' | 'tasks' | 'reminders'): number => {
      const row = db
        ?.prepare(`SELECT COUNT(*) AS count FROM ${table}`)
        .get() as { count?: unknown } | undefined
      const value = row?.count
      return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
    }
    return {
      open: true,
      userVersion,
      degraded: !status.ok,
      counts: {
        expenses: countRows('expenses'),
        tasks: countRows('tasks'),
        reminders: countRows('reminders'),
      },
    }
  } catch (error: unknown) {
    console.error('[db] 读取诊断计数失败:', toMessage(error))
    return {
      open: true,
      userVersion: status.schemaVersion,
      degraded: true,
      counts: null,
    }
  }
}

/** 打开数据库并安全迁移 schema；重复调用安全 */
export async function initDatabase(): Promise<void> {
  if (db !== null) {
    return
  }

  const dbPath = path.join(app.getPath('userData'), DB_FILE_NAME)
  const backupDir = path.join(app.getPath('userData'), DB_BACKUP_DIR_NAME)
  let opened: SqliteDatabase | null = null

  try {
    opened = new Database(dbPath)
    sqliteNativeAvailable = true
    // WAL 让读写不互相阻塞；桌面端并发很低，但这点开销换来的稳定性值得
    opened.pragma('journal_mode = WAL')
    opened.pragma('foreign_keys = ON')

    const migration = await migrateDatabase(opened, { backupDir })
    if (migration.backupPath !== null) {
      console.info('[db] 迁移前备份已生成:', migration.backupPath)
    }
    if (migration.fromVersion !== migration.toVersion) {
      console.info(
        `[db] 数据库 schema 已迁移：v${String(migration.fromVersion)} → v${String(migration.toVersion)}`,
      )
    }

    db = opened
    databaseStatus = {
      ok: true,
      schemaVersion: migration.toVersion,
      message: `数据库正常（schema v${String(migration.toVersion)}）。`,
    }
    console.info('[db] 已打开数据库:', dbPath)
    console.info(
      `[db] better-sqlite3 运行环境：ABI=${process.versions.modules}, asar=${__dirname.includes('app.asar') ? 'yes' : 'no'}`,
    )
  } catch (error: unknown) {
    if (opened !== null) {
      try {
        opened.close()
      } catch (closeError: unknown) {
        console.error('[db] 迁移失败后关闭数据库失败:', toMessage(closeError))
      }
    }
    db = null
    const reason = toMessage(error)
    const message = `数据库初始化失败：${reason}；重启应用可重试迁移。`
    databaseStatus = { ok: false, schemaVersion: 0, message }
    console.error('[db] 打开/迁移数据库失败:', reason)
    throw new Error(message)
  }
}

export function closeDatabase(): void {
  const current = db
  db = null
  if (current === null) {
    return
  }
  try {
    current.close()
  } catch (error: unknown) {
    console.error('[db] 关闭数据库失败:', toMessage(error))
  }
}

interface ExpenseRow {
  id: number
  amount: number
  category: string
  desc: string
  date: string
  created_at: number
}

interface TaskRow {
  id: number
  title: string
  startTime: string
  status: string
  created_at: number
  type: string | null
  due_at: number | null
  remind_at: number | null
  priority: string | null
  source: string | null
  deleted_at: number | null
  updated_at: number | null
}

interface ReminderRow {
  id: string
  title: string
  due_at: number
  repeat_rule: string | null
  notified_at: number | null
  snoozed_until: number | null
  source: string | null
  created_at: number
  deleted_at: number | null
  updated_at: number
}

function mapExpense(row: ExpenseRow): ExpenseRecord {
  return {
    id: row.id,
    amount: row.amount,
    category: row.category,
    desc: row.desc,
    date: row.date,
    createdAt: row.created_at,
  }
}

function mapTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    title: row.title,
    startTime: row.startTime,
    status: row.status === 'completed' ? 'completed' : 'pending',
    createdAt: row.created_at,
    type: isTaskType(row.type) ? row.type : 'todo',
    dueAt: typeof row.due_at === 'number' && Number.isFinite(row.due_at) ? row.due_at : null,
    remindAt:
      typeof row.remind_at === 'number' && Number.isFinite(row.remind_at)
        ? row.remind_at
        : null,
    priority: isTaskPriority(row.priority) ? row.priority : 'normal',
    source: isRecordSource(row.source) ? row.source : null,
    updatedAt:
      typeof row.updated_at === 'number' && Number.isFinite(row.updated_at)
        ? row.updated_at
        : row.created_at,
    deletedAt:
      typeof row.deleted_at === 'number' && Number.isFinite(row.deleted_at)
        ? row.deleted_at
        : null,
  }
}

function mapReminder(row: ReminderRow): ReminderRecord {
  return {
    id: row.id,
    title: row.title,
    dueAt: row.due_at,
    repeatRule: typeof row.repeat_rule === 'string' ? row.repeat_rule : null,
    notifiedAt:
      typeof row.notified_at === 'number' && Number.isFinite(row.notified_at)
        ? row.notified_at
        : null,
    snoozedUntil:
      typeof row.snoozed_until === 'number' && Number.isFinite(row.snoozed_until)
        ? row.snoozed_until
        : null,
    source: isRecordSource(row.source) ? row.source : null,
    createdAt: row.created_at,
    deletedAt:
      typeof row.deleted_at === 'number' && Number.isFinite(row.deleted_at)
        ? row.deleted_at
        : null,
    updatedAt: row.updated_at,
  }
}

/** 记一笔账；返回落库后的完整记录 */
export function addExpense(input: unknown): ExpenseRecord {
  if (!isRecord(input)) {
    throw new Error('记账数据必须是对象')
  }

  const rawAmount = input['amount']
  const amount =
    typeof rawAmount === 'number'
      ? rawAmount
      : typeof rawAmount === 'string' && rawAmount.trim().length > 0
        ? Number(rawAmount)
        : Number.NaN
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('金额必须是大于 0 的数字')
  }

  const rawCategory = input['category']
  const category =
    typeof rawCategory === 'string' && rawCategory.trim().length > 0 ? rawCategory.trim() : '其他'

  const rawDesc = input['desc']
  const desc = typeof rawDesc === 'string' ? rawDesc.trim() : ''

  const rawDate = input['date']
  const date =
    typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
      ? rawDate
      : getLocalDateString()

  const now = Date.now()
  const statement = requireDb().prepare(
    'INSERT INTO expenses (amount, category, desc, date, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  const result = statement.run(amount, category, desc, date, now)

  return {
    id: Number(result.lastInsertRowid),
    amount,
    category,
    desc,
    date,
    createdAt: now,
  }
}

/** 查今天的账 */
export function getTodayExpenses(): ExpenseRecord[] {
  const rows = requireDb()
    .prepare(
      'SELECT id, amount, category, desc, date, created_at FROM expenses WHERE date = ? ORDER BY id DESC',
    )
    .all(getLocalDateString()) as ExpenseRow[]
  return rows.map(mapExpense)
}

/** 金额按分取整，避免 SUM 的浮点尾差（如 0.30000000000000004） */
function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100
}

interface CategoryTotalRow {
  category: string
  total: number
}

interface DailyTotalRow {
  date: string
  total: number
}

/**
 * 指定月份（YYYY-MM）的支出分类汇总。
 * 月份必须已校验；空月份返回空数组，而不是抛错。
 */
export function getExpensesByCategory(month: string): CategoryExpenseTotal[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('月份格式必须是 YYYY-MM')
  }

  const rows = requireDb()
    .prepare(
      `SELECT category, SUM(amount) AS total
       FROM expenses
       WHERE date LIKE ?
       GROUP BY category
       ORDER BY total DESC, category ASC`,
    )
    .all(`${month}-%`) as CategoryTotalRow[]

  return rows.map((row) => ({
    category: row.category,
    total: roundCurrency(Number(row.total) || 0),
  }))
}

/**
 * 最近 N 天的每日支出。
 *
 * 没有支出的日期会补 0：趋势图的 X 轴必须连续，
 * 否则「三天没花钱」会消失在折线里，看起来像数据丢失。
 */
export function getRecentExpensesTrend(days: number): DailyExpenseTotal[] {
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('天数必须是 1~365 的整数')
  }

  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1))
  const startKey = getLocalDateString(start)
  const endKey = getLocalDateString(today)

  const rows = requireDb()
    .prepare(
      `SELECT date, SUM(amount) AS total
       FROM expenses
       WHERE date >= ? AND date <= ?
       GROUP BY date`,
    )
    .all(startKey, endKey) as DailyTotalRow[]

  const totals = new Map<string, number>()
  for (const row of rows) {
    totals.set(row.date, roundCurrency(Number(row.total) || 0))
  }

  const result: DailyExpenseTotal[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset)
    const key = getLocalDateString(date)
    result.push({
      date: key.slice(5),
      total: totals.get(key) ?? 0,
    })
  }
  return result
}

function assertOnlyFields(
  input: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new Error(`${label} 不接受字段: ${key}`)
    }
  }
}

/**
 * 最近记账记录（财务卡片流的“查看全部”）。
 * expenses 表使用硬删除，没有 deleted_at；limit 上限 50，超过时裁剪。
 */
export function listRecentExpenses(input: unknown): ExpenseRecord[] {
  if (!isRecord(input)) {
    throw new Error('参数必须是对象')
  }
  assertOnlyFields(input, ['limit'], 'list_recent_expenses')
  const rawLimit = input['limit']
  if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1) {
    throw new Error('limit 必须为正整数')
  }
  const limit = Math.min(rawLimit, 50)
  const rows = requireDb()
    .prepare(
      `SELECT id, amount, category, desc, date, created_at
       FROM expenses
       ORDER BY date DESC, id DESC
       LIMIT ?`,
    )
    .all(limit) as ExpenseRow[]
  return rows.map(mapExpense)
}

/** 加一条日程 */
export function addTask(input: unknown): TaskRecord {
  if (!isRecord(input)) {
    throw new Error('日程数据必须是对象')
  }

  const rawTitle = input['title']
  if (typeof rawTitle !== 'string' || rawTitle.trim().length === 0) {
    throw new Error('日程标题不能为空')
  }
  const title = rawTitle.trim()

  const rawStart = input['startTime']
  const startTime =
    typeof rawStart === 'string' && rawStart.trim().length > 0
      ? rawStart.trim()
      : new Date().toTimeString().slice(0, 5)

  const type = parseOptionalTaskType(input['type'])
  const dueAt = parseOptionalDueAt(input['dueAt'])
  const priority = parseOptionalTaskPriority(input['priority'])
  const source = parseOptionalSource(input['source'])
  const now = Date.now()
  const statement = requireDb().prepare(
    `INSERT INTO tasks
      (title, startTime, status, created_at, type, due_at, remind_at, priority, source, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?)`,
  )
  const result = statement.run(title, startTime, 'pending', now, type, dueAt, priority, source, now)

  return {
    id: Number(result.lastInsertRowid),
    title,
    startTime,
    status: 'pending',
    createdAt: now,
    type,
    dueAt,
    remindAt: null,
    priority,
    source,
    updatedAt: now,
    deletedAt: null,
  }
}

/** 查今天的日程：按 startTime 升序；软删除的条目不可见 */
export function getTodayTasks(): TaskRecord[] {
  const today = getLocalDateString()
  const rows = requireDb()
    .prepare(
      `SELECT id, title, startTime, status, created_at, type, due_at, remind_at, priority, source, deleted_at, updated_at
       FROM tasks
       WHERE deleted_at IS NULL
       ORDER BY startTime ASC, id ASC`,
    )
    .all() as TaskRow[]

  // 「今天」的判定放在 JS 里：startTime 既可能是完整日期时间（2026-12-10T09:30），
  // 也可能只是 "09:30"（纯时间视为每天都有），用 SQL 的 LIKE 拼这种逻辑很容易写错
  const filtered = rows.filter((row) => {
    if (row.startTime.includes('-')) {
      return row.startTime.startsWith(today)
    }
    return true
  })

  return filtered.map(mapTask)
}

interface ListTasksOptions {
  status?: TaskRecord['status']
  type?: TaskType
  since?: number
  until?: number
  limit: number
}

const LIST_TASKS_DEFAULT_LIMIT = 200

function parseListTasksOptions(input: unknown): ListTasksOptions {
  if (!isRecord(input)) {
    throw new Error('参数必须是对象')
  }
  assertOnlyFields(input, ['status', 'type', 'since', 'until', 'limit'], 'list_tasks')

  const options: ListTasksOptions = { limit: LIST_TASKS_DEFAULT_LIMIT }

  const rawStatus = input['status']
  if (rawStatus !== undefined) {
    if (rawStatus !== 'pending' && rawStatus !== 'completed') {
      throw new Error('status 必须是 pending 或 completed')
    }
    options.status = rawStatus
  }

  const rawType = input['type']
  if (rawType !== undefined) {
    if (!isTaskType(rawType)) {
      throw new Error('type 必须是 todo 或 event')
    }
    options.type = rawType
  }

  const rawSince = input['since']
  if (rawSince !== undefined) {
    options.since = parsePositiveTimestamp(rawSince, 'since')
  }
  const rawUntil = input['until']
  if (rawUntil !== undefined) {
    options.until = parsePositiveTimestamp(rawUntil, 'until')
  }
  if (options.since !== undefined && options.until !== undefined && options.since > options.until) {
    throw new Error('since 不能大于 until')
  }

  const rawLimit = input['limit']
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1) {
      throw new Error('limit 必须为正整数')
    }
    options.limit = Math.min(rawLimit, LIST_TASKS_DEFAULT_LIMIT)
  }

  return options
}

/**
 * 把 startTime 解析为“有效时间”（本地时区毫秒时间戳）。
 *
 * - 纯 HH:mm：视为今天的该时刻（与 get_today_tasks 的“纯时间每天都有”语义一致）
 * - YYYY-MM-DD：本地零点（不能用 new Date('YYYY-MM-DD')，那是 UTC）
 * - 其它完整日期/时间：空格归一为 T 后按本地时间解析
 *
 * 解析失败返回 null（该任务没有有效时间）。
 */
function parseStartTimeEffectiveAt(raw: string, now: Date): number | null {
  const value = raw.trim()
  if (value.length === 0) {
    return null
  }

  const timeOnly = /^(\d{1,2}):(\d{2})$/.exec(value)
  if (timeOnly !== null) {
    const hours = Number(timeOnly[1])
    const minutes = Number(timeOnly[2])
    if (hours > 23 || minutes > 59) {
      return null
    }
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0).getTime()
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (dateOnly !== null) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    const date = new Date(year, month - 1, day)
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return null
    }
    return date.getTime()
  }

  const parsed = new Date(value.replace(' ', 'T'))
  const time = parsed.getTime()
  return Number.isNaN(time) ? null : time
}

/** 有效时间：due_at 优先；没有 due_at 时从 startTime 推导 */
function getTaskEffectiveAt(row: TaskRow, now: Date): number | null {
  if (typeof row.due_at === 'number' && Number.isFinite(row.due_at)) {
    return row.due_at
  }
  return parseStartTimeEffectiveAt(row.startTime, now)
}

/**
 * 列出所有未软删除的任务。
 *
 * 支持 status / type 过滤与有效时间范围 [since, until]（闭区间）。
 * 排序：有效时间升序，其次 id 升序；无有效时间的任务排在最后。
 * 带时间范围时无有效时间的任务会被排除。
 */
export function listTasks(input: unknown): TaskRecord[] {
  const options = parseListTasksOptions(input)
  const now = new Date()
  const rows = requireDb()
    .prepare(
      `SELECT id, title, startTime, status, created_at, type, due_at, remind_at, priority, source, deleted_at, updated_at
       FROM tasks
       WHERE deleted_at IS NULL
       ORDER BY id ASC`,
    )
    .all() as TaskRow[]

  const entries: Array<{ task: TaskRecord; effectiveAt: number | null }> = []
  for (const row of rows) {
    const task = mapTask(row)
    if (options.status !== undefined && task.status !== options.status) {
      continue
    }
    if (options.type !== undefined && task.type !== options.type) {
      continue
    }
    const effectiveAt = getTaskEffectiveAt(row, now)
    if (options.since !== undefined || options.until !== undefined) {
      if (effectiveAt === null) {
        continue
      }
      if (options.since !== undefined && effectiveAt < options.since) {
        continue
      }
      if (options.until !== undefined && effectiveAt > options.until) {
        continue
      }
    }
    entries.push({ task, effectiveAt })
  }

  entries.sort((a, b) => {
    if (a.effectiveAt === null || b.effectiveAt === null) {
      if (a.effectiveAt === b.effectiveAt) {
        return a.task.id - b.task.id
      }
      return a.effectiveAt === null ? 1 : -1
    }
    if (a.effectiveAt !== b.effectiveAt) {
      return a.effectiveAt - b.effectiveAt
    }
    return a.task.id - b.task.id
  })

  return entries.slice(0, options.limit).map((entry) => entry.task)
}

/** 校验撤销/状态变更类操作的 id 参数（正整数） */
function parseRecordId(input: unknown): number {
  if (!isRecord(input)) {
    throw new Error('参数必须是对象')
  }
  const rawId = input['id']
  if (typeof rawId !== 'number' || !Number.isInteger(rawId) || rawId <= 0) {
    throw new Error('id 必须是正整数')
  }
  return rawId
}

/** 删除支出记录（Batch B 撤销本地记账）；id 不存在视为幂等成功 */
export function deleteExpenseRecord(input: unknown): { changed: boolean } {
  const result = requireDb().prepare('DELETE FROM expenses WHERE id = ?').run(parseRecordId(input))
  return { changed: result.changes > 0 }
}

/** 软删除待办/日程（tombstone）；id 不存在或已删除视为幂等成功 */
export function deleteTaskRecord(input: unknown): { changed: boolean } {
  const now = Date.now()
  const result = requireDb()
    .prepare('UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(now, now, parseRecordId(input))
  return { changed: result.changes > 0 }
}

/** 完成任务（status → completed）；已完成的重复调用幂等 */
export function completeTaskRecord(input: unknown): { changed: boolean } {
  const now = Date.now()
  const result = requireDb()
    .prepare(
      "UPDATE tasks SET status = 'completed', updated_at = ? WHERE id = ? AND deleted_at IS NULL AND status <> 'completed'",
    )
    .run(now, parseRecordId(input))
  return { changed: result.changes > 0 }
}

/** 撤销“完成任务”（status → pending）；已 pending 的重复调用幂等 */
export function reopenTaskRecord(input: unknown): { changed: boolean } {
  const now = Date.now()
  const result = requireDb()
    .prepare(
      "UPDATE tasks SET status = 'pending', updated_at = ? WHERE id = ? AND deleted_at IS NULL AND status <> 'pending'",
    )
    .run(now, parseRecordId(input))
  return { changed: result.changes > 0 }
}

interface UpdateTaskInput {
  id: number
  title?: string
  priority?: TaskPriority
  dueAt?: number | null
  startTime?: string
}

function parseUpdateTaskInput(input: unknown): UpdateTaskInput {
  if (!isRecord(input)) {
    throw new Error('参数必须是对象')
  }
  assertOnlyFields(input, ['id', 'title', 'priority', 'dueAt', 'startTime'], 'update_task')
  const update: UpdateTaskInput = { id: parseRecordId(input) }

  const rawTitle = input['title']
  if (rawTitle !== undefined) {
    if (typeof rawTitle !== 'string' || rawTitle.trim().length === 0) {
      throw new Error('title 必须是非空字符串')
    }
    update.title = rawTitle.trim()
  }

  const rawPriority = input['priority']
  if (rawPriority !== undefined) {
    if (!isTaskPriority(rawPriority)) {
      throw new Error('priority 必须是 low / normal / high')
    }
    update.priority = rawPriority
  }

  const rawDueAt = input['dueAt']
  if (rawDueAt !== undefined) {
    update.dueAt = parseOptionalDueAt(rawDueAt)
  }

  const rawStartTime = input['startTime']
  if (rawStartTime !== undefined) {
    if (typeof rawStartTime !== 'string' || rawStartTime.trim().length === 0) {
      throw new Error('startTime 必须是非空字符串')
    }
    update.startTime = rawStartTime.trim()
  }

  if (
    update.title === undefined &&
    update.priority === undefined &&
    update.dueAt === undefined &&
    update.startTime === undefined
  ) {
    throw new Error('至少需要提供 title / priority / dueAt / startTime 之一')
  }

  return update
}

/**
 * 只更新可编辑字段（title / priority / dueAt / startTime）。
 *
 * - 只允许这些字段，type / status / source 等一律拒绝
 * - 只命中未软删除的行，不会复活 tombstone
 * - 所有提供的值都与当前值相同时不写库（幂等，不刷新 updated_at）
 */
export function updateTaskRecord(input: unknown): { changed: boolean; task: TaskRecord | null } {
  const update = parseUpdateTaskInput(input)
  const connection = requireDb()
  const selectSql = `SELECT id, title, startTime, status, created_at, type, due_at, remind_at, priority, source, deleted_at, updated_at
     FROM tasks
     WHERE id = ? AND deleted_at IS NULL`

  const currentRow = connection.prepare(selectSql).get(update.id) as TaskRow | undefined
  if (currentRow === undefined) {
    return { changed: false, task: null }
  }
  const current = mapTask(currentRow)

  const nextTitle = update.title ?? current.title
  const nextPriority = update.priority ?? current.priority
  const nextDueAt = update.dueAt !== undefined ? update.dueAt : current.dueAt
  const nextStartTime = update.startTime ?? current.startTime

  if (
    nextTitle === current.title &&
    nextPriority === current.priority &&
    nextDueAt === current.dueAt &&
    nextStartTime === current.startTime
  ) {
    return { changed: false, task: current }
  }

  const assignments: string[] = []
  const values: Array<string | number | null> = []
  if (nextTitle !== current.title) {
    assignments.push('title = ?')
    values.push(nextTitle)
  }
  if (nextPriority !== current.priority) {
    assignments.push('priority = ?')
    values.push(nextPriority)
  }
  if (nextDueAt !== current.dueAt) {
    assignments.push('due_at = ?')
    values.push(nextDueAt)
  }
  if (nextStartTime !== current.startTime) {
    assignments.push('startTime = ?')
    values.push(nextStartTime)
  }
  assignments.push('updated_at = ?')
  values.push(Date.now())
  values.push(update.id)

  const result = connection
    .prepare(`UPDATE tasks SET ${assignments.join(', ')} WHERE id = ? AND deleted_at IS NULL`)
    .run(...values)
  if (result.changes === 0) {
    return { changed: false, task: null }
  }

  const updatedRow = connection.prepare(selectSql).get(update.id) as TaskRow | undefined
  if (updatedRow === undefined) {
    return { changed: false, task: null }
  }
  return { changed: true, task: mapTask(updatedRow) }
}

/** 添加提醒：id 幂等；已有记录（含软删除 tombstone）不会被覆盖或复活 */
export function addReminderRecord(input: unknown): ReminderRecord {
  if (!isRecord(input)) {
    throw new Error('提醒参数必须是对象')
  }
  const id = parseReminderId(input)
  const title = parseReminderTitle(input)
  const dueAt = parseReminderDueAt(input)
  const source = parseOptionalSource(input['source'])
  const createdAtInput = parseOptionalCreatedAt(input['createdAt'])
  const now = Date.now()
  const createdAt = createdAtInput ?? now
  const dbConnection = requireDb()

  dbConnection
    .prepare(
      `INSERT INTO reminders
        (id, title, due_at, repeat_rule, notified_at, snoozed_until, source, created_at, deleted_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, NULL, ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .run(id, title, dueAt, source, createdAt, createdAt)

  const row = dbConnection
    .prepare(
      `SELECT id, title, due_at, repeat_rule, notified_at, snoozed_until, source, created_at, deleted_at, updated_at
       FROM reminders WHERE id = ?`,
    )
    .get(id) as ReminderRow | undefined
  if (row === undefined) {
    throw new Error('提醒写入后未能读取')
  }
  return mapReminder(row)
}

/** 软删除提醒（tombstone）；幂等 */
export function deleteReminderRecord(input: unknown): { changed: boolean } {
  const id = parseReminderId(input)
  const now = Date.now()
  const result = requireDb()
    .prepare(
      'UPDATE reminders SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    )
    .run(now, now, id)
  return { changed: result.changes > 0 }
}

/** 列出未删除提醒：按到期时间升序 */
export function listReminders(): ReminderRecord[] {
  const rows = requireDb()
    .prepare(
      `SELECT id, title, due_at, repeat_rule, notified_at, snoozed_until, source, created_at, deleted_at, updated_at
       FROM reminders
       WHERE deleted_at IS NULL
       ORDER BY due_at ASC, id ASC`,
    )
    .all() as ReminderRow[]
  return rows.map(mapReminder)
}

/** 条件标记已通知；只有原 notified_at 为 NULL 且未删除时 changed=true */
export function markReminderNotifiedRecord(input: unknown): { changed: boolean } {
  if (!isRecord(input)) {
    throw new Error('提醒参数必须是对象')
  }
  const id = parseReminderId(input)
  const notifiedAt = parseNotifiedAt(input)
  const result = requireDb()
    .prepare(
      'UPDATE reminders SET notified_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND notified_at IS NULL',
    )
    .run(notifiedAt, notifiedAt, id)
  return { changed: result.changes === 1 }
}

/** 推迟提醒：设置 snoozed_until 并清空 notified_at，使调度器重新参与选择 */
export function snoozeReminderRecord(input: unknown): { changed: boolean } {
  if (!isRecord(input)) {
    throw new Error('提醒参数必须是对象')
  }
  const id = parseReminderId(input)
  const snoozedUntil = parsePositiveTimestamp(input['snoozedUntil'], 'snoozedUntil')
  const now = Date.now()
  const result = requireDb()
    .prepare(
      `UPDATE reminders
       SET snoozed_until = ?, notified_at = NULL, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL
         AND (snoozed_until IS NOT ? OR notified_at IS NOT NULL)`,
    )
    .run(snoozedUntil, now, id, snoozedUntil)
  return { changed: result.changes > 0 }
}

/**
 * 数据库操作的统一入口（白名单）。
 *
 * 之所以把 switch 放在这里而不是 ipc.ts：ipc 层只该关心「参数形状是否合法」，
 * 业务动作的穷举保护放在数据层，新增 action 时编译器会在这里提醒你补分支。
 */
export function runDbOperation(action: DbAction, payload: unknown): IpcResult {
  try {
    switch (action) {
      case 'add_expense': {
        const record = addExpense(payload)
        return { ok: true, data: record }
      }
      case 'get_today_expenses': {
        return { ok: true, data: getTodayExpenses() }
      }
      case 'add_task': {
        const record = addTask(payload)
        return { ok: true, data: record }
      }
      case 'get_today_tasks': {
        return { ok: true, data: getTodayTasks() }
      }
      case 'delete_expense': {
        return { ok: true, data: deleteExpenseRecord(payload) }
      }
      case 'delete_task': {
        return { ok: true, data: deleteTaskRecord(payload) }
      }
      case 'complete_task': {
        return { ok: true, data: completeTaskRecord(payload) }
      }
      case 'reopen_task': {
        return { ok: true, data: reopenTaskRecord(payload) }
      }
      case 'add_reminder': {
        const record = addReminderRecord(payload)
        return { ok: true, data: record }
      }
      case 'delete_reminder': {
        return { ok: true, data: deleteReminderRecord(payload) }
      }
      case 'list_reminders': {
        return { ok: true, data: listReminders() }
      }
      case 'mark_reminder_notified': {
        return { ok: true, data: markReminderNotifiedRecord(payload) }
      }
      case 'snooze_reminder': {
        return { ok: true, data: snoozeReminderRecord(payload) }
      }
      case 'list_recent_expenses': {
        return { ok: true, data: listRecentExpenses(payload) }
      }
      case 'list_tasks': {
        return { ok: true, data: listTasks(payload) }
      }
      case 'update_task': {
        return { ok: true, data: updateTaskRecord(payload) }
      }
      default: {
        const exhaustive: never = action
        return { ok: false, error: `未知的数据库动作: ${String(exhaustive)}` }
      }
    }
  } catch (error: unknown) {
    console.error('[db] 操作失败:', action, toMessage(error))
    return { ok: false, error: toMessage(error) }
  }
}
