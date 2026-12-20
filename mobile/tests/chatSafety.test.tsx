// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ChatPanel from '../src/components/ChatPanel'

describe('ChatPanel 纯文本与离线保护', () => {
  it('用户/助理/回执内容按文本渲染，HTML 不会变成 DOM', () => {
    const malicious = '<img src=x onerror="window.__mobileXss=1">'
    const { container } = render(
      <ChatPanel
        items={[
          {
            id: 'u1',
            role: 'user',
            text: malicious,
            channel: 'lan',
            eventId: 'evt-1',
            at: 1,
          },
          {
            id: 'a1',
            role: 'assistant',
            text: malicious,
            channel: 'relay',
            replyTo: 'evt-1',
            replyTargetId: 'u1',
            at: 2,
          },
          {
            id: 'r1',
            role: 'receipt',
            text: '记好了',
            channel: 'relay',
            ok: true,
            at: 3,
          },
        ]}
        input=""
        sending={false}
        canSend={true}
        onInputChange={() => undefined}
        onSend={() => undefined}
      />,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getAllByText(malicious)).toHaveLength(2)
    expect(screen.getByText('回执 · 成功')).toBeTruthy()
    expect(screen.getByText('回复')).toBeTruthy()
  })

  it('未连接时输入与发送禁用，表单提交不会触发发送', () => {
    const onSend = vi.fn()
    const { container } = render(
      <ChatPanel
        items={[]}
        input="离线消息"
        sending={false}
        canSend={false}
        onInputChange={() => undefined}
        onSend={onSend}
      />,
    )
    const input = screen.getByLabelText('聊天消息')
    expect((input as HTMLInputElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.submit(container.querySelector('form') as HTMLFormElement)
    expect(onSend).not.toHaveBeenCalled()
  })
})
