import { useAppStore } from '@/store/useAppStore'

/**
 * 系统媒体 → System Prompt（Sprint 8.4）。
 *
 * 与天气一样作为独立 system 消息注入，不拼进用户人设：
 * 播放状态是易变事实，人设是长期设定。
 * 只在「系统支持 + 有媒体 + 有标题/歌手」时返回文本，否则返回 null。
 */
export function buildMediaPromptLine(): string | null {
  const { currentMedia } = useAppStore.getState()
  if (!currentMedia.supported || !currentMedia.available) {
    return null
  }

  const title = currentMedia.title.trim()
  const artist = currentMedia.artist.trim()
  if (title.length === 0 && artist.length === 0) {
    return null
  }

  const song = title.length > 0 ? `《${title}》` : '一首音乐'
  const by = artist.length > 0 ? ` by ${artist}` : ''
  const stateText = currentMedia.isPlaying
    ? `主人正在听${song}${by}。`
    : `主人当前选中的音乐是${song}${by}（已暂停）。`

  return (
    `【环境信息注入】${stateText}` +
    '注意：除非用户主动提到音乐，否则不要主动评论或播报播放状态，以免显得啰嗦！'
  )
}
