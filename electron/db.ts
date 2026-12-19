import { app } from 'electron'
import Database from 'better-sqlite3'
import * as path from 'node:path'
import type {
  CategoryExpenseTotal,
  DailyExpenseTotal,
  DbAction,
  DbStatus,
  IpcResult,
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
}

export interface TaskRecord {
  id: number
  title: string
  startTime: string
  status: 'pending' | 'completed'
  createdAt: number
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

  const now = Date.now()
  const statement = requireDb().prepare(
    'INSERT INTO tasks (title, startTime, status, created_at) VALUES (?, ?, ?, ?)',
  )
  const result = statement.run(title, startTime, 'pending', now)

  return {
    id: Number(result.lastInsertRowid),
    title,
    startTime,
    status: 'pending',
    createdAt: now,
  }
}

/** 查今天的日程：按 startTime 升序 */
export function getTodayTasks(): TaskRecord[] {
  const today = getLocalDateString()
  const rows = requireDb()
    .prepare(
      'SELECT id, title, startTime, status, created_at FROM tasks ORDER BY startTime ASC, id ASC',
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

/** 删除待办/日程；id 不存在视为幂等成功 */
export function deleteTaskRecord(input: unknown): { changed: boolean } {
  const result = requireDb().prepare('DELETE FROM tasks WHERE id = ?').run(parseRecordId(input))
  return { changed: result.changes > 0 }
}

/** 完成任务（status → completed）；已完成的重复调用幂等 */
export function completeTaskRecord(input: unknown): { changed: boolean } {
  const result = requireDb()
    .prepare("UPDATE tasks SET status = 'completed' WHERE id = ? AND status <> 'completed'")
    .run(parseRecordId(input))
  return { changed: result.changes > 0 }
}

/** 撤销“完成任务”（status → pending）；已 pending 的重复调用幂等 */
export function reopenTaskRecord(input: unknown): { changed: boolean } {
  const result = requireDb()
    .prepare("UPDATE tasks SET status = 'pending' WHERE id = ? AND status <> 'pending'")
    .run(parseRecordId(input))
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
