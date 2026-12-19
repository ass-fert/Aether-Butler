import { describe, expect, it } from 'vitest'
import { DEFAULT_UI_ACCENT, resolveUiAccent } from '@/core/uiTheme'

describe('UI accent token', () => {
  it('accepts #rgb and #rrggbb values', () => {
    expect(resolveUiAccent('#abc')).toBe('#abc')
    expect(resolveUiAccent('#4F46E5')).toBe('#4F46E5')
    expect(resolveUiAccent('  #123456  ')).toBe('#123456')
  })

  it('falls back to the default accent for invalid or empty input', () => {
    expect(resolveUiAccent(null)).toBe(DEFAULT_UI_ACCENT)
    expect(resolveUiAccent(undefined)).toBe(DEFAULT_UI_ACCENT)
    expect(resolveUiAccent('')).toBe(DEFAULT_UI_ACCENT)
    expect(resolveUiAccent('rebeccapurple')).toBe(DEFAULT_UI_ACCENT)
    expect(resolveUiAccent('#12345')).toBe(DEFAULT_UI_ACCENT)
  })
})
