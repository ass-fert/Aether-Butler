import type { MediaControlAction } from '../../../shared/ipc'
import type {
  SyncChangedPayload,
  SyncPullPayload,
  SyncReceiptPayload,
  SyncSnapshotPayload,
  SyncWritePayload,
} from '../../../shared/sync'

/**
 * 手机端传输层契约。
 * LAN 与中继都实现同一接口；UI 只能通过 ConnectionManager 访问它们。
 */

export type TransportKind = 'lan' | 'relay'

export type TransportState =
  | 'offline'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'

export type MobileMediaAction = MediaControlAction

export interface TransportStatus {
  kind: TransportKind | null
  state: TransportState
  message?: string
  retryCount?: number
  nextRetryAt?: number
  /** 4003 等永久错误：ConnectionManager 不自动重试。 */
  fatal?: boolean
}

export type IncomingMessage =
  | { kind: 'assistant'; text: string; replyTo?: string }
  | { kind: 'receipt'; summary: string; ok: boolean; replyTo?: string }
  | { kind: 'status'; text: string; replyTo?: string }
  | { kind: 'error'; text: string; replyTo?: string }
  | { kind: 'sync.snapshot'; snapshot: SyncSnapshotPayload }
  | { kind: 'sync.receipt'; receipt: SyncReceiptPayload }
  | { kind: 'sync.changed'; changed: SyncChangedPayload }

export type ChatIncomingMessage = Extract<
  IncomingMessage,
  { kind: 'assistant' | 'receipt' | 'status' | 'error' }
>

export type SyncIncomingMessage = Extract<
  IncomingMessage,
  { kind: 'sync.snapshot' | 'sync.receipt' | 'sync.changed' }
>

export function isChatIncomingMessage(
  message: IncomingMessage,
): message is ChatIncomingMessage {
  return (
    message.kind === 'assistant' ||
    message.kind === 'receipt' ||
    message.kind === 'status' ||
    message.kind === 'error'
  )
}

export type RoutedIncomingMessage = IncomingMessage & {
  channel: TransportKind
}

export interface SendResult {
  ok: boolean
  message?: string
}

export class TransportFatalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransportFatalError'
  }
}

export interface MobileTransport {
  readonly kind: TransportKind
  connect(): Promise<void>
  disconnect(): Promise<void>
  sendChat(text: string, eventId: string): Promise<SendResult>
  sendMedia(action: MobileMediaAction, eventId: string): Promise<SendResult>
  sendMotion(action: string, eventId: string): Promise<SendResult>
  sendSyncPull(payload: SyncPullPayload, eventId: string): Promise<SendResult>
  sendSyncWrite(payload: SyncWritePayload, eventId: string): Promise<SendResult>
  onMessage(listener: (message: IncomingMessage) => void): () => void
  onStatus(listener: (status: TransportStatus) => void): () => void
}
