import { useEffect, useRef } from 'react'
import type { ReactElement } from 'react'
import type { ChatItem } from '../core/chatMessages'

export interface ChatPanelProps {
  items: readonly ChatItem[]
  input: string
  sending: boolean
  canSend: boolean
  onInputChange: (value: string) => void
  onSend: () => void
}

function channelLabel(channel: ChatItem['channel']): string {
  return channel === 'lan' ? 'LAN' : '中继'
}

export default function ChatPanel({
  items,
  input,
  sending,
  canSend,
  onInputChange,
  onSend,
}: ChatPanelProps): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (list !== null) {
      list.scrollTop = list.scrollHeight
    }
  }, [items.length])

  return (
    <section className="chat-panel">
      <div className="chat-list" ref={listRef} aria-live="polite">
        {items.length === 0 ? (
          <p className="chat-empty">连接后在这里发送纯文本消息。</p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className={`chat-item chat-item-${item.role}`}
              data-role={item.role}
              data-channel={item.channel}
            >
              <div className="chat-meta">
                <span>{channelLabel(item.channel)}</span>
                {item.replyTargetId !== undefined ? (
                  <span className="reply-tag">回复</span>
                ) : null}
              </div>
              {item.role === 'receipt' ? (
                <div
                  className={`receipt-card ${item.ok === true ? 'receipt-ok' : 'receipt-failed'}`}
                >
                  <span>{item.ok === true ? '回执 · 成功' : '回执 · 失败'}</span>
                  <p>{item.text}</p>
                </div>
              ) : (
                <p className="chat-text">{item.text}</p>
              )}
            </div>
          ))
        )}
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault()
          if (!canSend || sending || input.trim().length === 0) {
            return
          }
          onSend()
        }}
      >
        <input
          type="text"
          value={input}
          maxLength={2000}
          placeholder={canSend ? '和管家说点什么…' : '未连接，请先测试并连接'}
          disabled={!canSend || sending}
          onChange={(event) => {
            onInputChange(event.target.value)
          }}
          aria-label="聊天消息"
        />
        <button
          type="submit"
          className="primary-button"
          disabled={!canSend || sending || input.trim().length === 0}
        >
          {sending ? '发送中…' : '发送'}
        </button>
      </form>
    </section>
  )
}
