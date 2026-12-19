import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultToastDurationMs,
  dismissToast,
  getToastSnapshot,
  resetToastQueueForTests,
  showToast,
} from '@/core/toastQueue'

function messages() {
  return getToastSnapshot().map((item) => item.message)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  resetToastQueueForTests()
})

afterEach(() => {
  resetToastQueueForTests()
  vi.useRealTimers()
})

describe('全局 Toast 队列', () => {
  it('最多 3 条可见，后续 FIFO 等待，关闭后补位', () => {
    showToast({ tone: 'info', message: '1' })
    showToast({ tone: 'info', message: '2' })
    showToast({ tone: 'info', message: '3' })
    const fourth = showToast({ tone: 'info', message: '4' })
    expect(messages()).toEqual(['1', '2', '3'])

    dismissToast(getToastSnapshot()[0].id)
    expect(messages()).toEqual(['2', '3', '4'])

    dismissToast(fourth)
    expect(messages()).toEqual(['2', '3'])
  })

  it('成功/信息 3 秒自动关闭，错误/警告 5 秒自动关闭', () => {
    expect(defaultToastDurationMs('success')).toBe(3000)
    expect(defaultToastDurationMs('info')).toBe(3000)
    expect(defaultToastDurationMs('warning')).toBe(5000)
    expect(defaultToastDurationMs('error')).toBe(5000)

    showToast({ tone: 'success', message: '保存成功' })
    vi.advanceTimersByTime(2999)
    expect(messages()).toEqual(['保存成功'])
    vi.advanceTimersByTime(1)
    expect(messages()).toEqual([])

    showToast({ tone: 'error', message: '保存失败' })
    vi.advanceTimersByTime(4999)
    expect(messages()).toEqual(['保存失败'])
    vi.advanceTimersByTime(1)
    expect(messages()).toEqual([])
  })

  it('durationMs 可覆盖默认时长', () => {
    showToast({ tone: 'info', message: '自定义', durationMs: 100 })
    vi.advanceTimersByTime(99)
    expect(messages()).toEqual(['自定义'])
    vi.advanceTimersByTime(1)
    expect(messages()).toEqual([])
  })

  it('手动关闭会清理计时器，不会误关后续 Toast', () => {
    const first = showToast({ tone: 'info', message: 'first' })
    showToast({ tone: 'info', message: 'second' })
    dismissToast(first)
    vi.advanceTimersByTime(3000)
    expect(messages()).toEqual([])
  })
})
