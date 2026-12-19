import { describe, expect, it } from 'vitest'
import { useAppStore, type LocalReminder } from '@/store/useAppStore'

const legacyReminders: LocalReminder[] = [
  { id: 'legacy-1', title: '喝水', dueAt: 1_700_000_060_000, createdAt: 1_700_000_000_000 },
  { id: 'legacy-2', title: '交报表', dueAt: 1_700_000_120_000, createdAt: 1_700_000_001_000 },
]

describe('legacy localReminders 迁移清理', () => {
  it('removeLocalReminders 只移除成功迁移的 id，未命中时状态不变', () => {
    useAppStore.setState({ localReminders: [...legacyReminders] })

    useAppStore.getState().removeLocalReminders(['legacy-1', 'not-exist'])
    expect(useAppStore.getState().localReminders).toEqual([legacyReminders[1]])

    const before = useAppStore.getState().localReminders
    useAppStore.getState().removeLocalReminders([])
    expect(useAppStore.getState().localReminders).toBe(before)

    useAppStore.getState().removeLocalReminders(['legacy-2'])
    expect(useAppStore.getState().localReminders).toEqual([])
  })

  it('reset 会清除旧提醒队列与静默状态', () => {
    useAppStore.setState({
      localReminders: [...legacyReminders],
      silentMode: true,
    })

    useAppStore.getState().reset()

    expect(useAppStore.getState().localReminders).toEqual([])
    expect(useAppStore.getState().silentMode).toBe(false)
  })
})
