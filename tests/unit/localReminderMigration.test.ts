import { describe, expect, it, vi } from 'vitest'
import { migrateLegacyLocalReminders } from '@/core/localReminderMigration'
import type { LocalReminder } from '@/store/useAppStore'

const legacyReminders: LocalReminder[] = [
  { id: 'legacy-1', title: '喝水', dueAt: 1_700_000_060_000, createdAt: 1_700_000_000_000, source: 'voice' },
  { id: 'legacy-2', title: '交报表', dueAt: 1_700_000_120_000, createdAt: 1_700_000_001_000 },
  { id: 'legacy-3', title: '开会', dueAt: 1_700_000_180_000, createdAt: 1_700_000_002_000, source: 'plugin' },
]

describe('localReminders → DB 一次性迁移', () => {
  it('全部成功时返回全部 id，失败项为空，按原顺序逐条调用', async () => {
    const addReminder = vi.fn(async (_reminder: LocalReminder) => ({ ok: true }))

    const result = await migrateLegacyLocalReminders(legacyReminders, addReminder)

    expect(result.migratedIds).toEqual(['legacy-1', 'legacy-2', 'legacy-3'])
    expect(result.failedReminders).toEqual([])
    expect(addReminder).toHaveBeenCalledTimes(3)
    expect(addReminder.mock.calls.map((call) => call[0].id)).toEqual([
      'legacy-1',
      'legacy-2',
      'legacy-3',
    ])
  })

  it('部分失败时继续处理，成功项与失败项分别返回', async () => {
    const addReminder = vi.fn(async (reminder: LocalReminder) => ({
      ok: reminder.id !== 'legacy-2',
    }))

    const result = await migrateLegacyLocalReminders(legacyReminders, addReminder)

    expect(result.migratedIds).toEqual(['legacy-1', 'legacy-3'])
    expect(result.failedReminders).toEqual([legacyReminders[1]])
    expect(addReminder).toHaveBeenCalledTimes(3)
  })

  it('抛错只影响当前项，后续项继续尝试', async () => {
    const addReminder = vi.fn(async (reminder: LocalReminder) => {
      if (reminder.id === 'legacy-1') {
        throw new Error('模拟 IPC 失败')
      }
      return { ok: true }
    })

    const result = await migrateLegacyLocalReminders(legacyReminders, addReminder)

    expect(result.migratedIds).toEqual(['legacy-2', 'legacy-3'])
    expect(result.failedReminders).toEqual([legacyReminders[0]])
    expect(addReminder).toHaveBeenCalledTimes(3)
  })
})
