import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobileConfig } from '../src/core/config'
import { ConnectionManager } from '../src/transport/connectionManager'
import type {
  IncomingMessage,
  MobileMediaAction,
  MobileTransport,
  SendResult,
  TransportStatus,
} from '../src/transport/types'

class FakeTransport implements MobileTransport {
  readonly kind: 'lan' | 'relay'
  connectImpl: () => Promise<void> = async () => undefined
  disconnectImpl: () => Promise<void> = async () => undefined
  sendResult: SendResult = { ok: true }
  connectCalls = 0
  disconnectCalls = 0
  sendChatCalls = 0
  sendMediaCalls = 0
  sendMotionCalls = 0
  private readonly messageListeners = new Set<(message: IncomingMessage) => void>()
  private readonly statusListeners = new Set<(status: TransportStatus) => void>()

  constructor(
    kind: 'lan' | 'relay',
    private readonly events: string[],
  ) {
    this.kind = kind
  }

  async connect(): Promise<void> {
    this.connectCalls += 1
    this.events.push(`${this.kind}:connect`)
    await this.connectImpl()
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1
    this.events.push(`${this.kind}:disconnect`)
    await this.disconnectImpl()
  }

  async sendChat(): Promise<SendResult> {
    this.sendChatCalls += 1
    return this.sendResult
  }

  async sendMedia(_action: MobileMediaAction): Promise<SendResult> {
    this.sendMediaCalls += 1
    return this.sendResult
  }

  async sendMotion(): Promise<SendResult> {
    this.sendMotionCalls += 1
    return this.sendResult
  }

  async sendSyncPull(): Promise<SendResult> {
    return this.sendResult
  }

  async sendSyncWrite(): Promise<SendResult> {
    return this.sendResult
  }

  onMessage(listener: (message: IncomingMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  emitMessage(message: IncomingMessage): void {
    for (const listener of this.messageListeners) {
      listener(message)
    }
  }

  emitStatus(status: TransportStatus): void {
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}

const LAN_CONFIG = { baseUrl: 'http://192.168.1.10:8080', token: '123456' }
const RELAY_CONFIG = {
  serverUrl: 'wss://relay.example.com',
  deviceToken: 'phone-token',
  pcDeviceId: 'pc-device-1',
}

interface Harness {
  manager: ConnectionManager
  created: FakeTransport[]
  events: string[]
  statuses: TransportStatus[]
  messages: Array<IncomingMessage & { channel: 'lan' | 'relay' }>
  setConfig: (config: MobileConfig) => void
  setConnectImpl: (impl: () => Promise<void>) => void
  setConnectImplFor: (
    impl: (kind: 'lan' | 'relay') => Promise<void>,
  ) => void
}

function createHarness(initial: MobileConfig): Harness {
  let config = initial
  let connectImpl: (kind: 'lan' | 'relay') => Promise<void> = async () =>
    undefined
  const events: string[] = []
  const created: FakeTransport[] = []
  const statuses: TransportStatus[] = []
  const messages: Array<IncomingMessage & { channel: 'lan' | 'relay' }> = []
  const manager = new ConnectionManager({
    getConfig: () => config,
    createTransport: (candidate) => {
      const transport = new FakeTransport(candidate.kind, events)
      transport.connectImpl = () => connectImpl(candidate.kind)
      created.push(transport)
      return transport
    },
  })
  manager.onStatus((status) => {
    statuses.push(status)
  })
  manager.onMessage((message) => {
    messages.push(message)
  })
  return {
    manager,
    created,
    events,
    statuses,
    messages,
    setConfig: (next) => {
      config = next
    },
    setConnectImpl: (impl) => {
      connectImpl = () => impl()
    },
    setConnectImplFor: (impl) => {
      connectImpl = impl
    },
  }
}

const managers: ConnectionManager[] = []

function track(harness: Harness): Harness {
  managers.push(harness.manager)
  return harness
}

afterEach(() => {
  for (const manager of managers.splice(0)) {
    manager.dispose()
  }
  vi.useRealTimers()
})

describe('ConnectionManager 选择与切换', () => {
  it('LAN 优先；LAN 失败后按顺序回退中继，且旧 Transport 先关闭', async () => {
    const harness = track(
      createHarness({ lan: LAN_CONFIG, relay: RELAY_CONFIG }),
    )
    harness.setConnectImplFor(async (kind) => {
      if (kind === 'lan') {
        throw new Error('lan down')
      }
    })
    await harness.manager.connect()
    expect(harness.created.map((item) => item.kind)).toEqual(['lan', 'relay'])
    expect(harness.events.indexOf('lan:disconnect')).toBeLessThan(
      harness.events.indexOf('relay:connect'),
    )
    expect(harness.manager.getStatus()).toMatchObject({
      kind: 'relay',
      state: 'connected',
    })
  })

  it('两个候选都失败时进入 offline，不自动重试', async () => {
    const harness = track(
      createHarness({ lan: LAN_CONFIG, relay: RELAY_CONFIG }),
    )
    harness.setConnectImpl(async () => {
      throw new Error('down')
    })
    await expect(harness.manager.connect()).rejects.toThrow('down')
    expect(harness.manager.getStatus().state).toBe('offline')
    expect(harness.created).toHaveLength(2)
    vi.useFakeTimers()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.created).toHaveLength(2)
  })

  it('切换时等待旧 Transport 关闭；旧事件被 generation 丢弃；只通过活跃通道发送', async () => {
    const harness = track(createHarness({ lan: LAN_CONFIG }))
    await harness.manager.connect()
    await Promise.resolve()
    const lanTransport = harness.created[0]
    expect(lanTransport).toBeDefined()
    const deferred: { release: (() => void) | null } = { release: null }
    lanTransport.disconnectImpl = () =>
      new Promise<void>((resolve) => {
        deferred.release = resolve
      })
    expect(
      await harness.manager.sendChat('一次', 'evt-1'),
    ).toEqual({ ok: true })
    expect(lanTransport.sendChatCalls).toBe(1)
    harness.setConfig({ relay: RELAY_CONFIG })
    const switching = harness.manager.connect()
    expect(harness.events).toContain('lan:disconnect')
    expect(harness.events).not.toContain('relay:connect')
    expect(harness.created).toHaveLength(1)
    deferred.release?.()
    await switching
    expect(harness.created).toHaveLength(2)
    expect(harness.created[1]?.kind).toBe('relay')
    expect(harness.manager.getStatus()).toMatchObject({
      kind: 'relay',
      state: 'connected',
    })

    lanTransport.emitMessage({ kind: 'assistant', text: '旧通道迟到' })
    lanTransport.emitStatus({ kind: 'lan', state: 'offline' })
    expect(harness.messages).toHaveLength(0)
    expect(harness.manager.getStatus().state).toBe('connected')
    await harness.manager.sendChat('二次', 'evt-2')
    expect(harness.created[1]?.sendChatCalls).toBe(1)
    expect(lanTransport.sendChatCalls).toBe(1)
  })

  it('未连接发送返回 ok=false，不追加任何消息，也不实例化 Transport', async () => {
    const harness = track(createHarness({ lan: LAN_CONFIG }))
    expect(await harness.manager.sendChat('离线消息', 'evt-1')).toMatchObject({
      ok: false,
    })
    expect(await harness.manager.sendMedia('toggle', 'evt-2')).toMatchObject({
      ok: false,
    })
    expect(await harness.manager.sendMotion('Happy', 'evt-3')).toMatchObject({
      ok: false,
    })
    expect(harness.created).toHaveLength(0)
    expect(harness.messages).toHaveLength(0)
  })

  it('入站消息由 manager 附加 channel；回复目标只在同通道内匹配', async () => {
    const harness = track(createHarness({ lan: LAN_CONFIG }))
    await harness.manager.connect()
    harness.created[0]?.emitMessage({
      kind: 'receipt',
      summary: '记好了',
      ok: true,
      replyTo: 'evt-1',
    })
    expect(harness.messages).toEqual([
      {
        kind: 'receipt',
        summary: '记好了',
        ok: true,
        replyTo: 'evt-1',
        channel: 'lan',
      },
    ])
  })

  it('dispose 关闭活跃 Transport、清监听，之后旧事件不再产生消息或状态', async () => {
    const harness = track(createHarness({ lan: LAN_CONFIG }))
    await harness.manager.connect()
    const active = harness.created[0]
    expect(active).toBeDefined()
    const statusCount = harness.statuses.length
    expect(() => {
      harness.manager.dispose()
    }).not.toThrow()
    expect(active?.disconnectCalls).toBe(1)
    active?.emitMessage({ kind: 'assistant', text: 'dispose 之后' })
    active?.emitStatus({ kind: 'lan', state: 'offline' })
    expect(harness.messages).toHaveLength(0)
    expect(harness.statuses).toHaveLength(statusCount)
    expect(() => {
      harness.manager.dispose()
    }).not.toThrow()
    expect(active?.disconnectCalls).toBe(1)
  })

  it('断线后按 1/2/4/8/16/30×5 重试，10 次失败后 offline；4003 不重试', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const harness = track(createHarness({ lan: LAN_CONFIG }))
    await harness.manager.connect()
    const active = harness.created[0]
    expect(active).toBeDefined()
    active.emitStatus({ kind: 'lan', state: 'offline', message: '断了' })
    expect(harness.manager.getStatus()).toMatchObject({
      state: 'reconnecting',
      retryCount: 1,
      nextRetryAt: 1_700_000_001_000,
    })
    harness.setConnectImpl(async () => {
      throw new Error('仍不可用')
    })
    for (let retry = 1; retry <= 10; retry += 1) {
      const delays = [
        1_000, 2_000, 4_000, 8_000, 16_000,
        30_000, 30_000, 30_000, 30_000, 30_000,
      ]
      await vi.advanceTimersByTimeAsync(delays[retry - 1] ?? 30_000)
      if (retry < 10) {
        expect(harness.manager.getStatus().retryCount).toBe(retry + 1)
      }
    }
    expect(harness.manager.getStatus()).toMatchObject({
      state: 'offline',
      retryCount: 10,
    })
    expect(harness.manager.getStatus().message).toContain('上限')
    const countAfterExhausted = harness.created.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(harness.created).toHaveLength(countAfterExhausted)

    vi.useFakeTimers()
    const fatalHarness = track(createHarness({ relay: RELAY_CONFIG }))
    await fatalHarness.manager.connect()
    const relay = fatalHarness.created[0]
    relay?.emitStatus({
      kind: 'relay',
      state: 'error',
      message: 'Token 已撤销，请在服务器 CLI 重新生成',
      fatal: true,
    })
    expect(fatalHarness.manager.getStatus()).toMatchObject({
      state: 'error',
      fatal: true,
    })
    const countBeforeWait = fatalHarness.created.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fatalHarness.created).toHaveLength(countBeforeWait)
  })
})
