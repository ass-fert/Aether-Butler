import { registerPlugin } from '@capacitor/core'
import {
  CapacitorBarcodeScanner,
  CapacitorBarcodeScannerAndroidScanningLibrary,
  CapacitorBarcodeScannerTypeHint,
} from '@capacitor/barcode-scanner'
import type { TokenKind } from '../storage/tokenStore'
import { nativeFailure, normalizeNativeError, normalizeNativePermissionState } from './errors'
import type {
  MobileNativeBridge,
  NativeActionResult,
  NativeAlarmRequest,
  NativeCalendarEventRequest,
  NativeNotificationRequest,
  NativePermissionName,
  NativePermissionState,
  NativeRuntimeInfo,
  NativeScanResult,
  NativeSmsRequest,
} from './types'

const NATIVE_ACTION_FALLBACK = '原生操作失败，请稍后重试'
const TOKEN_KINDS: readonly TokenKind[] = ['lan', 'relay']

interface NativeCorePlugin {
  getRuntimeInfo(): Promise<NativeRuntimeInfo>
  requestPermission(options: { permission: NativePermissionName }): Promise<{
    state: string
  }>
  getToken(options: { kind: TokenKind }): Promise<{ value?: string | null }>
  setToken(options: { kind: TokenKind; value: string }): Promise<void>
  clearToken(options: { kind: TokenKind }): Promise<void>
  clearAllTokens(): Promise<void>
  showNotification(
    options: NativeNotificationRequest,
  ): Promise<NativeActionResult>
  sendSms(options: NativeSmsRequest): Promise<NativeActionResult>
  setAlarm(options: NativeAlarmRequest): Promise<NativeActionResult>
  addCalendarEvent(
    options: NativeCalendarEventRequest,
  ): Promise<NativeActionResult>
  openAppSettings(): Promise<NativeActionResult>
}

interface BarcodeScannerLike {
  scanBarcode(options: {
    hint: number
    scanInstructions?: string
    scanText?: string
    cancelButtonAccessibilityLabel?: string
    android?: {
      scanningLibrary?: CapacitorBarcodeScannerAndroidScanningLibrary
    }
  }): Promise<{ ScanResult: string }>
}

const ButlerNative = registerPlugin<NativeCorePlugin>('ButlerNative')

function validLength(value: string, min: number, max: number): boolean {
  return value.length >= min && value.length <= max
}

function isTokenKind(kind: TokenKind): boolean {
  return TOKEN_KINDS.includes(kind)
}

function normalizeActionResult(
  result: NativeActionResult | undefined,
  fallback: string,
): NativeActionResult {
  if (result !== undefined && typeof result.ok === 'boolean') {
    return result
  }
  return nativeFailure('failed', fallback)
}

export interface CapacitorNativeBridgeOptions {
  plugin?: NativeCorePlugin
  barcodeScanner?: BarcodeScannerLike
}

export function createCapacitorNativeBridge(
  options: CapacitorNativeBridgeOptions = {},
): MobileNativeBridge {
  const plugin = options.plugin ?? ButlerNative
  const barcodeScanner = options.barcodeScanner ?? CapacitorBarcodeScanner

  const action = async (
    call: () => Promise<NativeActionResult>,
    fallback = NATIVE_ACTION_FALLBACK,
  ): Promise<NativeActionResult> => {
    try {
      return normalizeActionResult(await call(), fallback)
    } catch (error: unknown) {
      const mapped = normalizeNativeError(error, fallback)
      return nativeFailure(mapped.code, mapped.message)
    }
  }

  const requestPermission = async (
    permission: NativePermissionName,
  ): Promise<NativePermissionState> => {
    if (permission === 'sms') {
      return 'not_required'
    }
    try {
      const result = await plugin.requestPermission({ permission })
      return normalizeNativePermissionState(result.state)
    } catch {
      return 'unsupported'
    }
  }

  return {
    nativeShell: true,

    async getRuntimeInfo(): Promise<NativeRuntimeInfo> {
      return plugin.getRuntimeInfo()
    },

    requestPermission,

    async getToken(kind: TokenKind): Promise<string | null> {
      if (!isTokenKind(kind)) {
        throw new Error('invalid token kind')
      }
      const result = await plugin.getToken({ kind })
      return typeof result.value === 'string' && result.value.length > 0
        ? result.value
        : null
    },

    async setToken(kind: TokenKind, value: string): Promise<void> {
      if (!isTokenKind(kind)) {
        throw new Error('invalid token kind')
      }
      await plugin.setToken({ kind, value })
    },

    async clearToken(kind: TokenKind): Promise<void> {
      if (!isTokenKind(kind)) {
        throw new Error('invalid token kind')
      }
      await plugin.clearToken({ kind })
    },

    async clearAllTokens(): Promise<void> {
      await plugin.clearAllTokens()
    },

    async showNotification(
      request: NativeNotificationRequest,
    ): Promise<NativeActionResult> {
      if (
        !Number.isInteger(request.id) ||
        request.id < 1 ||
        request.id > 2_147_483_647 ||
        !validLength(request.title, 1, 80) ||
        !validLength(request.body, 1, 500) ||
        (request.at !== undefined &&
          (!Number.isFinite(request.at) || request.at < 0))
      ) {
        return nativeFailure('invalid_input', '通知参数无效')
      }
      return action(() => plugin.showNotification(request))
    },

    async scanQr(): Promise<NativeScanResult> {
      const permission = await requestPermission('camera')
      if (permission !== 'granted') {
        return {
          ok: false,
          code: permission === 'unsupported' ? 'unsupported' : 'permission_denied',
          message:
            permission === 'unsupported'
              ? '当前设备不支持扫码'
              : '相机权限未开启，请到系统设置中开启',
        }
      }
      try {
        const result = await barcodeScanner.scanBarcode({
          hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
          scanInstructions: '扫描电脑上的 LAN 配对二维码',
          cancelButtonAccessibilityLabel: '取消扫码',
          android: {
            scanningLibrary: CapacitorBarcodeScannerAndroidScanningLibrary.ZXING,
          },
        })
        if (result.ScanResult.length > 4_096) {
          return {
            ok: false,
            code: 'invalid_input',
            message: '二维码内容过长',
          }
        }
        return { ok: true, text: result.ScanResult }
      } catch (error: unknown) {
        const mapped = normalizeNativeError(error, '扫码失败，请稍后重试')
        return { ok: false, code: mapped.code, message: mapped.message }
      }
    },

    async sendSms(request: NativeSmsRequest): Promise<NativeActionResult> {
      if (
        !validLength(request.to.trim(), 1, 32) ||
        !validLength(request.text, 1, 1_000)
      ) {
        return nativeFailure('invalid_input', '短信收件人或内容无效')
      }
      return action(() =>
        plugin.sendSms({ to: request.to.trim(), text: request.text }),
      )
    },

    async setAlarm(request: NativeAlarmRequest): Promise<NativeActionResult> {
      if (
        !Number.isInteger(request.hour) ||
        request.hour < 0 ||
        request.hour > 23 ||
        !Number.isInteger(request.minute) ||
        request.minute < 0 ||
        request.minute > 59 ||
        !validLength(request.label, 0, 80)
      ) {
        return nativeFailure('invalid_input', '闹钟参数无效')
      }
      return action(() => plugin.setAlarm(request))
    },

    async addCalendarEvent(
      request: NativeCalendarEventRequest,
    ): Promise<NativeActionResult> {
      if (
        !validLength(request.title, 1, 200) ||
        !Number.isFinite(request.startAt) ||
        !Number.isFinite(request.endAt) ||
        request.endAt <= request.startAt ||
        (request.notes !== undefined && request.notes.length > 2_000) ||
        (request.location !== undefined && request.location.length > 200)
      ) {
        return nativeFailure('invalid_input', '日历参数无效')
      }
      return action(() => plugin.addCalendarEvent(request))
    },

    async openAppSettings(): Promise<NativeActionResult> {
      return action(() => plugin.openAppSettings())
    },
  }
}

export { ButlerNative }
