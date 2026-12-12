import { CloudRain, X } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import type { ReactElement } from 'react'
import type { WeatherSuggestion } from '@/store/useAppStore'

export interface WeatherSuggestionToastProps {
  suggestion: WeatherSuggestion | null
  themeColor: string
  onAccept: () => void
  onDismiss: () => void
}

/**
 * 天气粒子建议 Toast（Sprint 12）。
 *
 * 用户手动锁定过粒子类型后，天气变化不再直接覆盖，而是弹这条建议。
 * 点击「切换」会把类型切过去并恢复天气自动跟随；「保持当前」只关掉提示。
 */
export default function WeatherSuggestionToast({
  suggestion,
  themeColor,
  onAccept,
  onDismiss,
}: WeatherSuggestionToastProps): ReactElement {
  return (
    <AnimatePresence>
      {suggestion !== null ? (
        <motion.div
          key="weather-suggestion"
          role="status"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="fixed bottom-28 left-1/2 z-50 w-[min(420px,90vw)] -translate-x-1/2 rounded-2xl border border-white/70 bg-white/90 p-4 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-start gap-3">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
              style={{ backgroundColor: `${themeColor}26`, color: themeColor }}
            >
              <CloudRain className="h-4 w-4" strokeWidth={2} />
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">天气变化</p>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                {suggestion.message}
              </p>
            </div>

            <button
              type="button"
              aria-label="关闭天气建议"
              onClick={onDismiss}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-white/80 hover:text-ink-soft"
            >
              <X className="h-3.5 w-3.5" strokeWidth={2} />
            </button>
          </div>

          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={onDismiss}
              className="rounded-lg border border-white/70 bg-white/70 px-3 py-1.5 text-[11px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              保持当前
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="rounded-lg px-3 py-1.5 text-[11px] font-semibold text-white shadow-card transition-opacity hover:opacity-90"
              style={{ backgroundColor: themeColor }}
            >
              切换
            </button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
