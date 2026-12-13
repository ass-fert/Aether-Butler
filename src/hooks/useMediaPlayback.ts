import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store/useAppStore'
import type {
  MediaControlAction,
  MediaControlResult,
  MediaInfo,
} from '../../shared/ipc'

/**
 * 媒体播放状态与控制（Sprint 1.0 重构）。
 *
 * 把原先散在 MediaControlBar 里的 media:changed 订阅、首次快照、控制调用
 * 收进 Hook。AI 的媒体上下文由 `aiService` 读取同一个 store，
 * 因此这里保持 currentMedia 实时即可，不需要额外注入参数。
 */
export interface MediaPlayback {
  media: MediaInfo
  controlMedia: (action: MediaControlAction) => Promise<MediaControlResult>
}

export function useMediaPlayback(): MediaPlayback {
  const media = useAppStore((state) => state.currentMedia)
  const setCurrentMedia = useAppStore((state) => state.setCurrentMedia)

  useEffect(() => {
    const bridge = window.electronAPI
    if (bridge === undefined) {
      return
    }

    let cancelled = false
    void bridge
      .getMediaInfo()
      .then((info) => {
        if (!cancelled) {
          setCurrentMedia(info)
        }
      })
      .catch((error: unknown) => {
        console.warn(
          '[media] 读取系统媒体失败:',
          error instanceof Error ? error.message : String(error),
        )
      })

    const off = bridge.onMediaChanged((info) => {
      setCurrentMedia(info)
    })

    return () => {
      cancelled = true
      off()
    }
  }, [setCurrentMedia])

  const controlMedia = useCallback(
    async (action: MediaControlAction): Promise<MediaControlResult> => {
      const bridge = window.electronAPI
      if (bridge === undefined) {
        return { ok: false, message: '无法与主进程通信' }
      }

      const result = await bridge.controlMedia(action)
      if (result.ok && (action === 'play' || action === 'pause')) {
        // 乐观更新：不必等下一次 1 秒轮询才切换图标
        const state = useAppStore.getState()
        state.setCurrentMedia({
          ...state.currentMedia,
          isPlaying: action === 'play',
          playbackStatus: action === 'play' ? 'playing' : 'paused',
        })
      }
      return result
    },
    [],
  )

  return { media, controlMedia }
}
