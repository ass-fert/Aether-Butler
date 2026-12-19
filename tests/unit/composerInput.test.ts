import { describe, expect, it } from 'vitest'
import {
  computeComposerHeight,
  shouldSubmitComposerOnEnter,
  type ComposerBoxMetrics,
} from '@/core/composerInput'

const metrics: ComposerBoxMetrics = {
  lineHeight: 20,
  paddingTop: 12,
  paddingBottom: 12,
  borderTop: 1,
  borderBottom: 1,
}

describe('聊天输入框自动增高', () => {
  it('1 行到 6 行按 border-box 计算高度', () => {
    const oneLine = computeComposerHeight(metrics, 20 + 24)
    expect(oneLine).toEqual({
      height: 46,
      minHeight: 46,
      maxHeight: 146,
      shouldScroll: false,
    })

    const sixLines = computeComposerHeight(metrics, 6 * 20 + 24)
    expect(sixLines).toEqual({
      height: 146,
      minHeight: 46,
      maxHeight: 146,
      shouldScroll: false,
    })
  })

  it('少于 1 行钳到最小高度，超过 6 行停在上限并要求内部滚动', () => {
    expect(computeComposerHeight(metrics, 10).height).toBe(46)
    const sevenLines = computeComposerHeight(metrics, 7 * 20 + 24)
    expect(sevenLines.height).toBe(146)
    expect(sevenLines.shouldScroll).toBe(true)
    expect(computeComposerHeight(metrics, 6 * 20 + 24 + 0.01).shouldScroll).toBe(false)
    expect(computeComposerHeight(metrics, 6 * 20 + 24 + 1).shouldScroll).toBe(true)
  })

  it('padding 与 border 都参与 min/max 计算', () => {
    const result = computeComposerHeight(
      {
        lineHeight: 22.75,
        paddingTop: 12,
        paddingBottom: 12,
        borderTop: 1,
        borderBottom: 1,
      },
      22.75 + 24,
    )
    expect(result.minHeight).toBeCloseTo(48.75)
    expect(result.maxHeight).toBeCloseTo(162.5)
    expect(result.height).toBe(49)
  })
})

describe('输入框 Enter / Shift+Enter / IME 规则', () => {
  it('Enter 发送，Shift+Enter 换行，组合态 Enter 不发送', () => {
    expect(
      shouldSubmitComposerOnEnter({ key: 'Enter', shiftKey: false, isComposing: false }),
    ).toBe(true)
    expect(
      shouldSubmitComposerOnEnter({ key: 'Enter', shiftKey: true, isComposing: false }),
    ).toBe(false)
    expect(
      shouldSubmitComposerOnEnter({ key: 'Enter', shiftKey: false, isComposing: true }),
    ).toBe(false)
    expect(
      shouldSubmitComposerOnEnter({ key: 'a', shiftKey: false, isComposing: false }),
    ).toBe(false)
  })
})
