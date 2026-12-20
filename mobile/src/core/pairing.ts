import { normalizeLanBaseUrl, validateLanToken } from '../protocol/lan'

export interface LanPairing {
  baseUrl: string
  token: string
}

export type LanPairingParseResult =
  | { ok: true; value: LanPairing }
  | { ok: false; message: string }

/**
 * 解析 PC 的 LAN 配对二维码 URL，例如：
 *   http://192.168.1.10:8080/?token=123456
 *
 * 只接受 origin + 6 位数字 Token；不把原始文本/Token 写入错误或日志。
 */
export function parseLanPairingQr(rawText: string): LanPairingParseResult {
  const text = rawText.trim()
  if (text.length === 0 || text.length > 2_048) {
    return { ok: false, message: '二维码内容不是有效的 LAN 配对地址' }
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, message: '二维码内容不是有效的 LAN 配对地址' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: '二维码不是 LAN 配对地址' }
  }
  if (url.username.length > 0 || url.password.length > 0 || url.hash.length > 0) {
    return { ok: false, message: '二维码不是 LAN 配对地址' }
  }
  if (url.pathname !== '/') {
    return { ok: false, message: '二维码不是 LAN 配对地址' }
  }
  const keys = [...url.searchParams.keys()]
  if (keys.length !== 1 || keys[0] !== 'token') {
    return { ok: false, message: '二维码不是 LAN 配对地址' }
  }
  const token = url.searchParams.getAll('token')
  if (token.length !== 1) {
    return { ok: false, message: '二维码不是 LAN 配对地址' }
  }
  const normalizedToken = validateLanToken(token[0] ?? '')
  if (!normalizedToken.ok) {
    return { ok: false, message: '二维码中的 LAN Token 无效' }
  }
  const base = normalizeLanBaseUrl(url.origin)
  if (!base.ok) {
    return { ok: false, message: '二维码中的 LAN 地址无效' }
  }
  return {
    ok: true,
    value: { baseUrl: base.value, token: normalizedToken.value },
  }
}
