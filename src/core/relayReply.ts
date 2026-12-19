import {
  truncateRelayChatReplyText,
  type RelaySendMessageRequest,
} from '../../shared/relay'

/**
 * 入站请求的回复通道。
 * - lan：保持现有 LAN 广播（Batch B 协议没有客户端 ID）；
 * - relay：按 deviceId + 入站 eventId 单播回手机。
 */
export type RemoteReplyRoute =
  | { source: 'lan' }
  | { source: 'relay'; deviceId: string; eventId: string }

export function isRelayReplyRoute(
  route: RemoteReplyRoute | undefined,
): route is Extract<RemoteReplyRoute, { source: 'relay' }> {
  return route !== undefined && route.source === 'relay'
}

export function buildRelayChatReplyRequest(
  route: Extract<RemoteReplyRoute, { source: 'relay' }>,
  text: string,
): Extract<RelaySendMessageRequest, { type: 'chat.reply' }> {
  return {
    toDeviceId: route.deviceId,
    type: 'chat.reply',
    capability: 'chat',
    payload: {
      // 唯一一次截断入口：整帧 64 KiB 预算，按 Unicode 码点边界截断。
      text: truncateRelayChatReplyText(text),
      replyTo: route.eventId,
    },
  }
}

export function buildRelayReceiptRequest(
  route: Extract<RemoteReplyRoute, { source: 'relay' }>,
  summary: string,
  ok: boolean,
): Extract<RelaySendMessageRequest, { type: 'chat.receipt' }> {
  return {
    toDeviceId: route.deviceId,
    type: 'chat.receipt',
    capability: 'chat',
    payload: {
      summary,
      replyTo: route.eventId,
      ok,
    },
  }
}
