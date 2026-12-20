import { Capacitor } from '@capacitor/core'
import { getBrowserStorage } from '../storage/browserStorage'
import { NativeTokenStore } from './secureTokenStore'
import { createCapacitorNativeBridge } from './nativeBridge'
import { createNativeWebSocketFactory } from './nativeWebSocket'
import { createWebRuntime } from './runtime'
import type { MobileRuntime } from './runtime'

async function createAndroidRuntime(): Promise<MobileRuntime> {
  const bridge = createCapacitorNativeBridge()
  const storage = getBrowserStorage()
  let tokenReadFailed = false

  const readToken = async (kind: 'lan' | 'relay'): Promise<string | null> => {
    try {
      return await bridge.getToken(kind)
    } catch {
      tokenReadFailed = true
      return null
    }
  }
  const [lan, relay] = await Promise.all([
    readToken('lan'),
    readToken('relay'),
  ])

  return {
    nativeShell: true,
    bridge,
    storage,
    tokenStore: new NativeTokenStore({ lan, relay }, bridge),
    createWebSocket: createNativeWebSocketFactory(),
    ...(tokenReadFailed
      ? { startupNotice: '安全 Token 存储读取失败，请重新填写连接 Token' }
      : {}),
  }
}

export async function createMobileRuntime(): Promise<MobileRuntime> {
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    return createAndroidRuntime()
  }
  return createWebRuntime()
}
