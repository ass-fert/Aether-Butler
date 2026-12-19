// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Button, IconButton, Input, Modal, Switch } from '@/components/ui'

describe('UI 可访问性属性', () => {
  it('forwards aria-expanded on Button and aria-label on IconButton', () => {
    render(
      <>
        <Button aria-expanded={true}>展开设置</Button>
        <IconButton label="关闭提示" icon={<span>×</span>} />
      </>,
    )
    const expand = screen.getByRole('button', { name: '展开设置' })
    expect(expand.getAttribute('aria-expanded')).toBe('true')
    const iconButton = screen.getByRole('button', { name: '关闭提示' })
    expect(iconButton.getAttribute('aria-label')).toBe('关闭提示')
  })

  it('keeps switch and input aria state accurate', () => {
    const onChange = vi.fn()
    render(
      <>
        <Switch checked onChange={onChange} label="主动问候" />
        <Input aria-label="城市" invalid />
      </>,
    )
    expect(screen.getByRole('switch', { name: '主动问候' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('textbox', { name: '城市' }).getAttribute('aria-invalid')).toBe('true')
  })

  it('exposes alertdialog, description and labelledby on Modal', () => {
    render(
      <Modal
        open
        onClose={() => undefined}
        role="alertdialog"
        ariaLabelledBy="confirm-title"
        ariaDescribedBy="confirm-description"
        closeOnBackdrop={false}
      >
        <h2 id="confirm-title">恢复默认设置</h2>
        <p id="confirm-description">这会影响所有设置。</p>
        <button>取消</button>
      </Modal>,
    )
    const dialog = screen.getByRole('alertdialog', { name: '恢复默认设置' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-describedby')).toBe('confirm-description')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
  })

  it('closes an alertdialog with backdrop disabled by Escape', () => {
    const onClose = vi.fn()
    render(
      <Modal
        open
        onClose={onClose}
        role="alertdialog"
        ariaLabelledBy="confirm-title"
        closeOnBackdrop={false}
      >
        <h2 id="confirm-title">确认</h2>
        <button>取消</button>
      </Modal>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
