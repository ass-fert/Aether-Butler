import { describe, expect, it } from 'vitest'
import {
  MAX_RELAY_FRAME_BYTES,
  MAX_RELAY_TEXT_BYTES,
  normalizeRelayConfigView,
  normalizeRelayInboundEvent,
  normalizeRelayStatus,
  truncateRelayChatReplyText,
  utf8ByteLength,
  validateRelayConfigUpdate,
  validateRelayDeviceToken,
  validateRelaySendMessageRequest,
  validateRelayServerUrl,
} from '../../shared/relay'

describe('中继共享校验', () => {
  it('服务器地址只接受无路径/query/凭据的 ws:// 或 wss://', () => {
    expect(validateRelayServerUrl('wss://relay.example.com')).toEqual({
      ok: true,
      value: 'wss://relay.example.com',
    })
    expect(validateRelayServerUrl('  ws://127.0.0.1:8787/  ')).toEqual({
      ok: true,
      value: 'ws://127.0.0.1:8787',
    })
    expect(validateRelayServerUrl('')).toEqual({ ok: true, value: '' })
    for (const value of [
      'https://relay.example.com',
      'wss://relay.example.com/ws',
      'wss://relay.example.com?token=secret',
      'wss://relay.example.com#x',
      'wss://user:pass@relay.example.com',
      'wss://relay.example.com/path',
      'not a url',
      `wss://${'a'.repeat(512)}.example.com`,
    ]) {
      expect(validateRelayServerUrl(value).ok).toBe(false)
    }
  })

  it('Token 做 trim/长度/空白与控制字符检查；空值允许由调用方决定保留或清除', () => {
    expect(validateRelayDeviceToken('  pc-token  ')).toEqual({
      ok: true,
      value: 'pc-token',
    })
    expect(validateRelayDeviceToken('')).toEqual({ ok: true, value: '' })
    expect(validateRelayDeviceToken('a b').ok).toBe(false)
    expect(validateRelayDeviceToken('a\u0000b').ok).toBe(false)
    expect(validateRelayDeviceToken('a'.repeat(513)).ok).toBe(false)
  })

  it('配置更新只接受白名单字段，允许空 Token 表示保留，拒绝冲突的清除/保存', () => {
    expect(
      validateRelayConfigUpdate({
        serverUrl: 'wss://relay.example.com',
        deviceName: 'My PC',
        autoConnect: true,
      }),
    ).toEqual({
      ok: true,
      value: {
        serverUrl: 'wss://relay.example.com',
        deviceName: 'My PC',
        autoConnect: true,
      },
    })
    expect(validateRelayConfigUpdate({ deviceToken: '' })).toEqual({
      ok: true,
      value: { deviceToken: '' },
    })
    expect(validateRelayConfigUpdate({ clearDeviceToken: true })).toEqual({
      ok: true,
      value: { clearDeviceToken: true },
    })
    expect(
      validateRelayConfigUpdate({
        deviceToken: 'new-token',
        clearDeviceToken: true,
      }).ok,
    ).toBe(false)
    expect(validateRelayConfigUpdate({ extra: true }).ok).toBe(false)
    expect(validateRelayConfigUpdate({ autoConnect: 'yes' }).ok).toBe(false)
  })

  it('relay:send-message 只允许 chat.reply/chat.receipt 与 chat capability', () => {
    const reply = {
      toDeviceId: 'device-1',
      type: 'chat.reply',
      capability: 'chat',
      payload: { text: '你好', replyTo: 'event-1' },
    } as const
    expect(validateRelaySendMessageRequest(reply).ok).toBe(true)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        type: 'media.status',
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        capability: 'media',
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        toDeviceId: 'broadcast',
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        payload: { text: '你好', replyTo: '' },
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        payload: { text: '你好', replyTo: 'x'.repeat(129) },
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        payload: { text: '   ', replyTo: 'event-1' },
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        ...reply,
        payload: { text: 'x'.repeat(MAX_RELAY_TEXT_BYTES + 1), replyTo: 'event-1' },
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        toDeviceId: 'device-1',
        type: 'chat.receipt',
        capability: 'chat',
        payload: { summary: '已添加待办', replyTo: 'event-1', ok: true },
      }).ok,
    ).toBe(true)
    expect(
      validateRelaySendMessageRequest({
        toDeviceId: 'device-1',
        type: 'chat.receipt',
        capability: 'chat',
        payload: { summary: '', replyTo: 'event-1', ok: false },
      }).ok,
    ).toBe(false)
    expect(
      validateRelaySendMessageRequest({
        toDeviceId: 'device-1',
        type: 'chat.receipt',
        capability: 'chat',
        payload: { summary: '失败', replyTo: 'event-1' },
      }).ok,
    ).toBe(false)
  })

  it('配置视图与状态归一化不会带出 Token 或 lastErrorKind', () => {
    const config = normalizeRelayConfigView({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'must-not-leak',
      deviceTokenConfigured: true,
      deviceName: 'My PC',
      autoConnect: true,
    })
    expect(config).toEqual({
      serverUrl: 'wss://relay.example.com',
      deviceTokenConfigured: true,
      deviceName: 'My PC',
      autoConnect: true,
    })
    const status = normalizeRelayStatus({
      state: 'connecting',
      lastError: '连接已断开，正在重连',
      lastErrorKind: 'network',
      retryCount: 3,
      nextRetryAt: 1_700_000_000_000,
    })
    expect(status).toEqual({
      state: 'connecting',
      lastError: '连接已断开，正在重连',
      retryCount: 3,
      nextRetryAt: 1_700_000_000_000,
    })
    expect(status).not.toHaveProperty('lastErrorKind')
  })

  it('入站事件必须有显式 kind；chat 会保留 eventId/deviceId', () => {
    expect(
      normalizeRelayInboundEvent({
        source: 'relay',
        kind: 'chat',
        eventId: 'event-1',
        deviceId: 'device-1',
        text: '你好',
      }),
    ).toEqual({
      source: 'relay',
      kind: 'chat',
      eventId: 'event-1',
      deviceId: 'device-1',
      text: '你好',
    })
    expect(
      normalizeRelayInboundEvent({
        source: 'relay',
        eventId: 'event-1',
        deviceId: 'device-1',
        text: '缺少 kind',
      }),
    ).toBeNull()
    expect(
      normalizeRelayInboundEvent({
        source: 'relay',
        kind: 'passthrough',
        eventId: 'event-1',
        deviceId: 'device-1',
        type: 'reminder.created',
        capability: 'reminder',
        payload: { secret: 'not logged by renderer' },
      }),
    ).toMatchObject({
      kind: 'passthrough',
      type: 'reminder.created',
      capability: 'reminder',
    })
  })

  it('chat.reply 文本按 Unicode 码点截断，不拆 emoji，并保证代表帧 ≤64 KiB', () => {
    const original = '中😀'.repeat(30_000)
    const text = truncateRelayChatReplyText(original)
    expect(text.length).toBeGreaterThan(0)
    expect(text.length).toBeLessThan(original.length)
    expect(utf8ByteLength(text)).toBeLessThanOrEqual(MAX_RELAY_TEXT_BYTES)
    const codePointCount = Array.from(text).length
    expect(Array.from(original).slice(0, codePointCount).join('')).toBe(text)
    expect(text.endsWith('\uFFFD')).toBe(false)

    const frame = {
      action: 'message.route',
      requestId: '00000000-0000-4000-8000-000000000000',
      to: '00000000-0000-4000-8000-000000000000',
      eventId: '00000000-0000-4000-8000-000000000001',
      type: 'chat.reply',
      capability: 'chat',
      payload: {
        text,
        replyTo: '00000000-0000-4000-8000-000000000002',
      },
      requiresAck: false,
    }
    expect(utf8ByteLength(JSON.stringify(frame))).toBeLessThanOrEqual(
      MAX_RELAY_FRAME_BYTES,
    )
  })
})
