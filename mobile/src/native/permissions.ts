import type { NativePermissionState } from './types'

export type NativePermissionAction = 'none' | 'request' | 'open_settings'

/**
 * 权限状态机：
 * - granted / not_required / unsupported：无需再请求
 * - prompt：向系统请求
 * - denied：不再反复弹窗，引导去系统设置
 */
export function nextPermissionAction(
  state: NativePermissionState,
): NativePermissionAction {
  switch (state) {
    case 'prompt':
      return 'request'
    case 'denied':
      return 'open_settings'
    default:
      return 'none'
  }
}

export function permissionLabel(state: NativePermissionState): string {
  switch (state) {
    case 'granted':
      return '已授权'
    case 'denied':
      return '已拒绝'
    case 'prompt':
      return '未授权'
    case 'not_required':
      return '无需权限'
    default:
      return '不可用'
  }
}
