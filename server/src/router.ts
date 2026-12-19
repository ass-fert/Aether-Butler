import { WebSocket } from 'ws'
import type { OfflineQueue } from './offlineQueue.js'
import {
  CONTROL_ACTIONS,
  RelayError,
  RESERVED_ROUTE_TYPES,
  type ClientFrame,
  type ControlAction,
  type Envelope,
  type PresenceEntry,
  type RouteFrame,
  type RouteResult,
} from './types.js'
import type { TokenStore } from './tokenStore.js'

export interface OnlineEntry {
  ws: WebSocket
  lastSeenAt: number
  capabilities: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(
  record: Record<string, unknown>,
  field: string,
  minLength: number,
  maxLength: number,
): string {
  const value = record[field]
  if (
    typeof value !== 'string' ||
    value.length < minLength ||
    value.length > maxLength
  ) {
    throw new RelayError(
      'INVALID_FRAME',
      `${field} must be a string of ${minLength}-${maxLength} characters`,
    )
  }
  return value
}

function readOptionalString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | undefined {
  const value = record[field]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new RelayError(
      'INVALID_FRAME',
      `${field} must be a string of at most ${maxLength} characters`,
    )
  }
  return value
}

function readOptionalRequestId(
  record: Record<string, unknown>,
): string | undefined {
  const value = record.requestId
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new RelayError(
      'INVALID_FRAME',
      'requestId must be a non-empty string of at most 128 characters',
    )
  }
  return value
}

function isControlAction(value: string): value is ControlAction {
  return (CONTROL_ACTIONS as readonly string[]).includes(value)
}

export function parseClientFrame(raw: string): ClientFrame {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RelayError('INVALID_JSON', 'Frame is not valid JSON')
  }
  if (!isRecord(parsed)) {
    throw new RelayError('INVALID_FRAME', 'Frame must be a JSON object')
  }

  const actionValue = parsed.action
  if (typeof actionValue !== 'string') {
    throw new RelayError('INVALID_FRAME', 'action must be a string')
  }
  if (!isControlAction(actionValue)) {
    throw new RelayError('INVALID_ACTION', 'Unknown action')
  }

  const action = actionValue
  const requestId = readOptionalRequestId(parsed)

  if (action === 'device.register') {
    const rawCapabilities = parsed.capabilities
    if (rawCapabilities !== undefined && !Array.isArray(rawCapabilities)) {
      throw new RelayError('INVALID_FRAME', 'capabilities must be an array')
    }
    const capabilities: string[] = []
    if (rawCapabilities !== undefined) {
      if (rawCapabilities.length > 32) {
        throw new RelayError(
          'INVALID_FRAME',
          'capabilities must contain at most 32 items',
        )
      }
      const seen = new Set<string>()
      for (const value of rawCapabilities) {
        if (
          typeof value !== 'string' ||
          value.trim().length === 0 ||
          value.trim().length > 64
        ) {
          throw new RelayError(
            'INVALID_FRAME',
            'each capability must be a string of 1-64 characters',
          )
        }
        const normalized = value.trim()
        if (!seen.has(normalized)) {
          seen.add(normalized)
          capabilities.push(normalized)
        }
      }
    }
    return {
      action,
      ...(requestId !== undefined ? { requestId } : {}),
      capabilities,
    }
  }

  if (action === 'presence.list') {
    return { action, ...(requestId !== undefined ? { requestId } : {}) }
  }

  if (action === 'message.route') {
    const to = readString(parsed, 'to', 1, 128)
    const eventId = readString(parsed, 'eventId', 1, 128)
    const type = readString(parsed, 'type', 1, 80)
    if (RESERVED_ROUTE_TYPES.has(type)) {
      throw new RelayError(
        'INVALID_FRAME',
        'route type is reserved for a control action',
      )
    }

    let capability: string | null = null
    if (parsed.capability !== undefined && parsed.capability !== null) {
      if (
        typeof parsed.capability !== 'string' ||
        parsed.capability.trim().length === 0 ||
        parsed.capability.trim().length > 64
      ) {
        throw new RelayError(
          'INVALID_FRAME',
          'capability must be a string of 1-64 characters or null',
        )
      }
      capability = parsed.capability.trim()
    }

    if (!Object.prototype.hasOwnProperty.call(parsed, 'payload')) {
      throw new RelayError('INVALID_FRAME', 'payload is required')
    }

    let requiresAck = false
    if (parsed.requiresAck !== undefined) {
      if (typeof parsed.requiresAck !== 'boolean') {
        throw new RelayError('INVALID_FRAME', 'requiresAck must be a boolean')
      }
      requiresAck = parsed.requiresAck
    }

    const frame: RouteFrame = {
      action,
      ...(requestId !== undefined ? { requestId } : {}),
      to,
      eventId,
      type,
      capability,
      payload: parsed.payload,
      requiresAck,
    }
    return frame
  }

  if (action === 'device.revoke') {
    const deviceId = readString(parsed, 'deviceId', 1, 128)
    return {
      action,
      ...(requestId !== undefined ? { requestId } : {}),
      deviceId,
    }
  }

  const nonce = readOptionalString(parsed, 'nonce', 128)
  return {
    action,
    ...(requestId !== undefined ? { requestId } : {}),
    ...(nonce !== undefined ? { nonce } : {}),
  }
}

export class RelayRouter {
  readonly online = new Map<string, OnlineEntry>()
  private readonly sequences = new Map<string, number>()
  private readonly now: () => number

  constructor(
    private readonly tokenStore: TokenStore,
    private readonly queue: OfflineQueue,
    now: () => number = () => Date.now(),
  ) {
    this.now = now
  }

  register(
    deviceId: string,
    ws: WebSocket,
    capabilities: string[],
  ): void {
    this.online.set(deviceId, {
      ws,
      lastSeenAt: this.now(),
      capabilities: [...capabilities],
    })
  }

  unregister(deviceId: string, ws: WebSocket): void {
    const entry = this.online.get(deviceId)
    if (entry !== undefined && entry.ws === ws) {
      this.online.delete(deviceId)
    }
  }

  removeOnline(deviceId: string): void {
    this.online.delete(deviceId)
  }

  touch(deviceId: string, at: number = this.now()): void {
    const entry = this.online.get(deviceId)
    if (entry !== undefined) {
      entry.lastSeenAt = at
    }
  }

  isRegistered(deviceId: string, ws: WebSocket): boolean {
    return this.online.get(deviceId)?.ws === ws
  }

  onlineCount(): number {
    return this.online.size
  }

  presence(): PresenceEntry[] {
    const devices: PresenceEntry[] = []
    for (const [deviceId, entry] of this.online) {
      const token = this.tokenStore.getById(deviceId)
      if (token === null || token.revokedAt !== undefined) {
        continue
      }
      devices.push({
        deviceId,
        deviceName: token.deviceName,
        capabilities: [...entry.capabilities],
        lastSeenAt: entry.lastSeenAt,
      })
    }
    return devices.sort((left, right) => left.deviceId.localeCompare(right.deviceId))
  }

  drainQueue(deviceId: string, send: (envelope: Envelope) => boolean): number {
    return this.queue.drain(deviceId, send)
  }

  route(senderId: string, frame: RouteFrame): RouteResult {
    const broadcast = frame.to === 'broadcast'
    if (!broadcast && !this.tokenStore.isActive(frame.to)) {
      // Unknown and revoked targets intentionally share one error so a sender
      // cannot learn whether a token exists or was revoked.
      throw new RelayError('TARGET_NOT_FOUND', 'Target device is not available')
    }

    const sequence = (this.sequences.get(senderId) ?? 0) + 1
    this.sequences.set(senderId, sequence)
    const envelope: Envelope = {
      eventId: frame.eventId,
      deviceId: senderId,
      to: frame.to,
      type: frame.type,
      capability: frame.capability,
      payload: frame.payload,
      timestamp: this.now(),
      sequence,
      requiresAck: frame.requiresAck,
    }

    if (broadcast) {
      let recipients = 0
      for (const [deviceId, entry] of [...this.online.entries()]) {
        if (deviceId === senderId) {
          continue
        }
        if (entry.ws.readyState !== WebSocket.OPEN) {
          this.online.delete(deviceId)
          continue
        }
        if (this.sendEnvelope(entry.ws, envelope)) {
          recipients += 1
        } else {
          this.online.delete(deviceId)
        }
      }
      return { delivery: 'broadcast', recipients }
    }

    const target = this.online.get(frame.to)
    if (target !== undefined) {
      if (target.ws.readyState === WebSocket.OPEN) {
        if (this.sendEnvelope(target.ws, envelope)) {
          return { delivery: 'online', recipients: 1 }
        }
      }
      this.online.delete(frame.to)
    }

    this.queue.enqueue(frame.to, envelope)
    return { delivery: 'queued', recipients: 0 }
  }

  private sendEnvelope(ws: WebSocket, envelope: Envelope): boolean {
    try {
      ws.send(JSON.stringify(envelope))
      return true
    } catch {
      return false
    }
  }
}
