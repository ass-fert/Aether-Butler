export const CONTROL_ACTIONS = [
  'device.register',
  'message.route',
  'presence.list',
  'device.revoke',
  'ping',
] as const

export type ControlAction = (typeof CONTROL_ACTIONS)[number]

export const RESERVED_ROUTE_TYPES = new Set<string>([
  ...CONTROL_ACTIONS,
  'pong',
  'error',
])

export type DeviceId = string

export interface TokenRecord {
  id: string
  tokenHash: string
  deviceName: string
  createdAt: number
  revokedAt?: number
  lastSeenAt?: number
}

export interface Envelope {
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

export interface QueuedEnvelope {
  envelope: Envelope
  expireAt: number
}

export type Principal =
  | { kind: 'device'; deviceId: string; deviceName: string }
  | { kind: 'admin' }

export interface RegisterFrame {
  action: 'device.register'
  requestId?: string
  capabilities: string[]
}

export interface PresenceFrame {
  action: 'presence.list'
  requestId?: string
}

export interface RouteFrame {
  action: 'message.route'
  requestId?: string
  to: string
  eventId: string
  type: string
  capability: string | null
  payload: unknown
  requiresAck: boolean
}

export interface RevokeFrame {
  action: 'device.revoke'
  requestId?: string
  deviceId: string
}

export interface PingFrame {
  action: 'ping'
  requestId?: string
  nonce?: string
}

export type ClientFrame =
  | RegisterFrame
  | PresenceFrame
  | RouteFrame
  | RevokeFrame
  | PingFrame

export type ErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_FRAME'
  | 'INVALID_ACTION'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_REGISTERED'
  | 'TARGET_NOT_FOUND'
  | 'DEVICE_NOT_FOUND'
  | 'ADMIN_DISABLED'
  | 'RATE_LIMITED'
  | 'FRAME_TOO_LARGE'
  | 'INTERNAL_ERROR'

export interface PresenceEntry {
  deviceId: string
  deviceName: string
  capabilities: string[]
  lastSeenAt: number
}

export interface RegisterData {
  deviceId: string
  deviceName: string
  capabilities: string[]
}

export interface PresenceData {
  devices: PresenceEntry[]
}

export type Delivery = 'online' | 'queued' | 'broadcast'

export interface RouteData {
  eventId: string
  delivery: Delivery
  recipients: number
}

export interface RevokeData {
  deviceId: string
  revokedAt: number
  changed: boolean
}

export type ControlSuccessData =
  | RegisterData
  | PresenceData
  | RouteData
  | RevokeData

export type SuccessAction = Exclude<ControlAction, 'ping'>

export interface ControlSuccessFrame {
  action: SuccessAction
  requestId?: string
  ok: true
  data: ControlSuccessData
}

export interface ControlErrorFrame {
  action: 'error'
  requestId?: string
  ok: false
  error: {
    code: ErrorCode
    message: string
  }
}

export interface PongFrame {
  action: 'pong'
  requestId?: string
  nonce?: string
  serverTime: number
}

export type ServerFrame =
  | ControlSuccessFrame
  | ControlErrorFrame
  | PongFrame
  | Envelope

export interface RouteResult {
  delivery: Delivery
  recipients: number
}

export class RelayError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'RelayError'
    this.code = code
  }
}

export interface LogFields {
  event: string
  deviceId?: string
  action?: string
  type?: string
  errorCode?: string
  count?: number
  onlineDevices?: number
  queuedMessages?: number
  reason?: string
}

export interface RelayLogger {
  info(fields: LogFields): void
  warn(fields: LogFields): void
  error(fields: LogFields): void
}

export interface RelayConfig {
  port: number
  host: string
  adminToken?: string
  tokenStorePath: string
  queueTtlMs: number
  queueMaxPerDevice: number
  maxFrameBytes: number
  rateLimitPerSec: number
  maxConnections: number
  maxDevices: number
  pingIntervalMs: number
  pingMaxMissed: number
  logFile?: string
}
