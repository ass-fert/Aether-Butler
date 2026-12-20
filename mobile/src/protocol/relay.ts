import {
  MAX_RELAY_DEVICE_ID_LENGTH,
  MAX_RELAY_REPLY_TO_LENGTH,
  validateRelayDeviceToken,
  validateRelayServerUrl,
  type RelayEnvelope,
} from '../../../shared/relay'
import type { MediaControlAction } from '../../../shared/ipc'
import {
  isSyncChangedPayload,
  isSyncReceiptPayload,
  isSyncSnapshotPayload,
  SYNC_CAPABILITY,
  SYNC_EVENT_TYPES,
  type SyncPullPayload,
  type SyncWritePayload,
} from '../../../shared/sync'
import type { RelayMobileConfig } from '../core/config'
import type { IncomingMessage } from '../transport/types'

export const PHONE_RELAY_CAPABILITIES = ['chat', 'media', 'motion', 'sync'] as const
export const MAX_MOBILE_CHAT_LENGTH = 2_000
export const MAX_MOBILE_MOTION_LENGTH = 80

const MEDIA_ACTIONS: readonly MediaControlAction[] = [
  'play',
  'pause',
  'toggle',
  'next',
  'previous',
]

export interface RelayRegisterFrame {
  action: 'device.register'
  requestId: string
  capabilities: string[]
}

export interface RelayMessageRouteFrame {
  action: 'message.route'
  requestId: string
  to: string
  eventId: string
  type: string
  capability: string
  payload: Record<string, unknown>
  requiresAck: false
}

export interface RelayControlFrame {
  action: string
  requestId?: string
  ok?: boolean
  data?: unknown
  error?: {
    code?: string
    message?: string
  }
}

interface ValidationSuccess<T> {
  ok: true
  value: T
}

interface ValidationFailure {
  ok: false
  message: string
}

export type RelayValidationResult<T> =
  | ValidationSuccess<T>
  | ValidationFailure

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlOrWhitespace(value: string): boolean {
  return /[\s\u0000-\u001f\u007f]/.test(value)
}

export function normalizeRelayConnectionConfig(
  raw: {
    serverUrl: string
    deviceToken: string
    pcDeviceId?: string
  },
): RelayValidationResult<RelayMobileConfig> {
  const server = validateRelayServerUrl(raw.serverUrl)
  if (!server.ok) {
    return server
  }
  if (server.value.length === 0) {
    return { ok: false, message: '请填写中继服务器地址' }
  }
  const token = validateRelayDeviceToken(raw.deviceToken)
  if (!token.ok) {
    return token
  }
  if (token.value.length === 0) {
    return { ok: false, message: '请填写手机设备 Token' }
  }
  const rawPcDeviceId = raw.pcDeviceId ?? ''
  let pcDeviceId = ''
  if (rawPcDeviceId.trim().length > 0) {
    const target = validateRelayPcDeviceId(rawPcDeviceId)
    if (!target.ok) {
      return target
    }
    pcDeviceId = target.value
  }
  return {
    ok: true,
    value: {
      serverUrl: server.value,
      deviceToken: token.value,
      pcDeviceId,
    },
  }
}

export function validateRelayPcDeviceId(
  raw: unknown,
): RelayValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, message: 'PC 设备 ID 必须是文本' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      message: '请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID',
    }
  }
  if (
    trimmed.length > MAX_RELAY_DEVICE_ID_LENGTH ||
    hasControlOrWhitespace(trimmed)
  ) {
    return { ok: false, message: 'PC 设备 ID 格式无效' }
  }
  return { ok: true, value: trimmed }
}

export function buildRelayRegisterFrame(requestId: string): RelayRegisterFrame {
  return {
    action: 'device.register',
    requestId,
    capabilities: [...PHONE_RELAY_CAPABILITIES],
  }
}

function buildRouteFrame(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  type: string,
  capability: string,
  payload: Record<string, unknown>,
): RelayValidationResult<RelayMessageRouteFrame> {
  if (requestId.trim().length === 0 || requestId.length > MAX_RELAY_REPLY_TO_LENGTH) {
    return { ok: false, message: '请求 ID 无效' }
  }
  if (eventId.trim().length === 0 || eventId.length > MAX_RELAY_REPLY_TO_LENGTH) {
    return { ok: false, message: '事件 ID 无效' }
  }
  const target = validateRelayPcDeviceId(config.pcDeviceId)
  if (!target.ok) {
    return target
  }
  return {
    ok: true,
    value: {
      action: 'message.route',
      requestId,
      to: target.value,
      eventId,
      type,
      capability,
      payload,
      requiresAck: false,
    },
  }
}

export function buildRelayChatRoute(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  text: string,
): RelayValidationResult<RelayMessageRouteFrame> {
  const trimmed = text.trim().slice(0, MAX_MOBILE_CHAT_LENGTH)
  if (trimmed.length === 0) {
    return { ok: false, message: '消息不能为空' }
  }
  return buildRouteFrame(
    config,
    requestId,
    eventId,
    'chat.message',
    'chat',
    { text: trimmed },
  )
}

function isMediaAction(value: unknown): value is MediaControlAction {
  return (
    typeof value === 'string' &&
    (MEDIA_ACTIONS as readonly string[]).includes(value)
  )
}

export function buildRelayMediaRoute(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  action: unknown,
): RelayValidationResult<RelayMessageRouteFrame> {
  if (!isMediaAction(action)) {
    return { ok: false, message: '媒体动作无效' }
  }
  return buildRouteFrame(
    config,
    requestId,
    eventId,
    'media.command',
    'media',
    { action },
  )
}

export function buildRelayMotionRoute(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  action: string,
): RelayValidationResult<RelayMessageRouteFrame> {
  const trimmed = action.trim().slice(0, MAX_MOBILE_MOTION_LENGTH)
  if (trimmed.length === 0) {
    return { ok: false, message: '动作名称不能为空' }
  }
  return buildRouteFrame(
    config,
    requestId,
    eventId,
    'motion.command',
    'motion',
    { action: trimmed },
  )
}

export function buildRelaySyncPullRoute(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  payload: SyncPullPayload,
): RelayValidationResult<RelayMessageRouteFrame> {
  return buildRouteFrame(
    config,
    requestId,
    eventId,
    SYNC_EVENT_TYPES.pull,
    SYNC_CAPABILITY,
    { ...payload },
  )
}

export function buildRelaySyncWriteRoute(
  config: RelayMobileConfig,
  requestId: string,
  eventId: string,
  payload: SyncWritePayload,
): RelayValidationResult<RelayMessageRouteFrame> {
  return buildRouteFrame(
    config,
    requestId,
    eventId,
    SYNC_EVENT_TYPES.write,
    SYNC_CAPABILITY,
    { ...payload },
  )
}

export function parseRelayControlFrame(raw: unknown): RelayControlFrame | null {
  if (!isRecord(raw) || typeof raw['action'] !== 'string') {
    return null
  }
  const frame: RelayControlFrame = { action: raw['action'] }
  if (typeof raw['requestId'] === 'string') {
    frame.requestId = raw['requestId']
  }
  if (typeof raw['ok'] === 'boolean') {
    frame.ok = raw['ok']
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'data')) {
    frame.data = raw['data']
  }
  if (isRecord(raw['error'])) {
    const error = raw['error']
    frame.error = {
      ...(typeof error['code'] === 'string' ? { code: error['code'] } : {}),
      ...(typeof error['message'] === 'string'
        ? { message: error['message'] }
        : {}),
    }
  }
  return frame
}

export function parseRelayEnvelope(raw: unknown): RelayEnvelope | null {
  if (!isRecord(raw) || typeof raw['action'] === 'string') {
    return null
  }
  const eventId = raw['eventId']
  const deviceId = raw['deviceId']
  const to = raw['to']
  const type = raw['type']
  const capability = raw['capability']
  const timestamp = raw['timestamp']
  const sequence = raw['sequence']
  const requiresAck = raw['requiresAck']
  if (
    typeof eventId !== 'string' ||
    typeof deviceId !== 'string' ||
    typeof to !== 'string' ||
    typeof type !== 'string' ||
    (capability !== null && typeof capability !== 'string') ||
    !Object.prototype.hasOwnProperty.call(raw, 'payload') ||
    typeof timestamp !== 'number' ||
    !Number.isFinite(timestamp) ||
    typeof sequence !== 'number' ||
    !Number.isFinite(sequence) ||
    typeof requiresAck !== 'boolean'
  ) {
    return null
  }
  return {
    eventId,
    deviceId,
    to,
    type,
    capability,
    payload: raw['payload'],
    timestamp,
    sequence,
    requiresAck,
  }
}

function optionalReplyTo(payload: Record<string, unknown>): string | undefined {
  const replyTo = payload['replyTo']
  return typeof replyTo === 'string' && replyTo.length > 0 ? replyTo : undefined
}

export function mapRelayEnvelopeToIncoming(
  envelope: RelayEnvelope,
): IncomingMessage | null {
  if (envelope.type === 'chat.reply') {
    if (!isRecord(envelope.payload)) {
      return null
    }
    const text = envelope.payload['text']
    if (typeof text !== 'string' || text.trim().length === 0) {
      return null
    }
    const replyTo = optionalReplyTo(envelope.payload)
    return {
      kind: 'assistant',
      text,
      ...(replyTo === undefined ? {} : { replyTo }),
    }
  }
  if (envelope.type === 'chat.receipt') {
    if (!isRecord(envelope.payload)) {
      return null
    }
    const summary = envelope.payload['summary']
    const ok = envelope.payload['ok']
    if (typeof summary !== 'string' || summary.trim().length === 0 || typeof ok !== 'boolean') {
      return null
    }
    const replyTo = optionalReplyTo(envelope.payload)
    return {
      kind: 'receipt',
      summary,
      ok,
      ...(replyTo === undefined ? {} : { replyTo }),
    }
  }
  if (envelope.type === 'media.status') {
    if (!isRecord(envelope.payload)) {
      return null
    }
    const ok = envelope.payload['ok']
    const action = envelope.payload['action']
    const message = envelope.payload['message']
    if (typeof ok !== 'boolean' || typeof action !== 'string') {
      return null
    }
    const text =
      typeof message === 'string' && message.trim().length > 0
        ? `媒体 ${action}：${ok ? '成功' : `失败（${message}）`}`
        : `媒体 ${action}：${ok ? '成功' : '失败'}`
    const replyTo = optionalReplyTo(envelope.payload)
    return {
      kind: 'status',
      text,
      ...(replyTo === undefined ? {} : { replyTo }),
    }
  }
  if (envelope.type === SYNC_EVENT_TYPES.snapshot) {
    return isSyncSnapshotPayload(envelope.payload)
      ? { kind: 'sync.snapshot', snapshot: envelope.payload }
      : null
  }
  if (envelope.type === SYNC_EVENT_TYPES.receipt) {
    return isSyncReceiptPayload(envelope.payload)
      ? { kind: 'sync.receipt', receipt: envelope.payload }
      : null
  }
  if (envelope.type === SYNC_EVENT_TYPES.changed) {
    return isSyncChangedPayload(envelope.payload)
      ? { kind: 'sync.changed', changed: envelope.payload }
      : null
  }
  return null
}

export function controlErrorMessage(
  frame: RelayControlFrame,
  fallback: string,
): string {
  return frame.error?.message !== undefined && frame.error.message.length > 0
    ? frame.error.message
    : fallback
}
