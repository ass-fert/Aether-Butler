import type { LocalReminder } from '@/store/useAppStore'

/**
 * 旧 localReminders → DB reminders 的一次性迁移（Batch C）。
 *
 * 逐条调用 DB add_reminder（使用原 id，幂等），继续处理其它条目；
 * 返回成功 id 与失败项，由调用方写回 persist 并决定提示。
 */
export interface LegacyReminderMigrationResult {
  migratedIds: string[]
  failedReminders: LocalReminder[]
}

export async function migrateLegacyLocalReminders(
  reminders: readonly LocalReminder[],
  addReminder: (reminder: LocalReminder) => Promise<{ ok: boolean }>,
): Promise<LegacyReminderMigrationResult> {
  const migratedIds: string[] = []
  const failedReminders: LocalReminder[] = []

  for (const reminder of reminders) {
    let ok = false
    try {
      const result = await addReminder(reminder)
      ok = result.ok
    } catch {
      ok = false
    }
    if (ok) {
      migratedIds.push(reminder.id)
    } else {
      failedReminders.push(reminder)
    }
  }

  return { migratedIds, failedReminders }
}
