import {
  SYNC_CHANGED_DEBOUNCE_MS,
  SYNC_OUTBOX_LIMIT,
  validateSyncPullPayload,
  validateSyncWriteEventId,
  validateSyncWritePayload,
  type SyncDomain,
  type SyncFinanceSnapshot,
  type SyncPullPayload,
  type SyncReceiptPayload,
  type SyncReminderItem,
  type SyncSnapshotPayload,
  type SyncTaskItem,
  type SyncWriteAction,
  type SyncWritePayload,
} from '../../../shared/sync'
import { createId } from './ids'
import type {
  RoutedIncomingMessage,
  SendResult,
  TransportStatus,
} from '../transport/types'

const PULL_TIMEOUT_MS = 20_000

export interface SyncManagerLike {
  getStatus(): TransportStatus
  onStatus(listener: (status: TransportStatus) => void): () => void
  onMessage(listener: (message: RoutedIncomingMessage) => void): () => void
  sendSyncPull(payload: SyncPullPayload, eventId: string): Promise<SendResult>
  sendSyncWrite(payload: SyncWritePayload, eventId: string): Promise<SendResult>
}

export interface SyncClientOptions {
  now?: () => number
  createEventId?: () => string
  debounceMs?: number
  setTimer?: (
    callback: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export type SyncOutboxStatus = 'queued' | 'sent' | 'failed'

export interface SyncOutboxItem {
  eventId: string
  action: SyncWriteAction
  status: SyncOutboxStatus
  createdAt: number
  error?: string
}

export interface SyncClientState {
  tasks: readonly SyncTaskItem[]
  reminders: readonly SyncReminderItem[]
  finance: SyncFinanceSnapshot | null
  loaded: { task: boolean; reminder: boolean; finance: boolean }
  outbox: readonly SyncOutboxItem[]
  dataActive: boolean
  relayConnected: boolean
  pendingPulls: number
  lastNotice: string
  lastError: string
}

interface InternalOutboxItem {
  eventId: string
  action: SyncWriteAction
  payload: SyncWritePayload
  status: SyncOutboxStatus
  createdAt: number
  error?: string
}

interface PendingPull {
  domain: SyncDomain
  timer: ReturnType<typeof setTimeout>
}

export interface EnqueueResult {
  ok: boolean
  eventId?: string
  message?: string
}

function relayIsConnected(status: TransportStatus): boolean {
  return status.kind === 'relay' && status.state === 'connected'
}

function domainForAction(action: SyncWriteAction): SyncDomain {
  if (action === 'finance.add') {
    return 'finance'
  }
  if (action === 'task.add') {
    return 'task'
  }
  return 'reminder'
}

function publicOutbox(items: readonly InternalOutboxItem[]): SyncOutboxItem[] {
  return items.map((item) => ({
    eventId: item.eventId,
    action: item.action,
    status: item.status,
    createdAt: item.createdAt,
    ...(item.error === undefined ? {} : { error: item.error }),
  }))
}

export class SyncClient {
  private readonly manager: SyncManagerLike
  private readonly now: () => number
  private readonly createEventId: () => string
  private readonly debounceMs: number
  private readonly setTimer: (
    callback: () => void,
    delay: number,
  ) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void

  private state: SyncClientState
  private readonly listeners = new Set<(state: SyncClientState) => void>()
  private readonly outbox: InternalOutboxItem[] = []
  private readonly pendingPulls = new Map<string, PendingPull>()
  private readonly refreshTimers = new Map<SyncDomain, ReturnType<typeof setTimeout>>()
  private readonly dirty = new Set<SyncDomain>()
  private dataActive = false
  private sendingEventId: string | null = null
  private started = false
  private disposed = false
  private unsubscribeStatus: (() => void) | null = null
  private unsubscribeMessage: (() => void) | null = null

  constructor(manager: SyncManagerLike, options: SyncClientOptions = {}) {
    this.manager = manager
    this.now = options.now ?? (() => Date.now())
    this.createEventId = options.createEventId ?? createId
    this.debounceMs = options.debounceMs ?? SYNC_CHANGED_DEBOUNCE_MS
    this.setTimer =
      options.setTimer ?? ((callback, delay) => setTimeout(callback, delay))
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer))
    this.state = {
      tasks: [],
      reminders: [],
      finance: null,
      loaded: { task: false, reminder: false, finance: false },
      outbox: [],
      dataActive: false,
      relayConnected: relayIsConnected(manager.getStatus()),
      pendingPulls: 0,
      lastNotice: '',
      lastError: '',
    }
  }

  getState(): SyncClientState {
    return this.state
  }

  subscribe(listener: (state: SyncClientState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(): void {
    if (this.started || this.disposed) {
      return
    }
    this.started = true
    this.unsubscribeStatus = this.manager.onStatus((status) => {
      this.handleStatus(status)
    })
    this.unsubscribeMessage = this.manager.onMessage((message) => {
      this.handleMessage(message)
    })
    const connected = relayIsConnected(this.manager.getStatus())
    this.state = { ...this.state, relayConnected: connected }
    if (connected) {
      this.markAllDirty()
      this.flush()
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.unsubscribeStatus?.()
    this.unsubscribeMessage?.()
    this.unsubscribeStatus = null
    this.unsubscribeMessage = null
    for (const timer of this.refreshTimers.values()) {
      this.clearTimer(timer)
    }
    this.refreshTimers.clear()
    for (const pending of this.pendingPulls.values()) {
      this.clearTimer(pending.timer)
    }
    this.pendingPulls.clear()
    this.listeners.clear()
  }

  setDataPageActive(active: boolean): void {
    if (this.dataActive === active) {
      return
    }
    this.dataActive = active
    this.state = { ...this.state, dataActive: active }
    if (!active) {
      for (const [domain, timer] of this.refreshTimers) {
        this.clearTimer(timer)
        this.dirty.add(domain)
      }
      this.refreshTimers.clear()
      return
    }
    if (this.state.relayConnected) {
      for (const domain of ['task', 'reminder', 'finance'] as const) {
        if (this.dirty.has(domain) || !this.state.loaded[domain]) {
          this.refreshDomain(domain)
        }
      }
    }
  }

  refreshAll(): void {
    for (const domain of ['task', 'reminder', 'finance'] as const) {
      this.dirty.add(domain)
    }
    if (this.state.relayConnected && this.dataActive) {
      this.refreshDomain('task')
      this.refreshDomain('reminder')
      this.refreshDomain('finance')
    }
  }

  enqueueWrite(raw: unknown): EnqueueResult {
    const parsed = validateSyncWritePayload(raw)
    if (!parsed.ok) {
      this.publish({ lastError: parsed.message, lastNotice: '' })
      return { ok: false, message: parsed.message }
    }
    if (this.outbox.length >= SYNC_OUTBOX_LIMIT) {
      const message = '同步队列已满，请等待重连或稍后再试'
      this.publish({ lastError: message, lastNotice: '' })
      return { ok: false, message }
    }
    const eventId = this.createEventId()
    const eventIdResult = validateSyncWriteEventId(eventId)
    if (!eventIdResult.ok) {
      this.publish({ lastError: eventIdResult.message, lastNotice: '' })
      return { ok: false, message: eventIdResult.message }
    }
    const item: InternalOutboxItem = {
      eventId,
      action: parsed.value.action,
      payload: parsed.value,
      status: 'queued',
      createdAt: this.now(),
    }
    this.outbox.push(item)
    this.publish({ outbox: publicOutbox(this.outbox), lastError: '' })
    this.flush()
    return { ok: true, eventId }
  }

  retryFailed(): void {
    const head = this.outbox[0]
    if (head === undefined || head.status !== 'failed') {
      return
    }
    head.status = 'queued'
    delete head.error
    this.publish({ outbox: publicOutbox(this.outbox), lastError: '' })
    this.flush()
  }

  private handleStatus(status: TransportStatus): void {
    const wasConnected = this.state.relayConnected
    const connected = relayIsConnected(status)
    if (wasConnected === connected) {
      return
    }
    this.state = { ...this.state, relayConnected: connected }
    this.emit()
    if (!connected) {
      this.cancelPendingPulls()
      this.requeueHead()
      if (wasConnected) {
        this.markAllDirty()
      }
      return
    }
    this.markAllDirty()
    this.flush()
    if (this.dataActive) {
      for (const domain of ['task', 'reminder', 'finance'] as const) {
        this.refreshDomain(domain)
      }
    }
  }

  private requeueHead(): void {
    const head = this.outbox[0]
    if (head !== undefined && head.status === 'sent') {
      head.status = 'queued'
      this.publish({ outbox: publicOutbox(this.outbox) })
    }
  }

  private flush(): void {
    if (
      this.disposed ||
      !this.state.relayConnected ||
      this.sendingEventId !== null
    ) {
      return
    }
    const head = this.outbox[0]
    if (head === undefined || head.status !== 'queued') {
      return
    }
    this.sendingEventId = head.eventId
    head.status = 'sent'
    this.publish({ outbox: publicOutbox(this.outbox) })
    const eventId = head.eventId
    void this.manager
      .sendSyncWrite(head.payload, eventId)
      .then((result) => {
        this.finishSend(eventId, result)
      })
      .catch(() => {
        this.finishSend(eventId, { ok: false, message: '同步发送失败' })
      })
  }

  private finishSend(eventId: string, result: SendResult): void {
    if (this.sendingEventId === eventId) {
      this.sendingEventId = null
    }
    if (!result.ok) {
      const item = this.outbox.find((candidate) => candidate.eventId === eventId)
      if (item !== undefined && item.status === 'sent') {
        item.status = 'queued'
        this.publish({
          outbox: publicOutbox(this.outbox),
          lastError: result.message ?? '同步发送失败',
          lastNotice: '',
        })
      }
    }
    this.flush()
  }

  private handleMessage(message: RoutedIncomingMessage): void {
    if (message.kind === 'sync.changed') {
      this.requestRefresh(message.changed.domain)
      return
    }
    if (message.kind === 'sync.snapshot') {
      this.handleSnapshot(message.snapshot)
      return
    }
    if (message.kind === 'sync.receipt') {
      this.handleReceipt(message.receipt)
    }
  }

  private requestRefresh(domain: SyncDomain): void {
    if (!this.dataActive || !this.state.relayConnected) {
      this.dirty.add(domain)
      return
    }
    const previous = this.refreshTimers.get(domain)
    if (previous !== undefined) {
      this.clearTimer(previous)
    }
    const timer = this.setTimer(() => {
      this.refreshTimers.delete(domain)
      if (this.dataActive && this.state.relayConnected) {
        this.refreshDomain(domain)
      } else {
        this.dirty.add(domain)
      }
    }, this.debounceMs)
    if (timer !== undefined) {
      this.refreshTimers.set(domain, timer)
    }
  }

  private refreshDomain(domain: SyncDomain): void {
    if (!this.dataActive || !this.state.relayConnected) {
      this.dirty.add(domain)
      return
    }
    if (this.pendingPullFor(domain)) {
      this.dirty.add(domain)
      return
    }
    const existingTimer = this.refreshTimers.get(domain)
    if (existingTimer !== undefined) {
      this.clearTimer(existingTimer)
      this.refreshTimers.delete(domain)
    }
    const parsed = validateSyncPullPayload({ domain })
    if (!parsed.ok) {
      this.publish({ lastError: parsed.message, lastNotice: '' })
      return
    }
    const eventId = this.createEventId()
    const timer = this.setTimer(() => {
      const pending = this.pendingPulls.get(eventId)
      if (pending === undefined) {
        return
      }
      this.pendingPulls.delete(eventId)
      this.dirty.add(domain)
      this.publish({
        pendingPulls: this.pendingPulls.size,
        lastError: '同步请求超时，请刷新重试',
        lastNotice: '',
      })
    }, PULL_TIMEOUT_MS)
    if (timer === undefined) {
      return
    }
    this.pendingPulls.set(eventId, { domain, timer })
    this.dirty.delete(domain)
    this.publish({ pendingPulls: this.pendingPulls.size })
    void this.manager
      .sendSyncPull(parsed.value, eventId)
      .then((result) => {
        if (!result.ok) {
          const pending = this.pendingPulls.get(eventId)
          if (pending === undefined) {
            return
          }
          this.pendingPulls.delete(eventId)
          this.clearTimer(pending.timer)
          this.dirty.add(domain)
          this.publish({
            pendingPulls: this.pendingPulls.size,
            lastError: result.message ?? '同步请求发送失败',
            lastNotice: '',
          })
        }
      })
      .catch(() => {
        const pending = this.pendingPulls.get(eventId)
        if (pending === undefined) {
          return
        }
        this.pendingPulls.delete(eventId)
        this.clearTimer(pending.timer)
        this.dirty.add(domain)
        this.publish({
          pendingPulls: this.pendingPulls.size,
          lastError: '同步请求发送失败',
          lastNotice: '',
        })
      })
  }

  private pendingPullFor(domain: SyncDomain): boolean {
    for (const pending of this.pendingPulls.values()) {
      if (pending.domain === domain) {
        return true
      }
    }
    return false
  }

  private cancelPendingPulls(): void {
    if (this.pendingPulls.size === 0) {
      return
    }
    for (const [eventId, pending] of this.pendingPulls) {
      this.clearTimer(pending.timer)
      this.dirty.add(pending.domain)
      this.pendingPulls.delete(eventId)
    }
    this.publish({ pendingPulls: 0 })
  }

  private handleSnapshot(snapshot: SyncSnapshotPayload): void {
    const pending = this.pendingPulls.get(snapshot.replyTo)
    if (pending === undefined) {
      return
    }
    this.pendingPulls.delete(snapshot.replyTo)
    this.clearTimer(pending.timer)
    this.publish({ pendingPulls: this.pendingPulls.size })
    if (!this.dataActive) {
      this.dirty.add(pending.domain)
      return
    }
    if (!snapshot.ok) {
      this.publish({
        lastError:
          snapshot.code === 'too_large'
            ? '数据过多，请在 PC 端查看'
            : snapshot.message.length > 0
              ? snapshot.message
              : '读取同步数据失败',
        lastNotice: '',
      })
      return
    }
    if (snapshot.domain !== pending.domain) {
      this.dirty.add(pending.domain)
      this.publish({ lastError: '同步响应与请求不匹配', lastNotice: '' })
      return
    }
    if (snapshot.domain === 'task') {
      this.state = {
        ...this.state,
        tasks: snapshot.items,
        loaded: { ...this.state.loaded, task: true },
        lastError: '',
      }
    } else if (snapshot.domain === 'reminder') {
      this.state = {
        ...this.state,
        reminders: snapshot.items,
        loaded: { ...this.state.loaded, reminder: true },
        lastError: '',
      }
    } else {
      this.state = {
        ...this.state,
        finance: snapshot.finance,
        loaded: { ...this.state.loaded, finance: true },
        lastError: '',
      }
    }
    this.emit()
    if (this.dirty.has(snapshot.domain)) {
      this.requestRefresh(snapshot.domain)
    }
  }

  private handleReceipt(receipt: SyncReceiptPayload): void {
    const index = this.outbox.findIndex(
      (item) => item.eventId === receipt.replyTo,
    )
    if (index < 0) {
      return
    }
    const item = this.outbox[index]
    if (item === undefined) {
      return
    }
    const domain = domainForAction(item.action)
    if (receipt.ok) {
      this.outbox.splice(index, 1)
      this.publish({
        outbox: publicOutbox(this.outbox),
        lastNotice: receipt.duplicate
          ? '已存在（未重复写入）'
          : receipt.summary,
        lastError: '',
      })
      this.requestRefresh(domain)
      this.flush()
      return
    }
    if (receipt.code === 'db_error') {
      item.status = 'failed'
      item.error = receipt.message
      this.publish({
        outbox: publicOutbox(this.outbox),
        lastError: receipt.message,
        lastNotice: '',
      })
      return
    }
    this.outbox.splice(index, 1)
    this.publish({
      outbox: publicOutbox(this.outbox),
      lastError: `${receipt.message}，请重新提交`,
      lastNotice: '',
    })
    this.flush()
  }

  private markAllDirty(): void {
    for (const domain of ['task', 'reminder', 'finance'] as const) {
      this.dirty.add(domain)
    }
  }

  private publish(patch: Partial<SyncClientState>): void {
    this.state = { ...this.state, ...patch }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state)
    }
  }
}
