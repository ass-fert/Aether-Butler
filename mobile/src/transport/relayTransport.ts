import type { RelayMobileConfig } from '../core/config'
import { createId } from '../core/ids'
import type { SyncPullPayload, SyncWritePayload } from '../../../shared/sync'
import {
  buildRelayChatRoute,
  buildRelayMediaRoute,
  buildRelayMotionRoute,
  buildRelayRegisterFrame,
  buildRelaySyncPullRoute,
  buildRelaySyncWriteRoute,
  controlErrorMessage,
  mapRelayEnvelopeToIncoming,
  normalizeRelayConnectionConfig,
  parseRelayControlFrame,
  parseRelayEnvelope,
  type RelayMessageRouteFrame,
  type RelayValidationResult,
} from '../protocol/relay'
import type {
  IncomingMessage,
  MobileMediaAction,
  MobileTransport,
  SendResult,
  TransportKind,
  TransportStatus,
} from './types'
import { TransportFatalError } from './types'
import {
  WEB_SOCKET_OPEN,
  createBrowserWebSocket,
  type WebSocketFactory,
  type WebSocketLike,
} from './webSocket'

const CONNECT_TIMEOUT_MS = 10_000
const SEND_TIMEOUT_MS = 15_000
const REVOKED_MESSAGE = 'Token 已撤销，请在服务器 CLI 重新生成'

interface PendingSend {
  resolve: (result: SendResult) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingConnect {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class RelayTransport implements MobileTransport {
  readonly kind: TransportKind = 'relay'
  private readonly createSocket: WebSocketFactory
  private config: RelayMobileConfig
  private socket: WebSocketLike | null = null
  private state: TransportStatus['state'] = 'offline'
  private ownDeviceId: string | null = null
  private registerRequestId: string | null = null
  private pendingConnect: PendingConnect | null = null
  private readonly pendingSends = new Map<string, PendingSend>()
  private readonly messageListeners = new Set<(message: IncomingMessage) => void>()
  private readonly statusListeners = new Set<(status: TransportStatus) => void>()

  constructor(
    config: RelayMobileConfig,
    createSocket: WebSocketFactory = createBrowserWebSocket,
  ) {
    this.config = config
    this.createSocket = createSocket
  }

  connect(): Promise<void> {
    const normalized = normalizeRelayConnectionConfig(this.config)
    if (!normalized.ok) {
      return Promise.reject(new Error(normalized.message))
    }
    this.config = normalized.value
    this.disconnectInternal('连接已取消')
    this.state = 'connecting'
    this.emitStatus({ kind: 'relay', state: 'connecting' })

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failConnect('中继注册超时', false)
      }, CONNECT_TIMEOUT_MS)
      this.pendingConnect = { resolve, reject, timer }

      let socket: WebSocketLike
      try {
        socket = this.createSocket(
          `${this.config.serverUrl}/ws?token=${encodeURIComponent(this.config.deviceToken)}`,
        )
      } catch {
        this.failConnect('无法建立中继连接', false)
        return
      }
      this.socket = socket
      socket.onopen = () => {
        if (this.socket !== socket) {
          return
        }
        const requestId = createId()
        this.registerRequestId = requestId
        try {
          socket.send(JSON.stringify(buildRelayRegisterFrame(requestId)))
        } catch {
          this.failConnect('注册发送失败', false)
        }
      }
      socket.onmessage = (data) => {
        if (this.socket !== socket) {
          return
        }
        this.handleMessage(data)
      }
      socket.onerror = () => {
        if (this.pendingConnect !== null) {
          this.failConnect('中继连接失败，请检查服务器地址与 Token', false)
        }
      }
      socket.onclose = (code) => {
        if (this.socket !== socket) {
          return
        }
        this.socket = null
        if (this.pendingConnect !== null) {
          this.failConnect(
            code === 4003 ? REVOKED_MESSAGE : '中继连接已关闭',
            code === 4003,
          )
          return
        }
        this.ownDeviceId = null
        this.registerRequestId = null
        this.resolveAllPending('连接已断开')
        if (code === 4003) {
          this.state = 'error'
          this.emitStatus({
            kind: 'relay',
            state: 'error',
            message: REVOKED_MESSAGE,
            fatal: true,
          })
        } else {
          this.state = 'offline'
          this.emitStatus({
            kind: 'relay',
            state: 'offline',
            message: '中继连接已断开',
          })
        }
      }
    })
  }

  async disconnect(): Promise<void> {
    this.disconnectInternal('连接已断开')
    this.state = 'offline'
    this.emitStatus({ kind: 'relay', state: 'offline', message: '已断开' })
  }

  sendChat(text: string, eventId: string): Promise<SendResult> {
    return this.sendRoute((requestId) =>
      buildRelayChatRoute(this.config, requestId, eventId, text),
    )
  }

  sendMedia(
    action: MobileMediaAction,
    eventId: string,
  ): Promise<SendResult> {
    return this.sendRoute((requestId) =>
      buildRelayMediaRoute(this.config, requestId, eventId, action),
    )
  }

  sendMotion(action: string, eventId: string): Promise<SendResult> {
    return this.sendRoute((requestId) =>
      buildRelayMotionRoute(this.config, requestId, eventId, action),
    )
  }

  sendSyncPull(payload: SyncPullPayload, eventId: string): Promise<SendResult> {
    return this.sendRoute((requestId) =>
      buildRelaySyncPullRoute(this.config, requestId, eventId, payload),
    )
  }

  sendSyncWrite(payload: SyncWritePayload, eventId: string): Promise<SendResult> {
    return this.sendRoute((requestId) =>
      buildRelaySyncWriteRoute(this.config, requestId, eventId, payload),
    )
  }

  onMessage(listener: (message: IncomingMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  private sendRoute(
    build: (
      requestId: string,
    ) => RelayValidationResult<RelayMessageRouteFrame>,
  ): Promise<SendResult> {
    if (
      this.socket === null ||
      this.socket.readyState !== WEB_SOCKET_OPEN ||
      this.state !== 'connected'
    ) {
      return Promise.resolve({ ok: false, message: '尚未连接' })
    }
    const requestId = createId()
    const built = build(requestId)
    if (!built.ok) {
      return Promise.resolve({ ok: false, message: built.message })
    }
    return new Promise<SendResult>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingSends.delete(requestId)) {
          resolve({ ok: false, message: '中继发送超时' })
        }
      }, SEND_TIMEOUT_MS)
      this.pendingSends.set(requestId, { resolve, timer })
      try {
        this.socket?.send(JSON.stringify(built.value))
      } catch {
        this.resolvePending(requestId, { ok: false, message: '发送失败' })
      }
    })
  }

  private handleMessage(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const control = parseRelayControlFrame(parsed)
    if (control !== null) {
      this.handleControl(control)
      return
    }
    const envelope = parseRelayEnvelope(parsed)
    if (envelope === null) {
      return
    }
    if (
      this.ownDeviceId !== null &&
      envelope.to !== this.ownDeviceId &&
      envelope.to !== 'broadcast'
    ) {
      return
    }
    const message = mapRelayEnvelopeToIncoming(envelope)
    if (message !== null) {
      for (const listener of this.messageListeners) {
        listener(message)
      }
    }
  }

  private handleControl(frame: ReturnType<typeof parseRelayControlFrame>): void {
    if (frame === null) {
      return
    }
    if (frame.action === 'device.register') {
      if (frame.requestId !== this.registerRequestId || this.pendingConnect === null) {
        return
      }
      if (frame.ok === true && record(frame.data) !== null) {
        const data = record(frame.data)
        const deviceId = data?.['deviceId']
        if (typeof deviceId === 'string' && deviceId.length > 0) {
          this.ownDeviceId = deviceId
          this.registerRequestId = null
          this.completeConnect()
          return
        }
      }
      this.failConnect(controlErrorMessage(frame, '中继注册失败'), false)
      return
    }
    if (frame.action === 'message.route') {
      if (frame.requestId !== undefined) {
        this.resolvePending(frame.requestId, {
          ok: frame.ok !== false,
          ...(frame.ok === false ? { message: controlErrorMessage(frame, '发送失败') } : {}),
        })
      }
      return
    }
    if (frame.action === 'error') {
      if (frame.requestId === this.registerRequestId && this.pendingConnect !== null) {
        this.failConnect(controlErrorMessage(frame, '中继注册失败'), false)
        return
      }
      if (frame.requestId !== undefined) {
        this.resolvePending(frame.requestId, {
          ok: false,
          message: controlErrorMessage(frame, '发送失败'),
        })
      }
    }
  }

  private completeConnect(): void {
    const pending = this.pendingConnect
    if (pending === null) {
      return
    }
    clearTimeout(pending.timer)
    this.pendingConnect = null
    this.state = 'connected'
    this.emitStatus({ kind: 'relay', state: 'connected' })
    pending.resolve()
  }

  private failConnect(message: string, fatal: boolean): void {
    const pending = this.pendingConnect
    if (pending === null) {
      return
    }
    clearTimeout(pending.timer)
    this.pendingConnect = null
    this.ownDeviceId = null
    this.registerRequestId = null
    this.state = 'error'
    this.emitStatus({
      kind: 'relay',
      state: 'error',
      message,
      ...(fatal ? { fatal: true } : {}),
    })
    this.closeSocket()
    pending.reject(
      fatal ? new TransportFatalError(message) : new Error(message),
    )
  }

  private disconnectInternal(message: string): void {
    const pending = this.pendingConnect
    if (pending !== null) {
      clearTimeout(pending.timer)
      this.pendingConnect = null
      pending.reject(new Error(message))
    }
    this.ownDeviceId = null
    this.registerRequestId = null
    this.resolveAllPending(message)
    this.closeSocket()
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    if (socket === null) {
      return
    }
    socket.onopen = null
    socket.onmessage = null
    socket.onerror = null
    socket.onclose = null
    try {
      socket.close()
    } catch {
      // Already closed.
    }
  }

  private resolvePending(requestId: string, result: SendResult): void {
    const pending = this.pendingSends.get(requestId)
    if (pending === undefined) {
      return
    }
    clearTimeout(pending.timer)
    this.pendingSends.delete(requestId)
    pending.resolve(result)
  }

  private resolveAllPending(message: string): void {
    for (const requestId of [...this.pendingSends.keys()]) {
      this.resolvePending(requestId, { ok: false, message })
    }
  }

  private emitStatus(status: TransportStatus): void {
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}
