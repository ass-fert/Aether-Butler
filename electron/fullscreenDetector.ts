import { BrowserWindow, screen } from 'electron'
import { getShellNotificationProbe, type ShellNotificationProbe } from './mediaSession'

/**
 * 全屏检测（Batch F）。
 *
 * 主路径：复用媒体轮询的 PowerShell 进程查询 SHQueryUserNotificationState。
 * 回落：PowerShell/非 Windows/查询失败时，使用 Electron 的可见状态近似：
 * - 本应用窗口自身进入全屏 / kiosk；
 * - 本应用没有聚焦窗口，且主显示器工作区等于完整边界（任务栏疑似被全屏覆盖）。
 *
 * 回落只能尽力而为，可能漏判其他应用的无边框全屏，也可能在任务栏自动隐藏时误判；
 * degraded=true 明确标记这种状态。它只影响主动行为抑制，不会让 Governor 拒绝所有行为。
 */

export interface FullscreenDetection {
  active: boolean
  degraded: boolean
  source: 'powershell' | 'electron-approximation'
}

function ownWindowFullscreen(): boolean {
  try {
    return BrowserWindow.getAllWindows().some(
      (win) => !win.isDestroyed() && (win.isFullScreen() || win.isKiosk()),
    )
  } catch {
    return false
  }
}

function hasFocusedWindow(): boolean {
  try {
    return BrowserWindow.getAllWindows().some(
      (win) => !win.isDestroyed() && win.isFocused(),
    )
  } catch {
    return false
  }
}

/**
 * Electron 侧近似：只能识别本应用全屏，以及“无聚焦窗口 + 任务栏疑似隐藏”的弱信号。
 */
export function getElectronFullscreenApproximation(): boolean {
  if (ownWindowFullscreen()) {
    return true
  }
  if (hasFocusedWindow()) {
    return false
  }
  try {
    const display = screen.getPrimaryDisplay()
    return (
      display.workArea.width >= display.bounds.width &&
      display.workArea.height >= display.bounds.height
    )
  } catch {
    return false
  }
}

/** 纯组合逻辑，便于检查主路径/降级路径的优先关系。 */
export function resolveFullscreenDetection(
  probe: ShellNotificationProbe,
  electronApproximation: boolean,
): FullscreenDetection {
  if (probe.available) {
    return {
      // PowerShell 可用时以系统通知状态为准；近似判断只在探针不可用时兜底，
      // 避免“无聚焦 + 任务栏自动隐藏”把正常桌面误判成全屏。
      active: probe.fullscreen,
      degraded: false,
      source: 'powershell',
    }
  }
  return {
    active: electronApproximation,
    degraded: true,
    source: 'electron-approximation',
  }
}

export function getFullscreenDetection(): FullscreenDetection {
  return resolveFullscreenDetection(
    getShellNotificationProbe(),
    getElectronFullscreenApproximation(),
  )
}
