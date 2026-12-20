/**
 * 生成事件/请求 ID。LAN 页面可能运行在纯 HTTP 下，不能假定 crypto.randomUUID
 * 一定存在；getRandomValues 在非安全上下文仍可用。
 */
export function createId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    bytes[6] = (bytes[6] ?? 0) & 0x0f | 0x40
    bytes[8] = (bytes[8] ?? 0) & 0x3f | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
