import {
  TOKEN_STORAGE_KEYS,
  type StorageLike,
  type TokenKind,
  type TokenStore,
} from './tokenStore'

/**
 * Web 端实现。localStorage 不是强安全存储；页面必须明确提示，
 * Capacitor 壳后续替换为 SecureStorage/Keystore，不改这里的 TokenKind。
 */
export class LocalStorageTokenStore implements TokenStore {
  constructor(private readonly storage: StorageLike) {}

  get(kind: TokenKind): string | null {
    try {
      const value = this.storage.getItem(TOKEN_STORAGE_KEYS[kind])
      return value !== null && value.length > 0 ? value : null
    } catch {
      return null
    }
  }

  set(kind: TokenKind, token: string): void {
    const trimmed = token.trim()
    if (trimmed.length === 0) {
      this.clear(kind)
      return
    }
    this.storage.setItem(TOKEN_STORAGE_KEYS[kind], trimmed)
  }

  clear(kind: TokenKind): void {
    try {
      this.storage.removeItem(TOKEN_STORAGE_KEYS[kind])
    } catch {
      // Ignore storage failures; UI can still continue in memory.
    }
  }

  clearAll(): void {
    this.clear('lan')
    this.clear('relay')
  }
}
