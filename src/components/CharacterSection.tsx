import { ImagePlus, Plus, Trash2, UserRound } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import {
  MAX_EMPTY_REPLY_FALLBACK_LENGTH,
  buildDefaultEmptyReplyFallback,
} from '@/core/characterFallback'
import { listTtsVoices, type TtsVoiceOption } from '@/core/ttsService'
import { useAppStore } from '@/store/useAppStore'
import type { CharacterProfile } from '@/store/useAppStore'

export interface CharacterSectionProps {
  themeColor: string
  active: boolean
}

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

function createCharacterId(): string {
  return `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

interface DebouncedTextFieldProps {
  id: string
  value: string
  onCommit: (next: string) => void
  placeholder?: string
  className: string
  maxLength?: number
  multiline?: boolean
  rows?: number
  spellCheck?: boolean
}

/**
 * 角色档案里的文本字段。
 *
 * 角色名 / 模型路径 / 人设都直接导致 store.model.path 或 ai.prompt 变化，
 * 后者会让画布重建模型。这里统一 300ms 防抖，避免每敲一个字符就重载模型。
 */
function DebouncedTextField({
  id,
  value,
  onCommit,
  placeholder,
  className,
  maxLength,
  multiline = false,
  rows = 5,
  spellCheck = false,
}: DebouncedTextFieldProps): ReactElement {
  const field = useDebouncedField<string>(value, (next) => {
    onCommit(maxLength === undefined ? next : next.slice(0, maxLength))
  })

  if (multiline) {
    return (
      <textarea
        id={id}
        value={field.value}
        onChange={(event) => {
          field.setValue(event.target.value)
        }}
        onBlur={field.flush}
        rows={rows}
        placeholder={placeholder}
        spellCheck={spellCheck}
        className={className}
      />
    )
  }

  return (
    <input
      id={id}
      type="text"
      value={field.value}
      onChange={(event) => {
        field.setValue(event.target.value)
      }}
      onBlur={field.flush}
      placeholder={placeholder}
      spellCheck={spellCheck}
      maxLength={maxLength}
      className={className}
    />
  )
}

/**
 * 角色管理（Sprint 8.5）。
 *
 * 每个角色独立保存：名字、Live2D 模型、头像、System Prompt、TTS 音色。
 * 编辑当前角色时，store 会同步写回运行时 ai.prompt / model.path，
 * 所以不需要「保存」按钮；切换角色会立即重建模型。
 */
export default function CharacterSection({
  themeColor,
  active,
}: CharacterSectionProps): ReactElement {
  const characters = useAppStore((state) => state.characters)
  const currentCharacterId = useAppStore((state) => state.currentCharacterId)
  const aiPrompt = useAppStore((state) => state.ai.prompt)
  const addCharacter = useAppStore((state) => state.addCharacter)
  const updateCharacter = useAppStore((state) => state.updateCharacter)
  const deleteCharacter = useAppStore((state) => state.deleteCharacter)
  const switchCharacter = useAppStore((state) => state.switchCharacter)

  const [voices, setVoices] = useState<TtsVoiceOption[]>([])
  const [hint, setHint] = useState<string>('')

  const refreshVoices = useCallback((): void => {
    setVoices(listTtsVoices())
  }, [])

  useEffect(() => {
    if (!active) {
      return
    }
    refreshVoices()
    if (typeof window.speechSynthesis === 'undefined') {
      return
    }
    const synthesis = window.speechSynthesis
    synthesis.addEventListener('voiceschanged', refreshVoices)
    return () => {
      synthesis.removeEventListener('voiceschanged', refreshVoices)
    }
  }, [active, refreshVoices])

  const entries = Object.entries(characters)

  const handleAdd = (): void => {
    const id = createCharacterId()
    const profile: CharacterProfile = {
      name: '新角色',
      modelPath: useAppStore.getState().model.path,
      avatar: '',
      systemPrompt: aiPrompt,
      voiceId: '',
      emptyReplyFallback: '',
    }
    addCharacter(id, profile)
    switchCharacter(id)
    setHint('已创建并切换到新角色，修改模型路径后会重新加载')
  }

  const handleDelete = (id: string, name: string): void => {
    if (entries.length <= 1) {
      setHint('至少保留一个角色')
      return
    }
    if (!window.confirm(`删除角色「${name}」？此操作不可撤销。`)) {
      return
    }
    deleteCharacter(id)
    setHint('角色已删除')
  }

  const handlePickAvatar = async (id: string): Promise<void> => {
    try {
      const selection = await window.electronAPI.selectMedia()
      if (selection === null) {
        return
      }
      if (selection.kind !== 'image') {
        setHint('头像只支持图片文件')
        return
      }
      updateCharacter(id, { avatar: selection.url })
      setHint(`已更新头像：${selection.fileName}`)
    } catch (error: unknown) {
      setHint(`选择头像失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">角色管理</p>
          <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
            每个角色拥有独立模型、头像、人设、空回复兜底句与 TTS 音色；切换后立即生效。
          </p>
        </div>
        <button
          type="button"
          onClick={handleAdd}
          className="flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity hover:opacity-90"
          style={{ backgroundColor: themeColor }}
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
          添加角色
        </button>
      </div>

      {hint.length > 0 ? (
        <p className="whitespace-pre-wrap rounded-lg bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-ink-soft">
          {hint}
        </p>
      ) : null}

      {entries.map(([id, profile]) => {
        const isCurrent = id === currentCharacterId
        const voiceKnown = voices.some((voice) => voice.name === profile.voiceId)
        return (
          <section
            key={id}
            className={`space-y-2.5 rounded-2xl border p-3.5 ${
              isCurrent
                ? 'border-halo-300/80 bg-halo-50/60'
                : 'border-white/60 bg-white/40'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/70 bg-white/70 text-ink-soft">
                {profile.avatar.trim().length > 0 ? (
                  <img
                    src={profile.avatar}
                    alt=""
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                ) : (
                  <UserRound className="h-4 w-4" strokeWidth={2} />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink">
                  {profile.name.trim().length > 0 ? profile.name : '未命名角色'}
                </p>
                <p className="truncate font-mono text-[10px] text-ink-faint">
                  {profile.modelPath.trim().length > 0 ? profile.modelPath : '使用默认模型'}
                </p>
              </div>
              {isCurrent ? (
                <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[9px] text-emerald-600">
                  当前
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => switchCharacter(id)}
                  className="shrink-0 rounded-lg border border-white/70 bg-white/70 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                >
                  切换
                </button>
              )}
              <button
                type="button"
                aria-label={`删除角色 ${profile.name}`}
                title="删除角色"
                disabled={entries.length <= 1}
                onClick={() => handleDelete(id, profile.name)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/60 text-ink-faint transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-name-${id}`} className={LABEL_CLASS}>
                角色名
              </label>
              <DebouncedTextField
                id={`character-name-${id}`}
                value={profile.name}
                onCommit={(next) => {
                  updateCharacter(id, { name: next.slice(0, 40) })
                }}
                placeholder="例如：小春"
                maxLength={40}
                className={INPUT_CLASS}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-model-${id}`} className={LABEL_CLASS}>
                模型路径
              </label>
              <DebouncedTextField
                id={`character-model-${id}`}
                value={profile.modelPath}
                onCommit={(next) => {
                  updateCharacter(id, { modelPath: next })
                }}
                placeholder="/models/Blue cat/Blue cat.model3.json（留空用默认）"
                className={`${INPUT_CLASS} font-mono text-xs`}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-avatar-${id}`} className={LABEL_CLASS}>
                头像
              </label>
              <div className="flex gap-2">
                <DebouncedTextField
                  id={`character-avatar-${id}`}
                  value={profile.avatar}
                  onCommit={(next) => {
                    updateCharacter(id, { avatar: next })
                  }}
                  placeholder="图片 URL 或 app:// 本地路径"
                  className={`${INPUT_CLASS} min-w-0 flex-1 font-mono text-xs`}
                />
                <button
                  type="button"
                  onClick={() => {
                    void handlePickAvatar(id)
                  }}
                  className="flex shrink-0 items-center gap-1 rounded-xl border border-white/70 bg-white/70 px-2.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white/95"
                >
                  <ImagePlus className="h-3.5 w-3.5" strokeWidth={2} />
                  选择
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-voice-${id}`} className={LABEL_CLASS}>
                TTS 音色
              </label>
              <select
                id={`character-voice-${id}`}
                value={profile.voiceId}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                  updateCharacter(id, { voiceId: event.target.value })
                }}
                className={`${INPUT_CLASS} cursor-pointer text-xs`}
              >
                <option value="">自动选择（推荐中文音色）</option>
                {voices.map((voice) => (
                  <option key={voice.name} value={voice.name}>
                    {voice.name}（{voice.lang}）
                  </option>
                ))}
                {profile.voiceId.length > 0 && !voiceKnown ? (
                  <option value={profile.voiceId}>{profile.voiceId}（当前不可用）</option>
                ) : null}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-prompt-${id}`} className={LABEL_CLASS}>
                专属人设
              </label>
              <DebouncedTextField
                id={`character-prompt-${id}`}
                value={profile.systemPrompt}
                onCommit={(next) => {
                  updateCharacter(id, { systemPrompt: next.slice(0, 8_000) })
                }}
                placeholder="只写性格与说话方式；JSON 输出协议由程序自动追加"
                maxLength={8_000}
                multiline
                rows={5}
                className={`${INPUT_CLASS} resize-none leading-relaxed`}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`character-fallback-${id}`} className={LABEL_CLASS}>
                空回复兜底句
              </label>
              <DebouncedTextField
                id={`character-fallback-${id}`}
                value={profile.emptyReplyFallback ?? ''}
                onCommit={(next) => {
                  updateCharacter(id, { emptyReplyFallback: next })
                }}
                placeholder={`留空自动生成：${buildDefaultEmptyReplyFallback(profile.name)}`}
                maxLength={MAX_EMPTY_REPLY_FALLBACK_LENGTH}
                className={INPUT_CLASS}
              />
              <p className="text-[10px] leading-relaxed text-ink-faint">
                AI 返回空文本且没有有效动作时使用；留空则按角色名自动生成（最多 40 字）。
              </p>
            </div>
          </section>
        )
      })}
    </div>
  )
}
