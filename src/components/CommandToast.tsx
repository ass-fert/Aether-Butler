import { CheckCircle2, X, XCircle } from 'lucide-react'
import type { ReactElement } from 'react'

export interface CommandToastState {
  id: number
  text: string
  tone: 'success' | 'error'
}

export interface CommandToastProps {
  toast: CommandToastState | null
  onDismiss: () => void
}

/** 本地命令回执的轻量 Toast（撤销确认/失败提示）；不做全局队列（G 阶段统一） */
export default function CommandToast({ toast, onDismiss }: CommandToastProps): ReactElement | null {
  if (toast === null) {
    return null
  }
  const Icon = toast.tone === 'success' ? CheckCircle2 : XCircle
  const toneClass =
    toast.tone === 'success'
      ? 'border-emerald-200/80 bg-emerald-50/95 text-emerald-700'
      : 'border-rose-200/80 bg-rose-50/95 text-rose-700'

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 left-1/2 z-[80] flex max-w-[min(520px,86vw)] -translate-x-1/2 items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md ${toneClass}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      <span className="min-w-0 break-words leading-relaxed">{toast.text}</span>
      <button
        type="button"
        aria-label="关闭提示"
        onClick={onDismiss}
        className="ml-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-current transition-colors hover:bg-white/70"
      >
        <X className="h-3 w-3" strokeWidth={2} />
      </button>
    </div>
  )
}
