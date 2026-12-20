import type { StorageLike } from './tokenStore'

class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }
}

/**
 * 优先使用 localStorage；隐私模式/禁存储时退回内存。
 * 内存回退不会跨刷新保留，页面仍应显示“非强安全”提示。
 */
export function getBrowserStorage(): StorageLike {
  try {
    if (typeof window !== 'undefined') {
      const storage = window.localStorage
      storage.getItem('ai-butler.mobile.storage-probe')
      return storage
    }
  } catch {
    // Fall through to memory.
  }
  return new MemoryStorage()
}
