// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTINGS_STORAGE_KEY, loadStoredSettings } from '../src/storage/settingsStore'
import { getBrowserStorage } from '../src/storage/browserStorage'
import { NativeTokenStore } from '../src/native/secureTokenStore'
import type {
  MobileNativeBridge,
  NativeActionResult,
  NativePermissionState,
  NativeRuntimeInfo,
} from '../src/native/types'
import { TOKEN_STORAGE_KEYS } from '../src/storage/tokenStore'

const managerState = vi.hoisted(() => ({
  connectCalls: 0,
}))

vi.mock('../src/transport/connectionManager', () => {
  class FakeConnectionManager {
    getStatus() {
      return { kind: null, state: 'offline' }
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

function info(): NativeRuntimeInfo {
  const direct = {
    supported: true,
    mode: 'direct' as const,
    permission: 'granted' as const,
  }
  const system = {
    supported: true,
    mode: 'system_ui' as const,
    permission: 'not_required' as const,
  }
  return {
    platform: 'android',
    nativeShell: true,
    capabilities: {
      notifications: direct,
      scanner: direct,
      sms: system,
      alarm: system,
      calendar: system,
    },
  }
}

function makeBridge(scanResult: Awaited<ReturnType<MobileNativeBridge['scanQr']>>) {
  const bridge: MobileNativeBridge = {
    nativeShell: true,
    getRuntimeInfo: vi.fn(async () => info()),
    requestPermission: vi.fn(
      async (): Promise<NativePermissionState> => 'granted',
    ),
    getToken: vi.fn(async () => null),
    setToken: vi.fn(async () => undefined),
    clearToken: vi.fn(async () => undefined),
    clearAllTokens: vi.fn(async () => undefined),
    showNotification: vi.fn(async (): Promise<NativeActionResult> => ({
      ok: true,
      outcome: 'completed',
    })),
    scanQr: vi.fn(async () => scanResult),
    sendSms: vi.fn(
      async (): Promise<NativeActionResult> => ({
        ok: true,
        outcome: 'opened_system_ui',
      }),
    ),
    setAlarm: vi.fn(
      async (): Promise<NativeActionResult> => ({
        ok: true,
        outcome: 'opened_system_ui',
      }),
    ),
    addCalendarEvent: vi.fn(
      async (): Promise<NativeActionResult> => ({
        ok: true,
        outcome: 'opened_system_ui',
      }),
    ),
    openAppSettings: vi.fn(
      async (): Promise<NativeActionResult> => ({
        ok: true,
        outcome: 'opened_system_ui',
      }),
    ),
  }
  const storage = getBrowserStorage()
  return {
    bridge,
    runtime: {
      nativeShell: true,
      bridge,
      storage,
      tokenStore: new NativeTokenStore({ lan: null, relay: null }, bridge),
    },
  }
}

beforeEach(() => {
  window.localStorage.clear()
  managerState.connectCalls = 0
  window.history.replaceState(null, '', '/')
})

describe('App 原生扫码配对', () => {
  it('合法二维码只保存 LAN 地址与固定 Token 键，并触发连接', async () => {
    const { bridge, runtime } = makeBridge({
      ok: true,
      text: 'http://192.168.1.10:8080/?token=123456',
    })
    render(<App runtime={runtime} />)
    fireEvent.click(await screen.findByRole('button', { name: '扫码连接 PC' }))
    await waitFor(() => {
      expect(managerState.connectCalls).toBe(1)
    })
    expect(bridge.scanQr).toHaveBeenCalledTimes(1)
    expect(bridge.setToken).toHaveBeenCalledWith('lan', '123456')
    expect(loadStoredSettings(runtime.storage).lanBaseUrl).toBe(
      'http://192.168.1.10:8080',
    )
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEYS.lan)).toBeNull()
    expect(window.localStorage.getItem(TOKEN_STORAGE_KEYS.relay)).toBeNull()
    expect(
      window.localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '',
    ).not.toContain('123456')
  })

  it('非 LAN 配对 URL 或 6 位 Token 非法时不保存、不连接', async () => {
    for (const { text, message } of [
      {
        text: 'not-a-pairing-url',
        message: '二维码内容不是有效的 LAN 配对地址',
      },
      {
        text: 'http://192.168.1.10:8080/?token=12345',
        message: '二维码中的 LAN Token 无效',
      },
      {
        text: 'http://192.168.1.10:8080/path?token=123456',
        message: '二维码不是 LAN 配对地址',
      },
    ]) {
      window.localStorage.clear()
      managerState.connectCalls = 0
      const { bridge, runtime } = makeBridge({ ok: true, text })
      const { unmount } = render(<App runtime={runtime} />)
      fireEvent.click(
        await screen.findByRole('button', { name: '扫码连接 PC' }),
      )
      await screen.findByText(message)
      expect(bridge.setToken).not.toHaveBeenCalled()
      expect(loadStoredSettings(runtime.storage).lanBaseUrl).toBe('')
      expect(managerState.connectCalls).toBe(0)
      unmount()
    }
  })
})
