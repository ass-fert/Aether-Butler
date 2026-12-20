/**
 * Batch I-2：电脑端中继客户端的共享契约。
 *
 * 本文件只包含类型、常量与纯校验函数，不引入 Node / Electron 模块，
 * 以便 preload、渲染层与主进程共用同一套字段和边界。
 */

export const RELAY_CAPABILITIES = [
  'chat',
  'media',
  'motion',
  'finance',
  'reminder',
  'sync',
  'device',
] as const

export type RelayCapability = (typeof RELAY_CAPABILITIES)[number]

export const MAX_RELAY_FRAME_BYTES = 64 * 1024
export const MAX_RELAY_TEXT_BYTES = 64 * 1024
export const MAX_RELAY_REPLY_TO_LENGTH = 128
export const MAX_RELAY_DEVICE_ID_LENGTH = 128
export const MAX_RELAY_SERVER_URL_LENGTH = 512
export const MAX_RELAY_DEVICE_NAME_LENGTH = 80
export const RELAY_CHAT_REPLY_RESERVE_BYTES = 4096
export const RELAY_MAX_RETRIES = 10
export const RELAY_RETRY_DELAYS_MS = [
  1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000, 30_000,
] as const

export type RelayState =
  | 'disabled'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'registered'
  | 'error'

export const RELAY_STATES: readonly RelayState[] = [
  'disabled',
  'disconnected',
  'connecting',
  'connected',
  'registered',
  'error',
]

export type RelayErrorKind =
  | 'invalid_config'
  | 'unauthorized'
  | 'revoked'
  | 'network'
  | 'register'
  | 'protocol'
  | 'retry_exhausted'

export interface RelayStatus {
  state: RelayState
  lastError?: string
  retryCount?: number
  nextRetryAt?: number
  deviceId?: string
  deviceName?: string
  rttMs?: number
}

export interface RelayConfigView {
  serverUrl: string
  deviceTokenConfigured: boolean
  deviceName: string
  autoConnect: boolean
}

export interface RelayConfigUpdate {
  serverUrl?: string
  deviceToken?: string
  deviceName?: string
  autoConnect?: boolean
  clearDeviceToken?: boolean
}

export interface RelayConfigSaveResult {
  ok: boolean
  message: string
  config?: RelayConfigView
}

export interface RelayConnectResult {
  ok: boolean
  message: string
  status: RelayStatus
}

export interface RelaySendMessageResult {
  ok: boolean
  message: string
}

export type RelaySendMessageType = 'chat.reply' | 'chat.receipt'

export type RelaySendMessagePayload =
  | { text: string; replyTo: string }
  | { summary: string; replyTo: string; ok: boolean }

export type RelaySendMessageRequest =
  | {
      toDeviceId: string
      type: 'chat.reply'
      capability: 'chat'
      payload: { text: string; replyTo: string }
    }
  | {
      toDeviceId: string
      type: 'chat.receipt'
      capability: 'chat'
      payload: { summary: string; replyTo: string; ok: boolean }
    }

export interface RelayEnvelope {
  eventId: string
  deviceId: string
  to: string
  type: string
  capability: string | null
  payload: unknown
  timestamp: number
  sequence: number
  requiresAck: boolean
}

export interface RelayOutboundMessage {
  toDeviceId: string
  type: string
  capability: string | null
  payload: unknown
}

export type RelayInboundEvent =
  | {
      source: 'relay'
      kind: 'chat'
      eventId: string
      deviceId: string
      text: string
    }
  | {
      source: 'relay'
      kind: 'motion'
      eventId: string
      deviceId: string
      action: string
    }
  | {
      source: 'relay'
      kind: 'passthrough'
      eventId: string
      deviceId: string
      type: string
      capability: string | null
      payload: unknown
    }

export interface RelayConnectionConfig {
  serverUrl: string
  deviceToken: string
}

interface ValidationFailure {
  ok: false
  message: string
}

interface ValidationSuccess<T> {
  ok: true
  value: T
}

export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure

const TEXT_ENCODER = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return TEXT_ENCODER.encode(value).length
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(record).every((key) => allowed.includes(key))
}

function hasControlOrWhitespace(value: string): boolean {
  return /[\s\u0000-\u001f\u007f]/.test(value)
}

export function validateRelayServerUrl(
  value: unknown,
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, message: '服务器地址必须是文本' }
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: '' }
  }
  if (trimmed.length > MAX_RELAY_SERVER_URL_LENGTH) {
    return {
      ok: false,
      message: `服务器地址不能超过 ${String(MAX_RELAY_SERVER_URL_LENGTH)} 个字符`,
    }
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, message: '服务器地址不能包含空白字符' }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: '服务器地址不是合法 URL' }
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return { ok: false, message: '服务器地址必须以 ws:// 或 wss:// 开头' }
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, message: '服务器地址不能包含用户名或密码' }
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return { ok: false, message: '服务器地址不能带 query 或 hash' }
  }
  if (parsed.pathname !== '/') {
    return { ok: false, message: '服务器地址只能是协议、主机和端口' }
  }
  if (parsed.hostname.length === 0) {
    return { ok: false, message: '服务器地址缺少主机名' }
  }
  return { ok: true, value: `${parsed.protocol}//${parsed.host}` }
}

export function validateRelayDeviceToken(
  value: unknown,
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, message: '设备 Token 必须是文本' }
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: '' }
  }
  if (trimmed.length > 512) {
    return { ok: false, message: '设备 Token 不能超过 512 个字符' }
  }
  if (hasControlOrWhitespace(trimmed)) {
    return { ok: false, message: '设备 Token 不能包含空白或控制字符' }
  }
  return { ok: true, value: trimmed }
}

export function validateRelayDeviceName(
  value: unknown,
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, message: '设备名必须是文本' }
  }
  const trimmed = value.trim()
  if (trimmed.length > MAX_RELAY_DEVICE_NAME_LENGTH) {
    return {
      ok: false,
      message: `设备名不能超过 ${String(MAX_RELAY_DEVICE_NAME_LENGTH)} 个字符`,
    }
  }
  return { ok: true, value: trimmed }
}

export function validateRelayConfigUpdate(
  raw: unknown,
): ValidationResult<RelayConfigUpdate> {
  if (!isRecord(raw)) {
    return { ok: false, message: '中继配置必须是对象' }
  }
  if (
    !hasOnlyKeys(raw, [
      'serverUrl',
      'deviceToken',
      'deviceName',
      'autoConnect',
      'clearDeviceToken',
    ])
  ) {
    return { ok: false, message: '中继配置包含不支持的字段' }
  }

  const update: RelayConfigUpdate = {}
  if (raw['serverUrl'] !== undefined) {
    const result = validateRelayServerUrl(raw['serverUrl'])
    if (!result.ok) {
      return result
    }
    update.serverUrl = result.value
  }
  if (raw['deviceToken'] !== undefined) {
    const result = validateRelayDeviceToken(raw['deviceToken'])
    if (!result.ok) {
      return result
    }
    update.deviceToken = result.value
  }
  if (raw['deviceName'] !== undefined) {
    const result = validateRelayDeviceName(raw['deviceName'])
    if (!result.ok) {
      return result
    }
    update.deviceName = result.value
  }
  if (raw['autoConnect'] !== undefined) {
    if (typeof raw['autoConnect'] !== 'boolean') {
      return { ok: false, message: 'autoConnect 必须是布尔值' }
    }
    update.autoConnect = raw['autoConnect']
  }
  if (raw['clearDeviceToken'] !== undefined) {
    if (typeof raw['clearDeviceToken'] !== 'boolean') {
      return { ok: false, message: 'clearDeviceToken 必须是布尔值' }
    }
    update.clearDeviceToken = raw['clearDeviceToken']
  }
  if (
    update.clearDeviceToken === true &&
    typeof update.deviceToken === 'string' &&
    update.deviceToken.length > 0
  ) {
    return { ok: false, message: '不能同时保存并清除 Token' }
  }
  return { ok: true, value: update }
}

export function validateRelaySendMessageRequest(
  raw: unknown,
): ValidationResult<RelaySendMessageRequest> {
  if (!isRecord(raw)) {
    return { ok: false, message: '中继发送请求必须是对象' }
  }
  if (!hasOnlyKeys(raw, ['toDeviceId', 'type', 'capability', 'payload'])) {
    return { ok: false, message: '中继发送请求包含不支持的字段' }
  }
  const toDeviceId = raw['toDeviceId']
  if (
    typeof toDeviceId !== 'string' ||
    toDeviceId.trim().length === 0 ||
    toDeviceId === 'broadcast' ||
    toDeviceId.length > MAX_RELAY_DEVICE_ID_LENGTH ||
    hasControlOrWhitespace(toDeviceId)
  ) {
    return { ok: false, message: '目标设备 ID 无效' }
  }
  const type = raw['type']
  if (type !== 'chat.reply' && type !== 'chat.receipt') {
    return { ok: false, message: '只允许发送 chat.reply 或 chat.receipt' }
  }
  if (raw['capability'] !== 'chat') {
    return { ok: false, message: 'capability 只允许 chat' }
  }
  const payload = raw['payload']
  if (!isRecord(payload)) {
    return { ok: false, message: 'payload 必须是对象' }
  }
  const replyTo = payload['replyTo']
  if (
    typeof replyTo !== 'string' ||
    replyTo.trim().length === 0 ||
    replyTo.length > MAX_RELAY_REPLY_TO_LENGTH
  ) {
    return { ok: false, message: 'replyTo 必须是 1-128 字符的非空文本' }
  }

  if (type === 'chat.reply') {
    if (!hasOnlyKeys(payload, ['text', 'replyTo'])) {
      return { ok: false, message: 'chat.reply 的 payload 字段无效' }
    }
    const text = payload['text']
    if (typeof text !== 'string' || text.trim().length === 0) {
      return { ok: false, message: 'chat.reply 的 text 不能为空' }
    }
    if (utf8ByteLength(text) > MAX_RELAY_TEXT_BYTES) {
      return { ok: false, message: 'chat.reply 的 text 超过 64 KiB' }
    }
    return {
      ok: true,
      value: {
        toDeviceId,
        type,
        capability: 'chat',
        payload: { text, replyTo },
      },
    }
  }

  if (!hasOnlyKeys(payload, ['summary', 'replyTo', 'ok'])) {
    return { ok: false, message: 'chat.receipt 的 payload 字段无效' }
  }
  const summary = payload['summary']
  if (typeof summary !== 'string' || summary.trim().length === 0) {
    return { ok: false, message: 'chat.receipt 的 summary 不能为空' }
  }
  if (utf8ByteLength(summary) > MAX_RELAY_TEXT_BYTES) {
    return { ok: false, message: 'chat.receipt 的 summary 超过 64 KiB' }
  }
  if (typeof payload['ok'] !== 'boolean') {
    return { ok: false, message: 'chat.receipt 的 ok 必须是布尔值' }
  }
  return {
    ok: true,
    value: {
      toDeviceId,
      type,
      capability: 'chat',
      payload: { summary, replyTo, ok: payload['ok'] },
    },
  }
}

export function normalizeRelayConfigView(raw: unknown): RelayConfigView {
  if (!isRecord(raw)) {
    return {
      serverUrl: '',
      deviceTokenConfigured: false,
      deviceName: '',
      autoConnect: false,
    }
  }
  return {
    serverUrl: typeof raw['serverUrl'] === 'string' ? raw['serverUrl'] : '',
    deviceTokenConfigured: raw['deviceTokenConfigured'] === true,
    deviceName: typeof raw['deviceName'] === 'string' ? raw['deviceName'] : '',
    autoConnect: raw['autoConnect'] === true,
  }
}

export function normalizeRelayStatus(raw: unknown): RelayStatus {
  if (!isRecord(raw)) {
    return { state: 'disabled' }
  }
  const state = typeof raw['state'] === 'string' && RELAY_STATES.includes(raw['state'] as RelayState)
    ? (raw['state'] as RelayState)
    : 'disabled'
  const status: RelayStatus = { state }
  if (typeof raw['lastError'] === 'string' && raw['lastError'].length > 0) {
    status.lastError = raw['lastError'].slice(0, 500)
  }
  if (typeof raw['retryCount'] === 'number' && Number.isFinite(raw['retryCount']) && raw['retryCount'] >= 0) {
    status.retryCount = Math.trunc(raw['retryCount'])
  }
  if (typeof raw['nextRetryAt'] === 'number' && Number.isFinite(raw['nextRetryAt'])) {
    status.nextRetryAt = Math.trunc(raw['nextRetryAt'])
  }
  if (typeof raw['deviceId'] === 'string' && raw['deviceId'].length > 0) {
    status.deviceId = raw['deviceId'].slice(0, MAX_RELAY_DEVICE_ID_LENGTH)
  }
  if (typeof raw['deviceName'] === 'string' && raw['deviceName'].length > 0) {
    status.deviceName = raw['deviceName'].slice(0, MAX_RELAY_DEVICE_NAME_LENGTH)
  }
  if (typeof raw['rttMs'] === 'number' && Number.isFinite(raw['rttMs']) && raw['rttMs'] >= 0) {
    status.rttMs = Math.trunc(raw['rttMs'])
  }
  return status
}

export function normalizeRelaySendMessageResult(
  raw: unknown,
): RelaySendMessageResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }
  return {
    ok: raw['ok'] === true,
    message: typeof raw['message'] === 'string' ? raw['message'] : '',
  }
}

export function normalizeRelayConfigSaveResult(
  raw: unknown,
): RelayConfigSaveResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }
  const result: RelayConfigSaveResult = {
    ok: raw['ok'] === true,
    message: typeof raw['message'] === 'string' ? raw['message'] : '',
  }
  if ('config' in raw) {
    result.config = normalizeRelayConfigView(raw['config'])
  }
  return result
}

export function normalizeRelayConnectResult(
  raw: unknown,
): RelayConnectResult {
  if (!isRecord(raw)) {
    return {
      ok: false,
      message: '主进程返回了非预期的结果',
      status: { state: 'disabled' },
    }
  }
  return {
    ok: raw['ok'] === true,
    message: typeof raw['message'] === 'string' ? raw['message'] : '',
    status: normalizeRelayStatus(raw['status']),
  }
}

export function normalizeRelayInboundEvent(
  raw: unknown,
): RelayInboundEvent | null {
  if (!isRecord(raw) || raw['source'] !== 'relay') {
    return null
  }
  const kind = raw['kind']
  const eventId = raw['eventId']
  const deviceId = raw['deviceId']
  if (
    typeof eventId !== 'string' ||
    eventId.length === 0 ||
    eventId.length > MAX_RELAY_REPLY_TO_LENGTH ||
    typeof deviceId !== 'string' ||
    deviceId.length === 0 ||
    deviceId.length > MAX_RELAY_DEVICE_ID_LENGTH
  ) {
    return null
  }
  if (kind === 'chat') {
    const text = raw['text']
    if (typeof text !== 'string' || text.trim().length === 0) {
      return null
    }
    return {
      source: 'relay',
      kind: 'chat',
      eventId,
      deviceId,
      text: text.slice(0, 2_000),
    }
  }
  if (kind === 'motion') {
    const action = raw['action']
    if (typeof action !== 'string' || action.trim().length === 0) {
      return null
    }
    return {
      source: 'relay',
      kind: 'motion',
      eventId,
      deviceId,
      action: action.slice(0, 80),
    }
  }
  if (kind === 'passthrough') {
    const type = raw['type']
    if (typeof type !== 'string' || type.length === 0) {
      return null
    }
    const capability = raw['capability']
    if (capability !== null && typeof capability !== 'string') {
      return null
    }
    if (!Object.prototype.hasOwnProperty.call(raw, 'payload')) {
      return null
    }
    return {
      source: 'relay',
      kind: 'passthrough',
      eventId,
      deviceId,
      type,
      capability,
      payload: raw['payload'],
    }
  }
  return null
}

function jsonEscapedByteLength(char: string): number {
  return utf8ByteLength(JSON.stringify(char)) - 2
}

/**
 * chat.reply 文本的唯一截断入口。
 *
 * 按整帧 64 KiB 预算预留信封字段空间，并按 Unicode 码点边界截断；
 * 不会切到 UTF-16 代理对或 UTF-8 多字节字符中间。
 */
export function truncateRelayChatReplyText(text: string): string {
  const budget = MAX_RELAY_FRAME_BYTES - RELAY_CHAT_REPLY_RESERVE_BYTES
  let used = 0
  const parts: string[] = []
  for (const char of text) {
    const size = jsonEscapedByteLength(char)
    if (used + size > budget) {
      break
    }
    used += size
    parts.push(char)
  }
  return parts.join('')
}
