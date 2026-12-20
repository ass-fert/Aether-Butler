// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ButlerApi } from '../../shared/ipc'
import { SettingsSearchProvider } from '@/components/settings/SettingsSearchContext'
import RelaySection from '@/components/settings/sections/RelaySection'

const statusState = vi.hoisted(() => ({
  current: { state: 'registered', deviceId: 'pc-device-1234567890' } as Record<
    string,
    unknown
  >,
}))

const api = {
  onRelayStatus: vi.fn(() => () => undefined),
  getRelayConfig: vi.fn(async () => ({
    serverUrl: 'wss://relay.example.com',
    deviceTokenConfigured: true,
    deviceName: 'My PC',
    autoConnect: false,
  })),
  getRelayStatus: vi.fn(async () => statusState.current),
  setRelayConfig: vi.fn(),
  connectRelay: vi.fn(),
  disconnectRelay: vi.fn(),
}

beforeEach(() => {
  statusState.current = {
    state: 'registered',
    deviceId: 'pc-device-1234567890',
  }
  Object.defineProperty(window, 'electronAPI', {
    value: api as unknown as ButlerApi,
    configurable: true,
  })
  const writeText = vi.fn(async () => undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

afterEach(() => {
  Reflect.deleteProperty(window, 'electronAPI')
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('PC 服务器中继设备 ID 展示', () => {
  it('registered 显示完整 deviceId、复制按钮和手机端提示', async () => {
    render(
      <SettingsSearchProvider query="" matchedFieldIds={new Set<string>()}>
        <RelaySection active={true} />
      </SettingsSearchProvider>,
    )

    await screen.findByText('设备 ID：pc-device-1234567890')
    expect(screen.getByText('手机端中继配置需填写此设备 ID。')).toBeTruthy()
    const copy = screen.getByRole('button', { name: '复制 PC 设备 ID' })
    fireEvent.click(copy)
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        'pc-device-1234567890',
      )
    })
  })

  it('未注册时显示“连接后可获得设备 ID”', async () => {
    statusState.current = { state: 'disconnected' }
    render(
      <SettingsSearchProvider query="" matchedFieldIds={new Set<string>()}>
        <RelaySection active={true} />
      </SettingsSearchProvider>,
    )

    await screen.findByText('连接后可获得设备 ID')
    expect(screen.getByText('手机端中继配置需填写此设备 ID。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '复制 PC 设备 ID' })).toBeNull()
  })
})
