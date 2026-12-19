// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ButlerApi } from '../../shared/ipc'
import { SettingsSearchProvider } from '@/components/settings/SettingsSearchContext'
import RelaySection from '@/components/settings/sections/RelaySection'

const setRelayConfig = vi.fn(async () => ({
  ok: true,
  message: '已保存，可点击测试并连接',
  config: {
    serverUrl: 'wss://relay.example.com',
    deviceTokenConfigured: true,
    deviceName: 'My PC',
    autoConnect: false,
  },
}))

const api = {
  getRelayConfig: vi.fn(async () => ({
    serverUrl: 'wss://relay.example.com',
    deviceTokenConfigured: false,
    deviceName: '',
    autoConnect: false,
  })),
  getRelayStatus: vi.fn(async () => ({ state: 'disconnected' as const })),
  onRelayStatus: vi.fn(() => () => undefined),
  setRelayConfig,
  connectRelay: vi.fn(async () => ({
    ok: true,
    message: '正在连接',
    status: { state: 'connecting' as const },
  })),
  disconnectRelay: vi.fn(async () => ({ state: 'disconnected' as const })),
}

beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    value: api as unknown as ButlerApi,
    configurable: true,
  })
})

afterEach(() => {
  Reflect.deleteProperty(window, 'electronAPI')
})

describe('服务器中继设置区块', () => {
  it('保存 Token 后清空输入、显示已配置，并提示可点击测试并连接', async () => {
    render(
      <SettingsSearchProvider query="" matchedFieldIds={new Set<string>()}>
        <RelaySection active={true} />
      </SettingsSearchProvider>,
    )

    const tokenInput = await screen.findByLabelText('设备 Token')
    expect(screen.getByText('未配置')).toBeTruthy()
    fireEvent.change(tokenInput, { target: { value: 'pc-secret-token' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(setRelayConfig).toHaveBeenCalledWith({
        serverUrl: 'wss://relay.example.com',
        deviceName: '',
        autoConnect: false,
        deviceToken: 'pc-secret-token',
      })
    })
    await waitFor(() => {
      expect((tokenInput as HTMLInputElement).value).toBe('')
    })
    expect(screen.getByText('已配置')).toBeTruthy()
    expect(screen.getByText('已保存，可点击测试并连接')).toBeTruthy()
    expect(document.body.textContent).not.toContain('pc-secret-token')
  })
})
