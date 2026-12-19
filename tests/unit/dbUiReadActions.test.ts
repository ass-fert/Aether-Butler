import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (): string => testState.userDataDir,
  },
}))

import { closeDatabase, initDatabase, runDbOperation } from '../../electron/db'

const tempDirs: string[] = []

async function makeUserDataDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-h-db-read-'))
  tempDirs.push(dir)
  return dir
}

function addExpense(amount: number, date: string, desc: string): void {
  const result = runDbOperation('add_expense', {
    amount,
    category: '餐饮',
    desc,
    date,
  })
  expect(result.ok).toBe(true)
}

afterEach(async () => {
  closeDatabase()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('list_recent_expenses', () => {
  beforeEach(async () => {
    testState.userDataDir = await makeUserDataDir()
    await initDatabase()
  })

  it('validates limit and rejects unknown fields', () => {
    expect(runDbOperation('list_recent_expenses', undefined).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', {}).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: 0 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: -1 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: 1.5 }).ok).toBe(false)
    expect(runDbOperation('list_recent_expenses', { limit: '5' }).ok).toBe(false)
    expect(
      runDbOperation('list_recent_expenses', { limit: 5, extra: true }).ok,
    ).toBe(false)
  })

  it('returns records sorted by date DESC then id DESC', () => {
    addExpense(12, '2026-12-18', '前一天的早餐')
    addExpense(30, '2026-12-19', '午餐')
    addExpense(8, '2026-12-19', '咖啡')
    addExpense(5, '2026-12-17', '更早的零食')

    const result = runDbOperation('list_recent_expenses', { limit: 10 })
    expect(result.ok).toBe(true)
    const data = result.data as Array<{
      amount: number
      desc: string
      date: string
      category: string
      createdAt: number
    }>
    expect(data.map((item) => item.desc)).toEqual([
      '咖啡',
      '午餐',
      '前一天的早餐',
      '更早的零食',
    ])
    expect(data[0]).toMatchObject({
      amount: 8,
      category: '餐饮',
      date: '2026-12-19',
    })
    expect(typeof data[0]?.createdAt).toBe('number')
  })

  it('honors the requested limit and clamps values above 50', () => {
    for (let index = 0; index < 55; index += 1) {
      addExpense(index + 1, '2026-12-19', `第 ${String(index + 1)} 笔`)
    }

    const two = runDbOperation('list_recent_expenses', { limit: 2 })
    expect(two.ok).toBe(true)
    expect((two.data as unknown[]).length).toBe(2)

    const clamped = runDbOperation('list_recent_expenses', { limit: 100 })
    expect(clamped.ok).toBe(true)
    expect((clamped.data as unknown[]).length).toBe(50)
  })
})
