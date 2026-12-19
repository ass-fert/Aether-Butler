import { describe, expect, it } from 'vitest'
import {
  chooseChatAutoScrollBehavior,
  isNearChatBottom,
  shouldAutoFollowChat,
  shouldShowNewContentButton,
} from '@/core/chatScroll'

describe('聊天自动滚动规则', () => {
  it('底部判定阈值为 48px，包含等于 48 的情况', () => {
    expect(isNearChatBottom(1000, 700, 252)).toBe(true)
    expect(isNearChatBottom(1000, 701, 251)).toBe(true)
    expect(isNearChatBottom(1000, 700, 251)).toBe(false)
    expect(isNearChatBottom(1000, 700, 250.99)).toBe(false)
    expect(isNearChatBottom(1000, 900, 100)).toBe(true)
  })

  it('流式期间用 auto，非流式用 smooth', () => {
    expect(chooseChatAutoScrollBehavior(true)).toBe('auto')
    expect(chooseChatAutoScrollBehavior(false)).toBe('smooth')
  })

  it('上滑后不自动跟随，在底部时才允许跟随', () => {
    expect(shouldAutoFollowChat(true)).toBe(true)
    expect(shouldAutoFollowChat(false)).toBe(false)
  })

  it('有新内容按钮只在底部外且存在未见内容时出现', () => {
    expect(shouldShowNewContentButton(false, true)).toBe(true)
    expect(shouldShowNewContentButton(false, false)).toBe(false)
    expect(shouldShowNewContentButton(true, true)).toBe(false)
    expect(shouldShowNewContentButton(true, false)).toBe(false)
  })
})
