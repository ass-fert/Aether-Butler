import { randomUUID } from 'node:crypto'
import { WebSocket, type RawData } from 'ws'
import {
  MAX_RELAY_FRAME_BYTES,
  RELAY_CAPABILITIES,
  RELAY_MAX_RETRIES,
  RELAY_RETRY_DELAYS_MS,
  validateRelayDeviceToken,
  validateRelayServerUrl,
  type RelayConnectionConfig,
  type RelayEnvelope,
  type RelayErrorKind,
  type RelayOutboundMessage,
  type RelaySendMessageResult,
  type RelayState,
  type RelayStatus,
} from '../shared/relay'

const SOCKET_OPEN = 1
const REGISTER_TIMEOUT_MS = 10_000
const SEND_TIMEOUT_MS = 15_000
const PING_INTERVAL_MS = 30_000

export type RelaySocketFactory = (url: string) => RelaySocket

export interface RelaySocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  terminate(): void
  onOpen(listener: () => void): void
  onMessage(listener: (data: string) => void): void
  onClose(listener: (code: number, reason: string) => void): void
  onError(listener: (error: Error) => void): void
  onUnexpectedResponse(listener: (statusCode: number) => void): void
  onPong(listener: () => void): void
}

function rawDataToString(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8')
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8')
  }
  return Buffer.from(data).toString('utf8')
}

export function adaptWebSocket(ws: WebSocket): RelaySocket {
  return {
    get readyState() {
      return ws.readyState
    },
    send: (data) => {
      ws.send(data)
    },
    close: (code, reason) => {
      ws.close(code, reason)
    },
    terminate: () => {
      ws.terminate()
    },
    onOpen: (listener) => {
      ws.on('open', listener)
    },
    onMessage: (listener) => {
      ws.on('message', (data: RawData) => {
        listener(rawDataToString(data))
      })
    },
    onClose: (listener) => {
      ws.on('close', (code: number, reason: Buffer) => {
        listener(code, reason.toString())
      })
    },
    onError: (listener) => {
      ws.on('error', listener)
    },
    onUnexpectedResponse: (listener) => {
      ws.on('unexpected-response', (_request, response) => {
        const statusCode = response.statusCode ?? 0
        response.resume()
        listener(statusCode)
      })
    },
    onPong: (listener) => {
      ws.on('pong', () => {
        listener()
      })
    },
  }
}

function createDefaultSocket(url: string): RelaySocket {
  return adaptWebSocket(new WebSocket(url, { handshakeTimeout: 10_000 }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serverErrorMessage(frame: Record<string, unknown>, fallback: string): string {
  const error = frame['error']
  if (isRecord(error) && typeof error['message'] === 'string' && error['message'].length > 0) {
    return error['message'].slice(0, 300)
  }
  return fallback
}

function parseEnvelope(
  frame: Record<string, unknown>,
): RelayEnvelope | null {
  const eventId = frame['eventId']
  const deviceId = frame['deviceId']
  const to = frame['to']
  const type = frame['type']
  const capability = frame['capability']
  const timestamp = frame['timestamp']
  const sequence = frame['sequence']
  const requiresAck = frame['requiresAck']
  if (
    typeof eventId !== 'string' ||
    typeof deviceId !== 'string' ||
    typeof to !== 'string' ||
    typeof type !== 'string' ||
    (capability !== null && typeof capability !== 'string') ||
    !Object.prototype.hasOwnProperty.call(frame, 'payload') ||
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
    payload: frame['payload'],
    timestamp,
    sequence,
    requiresAck,
  }
}

export interface RelayConnectionOptions {
  getConfig: () => RelayConnectionConfig | null
  onStatus: (status: RelayStatus, errorKind: RelayErrorKind | null) => void
  onEnvelope: (envelope: RelayEnvelope) => void
  createSocket?: RelaySocketFactory
}

interface PendingSend {
  resolve: (result: RelaySendMessageResult) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface PingInFlight {
  requestId: string
  sentAt: number
}

export class RelayConnection {
  private readonly createSocket: RelaySocketFactory
  private socket: RelaySocket | null = null
  private socketOpen = false
  private state: RelayState = 'disabled'
  private desired = false
  private disposed = false
  private retryTimer: NodeJS.Timeout | null = null
  private registerTimer: NodeJS.Timeout | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private retryCount = 0
  private nextRetryAt: number | undefined
  private lastError: string | undefined
  private lastErrorKind: RelayErrorKind | null = null
  private serverDeviceId: string | null = null
  private serverDeviceName: string | null = null
  private registerRequestId: string | null = null
  private pingInFlight: PingInFlight | null = null
  private rttMs: number | undefined
  private readonly pendingRequests = new Map<string, PendingSend>()
  private readonly pendingPings = new Map<string, number>()

  constructor(private readonly options: RelayConnectionOptions) {
    this.createSocket = options.createSocket ?? createDefaultSocket
  }

  start(): void {
    if (this.disposed) {
      return
    }
    if (
      this.desired &&
      (this.state === 'connecting' ||
        this.state === 'connected' ||
        this.state === 'registered')
    ) {
      return
    }
    this.desired = true
    this.retryCount = 0
    this.nextRetryAt = undefined
    this.lastError = undefined
    this.lastErrorKind = null
    this.rttMs = undefined
    this.serverDeviceId = null
    this.serverDeviceName = null
    this.clearAllTimers()
    this.rejectPendingRequests(new Error('中继连接正在重新连接'))
    this.closeSocket()
    this.attemptConnection()
  }

  stop(): void {
    if (this.disposed) {
      return
    }
    this.desired = false
    this.clearAllTimers()
    this.rejectPendingRequests(new Error('中继连接已断开'))
    this.closeSocket()
    this.retryCount = 0
    this.nextRetryAt = undefined
    this.lastError = undefined
    this.lastErrorKind = null
    this.rttMs = undefined
    this.serverDeviceId = null
    this.serverDeviceName = null
    this.pingInFlight = null
    this.registerRequestId = null
    this.socketOpen = false
    this.state = 'disconnected'
    this.emitStatus()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.desired = false
    this.clearAllTimers()
    this.rejectPendingRequests(new Error('中继连接正在关闭'))
    this.closeSocket()
    this.pingInFlight = null
    this.registerRequestId = null
    this.socketOpen = false
    this.state = 'disconnected'
    this.nextRetryAt = undefined
    this.retryCount = 0
    this.serverDeviceId = null
    this.serverDeviceName = null
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getStatus(): RelayStatus {
    const status: RelayStatus = { state: this.state }
    if (this.lastError !== undefined) {
      status.lastError = this.lastError
    }
    if (this.retryCount > 0) {
      status.retryCount = this.retryCount
    }
    if (this.nextRetryAt !== undefined) {
      status.nextRetryAt = this.nextRetryAt
    }
    if (this.serverDeviceId !== null) {
      status.deviceId = this.serverDeviceId
    }
    if (this.serverDeviceName !== null) {
      status.deviceName = this.serverDeviceName
    }
    if (this.rttMs !== undefined) {
      status.rttMs = this.rttMs
    }
    return status
  }

  getLastErrorKind(): RelayErrorKind | null {
    return this.lastErrorKind
  }

  getLifecycleSnapshot(): {
    socketActive: boolean
    retrying: boolean
    pendingRequests: number
  } {
    return {
      socketActive: this.socket !== null,
      retrying: this.retryTimer !== null,
      pendingRequests: this.pendingRequests.size,
    }
  }

  sendMessage(request: RelayOutboundMessage): Promise<RelaySendMessageResult> {
    if (this.disposed) {
      return Promise.reject(new Error('中继连接正在关闭'))
    }
    if (
      this.state !== 'registered' ||
      this.socket === null ||
      !this.socketOpen ||
      this.socket.readyState !== SOCKET_OPEN
    ) {
      return Promise.resolve({ ok: false, message: '中继尚未注册' })
    }

    const requestId = randomUUID()
    const eventId = randomUUID()
    const frame = {
      action: 'message.route',
      requestId,
      to: request.toDeviceId,
      eventId,
      type: request.type,
      capability: request.capability,
      payload: request.payload,
      requiresAck: false,
    }
    const serialized = JSON.stringify(frame)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_RELAY_FRAME_BYTES) {
      return Promise.resolve({ ok: false, message: '消息超过 64 KiB 上限' })
    }

    return new Promise<RelaySendMessageResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(requestId)) {
          reject(new Error('中继发送超时'))
        }
      }, SEND_TIMEOUT_MS)
      this.pendingRequests.set(requestId, { resolve, reject, timer })
      try {
        this.socket?.send(serialized)
      } catch {
        this.rejectPendingRequest(requestId, new Error('中继发送失败'))
      }
    })
  }

  private emitStatus(): void {
    if (this.disposed) {
      return
    }
    this.options.onStatus(this.getStatus(), this.lastErrorKind)
  }

  private clearAllTimers(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.registerTimer !== null) {
      clearTimeout(this.registerTimer)
      this.registerTimer = null
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    this.socketOpen = false
    if (socket === null) {
      return
    }
    try {
      socket.terminate()
    } catch {
      // Already closed.
    }
  }

  private rejectPendingRequest(requestId: string, error: Error): void {
    const pending = this.pendingRequests.get(requestId)
    if (pending === undefined) {
      return
    }
    clearTimeout(pending.timer)
    this.pendingRequests.delete(requestId)
    pending.reject(error)
  }

  private rejectPendingRequests(error: Error): void {
    for (const requestId of [...this.pendingRequests.keys()]) {
      this.rejectPendingRequest(requestId, error)
    }
    this.pendingRequests.clear()
    this.pendingPings.clear()
  }

  private attemptConnection(): void {
    if (this.disposed || !this.desired) {
      return
    }
    const config = this.options.getConfig()
    if (config === null) {
      this.failPermanently('invalid_config', '中继配置不完整')
      return
    }
    const serverResult = validateRelayServerUrl(config.serverUrl)
    const tokenResult = validateRelayDeviceToken(config.deviceToken)
    if (
      !serverResult.ok ||
      serverResult.value.length === 0 ||
      !tokenResult.ok ||
      tokenResult.value.length === 0
    ) {
      this.failPermanently('invalid_config', '服务器地址或 Token 配置无效')
      return
    }

    const url = `${serverResult.value}/ws?token=${encodeURIComponent(tokenResult.value)}`
    let socket: RelaySocket
    try {
      socket = this.createSocket(url)
    } catch {
      this.scheduleRetry('network', '无法建立中继连接')
      return
    }

    this.socket = socket
    this.socketOpen = false
    this.registerRequestId = null
    this.state = 'connecting'
    this.emitStatus()

    socket.onOpen(() => {
      if (this.disposed || this.socket !== socket) {
        return
      }
      this.socketOpen = true
      this.state = 'connected'
      this.emitStatus()
      this.sendRegister(socket)
    })
    socket.onMessage((data) => {
      if (this.disposed || this.socket !== socket) {
        return
      }
      this.handleMessage(data)
    })
    socket.onClose((code) => {
      if (this.disposed || this.socket !== socket) {
        return
      }
      this.handleClose(code)
    })
    socket.onError(() => {
      if (this.disposed || this.socket !== socket) {
        return
      }
      this.failSocket(socket, 'network', '连接错误，正在重连', true)
    })
    socket.onUnexpectedResponse((statusCode) => {
      if (this.disposed || this.socket !== socket) {
        return
      }
      if (statusCode === 401) {
        this.failSocket(socket, 'unauthorized', 'Token 无效或已撤销', false)
        return
      }
      if (statusCode === 400 || statusCode === 404) {
        this.failSocket(socket, 'invalid_config', '服务器地址无效', false)
        return
      }
      this.failSocket(socket, 'network', '服务器暂时不可用，正在重连', true)
    })
    socket.onPong(() => {
      // Protocol-level pong is handled by the ws client; no state change here.
    })
  }

  private sendRegister(socket: RelaySocket): void {
    const requestId = randomUUID()
    this.registerRequestId = requestId
    this.registerTimer = setTimeout(() => {
      this.registerTimer = null
      if (this.disposed || this.socket !== socket || this.registerRequestId !== requestId) {
        return
      }
      this.failSocket(socket, 'network', '注册超时，正在重连', true)
    }, REGISTER_TIMEOUT_MS)
    try {
      socket.send(
        JSON.stringify({
          action: 'device.register',
          requestId,
          capabilities: [...RELAY_CAPABILITIES],
        }),
      )
    } catch {
      this.failSocket(socket, 'network', '注册发送失败，正在重连', true)
    }
  }

  private handleMessage(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!isRecord(parsed)) {
      return
    }

    if (typeof parsed['action'] === 'string') {
      this.handleControlFrame(parsed)
      return
    }

    const envelope = parseEnvelope(parsed)
    if (envelope === null) {
      return
    }
    if (
      envelope.to !== 'broadcast' &&
      this.serverDeviceId !== null &&
      envelope.to !== this.serverDeviceId
    ) {
      return
    }
    this.options.onEnvelope(envelope)
  }

  private handleControlFrame(frame: Record<string, unknown>): void {
    const action = frame['action']
    const requestId = frame['requestId']
    if (typeof action !== 'string' || typeof requestId !== 'string') {
      return
    }

    if (action === 'device.register') {
      if (requestId !== this.registerRequestId) {
        return
      }
      if (frame['ok'] !== true) {
        this.failPermanently('register', serverErrorMessage(frame, '注册失败'))
        this.closeSocket()
        return
      }
      const data = frame['data']
      if (
        !isRecord(data) ||
        typeof data['deviceId'] !== 'string' ||
        typeof data['deviceName'] !== 'string'
      ) {
        this.failPermanently('protocol', '注册响应格式无效')
        this.closeSocket()
        return
      }
      this.clearRegisterTimer()
      this.registerRequestId = null
      this.serverDeviceId = data['deviceId']
      this.serverDeviceName = data['deviceName']
      this.retryCount = 0
      this.nextRetryAt = undefined
      this.lastError = undefined
      this.lastErrorKind = null
      this.state = 'registered'
      this.emitStatus()
      this.startPingTimer()
      return
    }

    if (action === 'pong') {
      const sentAt = this.pendingPings.get(requestId)
      if (sentAt === undefined) {
        return
      }
      this.pendingPings.delete(requestId)
      this.pingInFlight = null
      this.rttMs = Math.max(0, Date.now() - sentAt)
      this.emitStatus()
      return
    }

    if (action === 'message.route') {
      const pending = this.pendingRequests.get(requestId)
      if (pending === undefined) {
        return
      }
      clearTimeout(pending.timer)
      this.pendingRequests.delete(requestId)
      pending.resolve({ ok: true, message: '已发送' })
      return
    }

    if (action === 'error') {
      if (requestId === this.registerRequestId) {
        const message = serverErrorMessage(frame, '注册失败')
        this.failPermanently('register', message)
        this.closeSocket()
        return
      }
      const pending = this.pendingRequests.get(requestId)
      if (pending !== undefined) {
        clearTimeout(pending.timer)
        this.pendingRequests.delete(requestId)
        pending.resolve({
          ok: false,
          message: serverErrorMessage(frame, '中继发送失败'),
        })
        return
      }
      if (this.pendingPings.has(requestId)) {
        this.pendingPings.delete(requestId)
        this.pingInFlight = null
      }
    }
  }

  private handleClose(code: number): void {
    this.clearRegisterTimer()
    this.clearPingTimer()
    this.socket = null
    this.socketOpen = false
    this.registerRequestId = null
    this.pingInFlight = null
    this.rejectPendingRequests(new Error('中继连接已断开'))

    if (!this.desired) {
      return
    }
    if (code === 4003) {
      this.desired = false
      this.failPermanently(
        'revoked',
        'Token 已撤销，请在服务器 CLI 重新生成',
      )
      return
    }
    this.scheduleRetry('network', '连接已断开，正在重连')
  }

  private failSocket(
    socket: RelaySocket,
    kind: RelayErrorKind,
    message: string,
    retry: boolean,
  ): void {
    if (this.disposed || this.socket !== socket) {
      return
    }
    this.clearRegisterTimer()
    this.clearPingTimer()
    this.socket = null
    this.socketOpen = false
    this.registerRequestId = null
    this.pingInFlight = null
    this.rejectPendingRequests(new Error('中继连接已断开'))
    try {
      socket.terminate()
    } catch {
      // Already closed.
    }
    if (retry) {
      this.scheduleRetry(kind, message)
    } else {
      this.desired = false
      this.failPermanently(kind, message)
    }
  }

  private failPermanently(kind: RelayErrorKind, message: string): void {
    if (this.disposed) {
      return
    }
    this.clearRegisterTimer()
    this.clearPingTimer()
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.desired = false
    this.nextRetryAt = undefined
    this.lastError = message
    this.lastErrorKind = kind
    this.state = 'error'
    this.emitStatus()
  }

  private scheduleRetry(kind: RelayErrorKind, message: string): void {
    if (this.disposed || !this.desired) {
      return
    }
    if (this.retryCount >= RELAY_MAX_RETRIES) {
      this.failPermanently(
        'retry_exhausted',
        '重连次数已达上限，请检查网络后重试',
      )
      return
    }
    this.retryCount += 1
    const delay =
      RELAY_RETRY_DELAYS_MS[Math.min(this.retryCount - 1, RELAY_RETRY_DELAYS_MS.length - 1)] ??
      30_000
    this.nextRetryAt = Date.now() + delay
    this.lastError = message
    this.lastErrorKind = kind
    this.state = 'connecting'
    this.emitStatus()
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.disposed || !this.desired) {
        return
      }
      this.nextRetryAt = undefined
      this.attemptConnection()
    }, delay)
  }

  private startPingTimer(): void {
    this.clearPingTimer()
    this.sendPing()
    this.pingTimer = setInterval(() => {
      this.sendPing()
    }, PING_INTERVAL_MS)
  }

  private sendPing(): void {
    if (this.state !== 'registered' || this.socket === null || !this.socketOpen) {
      return
    }
    if (this.pingInFlight !== null) {
      return
    }
    const requestId = randomUUID()
    this.pingInFlight = { requestId, sentAt: Date.now() }
    this.pendingPings.set(requestId, this.pingInFlight.sentAt)
    try {
      this.socket.send(JSON.stringify({ action: 'ping', requestId }))
    } catch {
      this.pendingPings.delete(requestId)
      this.pingInFlight = null
    }
  }

  private clearRegisterTimer(): void {
    if (this.registerTimer !== null) {
      clearTimeout(this.registerTimer)
      this.registerTimer = null
    }
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }
}
