import type {
  ChatIncomingMessage,
  TransportKind,
} from '../transport/types'
import { createId } from './ids'

export type ChatRole = 'user' | 'assistant' | 'receipt' | 'status' | 'error'

export interface ChatItem {
  id: string
  role: ChatRole
  text: string
  channel: TransportKind
  eventId?: string
  replyTo?: string
  replyTargetId?: string
  ok?: boolean
  at: number
}

export interface UserMessageInput {
  eventId: string
  channel: TransportKind
  text: string
}

export function appendUserMessage(
  items: readonly ChatItem[],
  input: UserMessageInput,
): ChatItem[] {
  return [
    ...items,
    {
      id: input.eventId,
      role: 'user',
      text: input.text,
      channel: input.channel,
      eventId: input.eventId,
      at: Date.now(),
    },
  ]
}

export function findReplyTarget(
  items: readonly ChatItem[],
  channel: TransportKind,
  replyTo: string | undefined,
): ChatItem | undefined {
  if (replyTo === undefined) {
    return undefined
  }
  return items.find(
    (item) =>
      item.role === 'user' &&
      item.channel === channel &&
      item.eventId === replyTo,
  )
}

function toChatItem(
  message: ChatIncomingMessage & { channel: TransportKind },
  replyTargetId?: string,
): ChatItem {
  const base = {
    id: createId(),
    channel: message.channel,
    at: Date.now(),
    ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    ...(replyTargetId === undefined ? {} : { replyTargetId }),
  }
  if (message.kind === 'assistant') {
    return { ...base, role: 'assistant', text: message.text }
  }
  if (message.kind === 'receipt') {
    return {
      ...base,
      role: 'receipt',
      text: message.summary,
      ok: message.ok,
    }
  }
  if (message.kind === 'status') {
    return { ...base, role: 'status', text: message.text }
  }
  return { ...base, role: 'error', text: message.text }
}

export function appendIncomingMessage(
  items: readonly ChatItem[],
  message: ChatIncomingMessage & { channel: TransportKind },
): ChatItem[] {
  const target = findReplyTarget(items, message.channel, message.replyTo)
  return [...items, toChatItem(message, target?.id)]
}
