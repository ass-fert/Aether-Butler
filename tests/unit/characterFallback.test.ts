import { describe, expect, it } from 'vitest'
import {
  GENERIC_EMPTY_REPLY_FALLBACK,
  MAX_EMPTY_REPLY_FALLBACK_LENGTH,
  buildDefaultEmptyReplyFallback,
  normalizeEmptyReplyFallback,
  resolveEmptyReplyFallback,
} from '@/core/characterFallback'

describe('角色空回复兜底', () => {
  it('按角色名生成默认兜底句', () => {
    expect(buildDefaultEmptyReplyFallback('小春')).toBe('嗯，小春在呢。')
  })

  it('角色名为空或全空白时回落通用短句', () => {
    expect(buildDefaultEmptyReplyFallback('')).toBe(GENERIC_EMPTY_REPLY_FALLBACK)
    expect(buildDefaultEmptyReplyFallback('   ')).toBe(GENERIC_EMPTY_REPLY_FALLBACK)
    expect(buildDefaultEmptyReplyFallback(undefined)).toBe('嗯，我在。')
  })

  it('显式兜底句去首尾空白并限长 40 个字符', () => {
    expect(normalizeEmptyReplyFallback('  嗯，在呢。  ')).toBe('嗯，在呢。')
    expect(normalizeEmptyReplyFallback('   ')).toBeNull()
    const long = '啊'.repeat(60)
    expect(Array.from(normalizeEmptyReplyFallback(long) ?? '')).toHaveLength(
      MAX_EMPTY_REPLY_FALLBACK_LENGTH,
    )
  })

  it('resolve 优先使用自定义兜底句，空值按角色名自动生成', () => {
    expect(
      resolveEmptyReplyFallback({ name: '小春', emptyReplyFallback: ' 我在呢 ' }),
    ).toBe('我在呢')
    expect(resolveEmptyReplyFallback({ name: '小夏', emptyReplyFallback: '' })).toBe(
      '嗯，小夏在呢。',
    )
    expect(resolveEmptyReplyFallback({ name: '小秋' })).toBe('嗯，小秋在呢。')
    expect(resolveEmptyReplyFallback(undefined)).toBe('嗯，我在。')
  })
})
