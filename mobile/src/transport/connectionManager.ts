import type {
  LanConfig,
  MobileConfig,
  RelayMobileConfig,
} from '../core/config'
import type { SyncPullPayload, SyncWritePayload } from '../../../shared/sync'
import { hasLanConfig, hasRelayConfig } from '../core/config'
import { LanTransport } from './lanTransport'
import { RelayTransport } from './relayTransport'
import type { WebSocketFactory } from './webSocket'
import type {
  MobileMediaAction,
  MobileTransport,
  RoutedIncomingMessage,
  SendResult,
  TransportKind,
  TransportStatus,
} from './types'
import { TransportFatalError } from './types'

const RETRY_DELAYS_MS = [
  1_000, 2_000, 4_000, 8_000, 16_000,
  30_000, 30_000, 30_000, 30_000, 30_000,
] as const
const MAX_RETRIES = 10

export type TransportCandidate =
  | { kind: 'lan'; config: LanConfig }
  | { kind: 'relay'; config: RelayMobileConfig }

export interface ConnectionManagerOptions {
  getConfig: () => MobileConfig
  createTransport?: (candidate: TransportCandidate) => MobileTransport
  /** 原生壳注入 OkHttp WebSocket 适配器；Web/PWA 默认浏览器 WebSocket。 */
  createWebSocket?: WebSocketFactory
  retryDelays?: readonly number[]
  maxRetries?: number
  now?: () => number
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

interface ActiveBinding {
  transport: MobileTransport
  kind: TransportKind
  epoch: number
  unsubscribeMessage: () => void
  unsubscribeStatus: () => void
}

interface CandidateAttempt {
  transport: MobileTransport
  epoch: number
}

interface CandidateResult {
  ok: boolean
  fatal: boolean
  noCandidates: boolean
  message: string
}

export class ConnectionManager {
  private readonly getConfig: () => MobileConfig
  private readonly createTransport: (candidate: TransportCandidate) => MobileTransport
  private readonly createWebSocket: WebSocketFactory | undefined
  private readonly retryDelays: readonly number[]
  private readonly maxRetries: number
  private readonly now: () => number
  private readonly setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void

  private active: ActiveBinding | null = null
  private attempt: CandidateAttempt | null = null
  private epoch = 0
  private disposed = false
  private manualStop = false
  private connectPromise: Promise<void> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private retryCount = 0
  private nextRetryAt: number | undefined
  private status: TransportStatus = { kind: null, state: 'offline' }
  private readonly messageListeners = new Set<(message: RoutedIncomingMessage) => void>()
  private readonly statusListeners = new Set<(status: TransportStatus) => void>()

  constructor(options: ConnectionManagerOptions) {
    this.getConfig = options.getConfig
    this.createTransport =
      options.createTransport ??
      ((candidate) => this.createDefaultTransport(candidate))
    this.createWebSocket = options.createWebSocket
    this.retryDelays = options.retryDelays ?? RETRY_DELAYS_MS
    this.maxRetries = options.maxRetries ?? MAX_RETRIES
    this.now = options.now ?? (() => Date.now())
    this.setTimer = options.setTimer ?? ((callback, delay) => setTimeout(callback, delay))
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer))
  }

  getStatus(): TransportStatus {
    return { ...this.status }
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  onMessage(listener: (message: RoutedIncomingMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  connect(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error('页面正在关闭'))
    }
    if (this.connectPromise !== null) {
      return this.connectPromise
    }
    this.manualStop = false
    const epoch = this.nextEpoch()
    this.clearReconnectTimer()
    this.retryCount = 0
    this.nextRetryAt = undefined
    const promise = this.runConnect(epoch)
    this.connectPromise = promise
    promise.then(
      () => {
        if (this.connectPromise === promise) {
          this.connectPromise = null
        }
      },
      () => {
        if (this.connectPromise === promise) {
          this.connectPromise = null
        }
      },
    )
    return promise
  }

  async disconnect(): Promise<void> {
    this.manualStop = true
    this.nextEpoch()
    this.connectPromise = null
    this.clearReconnectTimer()
    this.retryCount = 0
    this.nextRetryAt = undefined
    const attempt = this.attempt
    this.attempt = null
    if (attempt !== null) {
      await attempt.transport.disconnect().catch(() => undefined)
    }
    await this.releaseActive()
    this.emitStatus({ kind: null, state: 'offline', message: '已断开' })
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.manualStop = true
    this.nextEpoch()
    this.clearReconnectTimer()
    const attempt = this.attempt
    this.attempt = null
    if (attempt !== null) {
      void attempt.transport.disconnect().catch(() => undefined)
    }
    const active = this.active
    this.active = null
    if (active !== null) {
      active.unsubscribeMessage()
      active.unsubscribeStatus()
      void active.transport.disconnect().catch(() => undefined)
    }
    this.messageListeners.clear()
    this.statusListeners.clear()
  }

  sendChat(text: string, eventId: string): Promise<SendResult> {
    return this.send((transport) => transport.sendChat(text, eventId))
  }

  sendMedia(action: MobileMediaAction, eventId: string): Promise<SendResult> {
    return this.send((transport) => transport.sendMedia(action, eventId))
  }

  sendMotion(action: string, eventId: string): Promise<SendResult> {
    return this.send((transport) => transport.sendMotion(action, eventId))
  }

  sendSyncPull(
    payload: SyncPullPayload,
    eventId: string,
  ): Promise<SendResult> {
    return this.send((transport) => transport.sendSyncPull(payload, eventId))
  }

  sendSyncWrite(
    payload: SyncWritePayload,
    eventId: string,
  ): Promise<SendResult> {
    return this.send((transport) => transport.sendSyncWrite(payload, eventId))
  }

  private async send(
    action: (transport: MobileTransport) => Promise<SendResult>,
  ): Promise<SendResult> {
    if (
      this.disposed ||
      this.active === null ||
      this.status.state !== 'connected'
    ) {
      return { ok: false, message: '尚未连接' }
    }
    const epoch = this.epoch
    const transport = this.active.transport
    try {
      const result = await action(transport)
      if (epoch !== this.epoch) {
        return { ok: false, message: '连接已切换' }
      }
      return result
    } catch {
      return { ok: false, message: '发送失败' }
    }
  }

  private async runConnect(epoch: number): Promise<void> {
    this.emitStatus({ kind: null, state: 'connecting', message: '正在连接…' })
    await this.releaseActive()
    if (epoch !== this.epoch || this.disposed || this.manualStop) {
      throw new Error('连接已取消')
    }
    const result = await this.tryCandidates(epoch, 'initial')
    if (epoch !== this.epoch || this.disposed || this.manualStop) {
      throw new Error('连接已取消')
    }
    if (result.ok) {
      return
    }
    if (result.fatal) {
      this.emitStatus({
        kind: null,
        state: 'error',
        message: result.message,
        fatal: true,
      })
    } else {
      this.emitStatus({
        kind: null,
        state: 'offline',
        message: result.message,
      })
    }
    throw new Error(result.message)
  }

  private async tryCandidates(
    epoch: number,
    mode: 'initial' | 'reconnect',
  ): Promise<CandidateResult> {
    const candidates = this.buildCandidates()
    if (candidates.length === 0) {
      return {
        ok: false,
        fatal: false,
        noCandidates: true,
        message: '请先配置 LAN 或中继连接',
      }
    }
    let lastMessage = '连接失败'
    for (const candidate of candidates) {
      if (epoch !== this.epoch || this.disposed || this.manualStop) {
        return {
          ok: false,
          fatal: false,
          noCandidates: false,
          message: '连接已取消',
        }
      }
      this.emitStatus({
        kind: candidate.kind,
        state: mode === 'reconnect' ? 'reconnecting' : 'connecting',
        ...(mode === 'reconnect'
          ? { retryCount: this.retryCount }
          : { message: '正在连接…' }),
      })
      let transport: MobileTransport
      try {
        transport = this.createTransport(candidate)
      } catch {
        lastMessage = '无法创建连接'
        continue
      }
      this.attempt = { transport, epoch }
      try {
        await transport.connect()
      } catch (error: unknown) {
        this.attempt = null
        await transport.disconnect().catch(() => undefined)
        if (epoch !== this.epoch || this.disposed || this.manualStop) {
          return {
            ok: false,
            fatal: false,
            noCandidates: false,
            message: '连接已取消',
          }
        }
        if (error instanceof TransportFatalError) {
          return {
            ok: false,
            fatal: true,
            noCandidates: false,
            message: error.message,
          }
        }
        lastMessage =
          error instanceof Error && error.message.length > 0
            ? error.message
            : '连接失败'
        continue
      }
      if (epoch !== this.epoch || this.disposed || this.manualStop) {
        this.attempt = null
        await transport.disconnect().catch(() => undefined)
        return {
          ok: false,
          fatal: false,
          noCandidates: false,
          message: '连接已取消',
        }
      }
      this.attempt = null
      this.bindActive(transport, candidate.kind, epoch)
      return { ok: true, fatal: false, noCandidates: false, message: '' }
    }
    return {
      ok: false,
      fatal: false,
      noCandidates: false,
      message: lastMessage,
    }
  }

  private bindActive(
    transport: MobileTransport,
    kind: TransportKind,
    epoch: number,
  ): void {
    this.active = {
      transport,
      kind,
      epoch,
      unsubscribeMessage: () => undefined,
      unsubscribeStatus: () => undefined,
    }
    const binding = this.active
    binding.unsubscribeMessage = transport.onMessage((message) => {
      if (this.active !== binding || this.epoch !== epoch) {
        return
      }
      const routed: RoutedIncomingMessage = { ...message, channel: kind }
      for (const listener of this.messageListeners) {
        listener(routed)
      }
    })
    binding.unsubscribeStatus = transport.onStatus((status) => {
      if (this.active !== binding || this.epoch !== epoch) {
        return
      }
      this.handleActiveStatus(status)
    })
    this.retryCount = 0
    this.nextRetryAt = undefined
    this.emitStatus({ kind, state: 'connected' })
  }

  private handleActiveStatus(status: TransportStatus): void {
    if (this.disposed) {
      return
    }
    if (status.fatal === true) {
      this.handleFatal(status.message ?? '连接已失效')
      return
    }
    if (status.state === 'offline' || status.state === 'error') {
      this.scheduleReconnect(status.message ?? '连接已断开')
    }
  }

  private handleFatal(message: string): void {
    const kind = this.active?.kind ?? null
    this.nextEpoch()
    this.clearReconnectTimer()
    this.nextRetryAt = undefined
    void this.releaseActive()
    this.emitStatus({
      kind,
      state: 'error',
      message,
      fatal: true,
    })
  }

  private scheduleReconnect(message: string): void {
    if (
      this.disposed ||
      this.manualStop ||
      this.reconnectTimer !== null
    ) {
      return
    }
    if (this.retryCount >= this.maxRetries) {
      this.retryCount = this.maxRetries
      this.nextRetryAt = undefined
      this.nextEpoch()
      void this.releaseActive()
      this.emitStatus({
        kind: null,
        state: 'offline',
        message: '重连次数已达上限，请手动重连',
        retryCount: this.retryCount,
      })
      return
    }
    this.retryCount += 1
    const delay =
      this.retryDelays[
        Math.min(this.retryCount - 1, this.retryDelays.length - 1)
      ] ?? 30_000
    this.nextRetryAt = this.now() + delay
    const kind = this.active?.kind ?? null
    this.emitStatus({
      kind,
      state: 'reconnecting',
      message,
      retryCount: this.retryCount,
      nextRetryAt: this.nextRetryAt,
    })
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null
      if (this.disposed || this.manualStop) {
        return
      }
      this.nextRetryAt = undefined
      void this.reconnectOnce()
    }, delay)
  }

  private async reconnectOnce(): Promise<void> {
    if (this.disposed || this.manualStop) {
      return
    }
    const epoch = this.nextEpoch()
    await this.releaseActive()
    if (epoch !== this.epoch || this.disposed || this.manualStop) {
      return
    }
    const result = await this.tryCandidates(epoch, 'reconnect')
    if (epoch !== this.epoch || this.disposed || this.manualStop) {
      return
    }
    if (result.ok) {
      return
    }
    if (result.fatal) {
      this.emitStatus({
        kind: null,
        state: 'error',
        message: result.message,
        fatal: true,
      })
      return
    }
    if (result.noCandidates) {
      this.retryCount = 0
      this.nextRetryAt = undefined
      this.emitStatus({
        kind: null,
        state: 'offline',
        message: result.message,
      })
      return
    }
    this.scheduleReconnect(result.message)
  }

  private async releaseActive(): Promise<void> {
    const active = this.active
    this.active = null
    if (active === null) {
      return
    }
    active.unsubscribeMessage()
    active.unsubscribeStatus()
    await active.transport.disconnect().catch(() => undefined)
  }

  private buildCandidates(): TransportCandidate[] {
    const config = this.getConfig()
    const candidates: TransportCandidate[] = []
    if (hasLanConfig(config)) {
      candidates.push({ kind: 'lan', config: config.lan })
    }
    if (hasRelayConfig(config)) {
      candidates.push({ kind: 'relay', config: config.relay })
    }
    return candidates
  }

  private createDefaultTransport(candidate: TransportCandidate): MobileTransport {
    if (candidate.kind === 'lan') {
      return new LanTransport(candidate.config, this.createWebSocket)
    }
    return new RelayTransport(candidate.config, this.createWebSocket)
  }

  private nextEpoch(): number {
    this.epoch += 1
    return this.epoch
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimer(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private emitStatus(status: TransportStatus): void {
    if (this.disposed) {
      return
    }
    this.status = { ...status }
    for (const listener of this.statusListeners) {
      listener({ ...status })
    }
  }
}
