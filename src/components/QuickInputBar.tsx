import { Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import { Input, Modal } from '@/components/ui'

export interface QuickInputBarProps {
  open: boolean
  initialText: string
  themeColor: string
  onClose: () => void
  onSubmit: (text: string) => void
}

/**
 * 主窗口内 overlay 形态的全局快捷输入条（Batch F）。
 *
 * 只负责单行输入和键盘/失焦语义；是否本地命令、如何执行与回执展示由 App
 * 交给现有本地命令链路判断，避免出现第二套回执。
 */
export default function QuickInputBar({
  open,
  initialText,
  onClose,
  onSubmit,
}: QuickInputBarProps): ReactElement | null {
  const [text, setText] = useState<string>('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const openedAtRef = useRef<number>(0)
  const wasOpenRef = useRef<boolean>(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    const firstOpen = !wasOpenRef.current
    wasOpenRef.current = true
    let focusTimer: number | null = null
    if (firstOpen) {
      setText(initialText)
      openedAtRef.current = Date.now()
      focusTimer = window.setTimeout(() => {
        const input = inputRef.current
        if (input === null) {
          return
        }
        input.focus()
        input.setSelectionRange(initialText.length, initialText.length)
      }, 0)
    } else {
      inputRef.current?.focus()
    }
    const handleWindowBlur = (): void => {
      onClose()
    }
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      if (focusTimer !== null) {
        window.clearTimeout(focusTimer)
      }
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [open, initialText, onClose])

  if (!open) {
    return null
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'Enter') {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const trimmed = text.trim()
    if (trimmed.length === 0) {
      return
    }
    onSubmit(trimmed)
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      trapFocus={false}
      closeOnBackdrop={false}
      closeOnEsc
      zIndexClassName="z-[80]"
      ariaLabelledBy="quick-input-title"
      overlayClassName="fixed inset-0 flex items-start justify-center bg-ink/20 px-6 pt-[16vh] backdrop-blur-sm"
      panelClassName="relative w-full max-w-2xl rounded-ui-xl border border-border bg-surface-strong p-4 shadow-modal backdrop-blur-strong"
    >
      <h2 id="quick-input-title" className="sr-only">
        快捷输入
      </h2>
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-ui-lg bg-accent text-caption font-semibold text-accent-contrast shadow-panel"
        >
          <Sparkles className="h-4 w-4" strokeWidth={2} />
        </span>
        <Input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            if (Date.now() - openedAtRef.current < 150) {
              return
            }
            onClose()
          }}
          placeholder="记一笔 35 午饭…（回车执行；其他文本只填入聊天输入框）"
          aria-label="快捷输入内容"
          spellCheck={false}
          autoComplete="off"
          maxLength={4000}
          className="min-w-0 flex-1"
        />
      </div>
      <p className="mt-2 pl-12 text-caption leading-relaxed text-muted">
        回车执行；Esc 或失焦收起。命中本地命令会直接在聊天流展示回执与撤销；未命中的文本只填入主窗口输入框，不会自动发送。
      </p>
    </Modal>
  )
}
