import type { RendererLogPayload } from '../../shared/ipc'
import { useAppStore } from '@/store/useAppStore'

/**
 * 渲染进程异常上报（Sprint 8.1 任务一 / 任务二 / 任务四）。
 *
 * 一条异常同时走两条路：
 * 1. 写进 Zustand 的 logs 缓存 —— 设置面板能立刻看到，导出时一并落盘；
 * 2. 通过 IPC 交给主进程 —— 由 electron-log 追加进 userData/logs/renderer.log。
 *
 * 为什么两条路都要：主进程负责「持久化」，前端缓存负责「即使 IPC 暂时不可用
 * （preload 还没就绪 / 主进程正忙）也不会丢最后一条现场信息」。
 */

const MAX_MESSAGE_LENGTH = 4_000
const MAX_STACK_LENGTH = 20_000
const MAX_SOURCE_LENGTH = 80

function toMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name
  }
  if (typeof error === 'string') {
    return error
  }
  if (error === null || error === undefined) {
    return '未知错误'
  }
  try {
    return JSON.stringify(error)
  } catch {
    // 循环引用等无法序列化的对象，退回到 String，保证日志函数自己绝不抛错
    return String(error)
  }
}

function buildStack(error: unknown, componentStack: string | null): string {
  const parts: string[] = []

  if (error instanceof Error && typeof error.stack === 'string') {
    parts.push(error.stack)
  } else if (
    typeof error === 'object' &&
    error !== null &&
    'stack' in error &&
    typeof error.stack === 'string'
  ) {
    parts.push(error.stack)
  }

  if (componentStack !== null && componentStack.trim().length > 0) {
    parts.push(`组件调用栈：\n${componentStack.trim()}`)
  }
  return parts.join('\n\n')
}

/** 统一格式，前端缓存与 renderer.log 里看到的是同一行文本 */
export function formatLogLine(payload: RendererLogPayload): string {
  const time = new Date(payload.at).toISOString()
  const head = `[${time}] [${payload.level.toUpperCase()}] [${payload.source}] ${payload.message}`
  return payload.stack === undefined || payload.stack.length === 0
    ? head
    : `${head}\n${payload.stack}`
}

/**
 * 上报一条渲染进程异常。
 * 本函数保证「永不抛错」：它被 ErrorBoundary.componentDidCatch 调用，
 * 在这里抛错会让 React 判定错误边界自己也坏了，直接卸载整棵树（真白屏）。
 */
export function reportRendererError(
  source: string,
  error: unknown,
  componentStack?: string | null,
): void {
  try {
    const payload: RendererLogPayload = {
      level: 'error',
      message: toMessage(error).slice(0, MAX_MESSAGE_LENGTH),
      source: source.slice(0, MAX_SOURCE_LENGTH),
      at: Date.now(),
    }

    const stack = buildStack(error, componentStack ?? null)
    if (stack.length > 0) {
      payload.stack = stack.slice(0, MAX_STACK_LENGTH)
    }

    useAppStore.getState().appendLog(formatLogLine(payload))

    const bridge: typeof window.electronAPI | undefined = window.electronAPI
    if (bridge !== undefined) {
      bridge.reportRendererError(payload).catch((ipcError: unknown) => {
        console.warn('[errorReporter] 异常日志上报 IPC 失败:', toMessage(ipcError))
      })
    }
  } catch (reporterError: unknown) {
    // 兜底只能退回原生 console：此时任何「更优雅」的日志手段都可能再次抛错
    console.error('[errorReporter] 记录异常失败:', reporterError)
  }
}

/**
 * 安装全局兜底：window.onerror 与 unhandledrejection。
 *
 * React 的 ErrorBoundary 只覆盖「渲染/生命周期」里的同步异常；
 * setTimeout、事件回调、未 await 的 Promise 全都到不了它，只能靠这两个监听器。
 */
export function installGlobalErrorHandlers(): () => void {
  const handleWindowError = (event: ErrorEvent): void => {
    // 资源加载失败（图片/脚本 404）也会触发 error 事件，但没有 error 对象也没有 message。
    // 这类噪音不进日志：用户换一张背景图就会刷出十几条「异常」，反而埋掉真正的问题。
    if (event.error === null && event.message.trim().length === 0) {
      return
    }
    reportRendererError('window.onerror', event.error ?? event.message)
  }

  const handleUnhandledRejection = (event: PromiseRejectionEvent): void => {
    reportRendererError('unhandledrejection', event.reason)
  }

  window.addEventListener('error', handleWindowError)
  window.addEventListener('unhandledrejection', handleUnhandledRejection)

  return () => {
    window.removeEventListener('error', handleWindowError)
    window.removeEventListener('unhandledrejection', handleUnhandledRejection)
  }
}
