/**
 * 旧版 API Key 暂存（Batch A）。
 *
 * 背景：v2 持久化把 API Key 存在 Zustand/store（localStorage）里。迁移到 v3 时
 * Zustand 的 migrate 是同步函数，而主进程 IPC 是异步的，所以先把旧 Key 搬到独立
 * 的 localStorage 键，启动后立即尝试经一次性 IPC 导入主进程 secureStore；主进程
 * 确认成功后才清除暂存。失败时保留暂存，重启后继续重试，不丢 Key。
 *
 * 注意：这里绝不写日志输出 Key 本身。
 */

export const LEGACY_AI_KEY_STORAGE_KEY = 'ai-butler-legacy-ai-key'

/** localStorage 不可用/写入失败时的同进程兜底；正常情况下不会启用 */
let memoryFallback: string | null = null

function getStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') {
      return null
    }
    return globalThis.localStorage
  } catch {
    return null
  }
}

/** 迁移时调用：把旧 Key 暂存到独立键；已有非空暂存时不覆盖 */
export function stashLegacyAiKey(raw: unknown): void {
  if (typeof raw !== 'string') {
    return
  }
  const key = raw.trim()
  if (key.length === 0) {
    return
  }

  const storage = getStorage()
  if (storage === null) {
    if (memoryFallback === null) {
      memoryFallback = key
    }
    return
  }

  try {
    const existing = storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)
    if (existing !== null && existing.trim().length > 0) {
      return
    }
    storage.setItem(LEGACY_AI_KEY_STORAGE_KEY, key)
  } catch {
    console.warn('[ai] 暂存旧 API Key 失败（storage 不可用）')
    if (memoryFallback === null) {
      memoryFallback = key
    }
  }
}

/** 读取待迁移的旧 Key；没有时返回 null */
export function readLegacyAiKey(): string | null {
  const storage = getStorage()
  if (storage !== null) {
    try {
      const value = storage.getItem(LEGACY_AI_KEY_STORAGE_KEY)
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim()
      }
    } catch {
      // 继续尝试内存兜底
    }
  }
  return memoryFallback
}

/** 主进程确认导入成功后清除暂存 */
export function clearLegacyAiKey(): void {
  memoryFallback = null
  const storage = getStorage()
  if (storage === null) {
    return
  }
  try {
    storage.removeItem(LEGACY_AI_KEY_STORAGE_KEY)
  } catch {
    // 清除失败不影响本次会话：启动重试时主进程已有 Key 会返回成功并再次尝试清除
  }
}

export function hasLegacyAiKey(): boolean {
  return readLegacyAiKey() !== null
}
