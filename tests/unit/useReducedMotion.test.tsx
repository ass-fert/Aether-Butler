// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useReducedMotion } from '@/hooks/useReducedMotion'

const originalMatchMedia = window.matchMedia

function installMatchMedia(initialMatches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const addEventListener = vi.fn(
    (type: string, listener: (event: MediaQueryListEvent) => void): void => {
      if (type === 'change') {
        listeners.add(listener)
      }
    },
  )
  const removeEventListener = vi.fn(
    (type: string, listener: (event: MediaQueryListEvent) => void): void => {
      if (type === 'change') {
        listeners.delete(listener)
      }
    },
  )
  const matchMedia = vi.fn((query: string): MediaQueryList => {
    const list = {
      matches: initialMatches,
      media: query,
      onchange: null,
      addEventListener,
      removeEventListener,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }
    return list as unknown as MediaQueryList
  })
  window.matchMedia = matchMedia

  const emit = (matches: boolean): void => {
    for (const listener of listeners) {
      listener({
        matches,
        media: '(prefers-reduced-motion: reduce)',
      } as MediaQueryListEvent)
    }
  }

  return { matchMedia, addEventListener, removeEventListener, emit }
}

afterEach(() => {
  window.matchMedia = originalMatchMedia
})

describe('useReducedMotion', () => {
  it('initializes to true when the reduced-motion query matches', () => {
    const mock = installMatchMedia(true)
    const { result } = renderHook(() => useReducedMotion())

    expect(result.current).toBe(true)
    expect(mock.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
  })

  it('initializes to false when the reduced-motion query does not match', () => {
    installMatchMedia(false)
    const { result } = renderHook(() => useReducedMotion())

    expect(result.current).toBe(false)
  })

  it('responds to matchMedia change events in both directions', () => {
    const mock = installMatchMedia(false)
    const { result } = renderHook(() => useReducedMotion())
    expect(result.current).toBe(false)

    act(() => {
      mock.emit(true)
    })
    expect(result.current).toBe(true)

    act(() => {
      mock.emit(false)
    })
    expect(result.current).toBe(false)
  })

  it('subscribes to the change event and removes the listener on unmount', () => {
    const mock = installMatchMedia(false)
    const { unmount } = renderHook(() => useReducedMotion())

    expect(mock.addEventListener).toHaveBeenCalledTimes(1)
    expect(mock.addEventListener).toHaveBeenCalledWith('change', expect.any(Function))
    const handler = mock.addEventListener.mock.calls[0]?.[1]

    unmount()

    expect(mock.removeEventListener).toHaveBeenCalledTimes(1)
    expect(mock.removeEventListener).toHaveBeenCalledWith('change', handler)
  })
})
