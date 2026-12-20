import type {
  LanClientMessage,
  LanServerMessage,
  MediaControlAction,
} from '../../../shared/ipc'
import type { IncomingMessage } from '../transport/types'

export const LAN_TOKEN_PATTERN = /^\d{6}$/
export const MAX_LAN_CHAT_LENGTH = 2_000
export const MAX_LAN_MOTION_LENGTH = 80

const MEDIA_ACTIONS: readonly MediaControlAction[] = [
  'play',
  'pause',
  'toggle',
  'next',
  'previous',
]

interface ValidationSuccess<T> {
  ok: true
  value: T
}

interface ValidationFailure {
  ok: false
  message: string
}

export type LanValidationResult<T> =
  | ValidationSuccess<T>
  | ValidationFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeLanBaseUrl(raw: unknown): LanValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, message: 'LAN 地址必须是文本' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, message: '请填写电脑上的局域网地址' }
  }
  if (trimmed.length > 512) {
    return { ok: false, message: 'LAN 地址过长' }
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)
  const candidate = hasScheme ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, message: 'LAN 地址不是合法 URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: 'LAN 地址必须以 http:// 或 https:// 开头' }
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, message: 'LAN 地址不能包含用户名或密码' }
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return { ok: false, message: 'LAN 地址不能带 query 或 hash' }
  }
  if (parsed.pathname !== '/') {
    return { ok: false, message: 'LAN 地址只能是协议、主机和端口' }
  }
  if (parsed.hostname.length === 0) {
    return { ok: false, message: 'LAN 地址缺少主机名' }
  }
  return { ok: true, value: `${parsed.protocol}//${parsed.host}` }
}

export function validateLanToken(raw: unknown): LanValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, message: 'LAN Token 必须是文本' }
  }
  const trimmed = raw.trim()
  if (!LAN_TOKEN_PATTERN.test(trimmed)) {
    return { ok: false, message: 'LAN Token 必须是 6 位数字' }
  }
  return { ok: true, value: trimmed }
}

export function buildLanWebSocketUrl(baseUrl: string, token: string): string {
  const url = new URL(baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = '/ws'
  url.search = `?token=${encodeURIComponent(token)}`
  url.hash = ''
  return url.toString()
}

function isMediaAction(value: unknown): value is MediaControlAction {
  return (
    typeof value === 'string' &&
    (MEDIA_ACTIONS as readonly string[]).includes(value)
  )
}

export function buildLanChatMessage(text: string): LanClientMessage | null {
  const trimmed = text.trim().slice(0, MAX_LAN_CHAT_LENGTH)
  return trimmed.length > 0 ? { type: 'chat', text: trimmed } : null
}

export function buildLanMediaMessage(
  action: unknown,
): LanClientMessage | null {
  return isMediaAction(action) ? { type: 'media', action } : null
}

export function buildLanMotionMessage(
  action: string,
): LanClientMessage | null {
  const trimmed = action.trim().slice(0, MAX_LAN_MOTION_LENGTH)
  return trimmed.length > 0 ? { type: 'motion', action: trimmed } : null
}

export function parseLanServerFrame(raw: unknown): LanServerMessage | null {
  if (!isRecord(raw)) {
    return null
  }
  const type = raw['type']
  if (type === 'ai_reply') {
    const text = raw['text']
    if (typeof text !== 'string') {
      return null
    }
    const at = raw['at']
    return {
      type: 'ai_reply',
      text,
      at: typeof at === 'number' && Number.isFinite(at) ? at : Date.now(),
    }
  }
  if (type === 'info') {
    const message = raw['message']
    if (typeof message !== 'string') {
      return null
    }
    const at = raw['at']
    return {
      type: 'info',
      message,
      at: typeof at === 'number' && Number.isFinite(at) ? at : Date.now(),
    }
  }
  if (type === 'error') {
    const message = raw['message']
    return typeof message === 'string' ? { type: 'error', message } : null
  }
  return null
}

export function mapLanServerMessageToIncoming(
  message: LanServerMessage,
): IncomingMessage | null {
  if (message.type === 'ai_reply') {
    return message.text.trim().length > 0
      ? { kind: 'assistant', text: message.text }
      : null
  }
  if (message.type === 'info') {
    return message.message.trim().length > 0
      ? { kind: 'status', text: message.message }
      : null
  }
  return message.message.trim().length > 0
    ? { kind: 'error', text: message.message }
    : null
}
