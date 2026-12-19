import Database from 'better-sqlite3'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LATEST_DB_VERSION,
  MAX_DB_BACKUPS,
  backupDatabase,
  getUserVersion,
  migrateDatabase,
  type DbMigration,
} from '../../electron/dbMigrations'

const LEGACY_CREATED_AT = 1_700_000_000_000

const tempDirs: string[] = []
const openDatabases: Database.Database[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-c-db-'))
  tempDirs.push(dir)
  return dir
}

function openTrackedDatabase(filePath: string): Database.Database {
  const db = new Database(filePath)
  openDatabases.push(db)
  return db
}

function createLegacyDatabase(filePath: string): void {
  const db = new Database(filePath)
  try {
    db.pragma('journal_mode = WAL')
    db.exec(`
      CREATE TABLE expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL NOT NULL,
        category TEXT NOT NULL DEFAULT '其他',
        desc TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        startTime TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX idx_expenses_date ON expenses(date);
      CREATE INDEX idx_tasks_start ON tasks(startTime);
    `)
    db.prepare(
      'INSERT INTO expenses (amount, category, desc, date, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(25.5, '其他', '午饭', '2026-12-19', LEGACY_CREATED_AT)
    db.prepare(
      'INSERT INTO tasks (title, startTime, status, created_at) VALUES (?, ?, ?, ?)',
    ).run('旧待办', '2026-12-19T09:00', 'pending', LEGACY_CREATED_AT)
  } finally {
    db.close()
  }
}

function listBackupNames(dir: string): Promise<string[]> {
  return readdir(dir).then((names) => names.filter((name) => name.endsWith('.db')).sort())
}

afterEach(async () => {
  for (const db of openDatabases.splice(0)) {
    try {
      db.close()
    } catch {
      // 断言失败时仍尽力清理
    }
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('数据库 schema 迁移（0 → 1）', () => {
  it('保留旧数据，补齐新列默认值，创建 reminders 表并生成迁移前备份', async () => {
    const dir = await makeTempDir()
    const dbPath = path.join(dir, 'butler.db')
    const backupDir = path.join(dir, 'backups')
    createLegacyDatabase(dbPath)

    const db = openTrackedDatabase(dbPath)
    db.pragma('journal_mode = WAL')

    const result = await migrateDatabase(db, {
      backupDir,
      now: () => 1_800_000_000_000,
    })

    expect(result).toMatchObject({
      fromVersion: 0,
      toVersion: LATEST_DB_VERSION,
    })
    expect(result.backupPath).not.toBeNull()
    expect(getUserVersion(db)).toBe(1)

    // 旧数据保留；新列使用默认值；due_at 不猜测；updated_at 回填
    const task = db
      .prepare(
        'SELECT title, startTime, status, created_at, type, due_at, remind_at, priority, source, deleted_at, updated_at FROM tasks WHERE id = 1',
      )
      .get()
    expect(task).toEqual({
      title: '旧待办',
      startTime: '2026-12-19T09:00',
      status: 'pending',
      created_at: LEGACY_CREATED_AT,
      type: 'todo',
      due_at: null,
      remind_at: null,
      priority: 'normal',
      source: null,
      deleted_at: null,
      updated_at: LEGACY_CREATED_AT,
    })
    const expense = db
      .prepare('SELECT amount, desc, date, created_at FROM expenses WHERE id = 1')
      .get()
    expect(expense).toEqual({
      amount: 25.5,
      desc: '午饭',
      date: '2026-12-19',
      created_at: LEGACY_CREATED_AT,
    })

    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reminders'")
        .get(),
    ).toEqual({ name: 'reminders' })
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_reminders_due_at', 'idx_reminders_deleted_at') ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: 'idx_reminders_deleted_at' }, { name: 'idx_reminders_due_at' }])

    // 备份必须是迁移前状态：v0、旧数据仍在、没有新列/reminders 表
    const backupNames = await listBackupNames(backupDir)
    expect(backupNames).toEqual(['butler-1800000000000.db'])
    const backupPath = result.backupPath
    if (backupPath === null) {
      throw new Error('迁移成功应生成备份')
    }
    const backup = openTrackedDatabase(backupPath)
    expect(getUserVersion(backup)).toBe(0)
    expect(backup.prepare('SELECT title FROM tasks WHERE id = 1').get()).toEqual({
      title: '旧待办',
    })
    expect(
      backup
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reminders'",
        )
        .get(),
    ).toBeUndefined()
    expect(
      backup
        .prepare(
          "SELECT name FROM pragma_table_info('tasks') WHERE name = 'deleted_at'",
        )
        .get(),
    ).toBeUndefined()
  })

  it('全新数据库也能从 0 迁移到 1，并生成备份（空库）', async () => {
    const dir = await makeTempDir()
    const backupDir = path.join(dir, 'backups')
    const db = openTrackedDatabase(path.join(dir, 'fresh.db'))
    db.pragma('journal_mode = WAL')

    const result = await migrateDatabase(db, { backupDir })

    expect(result.fromVersion).toBe(0)
    expect(result.toVersion).toBe(1)
    expect(getUserVersion(db)).toBe(1)
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reminders'")
        .get(),
    ).toEqual({ name: 'reminders' })
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('tasks') WHERE name = 'updated_at'")
        .get(),
    ).toEqual({ name: 'updated_at' })
    expect(await listBackupNames(backupDir)).toHaveLength(1)

    const second = await migrateDatabase(db, { backupDir })
    expect(second.backupPath).toBeNull()
    expect(await listBackupNames(backupDir)).toHaveLength(1)
  })

  it('迁移失败时整包回滚，旧数据完整，备份保留', async () => {
    const dir = await makeTempDir()
    const dbPath = path.join(dir, 'butler.db')
    const backupDir = path.join(dir, 'backups')
    createLegacyDatabase(dbPath)

    const db = openTrackedDatabase(dbPath)
    db.pragma('journal_mode = WAL')

    const failingMigrations: readonly DbMigration[] = [
      {
        version: 1,
        up(innerDb) {
          innerDb.exec('ALTER TABLE tasks ADD COLUMN should_rollback TEXT')
          innerDb.exec('CREATE TABLE should_not_exist (id INTEGER PRIMARY KEY)')
          throw new Error('模拟迁移失败')
        },
      },
    ]

    await expect(
      migrateDatabase(db, {
        backupDir,
        migrations: failingMigrations,
        now: () => 1_800_000_000_001,
      }),
    ).rejects.toThrow('模拟迁移失败')

    expect(getUserVersion(db)).toBe(0)
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('tasks') WHERE name = 'should_rollback'")
        .get(),
    ).toBeUndefined()
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'should_not_exist'",
        )
        .get(),
    ).toBeUndefined()
    expect(db.prepare('SELECT title, status FROM tasks WHERE id = 1').get()).toEqual({
      title: '旧待办',
      status: 'pending',
    })
    expect(db.prepare('SELECT amount, desc FROM expenses WHERE id = 1').get()).toEqual({
      amount: 25.5,
      desc: '午饭',
    })

    const backupNames = await listBackupNames(backupDir)
    expect(backupNames).toEqual(['butler-1800000000001.db'])
    const backup = openTrackedDatabase(path.join(backupDir, backupNames[0] ?? ''))
    expect(getUserVersion(backup)).toBe(0)
    expect(backup.prepare('SELECT title FROM tasks WHERE id = 1').get()).toEqual({
      title: '旧待办',
    })
  })

  it('迁移前备份只保留最近 5 份', async () => {
    const dir = await makeTempDir()
    const backupDir = path.join(dir, 'backups')
    const db = openTrackedDatabase(path.join(dir, 'backup.db'))
    db.pragma('journal_mode = WAL')
    db.exec('CREATE TABLE keep_me (id INTEGER PRIMARY KEY)')

    for (let index = 0; index < MAX_DB_BACKUPS + 1; index += 1) {
      await backupDatabase(db, backupDir, {
        now: () => 1_800_000_000_000 + index,
      })
    }

    const names = await listBackupNames(backupDir)
    expect(names).toHaveLength(MAX_DB_BACKUPS)
    expect(names[0]).toBe('butler-1800000000001.db')
    expect(names[MAX_DB_BACKUPS - 1]).toBe('butler-1800000000005.db')
    expect(names).not.toContain('butler-1800000000000.db')
  })
})
