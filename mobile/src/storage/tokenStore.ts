export type TokenKind = 'lan' | 'relay'

export const TOKEN_STORAGE_KEYS: Readonly<Record<TokenKind, string>> = {
  lan: 'ai-butler.mobile.token.lan',
  relay: 'ai-butler.mobile.token.relay',
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface TokenStore {
  get(kind: TokenKind): string | null
  set(kind: TokenKind, token: string): void
  clear(kind: TokenKind): void
  clearAll(): void
  /** 原生壳：等待挂起的异步安全存储写入；Web 实现不需要提供。 */
  flush?(): Promise<void>
}
