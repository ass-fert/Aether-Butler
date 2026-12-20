import type { TokenKind } from '../storage/tokenStore'

export type NativeCapabilityName =
  | 'notifications'
  | 'scanner'
  | 'sms'
  | 'alarm'
  | 'calendar'

export type NativePermissionName = 'notifications' | 'camera' | 'sms'

export type NativePermissionState =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'not_required'
  | 'unsupported'

export type NativeCapabilityMode = 'direct' | 'system_ui' | 'unsupported'

export interface NativeCapabilityInfo {
  supported: boolean
  mode: NativeCapabilityMode
  permission: NativePermissionState
}

export interface NativeRuntimeInfo {
  platform: 'android' | 'web'
  nativeShell: boolean
  capabilities: Record<NativeCapabilityName, NativeCapabilityInfo>
}

export type NativeErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'cancelled'
  | 'invalid_input'
  | 'failed'

export type NativeActionResult =
  | { ok: true; outcome: 'completed' | 'opened_system_ui' }
  | { ok: false; code: NativeErrorCode; message: string }

export interface NativeNotificationRequest {
  id: number
  title: string
  body: string
  at?: number
}

export interface NativeSmsRequest {
  to: string
  text: string
}

export interface NativeAlarmRequest {
  hour: number
  minute: number
  label: string
}

export interface NativeCalendarEventRequest {
  title: string
  startAt: number
  endAt: number
  allDay?: boolean
  notes?: string
  location?: string
}

export type NativeScanResult =
  | { ok: true; text: string }
  | { ok: false; code: NativeErrorCode; message: string }

/**
 * Batch J：手机端原生能力契约。
 *
 * Web/PWA 返回 nativeShell:false，所有原生操作返回 unsupported；
 * Android 壳内由 ButlerNative / ButlerWebSocket 插件实现。
 * 这里不提供 API Key 读写入口，也不加载 AI / Live2D。
 */
export interface MobileNativeBridge {
  readonly nativeShell: boolean
  getRuntimeInfo(): Promise<NativeRuntimeInfo>
  requestPermission(permission: NativePermissionName): Promise<NativePermissionState>

  getToken(kind: TokenKind): Promise<string | null>
  setToken(kind: TokenKind, value: string): Promise<void>
  clearToken(kind: TokenKind): Promise<void>
  clearAllTokens(): Promise<void>

  showNotification(request: NativeNotificationRequest): Promise<NativeActionResult>
  scanQr(): Promise<NativeScanResult>
  sendSms(request: NativeSmsRequest): Promise<NativeActionResult>
  setAlarm(request: NativeAlarmRequest): Promise<NativeActionResult>
  addCalendarEvent(request: NativeCalendarEventRequest): Promise<NativeActionResult>
  openAppSettings(): Promise<NativeActionResult>
}
