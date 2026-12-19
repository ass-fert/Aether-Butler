import { afterEach, describe, expect, it } from 'vitest'
import {
  buildFocusEndedFeedback,
  clearFocusSession,
  formatFocusRemaining,
  getFocusSession,
  setFocusSession,
} from '@/core/focusState'

afterEach(() => {
  clearFocusSession()
})

describe('专注渲染层运行态', () => {
  it('开始后保存结束时间，取消/结束清空', () => {
    expect(getFocusSession()).toBeNull()
    setFocusSession({ startedAt: 1000, endsAt: 25 * 60_000 + 1000, minutes: 25 })
    expect(getFocusSession()).toEqual({
      startedAt: 1000,
      endsAt: 25 * 60_000 + 1000,
      minutes: 25,
    })
    clearFocusSession()
    expect(getFocusSession()).toBeNull()
  })

  it('剩余时间格式为 mm:ss 并钳到 0', () => {
    expect(formatFocusRemaining(60_000, 0)).toBe('01:00')
    expect(formatFocusRemaining(65_000, 5_000)).toBe('01:00')
    expect(formatFocusRemaining(10_000, 10_000)).toBe('00:00')
    expect(formatFocusRemaining(10_000, 20_000)).toBe('00:00')
  })

  it('focus_ended 生成无撤销回执与非静默播报文案', () => {
    const feedback = buildFocusEndedFeedback('focus-1', 25)
    expect(feedback.receipt).toEqual({
      id: 'focus-1',
      kind: 'focus_ended',
      summary: '专注结束：已完成 25 分钟',
      tone: 'success',
      undoable: false,
      undone: false,
    })
    expect(feedback.ttsText).toBe('专注结束，已完成 25 分钟')
  })
})
