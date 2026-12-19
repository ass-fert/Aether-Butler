// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Button,
  IconButton,
  Input,
  Modal,
  Skeleton,
  Slider,
  Switch,
  Tooltip,
} from '@/components/ui'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function ModalHarness({
  closeOnBackdrop = true,
  trapFocus = true,
}: {
  closeOnBackdrop?: boolean
  trapFocus?: boolean
}): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        onClick={() => {
          setOpen(true)
        }}
      >
        打开弹窗
      </button>
      <Modal
        open={open}
        onClose={() => {
          setOpen(false)
        }}
        ariaLabelledBy="test-modal-title"
        closeOnBackdrop={closeOnBackdrop}
        trapFocus={trapFocus}
      >
        <h2 id="test-modal-title">测试弹窗</h2>
        <button>第一个按钮</button>
        <button>第二个按钮</button>
      </Modal>
    </>
  )
}

describe('Button / IconButton / Input / Skeleton', () => {
  it('renders button variants, sizing and loading state', () => {
    const { rerender } = render(
      <Button variant="primary" size="sm">
        保存
      </Button>,
    )
    const button = screen.getByRole('button', { name: '保存' })
    expect(button.className).toContain('bg-accent')
    expect(button.className).toContain('app-no-drag')
    expect(button.getAttribute('aria-busy')).toBeNull()

    rerender(<Button loading>保存</Button>)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  it('renders an icon button with an accessible name', () => {
    render(<IconButton label="关闭设置" icon={<span>×</span>} />)
    const button = screen.getByRole('button', { name: '关闭设置' })
    expect(button.className).toContain('app-no-drag')
    expect(document.querySelector('[data-tooltip-trigger="true"]')).not.toBeNull()
  })

  it('exposes invalid state on inputs and skeleton blocks', () => {
    const { container } = render(
      <>
        <Input aria-label="名称" invalid />
        <Skeleton count={2} className="h-4" />
      </>,
    )
    const input = screen.getByRole('textbox', { name: '名称' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.className).toContain('border-danger')

    const blocks = container.querySelectorAll('[aria-hidden="true"]')
    expect(blocks).toHaveLength(2)
    expect(blocks[0]?.className).toContain('motion-safe:animate-pulse')
  })
})

describe('Switch / Slider', () => {
  it('exposes switch semantics and calls onChange', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} label="静默模式" />)
    const control = screen.getByRole('switch', { name: '静默模式' })
    expect(control.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(control)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('shows the slider value and supports keyboard step changes', () => {
    const onChange = vi.fn()
    render(
      <Slider
        value={50}
        min={0}
        max={100}
        step={5}
        onChange={onChange}
        label="音量"
        formatValue={(value) => `${String(value)}%`}
      />,
    )
    const slider = screen.getByRole('slider', { name: '音量' })
    expect(screen.getByText('50%')).toBeTruthy()
    expect(slider.getAttribute('aria-valuetext')).toBe('50%')

    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith(55)
    fireEvent.keyDown(slider, { key: 'Home' })
    expect(onChange).toHaveBeenLastCalledWith(0)
    fireEvent.keyDown(slider, { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith(100)
  })
})

describe('Tooltip', () => {
  it('shows after the delay, is portaled and hides on leave', () => {
    vi.useFakeTimers()
    render(
      <Tooltip content="提示内容">
        <button>触发按钮</button>
      </Tooltip>,
    )
    const button = screen.getByRole('button', { name: '触发按钮' })
    fireEvent.mouseEnter(button)
    act(() => {
      vi.advanceTimersByTime(299)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    const tooltip = screen.getByRole('tooltip')
    expect(tooltip.textContent).toBe('提示内容')
    expect(tooltip.parentElement).toBe(document.body)
    expect(button.getAttribute('aria-describedby')).toBe(tooltip.id)

    fireEvent.mouseLeave(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('handles focus, Escape and disabled triggers', () => {
    vi.useFakeTimers()
    const { unmount } = render(
      <Tooltip content="焦点提示">
        <button>焦点按钮</button>
      </Tooltip>,
    )
    const button = screen.getByRole('button', { name: '焦点按钮' })
    act(() => {
      button.focus()
    })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByRole('tooltip').textContent).toBe('焦点提示')
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    unmount()

    render(
      <Tooltip content="禁用提示" disabled>
        <button>禁用按钮</button>
      </Tooltip>,
    )
    act(() => {
      screen.getByRole('button', { name: '禁用按钮' }).focus()
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('Modal', () => {
  it('has dialog semantics, traps focus, closes on Escape and restores focus', () => {
    render(<ModalHarness />)
    const openButton = screen.getByRole('button', { name: '打开弹窗' })
    openButton.focus()
    fireEvent.click(openButton)

    const dialog = screen.getByRole('dialog', { name: '测试弹窗' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBe('test-modal-title')

    const first = screen.getByRole('button', { name: '第一个按钮' })
    const second = screen.getByRole('button', { name: '第二个按钮' })
    expect(document.activeElement).toBe(first)

    second.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(second)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(openButton)
  })

  it('closes on backdrop click unless disabled', () => {
    const { unmount } = render(<ModalHarness />)
    fireEvent.click(screen.getByRole('button', { name: '打开弹窗' }))
    const backdrop = document.querySelector('[data-modal-backdrop="true"]')
    expect(backdrop).not.toBeNull()
    fireEvent.mouseDown(backdrop as Element)
    expect(screen.queryByRole('dialog')).toBeNull()
    unmount()

    render(<ModalHarness closeOnBackdrop={false} />)
    fireEvent.click(screen.getByRole('button', { name: '打开弹窗' }))
    fireEvent.mouseDown(document.querySelector('[data-modal-backdrop="true"]') as Element)
    expect(screen.getByRole('dialog', { name: '测试弹窗' })).toBeTruthy()
  })

  it('does not steal focus when trapFocus is false', () => {
    render(<ModalHarness trapFocus={false} />)
    const openButton = screen.getByRole('button', { name: '打开弹窗' })
    openButton.focus()
    fireEvent.click(openButton)
    expect(document.activeElement).toBe(openButton)
    expect(screen.getByRole('dialog', { name: '测试弹窗' })).toBeTruthy()
  })
})
