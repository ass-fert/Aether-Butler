import type {
  NativeActionResult,
  NativeErrorCode,
  NativePermissionState,
} from './types'

export function nativeFailure(
  code: NativeErrorCode,
  message: string,
): NativeActionResult {
  return { ok: false, code, message }
}

export interface NativeErrorInfo {
  code: NativeErrorCode
  message: string
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined
  }
  const record = error as { code?: unknown }
  return typeof record.code === 'string' ? record.code : undefined
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    const message = (error as { message: string }).message
    if (message.trim().length > 0) {
      return message
    }
  }
  return fallback
}

/**
 * Capacitor / barcode plugin 异常到 Batch J 错误码的纯映射。
 * OS-PLUG-BARC-0006 是官方的取消扫码错误。
 */
export function normalizeNativeError(
  error: unknown,
  fallbackMessage: string,
): NativeErrorInfo {
  const code = errorCodeOf(error)
  const message = errorMessageOf(error, fallbackMessage)
  if (code === 'OS-PLUG-BARC-0006' || /cancel/i.test(message)) {
    return { code: 'cancelled', message: '已取消扫码' }
  }
  if (/permission/i.test(message)) {
    return { code: 'permission_denied', message: '相机权限不可用，请到系统设置中开启' }
  }
  if (code === 'UNSUPPORTED' || /unsupported/i.test(message)) {
    return { code: 'unsupported', message: fallbackMessage }
  }
  return { code: 'failed', message }
}

export function normalizeNativePermissionState(
  state: unknown,
): NativePermissionState {
  switch (state) {
    case 'granted':
      return 'granted'
    case 'denied':
      return 'denied'
    case 'prompt':
    case 'prompt-with-rationale':
      return 'prompt'
    case 'not_required':
      return 'not_required'
    default:
      return 'unsupported'
  }
}
