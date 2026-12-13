import { Loader2, Music2, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { ReactElement } from 'react'
import { useMediaPlayback } from '@/hooks/useMediaPlayback'
import type { MediaControlAction } from '../../shared/ipc'

/**
 * 系统媒体控制条（Sprint 8.4）。
 *
 * 位置：右侧聊天面板顶部、标题栏下方。
 * 只在「平台支持 + 当前有媒体会话」时渲染；无媒体/非 Windows 时返回 null，
 * 不占布局、不报错。媒体开关状态由主进程每秒轮询并通过 media:changed 推送。
 */
export default function MediaControlBar(): ReactElement | null {
  const { media, controlMedia } = useMediaPlayback()
  const [pending, setPending] = useState<MediaControlAction | null>(null)
  const [errorText, setErrorText] = useState<string>('')

  const runControl = useCallback(
    async (action: MediaControlAction): Promise<void> => {
      if (pending !== null) {
        return
      }
      setPending(action)
      setErrorText('')
      try {
        const result = await controlMedia(action)
        if (!result.ok) {
          setErrorText(result.message)
          return
        }
      } catch (error: unknown) {
        setErrorText(error instanceof Error ? error.message : String(error))
      } finally {
        setPending(null)
      }
    },
    [controlMedia, pending],
  )

  if (!media.supported || !media.available) {
    return null
  }

  const title = media.title.trim().length > 0 ? media.title : '未知曲目'
  const artist = media.artist.trim().length > 0 ? media.artist : '未知艺术家'
  const busy = pending !== null
  const toggleAction: MediaControlAction = media.isPlaying ? 'pause' : 'play'

  return (
    <div
      role="group"
      aria-label="系统媒体控制"
      title={errorText.length > 0 ? errorText : `${title} — ${artist}`}
      className="flex shrink-0 items-center gap-2.5 border-b border-white/40 bg-white/30 px-6 py-2 backdrop-blur-sm"
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
          media.isPlaying ? 'bg-halo-100 text-halo-700' : 'bg-white/70 text-ink-faint'
        }`}
      >
        <Music2 className="h-3.5 w-3.5" strokeWidth={2} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="truncate text-[11px] font-medium text-ink">{title}</p>
        <p className="truncate text-[10px] text-ink-faint">
          {artist}
          {media.album.trim().length > 0 ? ` · ${media.album}` : ''}
        </p>
      </div>

      {media.isPlaying ? (
        <span aria-hidden className="flex h-3.5 items-end gap-0.5">
          {[0, 1, 2].map((index) => (
            <span
              key={index}
              className={`w-0.5 animate-pulse rounded-full bg-halo-500 ${
                index === 0 ? 'h-1.5' : index === 1 ? 'h-3' : 'h-2'
              }`}
              style={{ animationDelay: `${String(index * 140)}ms` }}
            />
          ))}
        </span>
      ) : null}

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          aria-label="上一首"
          title="上一首"
          disabled={busy}
          onClick={() => {
            void runControl('previous')
          }}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-white/70 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <SkipBack className="h-3.5 w-3.5" strokeWidth={2} />
        </button>

        <button
          type="button"
          aria-label={media.isPlaying ? '暂停' : '播放'}
          title={media.isPlaying ? '暂停' : '播放'}
          disabled={busy}
          onClick={() => {
            void runControl(toggleAction)
          }}
          className="app-no-drag flex h-7 w-7 items-center justify-center rounded-lg bg-white/75 text-ink-soft shadow-card transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending === 'play' || pending === 'pause' || pending === 'toggle' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
          ) : media.isPlaying ? (
            <Pause className="h-3.5 w-3.5" strokeWidth={2} />
          ) : (
            <Play className="h-3.5 w-3.5" strokeWidth={2} />
          )}
        </button>

        <button
          type="button"
          aria-label="下一首"
          title="下一首"
          disabled={busy}
          onClick={() => {
            void runControl('next')
          }}
          className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-white/70 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <SkipForward className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>
    </div>
  )
}
