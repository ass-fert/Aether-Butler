export interface ServiceWorkerEnvironment {
  isProduction: boolean
  isSecureContext: boolean
  hasServiceWorker: boolean
}

export function shouldRegisterServiceWorker(
  environment: ServiceWorkerEnvironment,
): boolean {
  return (
    environment.isProduction &&
    environment.isSecureContext &&
    environment.hasServiceWorker
  )
}

export function registerMobileServiceWorker(): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return
  }
  if (
    !shouldRegisterServiceWorker({
      isProduction: import.meta.env.PROD,
      isSecureContext: window.isSecureContext,
      hasServiceWorker: 'serviceWorker' in navigator,
    })
  ) {
    return
  }
  const register = (): void => {
    void navigator.serviceWorker.register('./sw.js').catch(() => undefined)
  }
  if (document.readyState === 'complete') {
    register()
    return
  }
  window.addEventListener('load', register, { once: true })
}
