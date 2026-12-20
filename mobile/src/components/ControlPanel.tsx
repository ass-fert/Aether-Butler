import type { ReactElement } from 'react'
import type { MobileMediaAction } from '../transport/types'

export interface ControlPanelProps {
  canSend: boolean
  busy: boolean
  onMedia: (action: MobileMediaAction) => void
  onMotion: (action: string) => void
}

const MEDIA_BUTTONS: readonly {
  action: MobileMediaAction
  label: string
}[] = [
  { action: 'previous', label: '⏮ 上一首' },
  { action: 'play', label: '▶ 播放' },
  { action: 'pause', label: '⏸ 暂停' },
  { action: 'toggle', label: '⏯ 播放 / 暂停' },
  { action: 'next', label: '下一首 ⏭' },
]

const MOTION_BUTTONS: readonly { action: string; label: string }[] = [
  { action: 'Happy', label: '开心' },
  { action: 'Sad', label: '难过' },
  { action: 'Surprised', label: '惊讶' },
]

export default function ControlPanel({
  canSend,
  busy,
  onMedia,
  onMotion,
}: ControlPanelProps): ReactElement {
  return (
    <section className="control-panel">
      <div className="control-group">
        <h2>媒体控制</h2>
        <div className="control-grid">
          {MEDIA_BUTTONS.map((button) => (
            <button
              key={button.action}
              type="button"
              className="secondary-button"
              disabled={!canSend || busy}
              onClick={() => {
                onMedia(button.action)
              }}
            >
              {button.label}
            </button>
          ))}
        </div>
      </div>
      <div className="control-group">
        <h2>角色动作</h2>
        <div className="control-grid control-grid-three">
          {MOTION_BUTTONS.map((button) => (
            <button
              key={button.action}
              type="button"
              className="secondary-button"
              disabled={!canSend || busy}
              onClick={() => {
                onMotion(button.action)
              }}
            >
              {button.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}
