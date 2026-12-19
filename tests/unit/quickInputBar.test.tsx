// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import QuickInputBar from '@/components/QuickInputBar'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

function Bar({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  onSubmit: (text: string) => void
}): ReactElement {
  return (
    <QuickInputBar
      open={open}
      initialText="初始"
      themeColor="#4f46e5"
      onClose={onClose}
      onSubmit={onSubmit}
    />
  )
}

describe('QuickInputBar', () => {
  it('opens as a labelled modal without stealing focus when trapFocus is false', () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    const { rerender } = render(
      <>
        <button>外部按钮</button>
        <Bar open={false} onClose={onClose} onSubmit={onSubmit} />
      </>,
    )
    const outside = screen.getByRole('button', { name: '外部按钮' })
    outside.focus()
    rerender(
      <>
        <button>外部按钮</button>
        <Bar open onClose={onClose} onSubmit={onSubmit} />
      </>,
    )

    const dialog = screen.getByRole('dialog', { name: '快捷输入' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBe('quick-input-title')
    expect(
      document.querySelector('[data-modal-backdrop="true"]')?.className,
    ).toContain('z-[80]')
    expect(document.activeElement).toBe(outside)

    act(() => {
      vi.runOnlyPendingTimers()
    })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '快捷输入内容' }))

    fireEvent.keyDown(screen.getByRole('textbox', { name: '快捷输入内容' }), {
      key: 'Escape',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('submits on Enter, ignores IME composition and closes on window blur', () => {
    const onClose = vi.fn()
    const onSubmit = vi.fn()
    render(<Bar open onClose={onClose} onSubmit={onSubmit} />)
    act(() => {
      vi.runOnlyPendingTimers()
    })
    const input = screen.getByRole('textbox', { name: '快捷输入内容' })
    fireEvent.change(input, { target: { value: '  记一笔 35 午饭  ' } })

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('记一笔 35 午饭')

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
