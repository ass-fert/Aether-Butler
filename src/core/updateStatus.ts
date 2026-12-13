import type { UpdateEvent, UpdatePhase, UpdateStatus } from '../../shared/ipc'
import { useAppStore } from '@/store/useAppStore'

/**
 * 自动更新状态桥（Sprint 8.1 任务四）。
 *
 * 主进程广播的是 6 种 phase；Zustand 只常驻 4 种（任务要求的 idle / checking /
 * available / downloaded）。'error' 与 'not-available' 是一次检查的瞬时结果，
 * 映射回 idle，具体原因由设置面板里的局部提示展示，不污染全局状态。
 */

export function toStoreStatus(phase: UpdatePhase): UpdateStatus {
  switch (phase) {
    case 'checking':
    case 'available':
    case 'downloaded':
      return phase
    case 'idle':
    case 'error':
    case 'not-available':
      return 'idle'
  }
}

/** 把一条主进程事件写进 Zustand；供 App / 设置面板的订阅共用 */
export function applyUpdateEvent(event: UpdateEvent): void {
  useAppStore.getState().setUpdateStatus(toStoreStatus(event.phase), event.version)
}
