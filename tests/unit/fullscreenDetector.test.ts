import { describe, expect, it, vi } from 'vitest'
import { resolveFullscreenDetection } from '../../electron/fullscreenDetector'
import type { ShellNotificationProbe } from '../../electron/mediaSession'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: (): unknown[] => [] },
  screen: {
    getPrimaryDisplay: () => ({
      bounds: { width: 1920, height: 1080 },
      workArea: { width: 1920, height: 1080 },
    }),
  },
}))

vi.mock('../../electron/mediaSession', () => ({
  getShellNotificationProbe: vi.fn(),
}))

function probe(available: boolean, fullscreen: boolean): ShellNotificationProbe {
  return {
    supported: available,
    available,
    fullscreen,
    updatedAt: 1,
    degraded: !available,
  }
}

describe('全屏探针解析', () => {
  it('PowerShell 可用时以系统状态为准，近似值不参与', () => {
    expect(resolveFullscreenDetection(probe(true, true), false)).toEqual({
      active: true,
      degraded: false,
      source: 'powershell',
    })
    expect(resolveFullscreenDetection(probe(true, false), true)).toEqual({
      active: false,
      degraded: false,
      source: 'powershell',
    })
  })

  it('探针不可用时回落 Electron 近似并标记 degraded', () => {
    expect(resolveFullscreenDetection(probe(false, false), true)).toEqual({
      active: true,
      degraded: true,
      source: 'electron-approximation',
    })
    expect(resolveFullscreenDetection(probe(false, false), false)).toEqual({
      active: false,
      degraded: true,
      source: 'electron-approximation',
    })
  })
})
