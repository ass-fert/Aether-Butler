import type { TokenKind, TokenStore } from '../storage/tokenStore'
import type { MobileNativeBridge } from './types'

type NativeTokenBridge = Pick<
  MobileNativeBridge,
  'getToken' | 'setToken' | 'clearToken' | 'clearAllTokens'
>

type TokenCache = Record<TokenKind, string | null>

/**
 * 原生壳 TokenStore：
 * - 接口保持同步，启动时已从安全存储预加载；
 * - 运行期读写内存缓存；
 * - 持久化写入异步排队，通过 flush() 等待并报告失败。
 *
 * 只接受 lan / relay 两个固定 kind，不提供 API Key 存储。
 */
export class NativeTokenStore implements TokenStore {
  private readonly cache: TokenCache
  private readonly pending = new Set<Promise<void>>()
  private writeError: string | null = null

  constructor(
    initial: Partial<TokenCache>,
    private readonly bridge: NativeTokenBridge,
  ) {
    this.cache = {
      lan: initial.lan ?? null,
      relay: initial.relay ?? null,
    }
  }

  get(kind: TokenKind): string | null {
    return this.cache[kind]
  }

  set(kind: TokenKind, token: string): void {
    const trimmed = token.trim()
    if (trimmed.length === 0) {
      this.clear(kind)
      return
    }
    this.cache[kind] = trimmed
    this.track(this.bridge.setToken(kind, trimmed))
  }

  clear(kind: TokenKind): void {
    this.cache[kind] = null
    this.track(this.bridge.clearToken(kind))
  }

  clearAll(): void {
    this.cache.lan = null
    this.cache.relay = null
    this.track(this.bridge.clearAllTokens())
  }

  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending])
    }
    if (this.writeError !== null) {
      const message = this.writeError
      this.writeError = null
      throw new Error(message)
    }
  }

  private track(operation: Promise<void>): void {
    const tracked = operation
      .catch(() => {
        this.writeError = 'Token 安全存储失败，请检查系统存储或重新填写 Token'
      })
      .finally(() => {
        this.pending.delete(tracked)
      })
    this.pending.add(tracked)
  }
}
