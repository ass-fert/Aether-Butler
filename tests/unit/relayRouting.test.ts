import { describe, expect, it, vi } from 'vitest'
import {
  dispatchRelayEnvelope,
  relayDispatchKey,
  type RelayDispatchHandlers,
} from '../../electron/relayDispatch'
import {
  buildRelayChatReplyRequest,
  buildRelayReceiptRequest,
  isRelayReplyRoute,
} from '@/core/relayReply'
import {
  validateRelaySendMessageRequest,
  type RelayEnvelope,
} from '../../shared/relay'

function envelope(overrides: Partial<RelayEnvelope> = {}): RelayEnvelope {
  return {
    eventId: 'event-1',
    deviceId: 'device-1',
    to: 'pc-device',
    type: 'chat.message',
    capability: 'chat',
    payload: { text: '你好' },
    timestamp: 1_700_000_000_000,
    sequence: 1,
    requiresAck: true,
    ...overrides,
  }
}

function handlers(): RelayDispatchHandlers {
  return {
    onChat: vi.fn(),
    onMotion: vi.fn(),
    onMedia: vi.fn(),
    onSync: vi.fn(),
    onPassthrough: vi.fn(),
  }
}

describe('中继入站分发', () => {
  it('chat 优先使用 capability，并保留 eventId/deviceId', () => {
    const target = handlers()
    expect(dispatchRelayEnvelope(envelope(), target)).toBe(true)
    expect(target.onChat).toHaveBeenCalledWith({
      source: 'relay',
      kind: 'chat',
      eventId: 'event-1',
      deviceId: 'device-1',
      text: '你好',
    })
    expect(target.onPassthrough).not.toHaveBeenCalled()
    expect(relayDispatchKey(envelope({ capability: null, type: 'chat.message' }))).toBe('chat')
  })

  it('media 只接受已知动作；motion 派发到动作 handler', () => {
    const target = handlers()
    expect(
      dispatchRelayEnvelope(
        envelope({ capability: 'media', type: 'media.command', payload: { action: 'toggle' } }),
        target,
      ),
    ).toBe(true)
    expect(target.onMedia).toHaveBeenCalledWith({
      eventId: 'event-1',
      deviceId: 'device-1',
      action: 'toggle',
    })
    expect(
      dispatchRelayEnvelope(
        envelope({ capability: 'media', payload: { action: 'format-disk' } }),
        target,
      ),
    ).toBe(false)
    expect(
      dispatchRelayEnvelope(
        envelope({ capability: 'motion', payload: { action: 'Happy' } }),
        target,
      ),
    ).toBe(true)
    expect(target.onMotion).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'Happy', eventId: 'event-1', deviceId: 'device-1' }),
    )
  })

  it('finance/reminder/未知能力走 passthrough，原样保留 payload 交给渲染层忽略', () => {
    const target = handlers()
    expect(
      dispatchRelayEnvelope(
        envelope({
          capability: 'reminder',
          type: 'reminder.created',
          payload: { secret: 'no-log' },
        }),
        target,
      ),
    ).toBe(true)
    expect(target.onPassthrough).toHaveBeenCalledWith({
      source: 'relay',
      kind: 'passthrough',
      eventId: 'event-1',
      deviceId: 'device-1',
      type: 'reminder.created',
      capability: 'reminder',
      payload: { secret: 'no-log' },
    })
    expect(target.onChat).not.toHaveBeenCalled()
  })

  it('缺少文本的 chat 信封被忽略', () => {
    const target = handlers()
    expect(
      dispatchRelayEnvelope(
        envelope({ payload: { text: '   ' } }),
        target,
      ),
    ).toBe(false)
    expect(target.onChat).not.toHaveBeenCalled()
  })

  it('sync capability 交给主进程 sync handler，不进入 passthrough', () => {
    const target = handlers()
    const payload = { domain: 'task', limit: 50 }
    expect(
      dispatchRelayEnvelope(
        envelope({
          capability: 'sync',
          type: 'sync.pull',
          payload,
        }),
        target,
      ),
    ).toBe(true)
    expect(target.onSync).toHaveBeenCalledWith({
      eventId: 'event-1',
      deviceId: 'device-1',
      type: 'sync.pull',
      payload,
    })
    expect(target.onPassthrough).not.toHaveBeenCalled()
  })
})

describe('中继回复构造与截断入口', () => {
  it('chat.reply 保留 replyTo，并通过 IPC 校验；长文本只在此处截断一次', () => {
    const route = { source: 'relay' as const, deviceId: 'device-1', eventId: 'event-1' }
    expect(isRelayReplyRoute(route)).toBe(true)
    const request = buildRelayChatReplyRequest(route, '中😀'.repeat(30_000))
    expect(request).toMatchObject({
      toDeviceId: 'device-1',
      type: 'chat.reply',
      capability: 'chat',
      payload: { replyTo: 'event-1' },
    })
    expect(request.payload.text.length).toBeGreaterThan(0)
    expect(request.payload.text.length).toBeLessThan('中😀'.repeat(30_000).length)
    expect(validateRelaySendMessageRequest(request).ok).toBe(true)
  })

  it('chat.receipt 带 ok 与可读摘要；LAN 路由不误判为 relay', () => {
    const request = buildRelayReceiptRequest(
      { source: 'relay', deviceId: 'device-1', eventId: 'event-1' },
      '本地命令执行失败，请稍后重试。',
      false,
    )
    expect(request).toEqual({
      toDeviceId: 'device-1',
      type: 'chat.receipt',
      capability: 'chat',
      payload: {
        summary: '本地命令执行失败，请稍后重试。',
        replyTo: 'event-1',
        ok: false,
      },
    })
    expect(validateRelaySendMessageRequest(request).ok).toBe(true)
    expect(isRelayReplyRoute({ source: 'lan' })).toBe(false)
    expect(isRelayReplyRoute(undefined)).toBe(false)
  })
})
