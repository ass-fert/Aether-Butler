import { UserRound } from 'lucide-react'
import type { ChangeEvent, ReactElement } from 'react'
import { Select } from '@/components/ui'
import { useAppStore } from '@/store/useAppStore'

/**
 * 顶部角色快速切换（Sprint 8.5）。
 *
 * 用原生 select + 头像：比自绘弹层更稳（键盘/读屏都可用），
 * 切换时只调用 switchCharacter，模型 / Prompt / 音色由 store 与 App 分别应用。
 */
export default function CharacterSwitcher(): ReactElement {
  const characters = useAppStore((state) => state.characters)
  const currentCharacterId = useAppStore((state) => state.currentCharacterId)
  const switchCharacter = useAppStore((state) => state.switchCharacter)

  const entries = Object.entries(characters)
  const current = characters[currentCharacterId]

  const handleChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    if (event.target.value !== currentCharacterId) {
      switchCharacter(event.target.value)
    }
  }

  return (
    <div className="app-no-drag flex min-w-0 items-center gap-1.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface-muted text-muted">
        {current !== undefined && current.avatar.trim().length > 0 ? (
          <img
            src={current.avatar}
            alt=""
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <UserRound className="h-4 w-4" strokeWidth={2} />
        )}
      </span>
      <Select
        aria-label="切换角色"
        title="切换角色"
        value={currentCharacterId}
        onChange={handleChange}
        controlSize="sm"
        width="auto"
        className="max-w-[130px] cursor-pointer font-medium"
      >
        {entries.map(([id, profile]) => (
          <option key={id} value={id}>
            {profile.name.trim().length > 0 ? profile.name : id}
          </option>
        ))}
      </Select>
    </div>
  )
}
