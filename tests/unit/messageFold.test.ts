import { describe, expect, it } from 'vitest'
import {
  computeMessageFoldMaxHeight,
  isMessageFoldOverflowing,
  resolveMessageFoldControl,
  shouldMeasureMessageFold,
  type MessageFoldMeasurementState,
} from '@/core/messageFold'

function state(
  overrides: Partial<MessageFoldMeasurementState> = {},
): MessageFoldMeasurementState {
  return {
    text: 'hello',
    viewportHeight: 1000,
    measuredText: null,
    measuredViewportHeight: null,
    streaming: false,
    expanded: false,
    ...overrides,
  }
}

describe('长消息折叠规则', () => {
  it('折叠高度 clamp 在 160–240px 之间，22vh 参与计算', () => {
    expect(computeMessageFoldMaxHeight(600)).toBe(160)
    expect(computeMessageFoldMaxHeight(1000)).toBe(220)
    expect(computeMessageFoldMaxHeight(1200)).toBe(240)
    expect(computeMessageFoldMaxHeight(2000)).toBe(240)
    expect(computeMessageFoldMaxHeight(0)).toBe(160)
    expect(computeMessageFoldMaxHeight(Number.NaN)).toBe(160)
  })

  it('溢出判定严格使用 scrollHeight > clientHeight + 2px', () => {
    expect(isMessageFoldOverflowing(201, 200)).toBe(false)
    expect(isMessageFoldOverflowing(202, 200)).toBe(false)
    expect(isMessageFoldOverflowing(203, 200)).toBe(true)
    expect(isMessageFoldOverflowing(100, 200)).toBe(false)
  })

  it('流式期间不判定；流式结束后同一内容只判定一次', () => {
    const streaming = state({ streaming: true, text: '第 1 帧' })
    expect(shouldMeasureMessageFold(streaming)).toBe(false)
    expect(shouldMeasureMessageFold({ ...streaming, text: '第 2 帧' })).toBe(false)

    const settled = { ...streaming, streaming: false, text: '最终内容' }
    expect(shouldMeasureMessageFold(settled)).toBe(true)
    expect(
      shouldMeasureMessageFold({
        ...settled,
        measuredText: settled.text,
        measuredViewportHeight: settled.viewportHeight,
      }),
    ).toBe(false)
  })

  it('用户展开后锁定，内容变化或视口变化都不再自动判定', () => {
    const expanded = state({ expanded: true, text: '新的流式内容' })
    expect(shouldMeasureMessageFold(expanded)).toBe(false)
    expect(resolveMessageFoldControl(true, true)).toBe('collapse')
    expect(resolveMessageFoldControl(false, true)).toBe('collapse')
  })

  it('未展开时根据是否溢出显示对应按钮', () => {
    expect(resolveMessageFoldControl(false, false)).toBe('none')
    expect(resolveMessageFoldControl(true, false)).toBe('expand')
  })
})
