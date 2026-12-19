import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react'
import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { reportRendererError } from '@/core/errorReporter'

/**
 * 全局错误边界（Sprint 8.1 任务一）。
 *
 * 为什么是类组件而不是 Hook：
 * React 至今没有函数式的错误边界；getDerivedStateFromError / componentDidCatch
 * 只存在于类组件。用成熟库（react-error-boundary）也是同一套生命周期，
 * 这里直接实现，少一个依赖、行为完全可控。
 *
 * 使用位置：
 * - main.tsx：整页兜底，任何 Provider / App 级崩溃都不会白屏；
 * - App.tsx：Live2D / 3D 画布各自兜底，一个渲染器挂了右侧对话面板仍然可用。
 */

export interface ErrorBoundaryProps {
  children: ReactNode
  /** 出错区域名称，写进日志与降级卡片，便于区分是画布还是整个应用 */
  section: string
  /** page：整页兜底；panel：局部画布/面板兜底 */
  variant?: 'page' | 'panel'
}

interface ErrorBoundaryState {
  error: Error | null
  componentStack: string | null
}

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 先存组件栈供用户展开查看，再上报。
    // reportRendererError 内部保证不抛错 —— 错误边界自己抛错会直接卸载整棵树。
    this.setState({ componentStack: info.componentStack ?? null })
    reportRendererError(`错误边界 · ${this.props.section}`, error, info.componentStack)
  }

  private readonly handleReload = (): void => {
    window.location.reload()
  }

  private readonly handleReset = (): void => {
    // 错误边界捕获异常时会卸载出错子树，这里清空状态即可让子树重新挂载
    this.setState({ error: null, componentStack: null })
  }

  override render(): ReactNode {
    const { error, componentStack } = this.state
    if (error === null) {
      return this.props.children
    }

    const { section, variant = 'page' } = this.props
    const isPage = variant === 'page'
    const detail = [
      `${error.name}: ${error.message}`,
      componentStack === null ? '' : `\n组件调用栈：${componentStack.trim()}`,
    ]
      .join('\n')
      .trim()

    return (
      <div
        className={
          isPage
            ? 'flex h-screen w-screen items-center justify-center bg-gradient-to-br from-halo-50 via-cream to-halo-100 p-6'
            : 'absolute inset-0 z-20 flex items-center justify-center bg-white/45 p-4 backdrop-blur-sm'
        }
      >
        <div
          role="alert"
          aria-live="assertive"
          className={`animate-fade-up w-full ${
            isPage ? 'max-w-lg' : 'max-w-md'
          } rounded-3xl border border-white/70 bg-white/90 p-6 shadow-2xl backdrop-blur-xl`}
        >
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-600">
              <AlertTriangle className="h-5 w-5" strokeWidth={2} />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold tracking-wide text-ink">组件加载失败</h2>
              <p className="mt-1 text-[11px] leading-relaxed text-ink-soft">
                请尝试重启或检查控制台。
              </p>
              <p className="mt-1 truncate text-[10px] text-ink-faint">出错区域：{section}</p>
            </div>
          </div>

          <p className="mt-3 break-words rounded-xl bg-rose-50/90 px-3 py-2 font-mono text-[11px] leading-relaxed text-rose-700">
            {error.message.length > 0 ? error.message : error.name}
          </p>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 py-2 text-xs font-semibold text-white shadow-card transition-colors hover:bg-rose-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
              重载页面
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/80 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
              重试渲染
            </button>
          </div>

          <details className="group mt-3 rounded-xl border border-white/60 bg-white/60 px-3 py-2">
            <summary className="cursor-pointer select-none rounded-md text-[10px] font-medium tracking-wider text-ink-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400">
              错误详情（已写入本地日志）
            </summary>
            <pre className="select-text mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-ink-soft">
              {detail}
            </pre>
          </details>
        </div>
      </div>
    )
  }
}
