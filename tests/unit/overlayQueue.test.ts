import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissOverlay,
  getOverlaySnapshot,
  getPendingOverlayCount,
  pushOverlay,
  resetOverlayQueueForTests,
  resolveOverlayAutoCollapseMs,
  setOverlayCollapsed,
  setOverlayPaused,
  type OverlayInput,
} from '@/core/overlayQueue'

function input(
  id: string,
  overrides: Partial<OverlayInput> = {},
): OverlayInput {
  return {
    id,
    kind: 'test',
    title: id,
    tone: 'info',
    dismissible: true,
    ...overrides,
  }
}

function visibleIds(): string[] {
  return getOverlaySnapshot().map((item) => item.id)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  resetOverlayQueueForTests()
})

afterEach(() => {
  resetOverlayQueueForTests()
  vi.useRealTimers()
})

describe('左下角浮层队列', () => {
  it('默认收起时长按 tone 计算，显式值可覆盖', () => {
    expect(resolveOverlayAutoCollapseMs('info', undefined)).toBe(6000)
    expect(resolveOverlayAutoCollapseMs('success', undefined)).toBe(6000)
    expect(resolveOverlayAutoCollapseMs('warning', undefined)).toBeNull()
    expect(resolveOverlayAutoCollapseMs('error', undefined)).toBeNull()
    expect(resolveOverlayAutoCollapseMs('error', 1000)).toBe(1000)
    expect(resolveOverlayAutoCollapseMs('info', 0)).toBeNull()
  })

  it('最多 2 条可见，超出 FIFO 等待，关闭后补位', () => {
    pushOverlay(input('a'))
    pushOverlay(input('b'))
    pushOverlay(input('c'))
    expect(visibleIds()).toEqual(['a', 'b'])
    expect(getPendingOverlayCount()).toBe(1)

    dismissOverlay('a')
    expect(visibleIds()).toEqual(['b', 'c'])
    expect(getPendingOverlayCount()).toBe(0)
  })

  it('info/success 6 秒后只缩胶囊并保留；warning/error 不自动收起', () => {
    const onDismiss = vi.fn()
    pushOverlay(input('a', { onDismiss }))
    pushOverlay(input('b', { tone: 'warning' }))

    vi.advanceTimersByTime(5999)
    expect(getOverlaySnapshot()[0].collapsed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(getOverlaySnapshot()[0].collapsed).toBe(true)
    expect(visibleIds()).toEqual(['a', 'b'])
    expect(onDismiss).not.toHaveBeenCalled()

    vi.advanceTimersByTime(60_000)
    expect(getOverlaySnapshot()[1].collapsed).toBe(false)
  })

  it('悬停/聚焦暂停计时，离开后按剩余时间继续', () => {
    pushOverlay(input('a'))
    vi.advanceTimersByTime(2000)
    setOverlayPaused('a', true)
    vi.advanceTimersByTime(10_000)
    expect(getOverlaySnapshot()[0].collapsed).toBe(false)

    setOverlayPaused('a', false)
    vi.advanceTimersByTime(3999)
    expect(getOverlaySnapshot()[0].collapsed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(getOverlaySnapshot()[0].collapsed).toBe(true)
  })

  it('展开胶囊会按完整时长重新计时', () => {
    pushOverlay(input('a'))
    vi.advanceTimersByTime(6000)
    expect(getOverlaySnapshot()[0].collapsed).toBe(true)

    setOverlayCollapsed('a', false)
    expect(getOverlaySnapshot()[0].collapsed).toBe(false)
    vi.advanceTimersByTime(5999)
    expect(getOverlaySnapshot()[0].collapsed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(getOverlaySnapshot()[0].collapsed).toBe(true)
  })

  it('手动/程序化关闭触发 onDismiss，关闭后同 id 可重新展示', () => {
    const onDismiss = vi.fn()
    pushOverlay(input('a', { onDismiss }))
    dismissOverlay('a')
    expect(visibleIds()).toEqual([])
    expect(onDismiss).toHaveBeenCalledTimes(1)

    pushOverlay(input('a'))
    expect(visibleIds()).toEqual(['a'])
  })

  it('同 id 更新整体替换 actions/onDismiss，不调用旧 onDismiss', () => {
    const oldDismiss = vi.fn()
    const newDismiss = vi.fn()
    const oldAction = vi.fn()
    const newAction = vi.fn()
    pushOverlay(
      input('a', {
        actions: [{ id: 'old', label: '旧动作', onSelect: oldAction }],
        onDismiss: oldDismiss,
      }),
    )
    pushOverlay(
      input('a', {
        actions: [{ id: 'new', label: '新动作', onSelect: newAction }],
        onDismiss: newDismiss,
      }),
    )

    expect(visibleIds()).toEqual(['a'])
    expect(getOverlaySnapshot()[0].actions.map((action) => action.label)).toEqual([
      '新动作',
    ])
    expect(oldDismiss).not.toHaveBeenCalled()
    getOverlaySnapshot()[0].actions[0].onSelect()
    expect(newAction).toHaveBeenCalledTimes(1)
    expect(oldAction).not.toHaveBeenCalled()

    dismissOverlay('a')
    expect(newDismiss).toHaveBeenCalledTimes(1)
    expect(oldDismiss).not.toHaveBeenCalled()
  })
})
