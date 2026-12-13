import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App'
import ErrorBoundary from '@/components/ErrorBoundary'
import { installGlobalErrorHandlers } from '@/core/errorReporter'
import '@/index.css'

/**
 * 先装全局兜底，再做任何可能抛错的事：
 * window.onerror / unhandledrejection 覆盖不到 React 生命周期的部分，
 * ErrorBoundary 覆盖不到 setTimeout / Promise 的部分，两者组合才是完整防线。
 */
installGlobalErrorHandlers()

const rootElement = document.getElementById('root')

if (!rootElement) {
  // index.html 里必然存在 #root，走到这里说明 HTML 被改坏了，直接抛出比静默失败更好排查
  throw new Error('[main] 找不到 #root 挂载点，请检查 index.html')
}

createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary section="应用根节点" variant="page">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

/**
 * 本地 RAG 记忆的初始化（Sprint 8.3）。
 *
 * 必须「动态 import + 浏览器空闲」两重延后：
 * 1. 动态 import 让 transformers.js / voy wasm 落到独立 chunk，不进首屏；
 * 2. requestIdleCallback 保证首屏渲染与模型加载不抢主线程。
 * initMemoryService 内部只负责 Worker 通信，模型下载在 Worker 里进行。
 */
function scheduleMemoryInitialization(): void {
  const start = (): void => {
    void import('@/core/memoryService')
      .then(({ initMemoryService }) => initMemoryService())
      .catch((error: unknown) => {
        console.warn(
          '[main] 本地记忆初始化失败:',
          error instanceof Error ? error.message : String(error),
        )
      })
  }

  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(start, { timeout: 3000 })
  } else {
    window.setTimeout(start, 1500)
  }
}

scheduleMemoryInitialization()
