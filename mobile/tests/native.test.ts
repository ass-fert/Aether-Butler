import { describe, expect, it, vi } from 'vitest'
import { parseLanPairingQr } from '../src/core/pairing'
import { nativeFailure } from '../src/native/errors'
import {
  normalizeNativeError,
  normalizeNativePermissionState,
} from '../src/native/errors'
import { createCapacitorNativeBridge } from '../src/native/nativeBridge'
import {
  nextPermissionAction,
  permissionLabel,
} from '../src/native/permissions'
import { NativeTokenStore } from '../src/native/secureTokenStore'
import type {
  NativeActionResult,
  NativeCapabilityInfo,
  NativeRuntimeInfo,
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

function runtimeInfo(): NativeRuntimeInfo {
  return {
    platform: 'android',
    nativeShell: true,
    capabilities: {
      notifications: capability(),
      scanner: capability(),
      sms: capability({ mode: 'system_ui', permission: 'not_required' }),
      alarm: capability({ mode: 'system_ui', permission: 'not_required' }),
      calendar: capability({ mode: 'system_ui', permission: 'not_required' }),
    },
  }
}

function createPlugin() {
  return {
    getRuntimeInfo: vi.fn(async () => runtimeInfo()),
    requestPermission: vi.fn(async () => ({ state: 'granted' })),
    getToken: vi.fn(async () => ({ value: null as string | null })),
    setToken: vi.fn(async () => undefined),
    clearToken: vi.fn(async () => undefined),
    clearAllTokens: vi.fn(async () => undefined),
    showNotification: vi.fn(
      async (): Promise<NativeActionResult> => ({
        ok: true,
        outcome: 'completed',
      }),
    ),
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
}

function createScanner() {
  return {
    scanBarcode: vi.fn(async () => ({
      ScanResult: 'http://192.168.1.10:8080/?token=123456',
    })),
  }
}

describe('Android NativeBridge 契约（mock 插件）', () => {
  it('runtime/permission/token 方法只转发固定契约', async () => {
    const plugin = createPlugin()
    const bridge = createCapacitorNativeBridge({ plugin })
    expect(bridge.nativeShell).toBe(true)
    expect(await bridge.getRuntimeInfo()).toEqual(runtimeInfo())

    expect(await bridge.requestPermission('camera')).toBe('granted')
    expect(plugin.requestPermission).toHaveBeenCalledWith({
      permission: 'camera',
    })
    expect(await bridge.requestPermission('sms')).toBe('not_required')
    expect(plugin.requestPermission).toHaveBeenCalledTimes(1)

    plugin.requestPermission.mockResolvedValueOnce({
      state: 'prompt-with-rationale',
    })
    expect(await bridge.requestPermission('notifications')).toBe('prompt')

    plugin.getToken.mockResolvedValueOnce({ value: 'lan-secret' })
    expect(await bridge.getToken('lan')).toBe('lan-secret')
    plugin.getToken.mockResolvedValueOnce({ value: '' })
    expect(await bridge.getToken('relay')).toBeNull()
    await bridge.setToken('relay', 'relay-secret')
    await bridge.clearToken('lan')
    await bridge.clearAllTokens()
    expect(plugin.setToken).toHaveBeenCalledWith({
      kind: 'relay',
      value: 'relay-secret',
    })
    expect(plugin.clearToken).toHaveBeenCalledWith({ kind: 'lan' })
    expect(plugin.clearAllTokens).toHaveBeenCalledTimes(1)

    await expect(
      bridge.setToken('apiKey' as never, 'should-not-store'),
    ).rejects.toThrow('invalid token kind')
    expect(plugin.setToken).not.toHaveBeenCalledWith({
      kind: 'apiKey',
      value: 'should-not-store',
    })
  })

  it('通知/短信/闹钟/日历/系统设置走结构化结果与参数校验', async () => {
    const plugin = createPlugin()
    const bridge = createCapacitorNativeBridge({ plugin })
    expect(
      await bridge.showNotification({ id: 1, title: '标题', body: '正文' }),
    ).toEqual({ ok: true, outcome: 'completed' })
    expect(
      await bridge.showNotification({ id: 0, title: '标题', body: '正文' }),
    ).toMatchObject({ ok: false, code: 'invalid_input' })
    expect(plugin.showNotification).toHaveBeenCalledTimes(1)

    expect(await bridge.sendSms({ to: '10086', text: '你好' })).toMatchObject({
      ok: true,
      outcome: 'opened_system_ui',
    })
    expect(await bridge.setAlarm({ hour: 8, minute: 5, label: '起床' })).toMatchObject({
      ok: true,
      outcome: 'opened_system_ui',
    })
    const startAt = Date.now() + 60_000
    expect(
      await bridge.addCalendarEvent({
        title: '日程',
        startAt,
        endAt: startAt + 60_000,
      }),
    ).toMatchObject({ ok: true, outcome: 'opened_system_ui' })
    expect(await bridge.openAppSettings()).toMatchObject({
      ok: true,
      outcome: 'opened_system_ui',
    })
    expect(plugin.openAppSettings).toHaveBeenCalledTimes(1)

    expect(
      await bridge.addCalendarEvent({
        title: '日程',
        startAt: startAt + 60_000,
        endAt: startAt,
      }),
    ).toMatchObject({ ok: false, code: 'invalid_input' })
    expect(
      await bridge.sendSms({ to: '', text: '你好' }),
    ).toMatchObject({ ok: false, code: 'invalid_input' })
    expect(
      await bridge.setAlarm({ hour: 24, minute: 0, label: '起床' }),
    ).toMatchObject({ ok: false, code: 'invalid_input' })

    plugin.sendSms.mockResolvedValueOnce(
      nativeFailure('permission_denied', '没有短信权限'),
    )
    expect(await bridge.sendSms({ to: '10086', text: '你好' })).toEqual({
      ok: false,
      code: 'permission_denied',
      message: '没有短信权限',
    })
    plugin.setAlarm.mockRejectedValueOnce(new Error('系统时钟失败'))
    expect(await bridge.setAlarm({ hour: 8, minute: 0, label: '' })).toMatchObject({
      ok: false,
      code: 'failed',
    })
  })

  it('扫码先请求相机权限；成功返回原始文本；取消/权限/错误码映射正确', async () => {
    const plugin = createPlugin()
    const scanner = createScanner()
    const bridge = createCapacitorNativeBridge({
      plugin,
      barcodeScanner: scanner,
    })

    plugin.requestPermission.mockResolvedValueOnce({ state: 'denied' })
    expect(await bridge.scanQr()).toMatchObject({
      ok: false,
      code: 'permission_denied',
    })
    expect(scanner.scanBarcode).not.toHaveBeenCalled()

    expect(await bridge.scanQr()).toEqual({
      ok: true,
      text: 'http://192.168.1.10:8080/?token=123456',
    })
    expect(scanner.scanBarcode).toHaveBeenCalledTimes(1)
    expect(scanner.scanBarcode).toHaveBeenCalledWith(
      expect.objectContaining({
        android: { scanningLibrary: 'zxing' },
      }),
    )

    scanner.scanBarcode.mockRejectedValueOnce({
      code: 'OS-PLUG-BARC-0006',
      message: "Couldn't scan because the process was cancelled.",
    })
    expect(await bridge.scanQr()).toMatchObject({ ok: false, code: 'cancelled' })
    scanner.scanBarcode.mockRejectedValueOnce(new Error('permission denied'))
    expect(await bridge.scanQr()).toMatchObject({
      ok: false,
      code: 'permission_denied',
    })
    scanner.scanBarcode.mockRejectedValueOnce(new Error('camera broken'))
    expect(await bridge.scanQr()).toMatchObject({ ok: false, code: 'failed' })
  })
})

describe('Web/PWA 降级与权限状态机', () => {
  it('Web bridge 返回 nativeShell:false，原生操作全部 unsupported，Token 写入拒绝', async () => {
    const bridge = createWebNativeBridge()
    expect(bridge.nativeShell).toBe(false)
    const info = await bridge.getRuntimeInfo()
    expect(info).toMatchObject({ platform: 'web', nativeShell: false })
    for (const capability of Object.values(info.capabilities)) {
      expect(capability).toEqual({
        supported: false,
        mode: 'unsupported',
        permission: 'unsupported',
      })
    }
    expect(await bridge.requestPermission('camera')).toBe('unsupported')
    expect(await bridge.showNotification({ id: 1, title: 't', body: 'b' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    })
    expect(await bridge.scanQr()).toMatchObject({ ok: false, code: 'unsupported' })
    expect(await bridge.sendSms({ to: '1', text: 'x' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    })
    expect(await bridge.openAppSettings()).toMatchObject({
      ok: false,
      code: 'unsupported',
    })
    await expect(bridge.setToken('lan', 'x')).rejects.toThrow('LocalStorageTokenStore')
    expect(await bridge.getToken('lan')).toBeNull()
  })

  it('权限状态机区分 prompt/denied/granted/unsupported', () => {
    expect(nextPermissionAction('prompt')).toBe('request')
    expect(nextPermissionAction('denied')).toBe('open_settings')
    expect(nextPermissionAction('granted')).toBe('none')
    expect(nextPermissionAction('not_required')).toBe('none')
    expect(nextPermissionAction('unsupported')).toBe('none')
    expect(permissionLabel('denied')).toBe('已拒绝')
    expect(normalizeNativePermissionState('prompt-with-rationale')).toBe('prompt')
    expect(normalizeNativePermissionState('unknown')).toBe('unsupported')
  })

  it('错误码映射：取消、权限、未知错误', () => {
    expect(
      normalizeNativeError(
        { code: 'OS-PLUG-BARC-0006', message: 'cancelled' },
        '扫码失败',
      ),
    ).toEqual({ code: 'cancelled', message: '已取消扫码' })
    expect(
      normalizeNativeError(new Error('permission denied'), '扫码失败'),
    ).toEqual({
      code: 'permission_denied',
      message: '相机权限不可用，请到系统设置中开启',
    })
    expect(normalizeNativeError(new Error('broken'), '扫码失败')).toEqual({
      code: 'failed',
      message: 'broken',
    })
  })
})

describe('二维码解析与安全 TokenStore', () => {
  it('合法 LAN 配对 URL、非法 URL 与 6 位 Token 校验', () => {
    expect(parseLanPairingQr(' http://192.168.1.10:8080/?token=123456 ')).toEqual({
      ok: true,
      value: {
        baseUrl: 'http://192.168.1.10:8080',
        token: '123456',
      },
    })
    expect(parseLanPairingQr('https://pc.example.test:8443/?token=654321')).toEqual({
      ok: true,
      value: {
        baseUrl: 'https://pc.example.test:8443',
        token: '654321',
      },
    })
    const invalidInputs = [
      '',
      'not-a-url',
      'ftp://192.168.1.10:8080/?token=123456',
      'http://192.168.1.10:8080/index.html?token=123456',
      'http://192.168.1.10:8080/?token=12345',
      'http://192.168.1.10:8080/?token=123456&x=1',
      'http://user:pass@192.168.1.10:8080/?token=123456',
      'http://192.168.1.10:8080/?token=123456#pair',
      'http://192.168.1.10:8080/?token=123456&token=123456',
    ]
    for (const input of invalidInputs) {
      const result = parseLanPairingQr(input)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.message).not.toContain('123456')
        expect(result.message).not.toContain('192.168.1.10')
      }
    }
  })

  it('NativeTokenStore 同步缓存 + 异步写入；flush 报告失败；只使用固定 kind', async () => {
    const bridge = {
      getToken: vi.fn(),
      setToken: vi.fn(async () => undefined),
      clearToken: vi.fn(async () => undefined),
      clearAllTokens: vi.fn(async () => undefined),
    }
    const store = new NativeTokenStore({ lan: 'old', relay: null }, bridge)
    expect(store.get('lan')).toBe('old')
    expect(store.get('relay')).toBeNull()
    store.set('lan', ' 123456 ')
    store.set('relay', ' relay-token ')
    expect(store.get('lan')).toBe('123456')
    await store.flush()
    expect(bridge.setToken).toHaveBeenNthCalledWith(1, 'lan', '123456')
    expect(bridge.setToken).toHaveBeenNthCalledWith(2, 'relay', 'relay-token')
    expect(
      [...(bridge.setToken as unknown as { mock: { calls: unknown[][] } }).mock.calls].every(
        ([kind]) => kind === 'lan' || kind === 'relay',
      ),
    ).toBe(true)

    store.clear('lan')
    await store.flush()
    expect(bridge.clearToken).toHaveBeenCalledWith('lan')
    store.clearAll()
    await store.flush()
    expect(bridge.clearAllTokens).toHaveBeenCalledTimes(1)

    bridge.setToken.mockRejectedValueOnce(new Error('keystore failed'))
    store.set('relay', 'will-fail')
    await expect(store.flush()).rejects.toThrow('Token 安全存储失败')
    await expect(store.flush()).resolves.toBeUndefined()
  })
})
