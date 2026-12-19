import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import Database from 'better-sqlite3'

type SqliteDatabase = Database.Database

/**
 * 本地数据库 schema 版本与安全迁移（Batch C）。
 *
 * 这里不引入 Electron API，便于用临时 SQLite 文件做真实迁移/备份/回滚测试。
 * 调用方负责打开数据库、设置 WAL / foreign_keys，并在迁移失败时决定降级提示。
 */

export const LATEST_DB_VERSION = 1
export const MAX_DB_BACKUPS = 5

const BACKUP_FILE_PATTERN = /^butler-(\d+)\.db$/

export interface DbMigration {
  version: number
  up: (db: SqliteDatabase) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

export function getUserVersion(db: SqliteDatabase): number {
  const value: unknown = db.pragma('user_version', { simple: true })
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return 0
  }
  return value
}

function getTableColumns(db: SqliteDatabase, table: string): Set<string> {
  const rows: unknown = db.pragma(`table_info(${table})`)
  const columns = new Set<string>()
  if (!Array.isArray(rows)) {
    return columns
  }
  for (const row of rows) {
    if (isRecord(row) && typeof row['name'] === 'string') {
      columns.add(row['name'])
    }
  }
  return columns
}

function ensureColumn(
  db: SqliteDatabase,
  table: string,
  column: string,
  definition: string,
): void {
  if (getTableColumns(db, table).has(column)) {
    return
  }
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

function migrateV1(db: SqliteDatabase): void {
  // 兼容全新数据库与旧版 v0 数据库：先确保基线表存在，再按需补列。
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount REAL NOT NULL,
      category TEXT NOT NULL DEFAULT '其他',
      desc TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      startTime TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
    CREATE INDEX IF NOT EXISTS idx_tasks_start ON tasks(startTime);
  `)

  // 旧数据保留 title/startTime/status/created_at；due_at 不猜测（保持 NULL）。
  ensureColumn(db, 'tasks', 'type', "TEXT DEFAULT 'todo'")
  ensureColumn(db, 'tasks', 'due_at', 'INTEGER')
  ensureColumn(db, 'tasks', 'remind_at', 'INTEGER')
  ensureColumn(db, 'tasks', 'priority', "TEXT DEFAULT 'normal'")
  ensureColumn(db, 'tasks', 'source', 'TEXT')
  ensureColumn(db, 'tasks', 'deleted_at', 'INTEGER')
  ensureColumn(db, 'tasks', 'updated_at', 'INTEGER')

  db.exec('UPDATE tasks SET updated_at = created_at WHERE updated_at IS NULL')

  db.exec(`
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      repeat_rule TEXT,
      notified_at INTEGER,
      snoozed_until INTEGER,
      source TEXT,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reminders_due_at ON reminders(due_at);
    CREATE INDEX IF NOT EXISTS idx_reminders_deleted_at ON reminders(deleted_at);
  `)
}

export const MIGRATIONS: readonly DbMigration[] = [
  {
    version: 1,
    up: migrateV1,
  },
]

function getLatestMigrationVersion(migrations: readonly DbMigration[]): number {
  let latest = 0
  for (const migration of migrations) {
    if (migration.version > latest) {
      latest = migration.version
    }
  }
  return latest
}

export interface MigrationRunResult {
  fromVersion: number
  toVersion: number
}

/**
 * 在单个事务内执行所有待执行迁移，并逐版本设置 PRAGMA user_version。
 * 任一步抛错都会回滚整个包（DDL 与 user_version 一起回滚）。
 */
export function runPendingMigrations(
  db: SqliteDatabase,
  migrations: readonly DbMigration[] = MIGRATIONS,
): MigrationRunResult {
  const fromVersion = getUserVersion(db)
  const pending = migrations
    .filter((migration) => migration.version > fromVersion)
    .slice()
    .sort((a, b) => a.version - b.version)

  if (pending.length === 0) {
    return { fromVersion, toVersion: fromVersion }
  }

  let toVersion = fromVersion
  const apply = db.transaction(() => {
    for (const migration of pending) {
      migration.up(db)
      db.pragma(`user_version = ${String(migration.version)}`)
      toVersion = migration.version
    }
  })
  apply()
  return { fromVersion, toVersion }
}

export interface BackupDatabaseOptions {
  keep?: number
  now?: () => number
}

export async function backupDatabase(
  db: SqliteDatabase,
  backupDir: string,
  options: BackupDatabaseOptions = {},
): Promise<string> {
  await fs.mkdir(backupDir, { recursive: true })
  const timestamp = (options.now ?? Date.now)()
  const backupPath = path.join(backupDir, `butler-${String(timestamp)}.db`)
  await db.backup(backupPath)
  await pruneDatabaseBackups(backupDir, options.keep ?? MAX_DB_BACKUPS)
  return backupPath
}

/** 只清理符合 butler-<数字>.db 命名的备份，保留最新 keep 份 */
export async function pruneDatabaseBackups(
  backupDir: string,
  keep: number = MAX_DB_BACKUPS,
): Promise<void> {
  const keepCount = Math.max(1, Math.trunc(keep))
  let entries: string[]
  try {
    entries = await fs.readdir(backupDir)
  } catch (error: unknown) {
    if (isErrnoException(error) && error.code === 'ENOENT') {
      return
    }
    throw error
  }

  const backups: Array<{ name: string; timestamp: number }> = []
  for (const name of entries) {
    const match = BACKUP_FILE_PATTERN.exec(name)
    if (match === null) {
      continue
    }
    const timestamp = Number(match[1])
    if (!Number.isFinite(timestamp)) {
      continue
    }
    backups.push({ name, timestamp })
  }

  backups.sort((a, b) => b.timestamp - a.timestamp)
  for (const backup of backups.slice(keepCount)) {
    await fs.unlink(path.join(backupDir, backup.name))
  }
}

export interface MigrateDatabaseOptions {
  backupDir: string
  migrations?: readonly DbMigration[]
  maxBackups?: number
  now?: () => number
}

export interface MigrateDatabaseResult {
  fromVersion: number
  toVersion: number
  backupPath: string | null
}

/**
 * 安全迁移入口：
 * user_version 低于目标时，先 WAL checkpoint，再备份并清理旧备份，最后事务迁移。
 * 备份或迁移失败都会抛错且保留备份；调用方负责把数据库标记为不可用并提示用户。
 */
export async function migrateDatabase(
  db: SqliteDatabase,
  options: MigrateDatabaseOptions,
): Promise<MigrateDatabaseResult> {
  const migrations = options.migrations ?? MIGRATIONS
  const targetVersion = getLatestMigrationVersion(migrations)
  const fromVersion = getUserVersion(db)

  if (fromVersion > targetVersion) {
    throw new Error(
      `数据库版本 v${String(fromVersion)} 高于当前应用支持的 v${String(targetVersion)}`,
    )
  }
  if (fromVersion === targetVersion) {
    return { fromVersion, toVersion: fromVersion, backupPath: null }
  }

  db.pragma('wal_checkpoint(TRUNCATE)')
  const backupPath = await backupDatabase(db, options.backupDir, {
    ...(options.maxBackups === undefined ? {} : { keep: options.maxBackups }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const migrated = runPendingMigrations(db, migrations)
  return { fromVersion, toVersion: migrated.toVersion, backupPath }
}
