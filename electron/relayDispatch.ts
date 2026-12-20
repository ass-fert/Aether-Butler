import type {
  RelayEnvelope,
  RelayInboundEvent,
} from '../shared/relay'
import type { MediaControlAction } from '../shared/ipc'

const MEDIA_ACTIONS: readonly MediaControlAction[] = [
  'play',
  'pause',
  'toggle',
  'next',
  'previous',
]

export interface RelayMediaEvent {
  eventId: string
  deviceId: string
  action: MediaControlAction
}

export interface RelaySyncEvent {
  eventId: string
  deviceId: string
  type: string
  payload: unknown
}

export interface RelayDispatchHandlers {
  onChat: (event: Extract<RelayInboundEvent, { kind: 'chat' }>) => void
  onMotion: (event: Extract<RelayInboundEvent, { kind: 'motion' }>) => void
  onMedia: (event: RelayMediaEvent) => void
  onSync: (event: RelaySyncEvent) => void
  onPassthrough: (
    event: Extract<RelayInboundEvent, { kind: 'passthrough' }>,
  ) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function actionString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isMediaAction(value: string): value is MediaControlAction {
  return (MEDIA_ACTIONS as readonly string[]).includes(value)
}

export function relayDispatchKey(envelope: RelayEnvelope): string {
  const capability = envelope.capability?.trim() ?? ''
  if (capability.length > 0) {
    return capability
  }
  return envelope.type.split('.')[0]?.trim() ?? ''
}

/**
 * 按 capability（优先）/ type 前缀分发中继入站信封。
 * 返回值仅用于测试和错误统计，不向渲染层暴露 payload。
 */
export function dispatchRelayEnvelope(
  envelope: RelayEnvelope,
  handlers: RelayDispatchHandlers,
): boolean {
  const key = relayDispatchKey(envelope)
  const payload = isRecord(envelope.payload) ? envelope.payload : null

  if (key === 'chat') {
    const text = payload === null ? null : actionString(payload['text'])
    if (text === null) {
      return false
    }
    handlers.onChat({
      source: 'relay',
      kind: 'chat',
      eventId: envelope.eventId,
      deviceId: envelope.deviceId,
      text: text.slice(0, 2_000),
    })
    return true
  }

  if (key === 'media') {
    const action = payload === null ? null : actionString(payload['action'])
    if (action === null || !isMediaAction(action)) {
      return false
    }
    handlers.onMedia({
      eventId: envelope.eventId,
      deviceId: envelope.deviceId,
      action,
    })
    return true
  }

  if (key === 'motion') {
    const action = payload === null ? null : actionString(payload['action'])
    if (action === null) {
      return false
    }
    handlers.onMotion({
      source: 'relay',
      kind: 'motion',
      eventId: envelope.eventId,
      deviceId: envelope.deviceId,
      action: action.slice(0, 80),
    })
    return true
  }

  if (key === 'sync') {
    handlers.onSync({
      eventId: envelope.eventId,
      deviceId: envelope.deviceId,
      type: envelope.type,
      payload: envelope.payload,
    })
    return true
  }

  handlers.onPassthrough({
    source: 'relay',
    kind: 'passthrough',
    eventId: envelope.eventId,
    deviceId: envelope.deviceId,
    type: envelope.type,
    capability: envelope.capability,
    payload: envelope.payload,
  })
  return true
}
