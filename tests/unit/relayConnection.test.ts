import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RELAY_RETRY_DELAYS_MS,
  type RelayEnvelope,
  type RelayErrorKind,
  type RelayOutboundMessage,
  type RelayStatus,
} from '../../shared/relay'
import {
  RelayConnection,
  type RelaySocket,
} from '../../electron/relayConnection'
import type { RelayConnectionConfig } from '../../shared/relay'

class FakeRelaySocket implements RelaySocket {
  readyState = 0
  readonly sent: string[] = []
  closed = false
  terminated = false
  private openListener: (() => void) | null = null
  private messageListener: ((data: string) => void) | null = null
  private closeListener: ((code: number, reason: string) => void) | null = null
  private errorListener: ((error: Error) => void) | null = null
  private unexpectedListener: ((statusCode: number) => void) | null = null
  private pongListener: (() => void) | null = null

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  terminate(): void {
    this.terminated = true
    this.readyState = 3
  }

  onOpen(listener: () => void): void {
    this.openListener = listener
  }

  onMessage(listener: (data: string) => void): void {
    this.messageListener = listener
  }

  onClose(listener: (code: number, reason: string) => void): void {
    this.closeListener = listener
  }

  onError(listener: (error: Error) => void): void {
    this.errorListener = listener
  }

  onUnexpectedResponse(listener: (statusCode: number) => void): void {
    this.unexpectedListener = listener
  }

  onPong(listener: () => void): void {
    this.pongListener = listener
  }

  triggerOpen(): void {
    this.readyState = 1
    this.openListener?.()
  }

  triggerMessage(payload: unknown): void {
    this.messageListener?.(JSON.stringify(payload))
  }

  triggerClose(code = 1006): void {
    this.readyState = 3
    this.closeListener?.(code, '')
  }

  triggerError(): void {
    this.errorListener?.(new Error('boom'))
  }

  triggerUnexpectedResponse(statusCode: number): void {
    this.unexpectedListener?.(statusCode)
  }

  triggerPong(): void {
    this.pongListener?.()
  }
}

interface StatusEvent {
  status: RelayStatus
  errorKind: RelayErrorKind | null
}

function parseFrames(socket: FakeRelaySocket): Record<string, unknown>[] {
  return socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
}

function register(socket: FakeRelaySocket): void {
  socket.triggerOpen()
  const registerFrame = parseFrames(socket).find(
    (frame) => frame['action'] === 'device.register',
  )
  expect(registerFrame).toBeDefined()
  const requestId = registerFrame?.['requestId']
  expect(typeof requestId).toBe('string')
  socket.triggerMessage({
    action: 'device.register',
    requestId,
    ok: true,
    data: {
      deviceId: 'pc-device',
      deviceName: 'Test PC',
      capabilities: ['chat', 'media', 'motion'],
    },
  })
}

const activeConnections: RelayConnection[] = []

function createConnection(
  config: RelayConnectionConfig = {
    serverUrl: 'wss://relay.example.com',
    deviceToken: 'pc-token',
  },
): {
  connection: RelayConnection
  sockets: FakeRelaySocket[]
  statuses: StatusEvent[]
  envelopes: RelayEnvelope[]
} {
  const sockets: FakeRelaySocket[] = []
  const statuses: StatusEvent[] = []
  const envelopes: RelayEnvelope[] = []
  const connection = new RelayConnection({
    getConfig: () => config,
    onStatus: (status, errorKind) => {
      statuses.push({ status, errorKind })
    },
    onEnvelope: (envelope) => {
      envelopes.push(envelope)
    },
    createSocket: () => {
      const socket = new FakeRelaySocket()
      sockets.push(socket)
      return socket
    },
  })
  activeConnections.push(connection)
  return { connection, sockets, statuses, envelopes }
}

afterEach(() => {
  for (const connection of activeConnections.splice(0)) {
    try {
      connection.dispose()
    } catch {
      // Test cleanup must not mask the assertion.
    }
  }
  vi.useRealTimers()
})

describe('RelayConnection 状态机', () => {
  it('连接 → 注册 → 收到定向信封；app ping/pong 更新 RTT', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const { connection, sockets, statuses, envelopes } = createConnection()

    connection.start()
    expect(sockets).toHaveLength(1)
    expect(statuses.at(-1)?.status.state).toBe('connecting')

    const socket = sockets[0]
    register(socket)
    expect(connection.getStatus()).toMatchObject({
      state: 'registered',
      deviceId: 'pc-device',
      deviceName: 'Test PC',
    })
    expect(parseFrames(socket).some((frame) => frame['action'] === 'ping')).toBe(true)

    const pingFrame = parseFrames(socket).find((frame) => frame['action'] === 'ping')
    expect(pingFrame).toBeDefined()
    vi.advanceTimersByTime(25)
    socket.triggerMessage({
      action: 'pong',
      requestId: pingFrame?.['requestId'],
    })
    expect(connection.getStatus().rttMs).toBe(25)

    socket.triggerMessage({
      eventId: 'event-1',
      deviceId: 'phone-1',
      to: 'pc-device',
      type: 'chat.message',
      capability: 'chat',
      payload: { text: '你好' },
      timestamp: 1_700_000_000_000,
      sequence: 1,
      requiresAck: true,
    })
    expect(envelopes).toHaveLength(1)
    expect(envelopes[0]).toMatchObject({
      eventId: 'event-1',
      deviceId: 'phone-1',
    })

    socket.triggerMessage({
      eventId: 'event-2',
      deviceId: 'phone-1',
      to: 'someone-else',
      type: 'chat.message',
      capability: 'chat',
      payload: { text: '不要转发' },
      timestamp: 1_700_000_000_000,
      sequence: 2,
      requiresAck: true,
    })
    expect(envelopes).toHaveLength(1)
  })

  it('断线后按 1/2/4…30s 退避，重试 10 次耗尽后停止', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const { connection, sockets, statuses } = createConnection()

    connection.start()
    sockets[0]?.triggerClose(1006)
    expect(statuses.at(-1)?.status).toMatchObject({
      state: 'connecting',
      retryCount: 1,
      nextRetryAt: 1_700_000_001_000,
    })
    expect(statuses.at(-1)?.errorKind).toBe('network')

    for (let retry = 1; retry <= 10; retry += 1) {
      await vi.advanceTimersByTimeAsync(RELAY_RETRY_DELAYS_MS[retry - 1] ?? 30_000)
      expect(sockets).toHaveLength(retry + 1)
      expect(statuses.at(-1)?.status).toMatchObject({
        state: 'connecting',
        retryCount: retry,
      })
      expect(statuses.at(-1)?.status.nextRetryAt).toBeUndefined()
      sockets[retry]?.triggerClose(1006)
      if (retry < 10) {
        expect(statuses.at(-1)?.status).toMatchObject({
          state: 'connecting',
          retryCount: retry + 1,
        })
      }
    }

    expect(statuses.at(-1)?.status).toMatchObject({
      state: 'error',
      retryCount: 10,
    })
    expect(statuses.at(-1)?.errorKind).toBe('retry_exhausted')
    expect(statuses.at(-1)?.status.lastError).toContain('上限')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sockets).toHaveLength(11)
  })

  it('HTTP 401 → unauthorized/error 且不自动重试', async () => {
    vi.useFakeTimers()
    const { connection, sockets, statuses } = createConnection()
    connection.start()
    sockets[0]?.triggerUnexpectedResponse(401)
    expect(statuses.at(-1)?.status).toMatchObject({
      state: 'error',
      lastError: 'Token 无效或已撤销',
    })
    expect(statuses.at(-1)?.errorKind).toBe('unauthorized')
    expect(sockets[0]?.terminated).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sockets).toHaveLength(1)
  })

  it('关闭码 4003 → revoked/error 且不重试；register error 也不重试', () => {
    vi.useFakeTimers()
    const revoked = createConnection()
    revoked.connection.start()
    register(revoked.sockets[0])
    revoked.sockets[0].triggerClose(4003)
    expect(revoked.statuses.at(-1)?.status).toMatchObject({
      state: 'error',
      lastError: 'Token 已撤销，请在服务器 CLI 重新生成',
    })
    expect(revoked.statuses.at(-1)?.errorKind).toBe('revoked')
    vi.advanceTimersByTime(30_000)
    expect(revoked.sockets).toHaveLength(1)

    const registerFailed = createConnection()
    registerFailed.connection.start()
    const socket = registerFailed.sockets[0]
    socket.triggerOpen()
    const registerFrame = parseFrames(socket).find(
      (frame) => frame['action'] === 'device.register',
    )
    socket.triggerMessage({
      action: 'error',
      requestId: registerFrame?.['requestId'],
      ok: false,
      error: { code: 'INVALID_FRAME', message: '注册字段不合法' },
    })
    expect(registerFailed.statuses.at(-1)?.status.state).toBe('error')
    expect(registerFailed.statuses.at(-1)?.status.lastError).toBe('注册字段不合法')
    expect(registerFailed.statuses.at(-1)?.errorKind).toBe('register')
  })

  it('sendMessage 等待服务器 control 结果；错误结果转为 ok=false', async () => {
    vi.useFakeTimers()
    const { connection, sockets, envelopes } = createConnection()
    connection.start()
    const socket = sockets[0]
    register(socket)
    expect(envelopes).toHaveLength(0)

    const request: RelayOutboundMessage = {
      toDeviceId: 'phone-1',
      type: 'chat.reply',
      capability: 'chat',
      payload: { text: '你好', replyTo: 'event-1' },
    }
    const success = connection.sendMessage(request)
    const routeFrame = parseFrames(socket).find(
      (frame) => frame['action'] === 'message.route',
    )
    expect(routeFrame).toMatchObject({
      to: 'phone-1',
      type: 'chat.reply',
      capability: 'chat',
      payload: { text: '你好', replyTo: 'event-1' },
      requiresAck: false,
    })
    socket.triggerMessage({
      action: 'message.route',
      requestId: routeFrame?.['requestId'],
      ok: true,
      data: { delivery: 'online' },
    })
    await expect(success).resolves.toEqual({ ok: true, message: '已发送' })

    const failure = connection.sendMessage(request)
    const failureFrame = parseFrames(socket).filter(
      (frame) => frame['action'] === 'message.route',
    )[1]
    socket.triggerMessage({
      action: 'error',
      requestId: failureFrame?.['requestId'],
      ok: false,
      error: { code: 'TARGET_NOT_FOUND', message: '目标设备不存在' },
    })
    await expect(failure).resolves.toEqual({
      ok: false,
      message: '目标设备不存在',
    })
  })

  it('dispose 拒绝未完成的 send-message Promise、清空状态，重复 dispose 不抛错且不再 emit', async () => {
    vi.useFakeTimers()
    const { connection, sockets, statuses, envelopes } = createConnection()
    connection.start()
    const socket = sockets[0]
    register(socket)
    const beforeDispose = statuses.length
    const pending = connection.sendMessage({
      toDeviceId: 'phone-1',
      type: 'chat.reply',
      capability: 'chat',
      payload: { text: '等你', replyTo: 'event-1' },
    })
    const pendingSecond = connection.sendMessage({
      toDeviceId: 'phone-1',
      type: 'chat.receipt',
      capability: 'chat',
      payload: { summary: '回执', replyTo: 'event-2', ok: true },
    })

    expect(() => {
      connection.dispose()
    }).not.toThrow()
    await expect(pending).rejects.toThrow('中继连接正在关闭')
    await expect(pendingSecond).rejects.toThrow('中继连接正在关闭')
    expect(() => {
      connection.dispose()
    }).not.toThrow()
    expect(connection.isDisposed()).toBe(true)
    expect(connection.getStatus().state).not.toBe('registered')
    expect(connection.getStatus().state).toBe('disconnected')
    expect(socket.terminated).toBe(true)

    socket.triggerMessage({
      eventId: 'event-after',
      deviceId: 'phone-1',
      to: 'pc-device',
      type: 'chat.message',
      capability: 'chat',
      payload: { text: 'dispose 后' },
      timestamp: 1_700_000_000_000,
      sequence: 1,
      requiresAck: true,
    })
    vi.advanceTimersByTime(60_000)
    expect(statuses).toHaveLength(beforeDispose)
    expect(envelopes).toHaveLength(0)
    expect(connection.getLifecycleSnapshot()).toMatchObject({
      socketActive: false,
      retrying: false,
      pendingRequests: 0,
    })
  })
})
