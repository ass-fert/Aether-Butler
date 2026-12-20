import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { registerMobileServiceWorker } from './pwa'

const container = document.getElementById('root')
if (container !== null) {
  createRoot(container).render(<App />)
}
registerMobileServiceWorker()
