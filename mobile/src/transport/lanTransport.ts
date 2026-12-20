import type { LanConfig } from '../core/config'
import type { SyncPullPayload, SyncWritePayload } from '../../../shared/sync'
import {
  buildLanChatMessage,
  buildLanMediaMessage,
  buildLanMotionMessage,
  buildLanWebSocketUrl,
  mapLanServerMessageToIncoming,
  normalizeLanBaseUrl,
  parseLanServerFrame,
  validateLanToken,
} from '../protocol/lan'
import type {
  IncomingMessage,
  MobileMediaAction,
  MobileTransport,
  SendResult,
  TransportStatus,
} from './types'
import {
  createBrowserWebSocket,
  type WebSocketFactory,
  type WebSocketLike,
} from './webSocket'

const CONNECT_TIMEOUT_MS = 4_000

export class LanTransport implements MobileTransport {
  readonly kind = 'lan' as const
  private readonly createSocket: WebSocketFactory
  private socket: WebSocketLike | null = null
  private state: TransportStatus['state'] = 'offline'
  private readonly messageListeners = new Set<(message: IncomingMessage) => void>()
  private readonly statusListeners = new Set<(status: TransportStatus) => void>()
  private connectReject: ((error: Error) => void) | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly config: LanConfig,
    createSocket: WebSocketFactory = createBrowserWebSocket,
  ) {
    this.createSocket = createSocket
  }

  connect(): Promise<void> {
    if (this.socket !== null && this.state === 'connected') {
      return Promise.resolve()
    }
    const base = normalizeLanBaseUrl(this.config.baseUrl)
    if (!base.ok) {
      return Promise.reject(new Error(base.message))
    }
    const token = validateLanToken(this.config.token)
    if (!token.ok) {
      return Promise.reject(new Error(token.message))
    }
    this.disconnectInternal()
    return new Promise<void>((resolve, reject) => {
      this.emitStatus({ kind: 'lan', state: 'connecting' })
      let socket: WebSocketLike
      try {
        socket = this.createSocket(buildLanWebSocketUrl(base.value, token.value))
      } catch {
        this.emitStatus({
          kind: 'lan',
          state: 'error',
          message: '无法建立局域网连接',
        })
        reject(new Error('无法建立局域网连接'))
        return
      }
      this.socket = socket
      this.connectReject = reject
      let settled = false
      const clearTimer = (): void => {
        if (this.connectTimer !== null) {
          clearTimeout(this.connectTimer)
          this.connectTimer = null
        }
      }
      const failConnect = (message: string): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimer()
        this.connectReject = null
        if (this.socket === socket) {
          this.socket = null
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
        this.state = 'error'
        this.emitStatus({ kind: 'lan', state: 'error', message })
        reject(new Error(message))
      }
      this.connectTimer = setTimeout(() => {
        failConnect('局域网连接超时')
      }, CONNECT_TIMEOUT_MS)

      socket.onopen = () => {
        if (settled || this.socket !== socket) {
          return
        }
        settled = true
        clearTimer()
        this.connectReject = null
        this.state = 'connected'
        this.emitStatus({ kind: 'lan', state: 'connected' })
        resolve()
      }
      socket.onmessage = (data) => {
        if (settled === false || this.socket !== socket) {
          return
        }
        this.handleMessage(data)
      }
      socket.onerror = () => {
        if (!settled) {
          failConnect('局域网连接失败，请确认电脑端服务与 Token')
        }
      }
      socket.onclose = (code) => {
        if (!settled) {
          failConnect('局域网连接被拒绝或已关闭')
          return
        }
        if (this.socket !== socket) {
          return
        }
        this.socket = null
        this.state = 'offline'
        this.emitStatus({
          kind: 'lan',
          state: 'offline',
          message:
            code === 1006
              ? '局域网连接已断开；请确认电脑端“手机遥控”仍在运行'
              : '局域网连接已断开',
        })
      }
    })
  }

  async disconnect(): Promise<void> {
    this.disconnectInternal()
    this.state = 'offline'
    this.emitStatus({ kind: 'lan', state: 'offline', message: '已断开' })
  }

  sendChat(text: string, _eventId: string): Promise<SendResult> {
    const message = buildLanChatMessage(text)
    return message === null
      ? Promise.resolve({ ok: false, message: '消息不能为空' })
      : this.sendFrame(message)
  }

  sendMedia(action: MobileMediaAction, _eventId: string): Promise<SendResult> {
    const message = buildLanMediaMessage(action)
    return message === null
      ? Promise.resolve({ ok: false, message: '媒体动作无效' })
      : this.sendFrame(message)
  }

  sendMotion(action: string, _eventId: string): Promise<SendResult> {
    const message = buildLanMotionMessage(action)
    return message === null
      ? Promise.resolve({ ok: false, message: '动作名称不能为空' })
      : this.sendFrame(message)
  }

  sendSyncPull(
    _payload: SyncPullPayload,
    _eventId: string,
  ): Promise<SendResult> {
    return Promise.resolve({ ok: false, message: '数据同步仅支持中继' })
  }

  sendSyncWrite(
    _payload: SyncWritePayload,
    _eventId: string,
  ): Promise<SendResult> {
    return Promise.resolve({ ok: false, message: '数据同步仅支持中继' })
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

  private sendFrame(frame: unknown): Promise<SendResult> {
    if (this.socket === null || this.state !== 'connected') {
      return Promise.resolve({ ok: false, message: '尚未连接' })
    }
    try {
      this.socket.send(JSON.stringify(frame))
      return Promise.resolve({ ok: true })
    } catch {
      return Promise.resolve({ ok: false, message: '发送失败' })
    }
  }

  private handleMessage(raw: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    const frame = parseLanServerFrame(parsed)
    if (frame === null) {
      return
    }
    const message = mapLanServerMessageToIncoming(frame)
    if (message !== null) {
      for (const listener of this.messageListeners) {
        listener(message)
      }
    }
  }

  private disconnectInternal(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
    const reject = this.connectReject
    this.connectReject = null
    if (reject !== null) {
      reject(new Error('连接已取消'))
    }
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

  private emitStatus(status: TransportStatus): void {
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}
