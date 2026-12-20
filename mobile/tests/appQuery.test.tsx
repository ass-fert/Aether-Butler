// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../src/storage/settingsStore'
import { TOKEN_STORAGE_KEYS } from '../src/storage/tokenStore'

const managerState = vi.hoisted(() => ({
  instances: 0,
  connectCalls: 0,
  sendChatCalls: 0,
  status: { kind: null, state: 'offline' } as {
    kind: 'lan' | 'relay' | null
    state: 'offline' | 'connecting' | 'connected' | 'reconnecting' | 'error'
  },
}))

vi.mock('../src/transport/connectionManager', () => {
  class FakeConnectionManager {
    constructor() {
      managerState.instances += 1
    }

    getStatus() {
      return managerState.status
    }

    onStatus() {
      return () => undefined
    }

    onMessage() {
      return () => undefined
    }

    async connect(): Promise<void> {
      managerState.connectCalls += 1
    }

    async disconnect(): Promise<void> {
      return undefined
    }

    async sendChat() {
      managerState.sendChatCalls += 1
      return { ok: false as const, message: '尚未连接' }
    }

    async sendMedia() {
      return { ok: false as const, message: '尚未连接' }
    }

    async sendMotion() {
      return { ok: false as const, message: '尚未连接' }
    }

    dispose(): void {
      return undefined
    }
  }
  return { ConnectionManager: FakeConnectionManager }
})

import App from '../src/App'

beforeEach(() => {
  window.localStorage.clear()
  managerState.instances = 0
  managerState.connectCalls = 0
  managerState.sendChatCalls = 0
  managerState.status = { kind: null, state: 'offline' }
  window.history.replaceState(null, '', '/?token=123456')
})

describe('App LAN 扫码与自动连接', () => {
  it('读取查询 Token 后立即清除 query，只保存固定 Token 键，自动连接一次，无 apiKey 键', async () => {
    const origin = window.location.origin
    render(<App />)

    await waitFor(() => {
      expect(window.location.search).toBe('')
    })
    expect(managerState.connectCalls).toBe(1)
    expect(managerState.instances).toBeGreaterThan(0)
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEYS.lan)).toBe('123456')
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEYS.relay)).toBeNull()
    expect(Object.keys(window.localStorage).some((key) => /api[-_]?key/i.test(key))).toBe(
      false,
    )
    const settingsRaw = window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? ''
    const settings = JSON.parse(settingsRaw) as { lanBaseUrl: string }
    expect(settings.lanBaseUrl).toBe(origin)
    expect(settingsRaw).not.toContain('123456')

    await screen.findByLabelText('6 位 LAN Token')
    expect((screen.getByLabelText('6 位 LAN Token') as HTMLInputElement).value).toBe(
      '123456',
    )
    await waitFor(() => {
      expect(managerState.connectCalls).toBe(1)
    })
    expect(managerState.sendChatCalls).toBe(0)
  })

  it('中继已连接但缺少 PC 设备 ID 时，输入/发送禁用并显示提示', async () => {
    window.history.replaceState(null, '', '/')
    managerState.status = { kind: 'relay', state: 'connected' }
    window.localStorage.setItem(
      'ai-butler.mobile.settings',
      JSON.stringify({
        lanBaseUrl: '',
        relayServerUrl: 'wss://relay.example.com',
        relayPcDeviceId: '',
      }),
    )
    window.localStorage.setItem('ai-butler.mobile.token.relay', 'phone-token')

    render(<App />)
    const input = await screen.findByLabelText('聊天消息')
    await waitFor(() => {
      expect((input as HTMLInputElement).disabled).toBe(true)
    })
    expect(
      (screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(document.body.textContent).toContain('缺少 PC 设备 ID')
    expect(screen.getByText(/允许注册连接，但发送按钮会禁用/)).toBeTruthy()
  })
})
