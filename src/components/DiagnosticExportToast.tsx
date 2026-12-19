import { CheckCircle2, FolderOpen, X, XCircle } from 'lucide-react'
import type { ReactElement } from 'react'
import type { LogExportResult } from '../../shared/ipc'

export interface DiagnosticExportToastProps {
  result: LogExportResult
  onOpenDir: () => void
  onClose: () => void
}

/**
 * 诊断包导出的局部 Toast（不引入全局 Toast 框架）。
 *
 * 成功时持续显示 ZIP 路径与「打开所在目录」按钮，直到用户关闭或再次导出；
 * 失败时只显示错误文案。它固定在视口右下角，与 ServicesSection 的既有 Toast 一致。
 */
export function DiagnosticExportToast({
  result,
  onOpenDir,
  onClose,
}: DiagnosticExportToastProps): ReactElement {
  const success = result.ok
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-6 right-6 z-50 flex max-w-[380px] items-start gap-2 rounded-xl px-3.5 py-3 shadow-2xl backdrop-blur-md ${
        success
          ? 'border border-emerald-300/70 bg-emerald-50/95'
          : 'border border-rose-300/70 bg-rose-50/95'
      }`}
    >
      {success ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" strokeWidth={2} />
      ) : (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" strokeWidth={2} />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <p
          className={`break-words text-[11px] leading-relaxed ${
            success ? 'text-emerald-700' : 'text-rose-700'
          }`}
        >
          {result.message}
        </p>
        <div className="flex items-center gap-2">
          {success ? (
            <button
              type="button"
              onClick={onOpenDir}
              className="flex items-center gap-1 rounded-lg border border-emerald-300/70 bg-white/80 px-2.5 py-1.5 text-[10px] font-semibold text-emerald-700 transition-colors hover:bg-white"
            >
              <FolderOpen className="h-3 w-3" strokeWidth={2} />
              打开所在目录
            </button>
          ) : null}
          <button
            type="button"
            aria-label="关闭诊断包提示"
            onClick={onClose}
            className="ml-auto rounded-lg p-1 text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  )
}
