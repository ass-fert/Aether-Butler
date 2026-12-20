import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { createMobileRuntime } from './native/bootstrap'
import { registerMobileServiceWorker } from './pwa'

const container = document.getElementById('root')
async function start(): Promise<void> {
  if (container === null) {
    return
  }
  try {
    const runtime = await createMobileRuntime()
    createRoot(container).render(<App runtime={runtime} />)
    if (!runtime.nativeShell) {
      registerMobileServiceWorker()
    }
  } catch {
    container.textContent = '手机端启动失败，请重新打开应用'
  }
}

void start()
