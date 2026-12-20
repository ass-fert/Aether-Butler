import { describe, expect, it } from 'vitest'
import {
  appendIncomingMessage,
  appendUserMessage,
  findReplyTarget,
} from '../src/core/chatMessages'
import {
  buildLanChatMessage,
  buildLanMediaMessage,
  buildLanMotionMessage,
  buildLanWebSocketUrl,
  mapLanServerMessageToIncoming,
  normalizeLanBaseUrl,
  parseLanServerFrame,
  validateLanToken,
} from '../src/protocol/lan'
import {
  buildRelayChatRoute,
  buildRelayMediaRoute,
  buildRelayMotionRoute,
  buildRelayRegisterFrame,
  mapRelayEnvelopeToIncoming,
  normalizeRelayConnectionConfig,
  parseRelayControlFrame,
  parseRelayEnvelope,
  validateRelayPcDeviceId,
} from '../src/protocol/relay'
import { describeTransportStatus } from '../src/core/statusText'
import { shouldRegisterServiceWorker } from '../src/pwa'
import type { RelayEnvelope } from '../../shared/relay'

function relayConfig(pcDeviceId = 'pc-device-1') {
  return {
    serverUrl: 'wss://relay.example.com',
    deviceToken: 'phone-token',
    pcDeviceId,
  }
}

function envelope(overrides: Partial<RelayEnvelope> = {}): RelayEnvelope {
  return {
    eventId: 'event-1',
    deviceId: 'pc-device-1',
    to: 'phone-device-1',
    type: 'chat.reply',
    capability: 'chat',
    payload: { text: '你好', replyTo: 'event-0' },
    timestamp: 1_700_000_000_000,
    sequence: 1,
    requiresAck: false,
    ...overrides,
  }
}

describe('LAN 协议映射', () => {
  it('规范化 LAN 地址并校验 6 位 Token', () => {
    expect(normalizeLanBaseUrl('192.168.1.10:8080')).toEqual({
      ok: true,
      value: 'http://192.168.1.10:8080',
    })
    expect(normalizeLanBaseUrl('http://192.168.1.10:8080/')).toEqual({
      ok: true,
      value: 'http://192.168.1.10:8080',
    })
    for (const value of [
      'ftp://192.168.1.10',
      'http://192.168.1.10:8080/path',
      'http://192.168.1.10:8080?token=123456',
      'http://user:pass@192.168.1.10',
    ]) {
      expect(normalizeLanBaseUrl(value).ok).toBe(false)
    }
    expect(validateLanToken('123456')).toEqual({ ok: true, value: '123456' })
    expect(validateLanToken('12345').ok).toBe(false)
    expect(validateLanToken('12 456').ok).toBe(false)
    expect(buildLanWebSocketUrl('http://192.168.1.10:8080', '123456')).toBe(
      'ws://192.168.1.10:8080/ws?token=123456',
    )
  })

  it('构造 chat/media/motion 帧并映射 ai_reply/info/error', () => {
    expect(buildLanChatMessage('  你好  ')).toEqual({ type: 'chat', text: '你好' })
    expect(buildLanChatMessage('   ')).toBeNull()
    expect(buildLanMediaMessage('toggle')).toEqual({ type: 'media', action: 'toggle' })
    expect(buildLanMediaMessage('bogus')).toBeNull()
    expect(buildLanMotionMessage(' Happy ')).toEqual({ type: 'motion', action: 'Happy' })
    expect(buildLanMotionMessage('')).toBeNull()
    expect(parseLanServerFrame({ type: 'ai_reply', text: 'ok', at: 1 })).toEqual({
      type: 'ai_reply',
      text: 'ok',
      at: 1,
    })
    expect(parseLanServerFrame({ type: 'info', message: 'hi', at: 2 })).toEqual({
      type: 'info',
      message: 'hi',
      at: 2,
    })
    expect(parseLanServerFrame({ type: 'error', message: 'bad' })).toEqual({
      type: 'error',
      message: 'bad',
    })
    expect(parseLanServerFrame({ type: 'unknown' })).toBeNull()
    expect(
      mapLanServerMessageToIncoming({ type: 'ai_reply', text: 'summary', at: 1 }),
    ).toEqual({ kind: 'assistant', text: 'summary' })
    expect(
      mapLanServerMessageToIncoming({ type: 'info', message: 'info', at: 1 }),
    ).toEqual({ kind: 'status', text: 'info' })
    expect(
      mapLanServerMessageToIncoming({ type: 'error', message: 'bad' }),
    ).toEqual({ kind: 'error', text: 'bad' })
  })
})

describe('中继协议映射与 replyTo', () => {
  it('设备 ID 缺失允许保存连接配置，但发送构建拒绝；设备 ID 校验给出明确提示', () => {
    expect(
      normalizeRelayConnectionConfig({
        serverUrl: 'wss://relay.example.com',
        deviceToken: 'phone-token',
        pcDeviceId: '',
      }),
    ).toEqual({
      ok: true,
      value: {
        serverUrl: 'wss://relay.example.com',
        deviceToken: 'phone-token',
        pcDeviceId: '',
      },
    })
    expect(validateRelayPcDeviceId('')).toMatchObject({
      ok: false,
      message: '请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID',
    })
    expect(
      normalizeRelayConnectionConfig({
        serverUrl: 'wss://relay.example.com',
        deviceToken: 'phone-token',
        pcDeviceId: 'bad id',
      }),
    ).toMatchObject({ ok: false })
    expect(buildRelayChatRoute(relayConfig(''), 'req-1', 'evt-1', '你好')).toMatchObject({
      ok: false,
    })
  })

  it('注册只声明手机能力；chat/media/motion 走 message.route 且 requiresAck=false', () => {
    expect(buildRelayRegisterFrame('req-register')).toEqual({
      action: 'device.register',
      requestId: 'req-register',
      capabilities: ['chat', 'media', 'motion', 'sync'],
    })
    expect(
      buildRelayChatRoute(relayConfig(), 'req-1', 'evt-1', '  你好  '),
    ).toMatchObject({
      ok: true,
      value: {
        action: 'message.route',
        requestId: 'req-1',
        to: 'pc-device-1',
        eventId: 'evt-1',
        type: 'chat.message',
        capability: 'chat',
        payload: { text: '你好' },
        requiresAck: false,
      },
    })
    expect(
      buildRelayMediaRoute(relayConfig(), 'req-2', 'evt-2', 'next'),
    ).toMatchObject({
      ok: true,
      value: { type: 'media.command', capability: 'media', payload: { action: 'next' } },
    })
    expect(
      buildRelayMotionRoute(relayConfig(), 'req-3', 'evt-3', ' Happy '),
    ).toMatchObject({
      ok: true,
      value: { type: 'motion.command', capability: 'motion', payload: { action: 'Happy' } },
    })
  })

  it('控制帧不会被当作聊天入站；chat.reply/chat.receipt/media.status 映射保留 replyTo', () => {
    const control = parseRelayControlFrame({
      action: 'message.route',
      requestId: 'req-1',
      ok: true,
    })
    expect(control).toMatchObject({
      action: 'message.route',
      requestId: 'req-1',
      ok: true,
    })
    expect(parseRelayEnvelope({ action: 'message.route', requestId: 'req-1' })).toBeNull()

    expect(
      mapRelayEnvelopeToIncoming(
        envelope({ payload: { text: 'AI 回复', replyTo: 'evt-1' } }),
      ),
    ).toEqual({ kind: 'assistant', text: 'AI 回复', replyTo: 'evt-1' })
    expect(
      mapRelayEnvelopeToIncoming(
        envelope({
          type: 'chat.receipt',
          payload: { summary: '记好了', ok: true, replyTo: 'evt-1' },
        }),
      ),
    ).toEqual({ kind: 'receipt', summary: '记好了', ok: true, replyTo: 'evt-1' })
    expect(
      mapRelayEnvelopeToIncoming(
        envelope({
          type: 'media.status',
          capability: 'media',
          payload: { ok: false, action: 'play', message: '没有媒体', replyTo: 'evt-2' },
        }),
      ),
    ).toEqual({
      kind: 'status',
      text: '媒体 play：失败（没有媒体）',
      replyTo: 'evt-2',
    })
    expect(
      mapRelayEnvelopeToIncoming(
        envelope({ type: 'reminder.created', capability: 'reminder' }),
      ),
    ).toBeNull()
  })

  it('replyTo 只在同通道内匹配用户消息，不跨 LAN/中继', () => {
    let items = appendUserMessage([], {
      eventId: 'evt-1',
      channel: 'lan',
      text: 'LAN 消息',
    })
    expect(findReplyTarget(items, 'relay', 'evt-1')).toBeUndefined()
    expect(findReplyTarget(items, 'lan', 'evt-1')?.text).toBe('LAN 消息')

    items = appendIncomingMessage(items, {
      channel: 'relay',
      kind: 'assistant',
      text: '来自中继',
      replyTo: 'evt-1',
    })
    expect(items[1]?.replyTargetId).toBeUndefined()
    items = appendIncomingMessage(items, {
      channel: 'lan',
      kind: 'assistant',
      text: '来自 LAN',
      replyTo: 'evt-1',
    })
    expect(items[2]?.replyTargetId).toBe('evt-1')
  })
})

describe('状态与 PWA 边界', () => {
  it('退避状态显示第 N/10 次和剩余秒数；耗尽/错误不伪装连接', () => {
    const now = 1_700_000_000_000
    expect(
      describeTransportStatus(
        {
          kind: 'lan',
          state: 'reconnecting',
          retryCount: 3,
          nextRetryAt: now + 4_000,
        },
        now,
      ),
    ).toBe('重连中（第 3/10 次，4s 后）')
    expect(
      describeTransportStatus({ kind: 'relay', state: 'connected' }, now),
    ).toBe('已连接 · 中继')
    expect(
      describeTransportStatus(
        { kind: 'relay', state: 'error', message: 'Token 已撤销', fatal: true },
        now,
      ),
    ).toBe('连接错误')
    expect(describeTransportStatus({ kind: null, state: 'offline' }, now)).toBe('离线')
  })

  it('Service Worker 只在生产、安全上下文且浏览器支持时注册', () => {
    expect(
      shouldRegisterServiceWorker({
        isProduction: true,
        isSecureContext: true,
        hasServiceWorker: true,
      }),
    ).toBe(true)
    expect(
      shouldRegisterServiceWorker({
        isProduction: true,
        isSecureContext: false,
        hasServiceWorker: true,
      }),
    ).toBe(false)
    expect(
      shouldRegisterServiceWorker({
        isProduction: false,
        isSecureContext: true,
        hasServiceWorker: true,
      }),
    ).toBe(false)
  })
})
