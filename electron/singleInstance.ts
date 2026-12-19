/**
 * 单实例启动守卫。
 *
 * 这层保持纯逻辑，便于在主进程之外用 stub 验证：
 * - 未拿到锁时立即 quit，不调用 onPrimary；
 * - 拿到锁后只注册 second-instance 聚焦逻辑，再执行 onPrimary。
 */

export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean
  quit(): void
  on(event: 'second-instance', listener: () => void): unknown
}

export interface FocusableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

function focusMainWindow(getMainWindow: () => FocusableWindow | null): void {
  const window = getMainWindow()
  if (window === null || window.isDestroyed()) {
    return
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.show()
  window.focus()
}

/**
 * 申请单实例锁；锁失败时立刻退出，成功时注册 second-instance 后启动主流程。
 * 返回 true 仅表示当前进程是 primary，可以继续初始化服务。
 */
export function initializeSingleInstance(
  app: SingleInstanceApp,
  getMainWindow: () => FocusableWindow | null,
  onPrimary: () => void,
): boolean {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return false
  }

  app.on('second-instance', () => {
    focusMainWindow(getMainWindow)
  })
  onPrimary()
  return true
}
