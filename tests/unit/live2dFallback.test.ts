import { afterEach, describe, expect, it } from 'vitest'
import {
  deriveLive2DFallbackState,
  isLive2DSkippedInSession,
  markLive2DSkippedInSession,
  resetLive2DSessionSkipForTests,
} from '@/core/live2dFallback'

afterEach(() => {
  resetLive2DSessionSkipForTests()
})

describe('Live2D 缺失降级状态机', () => {
  it('缺运行库和模型 → guide', () => {
    expect(
      deriveLive2DFallbackState({ cubismCore: 'missing', live2d: 'missing', skipped: false }),
    ).toBe('guide')
    expect(
      deriveLive2DFallbackState({ cubismCore: 'ready', live2d: 'missing', skipped: false }),
    ).toBe('guide')
    expect(
      deriveLive2DFallbackState({ cubismCore: 'missing', live2d: 'ready', skipped: false }),
    ).toBe('guide')
  })

  it('检查中/loading 保持 checking，缺失后补齐 → ready', () => {
    expect(
      deriveLive2DFallbackState({ cubismCore: null, live2d: null, skipped: false }),
    ).toBe('checking')
    expect(
      deriveLive2DFallbackState({ cubismCore: 'loading', live2d: 'ready', skipped: false }),
    ).toBe('checking')

    expect(
      deriveLive2DFallbackState({ cubismCore: 'missing', live2d: 'missing', skipped: false }),
    ).toBe('guide')
    expect(
      deriveLive2DFallbackState({ cubismCore: 'ready', live2d: 'ready', skipped: false }),
    ).toBe('ready')
  })

  it('健康检查整体失败（找不到两个能力项）→ guide 而不是空白或红框', () => {
    expect(
      deriveLive2DFallbackState({
        cubismCore: null,
        live2d: null,
        skipped: false,
        checkFailed: true,
      }),
    ).toBe('guide')
  })

  it('跳过是模块级会话状态且保持 sticky，重置后恢复提示', () => {
    expect(isLive2DSkippedInSession()).toBe(false)
    markLive2DSkippedInSession()
    expect(isLive2DSkippedInSession()).toBe(true)

    // 诊断缺失 → 跳过状态下不再提示；即使能力已补齐也保持跳过。
    expect(
      deriveLive2DFallbackState({ cubismCore: 'missing', live2d: 'ready', skipped: true }),
    ).toBe('skipped')
    expect(
      deriveLive2DFallbackState({ cubismCore: 'ready', live2d: 'ready', skipped: true }),
    ).toBe('skipped')
    expect(
      deriveLive2DFallbackState({
        cubismCore: null,
        live2d: null,
        skipped: true,
        checkFailed: true,
      }),
    ).toBe('skipped')

    resetLive2DSessionSkipForTests()
    expect(isLive2DSkippedInSession()).toBe(false)
    expect(
      deriveLive2DFallbackState({ cubismCore: 'missing', live2d: 'missing', skipped: false }),
    ).toBe('guide')
  })
})
