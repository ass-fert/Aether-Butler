import { describe, expect, it } from 'vitest'
import { MAX_LOCAL_REMINDERS, useAppStore } from '@/store/useAppStore'

describe('本地提醒 / 静默 store actions', () => {
  it('add/remove：清洗输入、来源校验、删除幂等', () => {
    useAppStore.setState({ localReminders: [] })

    const added = useAppStore.getState().addLocalReminder({
      title: '  喝水  ',
      dueAt: 123_456,
      source: 'voice',
    })
    expect(added).not.toBeNull()
    expect(added).toMatchObject({
      title: '喝水',
      dueAt: 123_456,
      source: 'voice',
    })
    const id = added?.id ?? ''
    expect(id.length).toBeGreaterThan(0)
    expect(useAppStore.getState().localReminders).toHaveLength(1)

    expect(useAppStore.getState().removeLocalReminder(id)).toBe(true)
    expect(useAppStore.getState().removeLocalReminder(id)).toBe(false)
    expect(
      useAppStore.getState().addLocalReminder({ title: '   ', dueAt: 1 }),
    ).toBeNull()
    expect(
      useAppStore.getState().addLocalReminder({ title: '无效时间', dueAt: 0 }),
    ).toBeNull()
  })

  it('达到上限 200 条后拒绝新增', () => {
    useAppStore.setState({
      localReminders: Array.from({ length: MAX_LOCAL_REMINDERS }, (_, index) => ({
        id: `seed-${String(index)}`,
        title: `提醒 ${String(index)}`,
        dueAt: index + 1,
        createdAt: index + 1,
      })),
    })

    expect(
      useAppStore.getState().addLocalReminder({ title: '额外提醒', dueAt: 999_999 }),
    ).toBeNull()
    expect(useAppStore.getState().localReminders).toHaveLength(MAX_LOCAL_REMINDERS)
  })

  it('silentMode 是运行时状态；reset 会清除提醒与静默', () => {
    useAppStore.getState().setSilentMode(true)
    expect(useAppStore.getState().silentMode).toBe(true)

    useAppStore.getState().reset()

    expect(useAppStore.getState().silentMode).toBe(false)
    expect(useAppStore.getState().localReminders).toEqual([])
  })
})
