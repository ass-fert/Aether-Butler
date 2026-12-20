import type {
  MobileNativeBridge,
  NativeActionResult,
  NativeCapabilityInfo,
  NativeCapabilityName,
  NativeRuntimeInfo,
  NativeScanResult,
} from './types'

const UNSUPPORTED_MESSAGE = '仅 Android 原生壳可用'

function unsupportedCapability(): NativeCapabilityInfo {
  return {
    supported: false,
    mode: 'unsupported',
    permission: 'unsupported',
  }
}

const WEB_RUNTIME_INFO: NativeRuntimeInfo = {
  platform: 'web',
  nativeShell: false,
  capabilities: {
    notifications: unsupportedCapability(),
    scanner: unsupportedCapability(),
    sms: unsupportedCapability(),
    alarm: unsupportedCapability(),
    calendar: unsupportedCapability(),
  },
}

function unsupportedResult(): NativeActionResult {
  return { ok: false, code: 'unsupported', message: UNSUPPORTED_MESSAGE }
}

function unsupportedScan(): NativeScanResult {
  return { ok: false, code: 'unsupported', message: UNSUPPORTED_MESSAGE }
}

function unsupportedStorage(): Promise<never> {
  return Promise.reject(new Error('Web/PWA 请使用 LocalStorageTokenStore'))
}

export function createWebNativeBridge(): MobileNativeBridge {
  return {
    nativeShell: false,
    async getRuntimeInfo(): Promise<NativeRuntimeInfo> {
      return WEB_RUNTIME_INFO
    },
    async requestPermission() {
      return 'unsupported'
    },
    async getToken() {
      return null
    },
    setToken() {
      return unsupportedStorage()
    },
    clearToken() {
      return unsupportedStorage()
    },
    clearAllTokens() {
      return unsupportedStorage()
    },
    async showNotification() {
      return unsupportedResult()
    },
    async scanQr() {
      return unsupportedScan()
    },
    async sendSms() {
      return unsupportedResult()
    },
    async setAlarm() {
      return unsupportedResult()
    },
    async addCalendarEvent() {
      return unsupportedResult()
    },
    async openAppSettings() {
      return unsupportedResult()
    },
  }
}

export const WEB_NATIVE_CAPABILITY_NAMES: readonly NativeCapabilityName[] = [
  'notifications',
  'scanner',
  'sms',
  'alarm',
  'calendar',
]
