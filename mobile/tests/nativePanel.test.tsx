// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import NativePanel from '../src/components/NativePanel'
import type {
  MobileNativeBridge,
  NativeActionResult,
  NativeCapabilityInfo,
  NativePermissionState,
  NativeRuntimeInfo,
  NativeScanResult,
} from '../src/native/types'
import { createWebNativeBridge } from '../src/native/webBridge'

function capability(
  overrides: Partial<NativeCapabilityInfo> = {},
): NativeCapabilityInfo {
  return {
    supported: true,
    mode: 'direct',
    permission: 'granted',
    ...overrides,
  }
}

function makeInfo(
  notifications: Partial<NativeCapabilityInfo> = {},
  scanner: Partial<NativeCapabilityInfo> = {},
): NativeRuntimeInfo {
  return {
    platform: 'android',
    nativeShell: true,
    capabilities: {
      notifications: capability(notifications),
      scanner: capability(scanner),
      sms: capability({ mode: 'system_ui', permission: 'not_required' }),
      alarm: capability({ mode: 'system_ui', permission: 'not_required' }),
      calendar: capability({ mode: 'system_ui', permission: 'not_required' }),
    },
  }
}

function makeBridge(info: NativeRuntimeInfo) {
  const ok: NativeActionResult = { ok: true, outcome: 'opened_system_ui' }
  const bridge: MobileNativeBridge = {
    nativeShell: true,
    getRuntimeInfo: vi.fn(async () => info),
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
    scanQr: vi.fn(
      async (): Promise<NativeScanResult> => ({ ok: true, text: 'x' }),
    ),
    sendSms: vi.fn(async () => ok),
    setAlarm: vi.fn(async () => ok),
    addCalendarEvent: vi.fn(async () => ok),
    openAppSettings: vi.fn(async () => ok),
  }
  return bridge
}

describe('Android 原生能力面板', () => {
  it('展示 supported/mode/permission、通知限制和去系统设置入口', async () => {
    const bridge = makeBridge(makeInfo({}, { permission: 'denied' }))
    render(<NativePanel bridge={bridge} />)
    await screen.findByRole('heading', { name: '本地通知' })
    const body = document.body.textContent ?? ''
    expect(body).toContain('支持：是')
    expect(body).toContain('模式：system_ui')
    expect(body).toContain('权限：not_required')
    expect(body).toContain('通知限制')
    expect(body).toMatch(/Batch J\s*不使用 FCM 或前台服务保活/)
    const settings = screen.getAllByRole('button', { name: '去系统设置' })
    expect(settings.length).toBeGreaterThan(0)
    fireEvent.click(settings[0] as HTMLElement)
    await waitFor(() => {
      expect(bridge.openAppSettings).toHaveBeenCalled()
    })
  })

  it('通知权限被拒绝时给出可读提示；授权后测试通知可发送', async () => {
    const bridge = makeBridge(makeInfo({ permission: 'prompt' }))
    bridge.requestPermission = vi.fn(
      async (): Promise<NativePermissionState> => 'denied',
    )
    const { rerender } = render(<NativePanel bridge={bridge} />)
    await screen.findByRole('heading', { name: '本地通知' })
    fireEvent.click(screen.getByRole('button', { name: '请求权限' }))
    await screen.findByText('通知权限被拒绝，消息仍会显示在应用内；可点击“去系统设置”开启。')
    expect(bridge.requestPermission).toHaveBeenCalledWith('notifications')

    bridge.requestPermission = vi.fn(
      async (): Promise<NativePermissionState> => 'granted',
    )
    bridge.getRuntimeInfo = vi.fn(async () => makeInfo({ permission: 'granted' }))
    rerender(<NativePanel bridge={bridge} />)
    fireEvent.click(screen.getByRole('button', { name: '发送测试通知' }))
    await waitFor(() => {
      expect(bridge.showNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'AI 管家',
          body: '这是一条 Android 本地通知测试',
        }),
      )
    })
  })

  it('打开系统短信后明确提示需在系统界面确认', async () => {
    const bridge = makeBridge(makeInfo())
    render(<NativePanel bridge={bridge} />)
    await screen.findByRole('heading', { name: '本地通知' })
    fireEvent.change(screen.getByLabelText('收件人'), {
      target: { value: '10086' },
    })
    fireEvent.change(screen.getByLabelText('短信内容'), {
      target: { value: '你好' },
    })
    fireEvent.click(screen.getByRole('button', { name: '打开短信' }))
    await screen.findByText('已打开系统短信，请在系统界面确认发送')
    expect(bridge.sendSms).toHaveBeenCalledWith({ to: '10086', text: '你好' })
  })

  it('Web bridge 不渲染原生面板', () => {
    const { container } = render(
      <NativePanel bridge={createWebNativeBridge()} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
