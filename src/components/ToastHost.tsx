import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from 'lucide-react'
import type { ReactElement } from 'react'
import {
  dismissToast,
  useToastQueue,
  type ToastTone,
} from '@/core/toastQueue'

export interface ToastHostProps {
  /** 聊天输入区 footer 的实际高度；Toast 的底边在其上方 16px。 */
  bottomOffset: number
}

const TONE_STYLE: Record<
  ToastTone,
  { icon: typeof Info; className: string }
> = {
  info: {
    icon: Info,
    className: 'border-halo-300/70 bg-white/95 text-ink-soft',
  },
  success: {
    icon: CheckCircle2,
    className: 'border-emerald-300/70 bg-white/95 text-emerald-700',
  },
  warning: {
    icon: AlertTriangle,
    className: 'border-amber-300/80 bg-white/95 text-amber-800',
  },
  error: {
    icon: XCircle,
    className: 'border-rose-300/80 bg-white/95 text-rose-700',
  },
}

/** 全局 Toast 队列宿主：右下角、输入区上方，最多 3 条。 */
export default function ToastHost({
  bottomOffset,
}: ToastHostProps): ReactElement | null {
  const toasts = useToastQueue()
  if (toasts.length === 0) {
    return null
  }

  return (
    <div
      aria-label="通知"
      className="pointer-events-none fixed right-6 z-50 flex w-[min(360px,calc(100vw-48px))] flex-col gap-2"
      style={{ bottom: `${String(bottomOffset + 16)}px` }}
    >
      {toasts.map((toast) => {
        const { icon: Icon, className } = TONE_STYLE[toast.tone]
        return (
          <div
            key={toast.id}
            role="status"
            aria-live="polite"
            className={`pointer-events-auto flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 shadow-xl backdrop-blur-md ${className}`}
          >
            <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <p className="min-w-0 flex-1 break-words text-[11px] leading-relaxed">
              {toast.message}
            </p>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => {
                dismissToast(toast.id)
              }}
              className="app-no-drag flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-current opacity-70 transition-colors hover:bg-black/5 hover:opacity-100"
            >
              <X className="h-3 w-3" strokeWidth={2} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
