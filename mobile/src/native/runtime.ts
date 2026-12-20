import { getBrowserStorage } from '../storage/browserStorage'
import { LocalStorageTokenStore } from '../storage/localStorageTokenStore'
import type { StorageLike, TokenStore } from '../storage/tokenStore'
import type { WebSocketFactory } from '../transport/webSocket'
import type { MobileNativeBridge } from './types'
import { createWebNativeBridge } from './webBridge'

export interface MobileRuntime {
  nativeShell: boolean
  bridge: MobileNativeBridge
  storage: StorageLike
  tokenStore: TokenStore
  /** 仅原生壳提供；Web/PWA 留空，使用浏览器 WebSocket。 */
  createWebSocket?: WebSocketFactory
  startupNotice?: string
}

export function createWebRuntime(): MobileRuntime {
  const storage = getBrowserStorage()
  return {
    nativeShell: false,
    bridge: createWebNativeBridge(),
    storage,
    tokenStore: new LocalStorageTokenStore(storage),
  }
}
