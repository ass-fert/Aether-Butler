import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from '@/App'
import '@/index.css'

const rootElement = document.getElementById('root')

if (!rootElement) {
  // index.html 里必然存在 #root，走到这里说明 HTML 被改坏了，直接抛出比静默失败更好排查
  throw new Error('[main] 找不到 #root 挂载点，请检查 index.html')
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
