import { describe, expect, it, vi } from 'vitest'
import { RelayTransport } from '../src/transport/relayTransport'
import type {
  IncomingMessage,
  TransportStatus,
} from '../src/transport/types'
import type { WebSocketLike } from '../src/transport/webSocket'

class FakeWebSocket implements WebSocketLike {
  readyState = 0
  readonly sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((data: string) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((code: number, reason: string) => void) | null = null

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  triggerOpen(): void {
    this.readyState = 1
    this.onopen?.()
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.(JSON.stringify(payload))
  }

  triggerClose(code = 1006): void {
    this.readyState = 3
    this.onclose?.(code, '')
  }
}

function frames(socket: FakeWebSocket): Record<string, unknown>[] {
  return socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
}

function envelope(
  type: string,
  payload: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    eventId: 'event-from-pc',
    deviceId: 'pc-device-1',
    to: 'phone-device-1',
    type,
    capability: type.startsWith('media.') ? 'media' : 'chat',
    payload,
    timestamp: 1_700_000_000_000,
    sequence: 1,
    requiresAck: false,
    ...overrides,
  }
}

async function connectedTransport(
  pcDeviceId = 'pc-device-1',
): Promise<{
  transport: RelayTransport
  socket: FakeWebSocket
  messages: IncomingMessage[]
  statuses: TransportStatus[]
  urls: string[]
}> {
  const socket = new FakeWebSocket()
  const urls: string[] = []
  const transport = new RelayTransport(
    {
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'phone-token',
      pcDeviceId,
    },
    (url) => {
      urls.push(url)
      return socket
    },
  )
  const messages: IncomingMessage[] = []
  const statuses: TransportStatus[] = []
  transport.onMessage((message) => {
    messages.push(message)
  })
  transport.onStatus((status) => {
    statuses.push(status)
  })
  const connected = transport.connect()
  socket.triggerOpen()
  const register = frames(socket).find((frame) => frame['action'] === 'device.register')
  expect(register).toBeDefined()
  socket.triggerMessage({
    action: 'device.register',
    requestId: register?.['requestId'],
    ok: true,
    data: { deviceId: 'phone-device-1', deviceName: 'Phone' },
  })
  await expect(connected).resolves.toBeUndefined()
  return { transport, socket, messages, statuses, urls }
}

describe('RelayTransport 协议', () => {
  it('注册后只声明手机能力，message.route 控制成功不进入聊天流', async () => {
    const { transport, socket, messages, urls } = await connectedTransport()
    expect(urls[0]).toBe('wss://relay.example.com/ws?token=phone-token')
    expect(transport.kind).toBe('relay')
    expect(frames(socket)[0]).toEqual({
      action: 'device.register',
      requestId: expect.any(String),
      capabilities: ['chat', 'media', 'motion', 'sync'],
    })

    const sending = transport.sendChat('你好', 'evt-1')
    const route = frames(socket).find((frame) => frame['action'] === 'message.route')
    expect(route).toMatchObject({
      to: 'pc-device-1',
      eventId: 'evt-1',
      type: 'chat.message',
      capability: 'chat',
      payload: { text: '你好' },
      requiresAck: false,
    })
    socket.triggerMessage({
      action: 'message.route',
      requestId: route?.['requestId'],
      ok: true,
      data: { delivery: 'online' },
    })
    await expect(sending).resolves.toEqual({ ok: true })
    expect(messages).toHaveLength(0)

    const listener = vi.fn()
    transport.onMessage(listener)
    socket.triggerMessage(envelope('chat.reply', { text: 'AI 回复', replyTo: 'evt-1' }))
    expect(listener).toHaveBeenCalledWith({
      kind: 'assistant',
      text: 'AI 回复',
      replyTo: 'evt-1',
    })
    expect(messages).toHaveLength(1)
    await transport.disconnect()
  })

  it('映射 chat.receipt 与 media.status，保留 replyTo；过滤非本机且忽略未知类型', async () => {
    const { transport, socket, messages } = await connectedTransport()
    socket.triggerMessage(
      envelope('chat.receipt', {
        summary: '记好了',
        ok: true,
        replyTo: 'evt-1',
      }),
    )
    socket.triggerMessage(
      envelope(
        'media.status',
        { ok: false, action: 'play', message: '没有媒体', replyTo: 'evt-2' },
        { capability: 'media' },
      ),
    )
    socket.triggerMessage(envelope('reminder.created', { id: 'r1' }))
    socket.triggerMessage(
      envelope('chat.reply', { text: '给别的手机', replyTo: 'evt-3' }, { to: 'other' }),
    )
    expect(messages).toEqual([
      { kind: 'receipt', summary: '记好了', ok: true, replyTo: 'evt-1' },
      {
        kind: 'status',
        text: '媒体 play：失败（没有媒体）',
        replyTo: 'evt-2',
      },
    ])
    await transport.disconnect()
  })

  it('发送 sync.pull/write 帧并映射 sync.snapshot/receipt/changed', async () => {
    const { transport, socket, messages } = await connectedTransport()
    const pull = transport.sendSyncPull({ domain: 'task', limit: 50 }, 'sync-pull-1')
    const pullRoute = frames(socket).find(
      (frame) => frame['action'] === 'message.route',
    )
    expect(pullRoute).toMatchObject({
      eventId: 'sync-pull-1',
      type: 'sync.pull',
      capability: 'sync',
      payload: { domain: 'task', limit: 50 },
    })
    socket.triggerMessage({
      action: 'message.route',
      requestId: pullRoute?.['requestId'],
      ok: true,
      data: { delivery: 'online' },
    })
    await expect(pull).resolves.toEqual({ ok: true })

    const write = transport.sendSyncWrite(
      { action: 'task.add', title: '任务', dueAt: null },
      'sync-write-1',
    )
    const writeRoute = frames(socket).filter(
      (frame) => frame['action'] === 'message.route',
    )[1]
    expect(writeRoute).toMatchObject({
      eventId: 'sync-write-1',
      type: 'sync.write',
      capability: 'sync',
    })
    socket.triggerMessage({
      action: 'message.route',
      requestId: writeRoute?.['requestId'],
      ok: true,
      data: { delivery: 'online' },
    })
    await expect(write).resolves.toEqual({ ok: true })

    socket.triggerMessage(
      envelope(
        'sync.snapshot',
        {
          replyTo: 'sync-pull-1',
          domain: 'task',
          ok: true,
          generatedAt: 1,
          items: [],
        },
        { capability: 'sync' },
      ),
    )
    socket.triggerMessage(
      envelope(
        'sync.receipt',
        {
          replyTo: 'sync-write-1',
          action: 'task.add',
          ok: true,
          entityId: 1,
          summary: '已添加待办：任务',
          duplicate: false,
          at: 1,
        },
        { capability: 'sync' },
      ),
    )
    socket.triggerMessage(
      envelope(
        'sync.changed',
        { domain: 'task', at: 1 },
        { capability: 'sync' },
      ),
    )
    expect(messages.map((message) => message.kind)).toEqual([
      'sync.snapshot',
      'sync.receipt',
      'sync.changed',
    ])
    await transport.disconnect()
  })

  it('缺少 PC 设备 ID 时仍可注册连接，但发送返回失败且不发送 route', async () => {
    const { transport, socket } = await connectedTransport('')
    const before = socket.sent.length
    const result = await transport.sendChat('你好', 'evt-1')
    expect(result).toMatchObject({
      ok: false,
      message: '请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID',
    })
    expect(socket.sent.length).toBe(before)
    await transport.disconnect()
  })

  it('注册错误拒绝连接；4003 关闭标记 fatal 并拒绝未完成的发送', async () => {
    const failedSocket = new FakeWebSocket()
    const failed = new RelayTransport(
      {
        serverUrl: 'wss://relay.example.com',
        deviceToken: 'phone-token',
        pcDeviceId: 'pc-device-1',
      },
      () => failedSocket,
    )
    const connectPromise = failed.connect()
    failedSocket.triggerOpen()
    const register = frames(failedSocket).find(
      (frame) => frame['action'] === 'device.register',
    )
    failedSocket.triggerMessage({
      action: 'error',
      requestId: register?.['requestId'],
      ok: false,
      error: { code: 'INVALID_FRAME', message: '注册失败' },
    })
    await expect(connectPromise).rejects.toThrow('注册失败')
    expect(failedSocket.closed).toBe(true)

    const { transport, socket, statuses } = await connectedTransport()
    const sending = transport.sendChat('你好', 'evt-1')
    socket.triggerClose(4003)
    await expect(sending).resolves.toMatchObject({ ok: false })
    expect(statuses.at(-1)).toMatchObject({
      kind: 'relay',
      state: 'error',
      fatal: true,
      message: 'Token 已撤销，请在服务器 CLI 重新生成',
    })
    const afterClose = await transport.sendChat('再试', 'evt-2')
    expect(afterClose.ok).toBe(false)
    await transport.disconnect()
  })
})
