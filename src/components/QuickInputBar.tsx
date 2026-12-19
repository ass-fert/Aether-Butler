import { Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'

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
  themeColor,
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
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-ink/20 px-6 pt-[16vh] backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="快捷输入"
    >
      <div className="w-full max-w-2xl rounded-3xl border border-white/70 bg-white/90 p-4 shadow-2xl backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl text-sm font-semibold text-white shadow-card"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-4 w-4" strokeWidth={2} />
          </span>
          <input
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
            className="min-w-0 flex-1 rounded-2xl border border-white/80 bg-white/80 px-4 py-3 text-base text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/90"
          />
        </div>
        <p className="mt-2 pl-12 text-[10px] leading-relaxed text-ink-faint">
          回车执行；Esc 或失焦收起。命中本地命令会直接在聊天流展示回执与撤销；未命中的文本只填入主窗口输入框，不会自动发送。
        </p>
      </div>
    </div>
  )
}
