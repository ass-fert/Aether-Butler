import type { ButlerApi } from '../../shared/ipc'

/**
 * 全局增强：让 window.electronAPI 在任何 .tsx 里直接可用，无需 import。
 * 真正的实现由 electron/preload.ts 通过 contextBridge 注入。
 */
declare global {
  interface Window {
    electronAPI: ButlerApi
  }
}

export {}
