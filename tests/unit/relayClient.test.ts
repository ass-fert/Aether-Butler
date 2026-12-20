import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RelayErrorKind, RelayStatus } from '../../shared/relay'

const mockState = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  lastSaved: null as Record<string, unknown> | null,
  startCalls: 0,
  stopCalls: 0,
  disposeCalls: 0,
  sends: [] as Array<{
    toDeviceId: string
    type: string
    capability: string | null
    payload: unknown
  }>,
  onStatus: null as
    | ((status: RelayStatus, errorKind: RelayErrorKind | null) => void)
    | null,
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: vi.fn(),
  },
}))

vi.mock('electron-log/main', () => ({
  default: {
    info: vi.fn(),
  },
}))

vi.mock('../../electron/secureStore', () => ({
  loadSecureConfig: () => mockState.stored,
  saveSecureConfig: (
    _fileName: string,
    data: Record<string, unknown>,
  ): void => {
    mockState.stored = data
    mockState.lastSaved = data
  },
  clearSecureConfig: (): void => {
    mockState.stored = null
  },
}))

vi.mock('../../electron/mediaSession', () => ({
  controlMedia: vi.fn(async () => ({ ok: true, message: '' })),
}))

vi.mock('../../electron/relayConnection', () => {
  interface FakeOptions {
    onStatus: (status: RelayStatus, errorKind: RelayErrorKind | null) => void
  }

  class FakeRelayConnection {
    private readonly options: FakeOptions

    constructor(options: FakeOptions) {
      this.options = options
      mockState.onStatus = options.onStatus
    }

    start(): void {
      mockState.startCalls += 1
      this.options.onStatus(
        {
          state: 'registered',
          deviceId: 'device-1',
          deviceName: 'Server PC',
        },
        null,
      )
    }

    stop(): void {
      mockState.stopCalls += 1
      this.options.onStatus({ state: 'disconnected' }, null)
    }

    dispose(): void {
      mockState.disposeCalls += 1
    }

    getLifecycleSnapshot(): {
      socketActive: boolean
      retrying: boolean
      pendingRequests: number
    } {
      return { socketActive: false, retrying: false, pendingRequests: 0 }
    }

    getLastErrorKind(): RelayErrorKind | null {
      return null
    }

    sendMessage(request: {
      toDeviceId: string
      type: string
      capability: string | null
      payload: unknown
    }): Promise<{ ok: boolean; message: string }> {
      mockState.sends.push(request)
      return Promise.resolve({ ok: true, message: '已发送' })
    }
  }

  return { RelayConnection: FakeRelayConnection }
})

type RelayClientModule = typeof import('../../electron/relayClient')

async function loadClient(
  stored: Record<string, unknown> | null,
): Promise<RelayClientModule> {
  mockState.stored = stored
  vi.resetModules()
  return import('../../electron/relayClient')
}

beforeEach(() => {
  vi.resetModules()
  mockState.stored = null
  mockState.lastSaved = null
  mockState.startCalls = 0
  mockState.stopCalls = 0
  mockState.disposeCalls = 0
  mockState.sends = []
  mockState.onStatus = null
})

describe('relayClient 服务编排', () => {
  it('初始注册使用服务端设备名；本地设备名优先；仅设备名变化不重连', async () => {
    const client = await loadClient({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'pc-token',
      deviceName: '',
      autoConnect: false,
    })
    client.initRelayFromDisk()
    const connected = client.connectRelay()
    expect(connected.ok).toBe(true)
    expect(client.getRelayStatus()).toMatchObject({
      state: 'registered',
      deviceId: 'device-1',
      deviceName: 'Server PC',
    })
    expect(mockState.startCalls).toBe(1)

    const saved = client.setRelayConfig({ deviceName: 'Local PC' })
    expect(saved.ok).toBe(true)
    expect(mockState.startCalls).toBe(1)
    expect(mockState.stopCalls).toBe(0)
    expect(client.getRelayStatus().deviceName).toBe('Local PC')
    expect(client.getRelayConfigView()).toMatchObject({
      deviceTokenConfigured: true,
      deviceName: 'Local PC',
    })
    const viewJson = JSON.stringify(client.getRelayConfigView())
    expect(viewJson).not.toContain('pc-token')
  })

  it('autoConnect=false 保存新 Token 提示测试并连接；clearDeviceToken 停连并 disabled', async () => {
    const client = await loadClient({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'old-token',
      deviceName: '',
      autoConnect: false,
    })
    client.initRelayFromDisk()
    expect(client.getRelayStatus().state).toBe('disconnected')

    const saved = client.setRelayConfig({ deviceToken: 'new-token' })
    expect(saved).toMatchObject({
      ok: true,
      message: '已保存，可点击测试并连接',
    })
    expect(saved.config?.deviceTokenConfigured).toBe(true)
    expect(mockState.stopCalls).toBe(1)
    expect(mockState.startCalls).toBe(0)
    expect(client.getRelayStatus().state).toBe('disconnected')

    const cleared = client.setRelayConfig({ clearDeviceToken: true })
    expect(cleared).toMatchObject({ ok: true, message: 'Token 已清除' })
    expect(cleared.config?.deviceTokenConfigured).toBe(false)
    expect(client.getRelayStatus().state).toBe('disabled')
    expect(client.getRelayConfigView().deviceTokenConfigured).toBe(false)
  })

  it('autoConnect=true 保存新 Token 会停止旧连接并重连', async () => {
    const client = await loadClient({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'old-token',
      deviceName: '',
      autoConnect: true,
    })
    client.initRelayFromDisk()
    expect(mockState.startCalls).toBe(1)
    const saved = client.setRelayConfig({ deviceToken: 'new-token' })
    expect(saved).toMatchObject({ ok: true, message: '已保存，正在连接' })
    expect(mockState.stopCalls).toBe(1)
    expect(mockState.startCalls).toBe(2)
    expect(client.getRelayStatus().state).toBe('registered')
  })

  it('dispose 后 get-status 不再是 registered，connect 提示应用正在退出，重复 dispose 不抛错', async () => {
    const client = await loadClient({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'pc-token',
      deviceName: '',
      autoConnect: true,
    })
    client.initRelayFromDisk()
    expect(client.getRelayStatus().state).toBe('registered')
    expect(mockState.disposeCalls).toBe(0)

    expect(() => {
      client.disposeRelayClient()
    }).not.toThrow()
    expect(mockState.disposeCalls).toBe(1)
    expect(client.getRelayStatus().state).toBe('disconnected')
    expect(client.getRelayStatus().state).not.toBe('registered')
    const connectResult = client.connectRelay()
    expect(connectResult).toMatchObject({
      ok: false,
      message: '应用正在退出',
    })
    expect(connectResult.status.state).toBe('disconnected')
    expect(() => {
      client.disposeRelayClient()
    }).not.toThrow()
    expect(mockState.disposeCalls).toBe(1)
  })

  it('PC 本地 dbOperation 成功后广播对应 domain 的 sync.changed', async () => {
    const client = await loadClient(null)
    client.notifyRelaySyncDbChange('add_task', { ok: true })
    client.notifyRelaySyncDbChange('delete_reminder', { ok: true })
    client.notifyRelaySyncDbChange('list_tasks', { ok: true })
    client.notifyRelaySyncDbChange('add_expense', { ok: false, error: '失败' })
    await Promise.resolve()
    expect(mockState.sends).toHaveLength(2)
    expect(mockState.sends[0]).toMatchObject({
      toDeviceId: 'broadcast',
      type: 'sync.changed',
      capability: 'sync',
      payload: { domain: 'task' },
    })
    expect(mockState.sends[1]).toMatchObject({
      toDeviceId: 'broadcast',
      type: 'sync.changed',
      capability: 'sync',
      payload: { domain: 'reminder' },
    })
  })
})
