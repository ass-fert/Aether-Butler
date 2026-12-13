import { Download, Loader2, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import { HAND_GESTURE_LABELS } from '@/core/gestureTypes'
import { DEFAULT_MODEL_URL } from '@/core/modelDefaults'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useAppStore } from '@/store/useAppStore'
import type { InteractionConfig } from '@/store/useAppStore'
import type { ModelDescriptor, ModelEntry } from '../../shared/ipc'
import ActionCombobox from './settings/ActionCombobox'
import type { ComboboxOption } from './settings/ActionCombobox'
import { HighlightField } from './settings/SettingsSearchContext'
import {
  DebouncedRangeField,
  INPUT_CLASS,
  LABEL_CLASS,
  SettingsSubCard,
} from './settings/SettingsUi'
import type { SettingsSectionProps } from './settings/settingsTypes'

/**
 * 模型库 & 动作映射。
 *
 * 本文件只做 UI 与映射表编辑，真正的模型加载 / 动作播放仍在 Live2DCanvas 与
 * 主进程 modelLibrary 中。重构点：
 * 1. 手势映射、点击互动改为可增删的动态列表；
 * 2. 动作选择从只读 <select> 升级为可搜索 / 可手输的 Combobox；
 * 3. 动作在当前模型里不存在时，明确提示「将回退 Idle」；
 * 4. BPM / 台词输入 / 模型路径全部 300ms 防抖，拖动滑块不再高频写 localStorage。
 */

const MOTION_INTENTS: ReadonlyArray<string> = ['Happy', 'Sad', 'Thinking']

const EXPRESSION_INTENTS: ReadonlyArray<string> = [
  'smile',
  'happy',
  'sad',
  'angry',
  'surprised',
  'shy',
]

const EMPTY_INTERACTION: InteractionConfig = { motion: '', dialogues: [] }

type HintKind = 'info' | 'error'

interface HintState {
  kind: HintKind
  text: string
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isSafeMapKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= 80 &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  )
}

function parseDialogues(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((dialogue) => dialogue.trim())
    .filter((dialogue) => dialogue.length > 0)
    .slice(0, 20)
}

function gestureDisplayName(key: string): string {
  if (key === 'victory') {
    return `Victory（${HAND_GESTURE_LABELS.victory}）`
  }
  if (key === 'thumbs_up') {
    return `Thumbs Up（${HAND_GESTURE_LABELS.thumbs_up}）`
  }
  if (key === 'open_palm') {
    return `Open Palm（${HAND_GESTURE_LABELS.open_palm}）`
  }
  return key
}

interface UnknownActionHintProps {
  value: string
  /** 当前模型是否已经给出可信的动作清单 */
  knowledgeReady: boolean
  /** 该值是否存在于当前模型 */
  known: boolean
  fallbackText: string
}

function UnknownActionHint({
  value,
  knowledgeReady,
  known,
  fallbackText,
}: UnknownActionHintProps): ReactElement | null {
  if (!knowledgeReady || value.trim().length === 0 || known) {
    return null
  }
  return (
    <p className="flex items-start justify-end gap-1 text-right text-[10px] leading-relaxed text-amber-600">
      <span aria-hidden>⚠️</span>
      <span>该动作可能不存在，{fallbackText}</span>
    </p>
  )
}

interface DialogueEditorProps {
  rowKey: string
  dialogues: readonly string[]
  disabled: boolean
  onCommit: (key: string, dialogues: string[]) => void
}

/**
 * 单行台词编辑器。
 *
 * 每个映射行独立一个防抖实例：修改一行的台词不会让整张表都排队提交，
 * 也不会因为父组件重渲染而重置输入光标。
 */
function DialogueEditor({ rowKey, dialogues, disabled, onCommit }: DialogueEditorProps): ReactElement {
  const joined = dialogues.join('，')
  const field = useDebouncedField<string>(joined, (next) => {
    onCommit(rowKey, parseDialogues(next))
  })

  return (
    <input
      type="text"
      value={field.value}
      disabled={disabled}
      onChange={(event) => {
        field.setValue(event.target.value)
      }}
      onBlur={field.flush}
      placeholder="随机台词，用逗号分隔，例如：别捏耳朵，好痒"
      spellCheck={false}
      className="w-full rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed"
    />
  )
}

export default function ModelMappingSection({
  themeColor,
  active,
}: SettingsSectionProps): ReactElement {
  const modelPath = useAppStore((state) => state.model.path)
  const motionMap = useAppStore((state) => state.model.motionMap)
  const expressionMap = useAppStore((state) => state.model.expressionMap)
  const enableInteraction = useAppStore((state) => state.model.enableInteraction)
  const interactionMap = useAppStore((state) => state.model.interactionMap)
  const rhythmEnabled = useAppStore((state) => state.model.rhythm.enabled)
  const rhythmBpm = useAppStore((state) => state.model.rhythm.bpm)
  const rhythmUseMicrophone = useAppStore((state) => state.model.rhythm.useMicrophone)
  const gesturesEnabled = useAppStore((state) => state.model.gestures.enabled)
  const gesturesMotionMap = useAppStore((state) => state.model.gestures.motionMap)
  const updateModel = useAppStore((state) => state.updateModel)

  const [models, setModels] = useState<ModelEntry[]>([])
  const [descriptor, setDescriptor] = useState<ModelDescriptor | null>(null)
  const [descriptorLoading, setDescriptorLoading] = useState<boolean>(false)
  const [importing, setImporting] = useState<boolean>(false)
  const [hint, setHint] = useState<HintState | null>(null)

  const [newGestureKey, setNewGestureKey] = useState<string>('')
  const [newGestureMotion, setNewGestureMotion] = useState<string>('')
  const [newInteractionKey, setNewInteractionKey] = useState<string>('')
  const [newInteractionMotion, setNewInteractionMotion] = useState<string>('')

  /** 空字符串表示「用内置默认模型」 */
  const effectivePath = modelPath.trim().length > 0 ? modelPath.trim() : DEFAULT_MODEL_URL

  const modelPathField = useDebouncedField<string>(modelPath, (next) => {
    updateModel({ path: next.trim() })
  })

  const refreshModels = useCallback(async (): Promise<void> => {
    try {
      const list = await window.electronAPI.listModels()
      setModels(list)
    } catch (error: unknown) {
      setHint({ kind: 'error', text: `读取模型列表失败：${toMessage(error)}` })
    }
  }, [])

  useEffect(() => {
    if (!active) {
      return
    }
    void refreshModels()
  }, [active, refreshModels])

  useEffect(() => {
    if (!active) {
      return
    }
    let disposed = false
    setDescriptorLoading(true)

    void (async () => {
      try {
        const next = await window.electronAPI.describeModel(effectivePath)
        if (!disposed) {
          setDescriptor(next)
        }
      } catch (error: unknown) {
        if (!disposed) {
          setDescriptor(null)
          setHint({ kind: 'error', text: `读取动作清单失败：${toMessage(error)}` })
        }
      } finally {
        if (!disposed) {
          setDescriptorLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
    }
  }, [active, effectivePath])

  /** 动作组去重：设置面板只关心「组名」，播放时同组内随机 */
  const motionGroups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const motion of descriptor?.motions ?? []) {
      counts.set(motion.group, (counts.get(motion.group) ?? 0) + 1)
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count }))
  }, [descriptor])

  const motionOptions = useMemo<readonly ComboboxOption[]>(
    () =>
      motionGroups.map((group) => ({
        value: group.name,
        label: group.name,
        hint: `${String(group.count)} 个动作`,
      })),
    [motionGroups],
  )

  const expressionOptions = useMemo<readonly ComboboxOption[]>(
    () =>
      (descriptor?.expressions ?? []).map((expression) => ({
        value: expression.name,
        label: expression.name,
      })),
    [descriptor],
  )

  /** 已映射但模型里不存在的旧值也要显示出来，否则用户无法发现映射已失效 */
  const motionRows = useMemo(() => {
    const extras = Object.keys(motionMap).filter(
      (key) => !MOTION_INTENTS.some((intent) => intent === key),
    )
    return [...MOTION_INTENTS, ...extras]
  }, [motionMap])

  const expressionRows = useMemo(() => {
    const extras = Object.keys(expressionMap).filter(
      (key) => !EXPRESSION_INTENTS.some((intent) => intent === key),
    )
    return [...EXPRESSION_INTENTS, ...extras]
  }, [expressionMap])

  const gestureRows = useMemo(() => Object.keys(gesturesMotionMap), [gesturesMotionMap])
  const interactionRows = useMemo(() => Object.keys(interactionMap), [interactionMap])

  const knowledgeReady = descriptor !== null && !descriptorLoading

  const currentModelListed = models.some((entry) => entry.path === modelPath)
  const motionKnown = (value: string): boolean =>
    motionGroups.some((group) => group.name === value)

  const handleModelChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const next = event.target.value
    modelPathField.replace(next)
    updateModel({ path: next })
    setHint(null)
  }

  const handleImport = async (): Promise<void> => {
    if (importing) {
      return
    }
    setImporting(true)
    setHint({ kind: 'info', text: '正在解压并净化模型包，大模型可能要几十秒…' })

    try {
      const result = await window.electronAPI.importModel()
      if (result.canceled) {
        setHint(null)
        return
      }
      if (!result.ok || result.model === undefined) {
        const details = result.warnings ?? []
        setHint({
          kind: 'error',
          text: details.length > 0 ? `${result.message}\n${details.join('；')}` : result.message,
        })
        return
      }

      modelPathField.replace(result.model.path)
      updateModel({ path: result.model.path })
      await refreshModels()

      const warnings = result.warnings ?? []
      setHint({
        kind: 'info',
        text: warnings.length > 0 ? `${result.message}\n提示：${warnings.join('；')}` : result.message,
      })
    } catch (error: unknown) {
      setHint({ kind: 'error', text: `导入失败：${toMessage(error)}` })
    } finally {
      setImporting(false)
    }
  }

  const handleMotionEntryChange = (intent: string, value: string): void => {
    const current = useAppStore.getState().model.motionMap
    updateModel({ motionMap: { ...current, [intent]: value } })
  }

  const handleExpressionEntryChange = (intent: string, value: string): void => {
    const current = useAppStore.getState().model.expressionMap
    updateModel({ expressionMap: { ...current, [intent]: value } })
  }

  const handleInteractionToggle = (): void => {
    updateModel({ enableInteraction: !enableInteraction })
  }

  const handleRhythmToggle = (): void => {
    const current = useAppStore.getState().model.rhythm
    updateModel({ rhythm: { ...current, enabled: !current.enabled } })
  }

  const handleRhythmMicToggle = (): void => {
    const current = useAppStore.getState().model.rhythm
    updateModel({ rhythm: { ...current, useMicrophone: !current.useMicrophone } })
  }

  const handleGestureToggle = (): void => {
    const current = useAppStore.getState().model.gestures
    updateModel({ gestures: { ...current, enabled: !current.enabled } })
  }

  const handleGestureMotionChange = (key: string, value: string): void => {
    const current = useAppStore.getState().model.gestures
    // 行可能已经被删除：忽略迟到的防抖提交，避免把映射项“复活”
    if (current.motionMap[key] === undefined) {
      return
    }
    updateModel({
      gestures: {
        ...current,
        motionMap: { ...current.motionMap, [key]: value },
      },
    })
  }

  const handleDeleteGesture = (key: string): void => {
    const current = useAppStore.getState().model.gestures
    const nextMap: Record<string, string> = { ...current.motionMap }
    delete nextMap[key]
    updateModel({ gestures: { ...current, motionMap: nextMap } })
    setHint({ kind: 'info', text: `已删除手势映射：${key}` })
  }

  const handleAddGesture = (): void => {
    const key = newGestureKey.trim()
    if (!isSafeMapKey(key)) {
      setHint({ kind: 'error', text: '手势键不能为空，长度需在 1~80 之间' })
      return
    }
    const current = useAppStore.getState().model.gestures
    if (current.motionMap[key] !== undefined) {
      setHint({ kind: 'error', text: `手势键「${key}」已存在` })
      return
    }
    updateModel({
      gestures: {
        ...current,
        motionMap: { ...current.motionMap, [key]: newGestureMotion.trim() },
      },
    })
    setNewGestureKey('')
    setNewGestureMotion('')
    setHint({ kind: 'info', text: `已添加手势映射：${key}` })
  }

  const handleInteractionMotionChange = (key: string, motion: string): void => {
    const map = useAppStore.getState().model.interactionMap
    const existing = map[key]
    if (existing === undefined) {
      return
    }
    updateModel({ interactionMap: { ...map, [key]: { ...existing, motion } } })
  }

  const handleInteractionDialoguesChange = (key: string, dialogues: string[]): void => {
    const map = useAppStore.getState().model.interactionMap
    const existing = map[key]
    if (existing === undefined) {
      return
    }
    updateModel({ interactionMap: { ...map, [key]: { ...existing, dialogues } } })
  }

  const handleDeleteInteraction = (key: string): void => {
    const map = useAppStore.getState().model.interactionMap
    const nextMap: Record<string, InteractionConfig> = { ...map }
    delete nextMap[key]
    updateModel({ interactionMap: nextMap })
    setHint({ kind: 'info', text: `已删除互动映射：${key}` })
  }

  const handleAddInteraction = (): void => {
    const key = newInteractionKey.trim()
    if (!isSafeMapKey(key)) {
      setHint({ kind: 'error', text: '互动键不能为空，长度需在 1~80 之间' })
      return
    }
    const map = useAppStore.getState().model.interactionMap
    if (map[key] !== undefined) {
      setHint({ kind: 'error', text: `互动键「${key}」已存在` })
      return
    }
    updateModel({
      interactionMap: {
        ...map,
        [key]: { motion: newInteractionMotion.trim(), dialogues: [] },
      },
    })
    setNewInteractionKey('')
    setNewInteractionMotion('')
    setHint({ kind: 'info', text: `已添加互动映射：${key}` })
  }

  const handleTestMotion = async (name: string): Promise<void> => {
    const control = window.playLive2D
    if (control === undefined) {
      setHint({ kind: 'error', text: '模型还没加载完成，等画面出现后再点测试' })
      return
    }
    try {
      const started = await control.motion(name)
      setHint(
        started
          ? { kind: 'info', text: `已播放动作组「${name}」` }
          : { kind: 'error', text: `动作组「${name}」播放失败：模型里可能没有这个组` },
      )
    } catch (error: unknown) {
      setHint({ kind: 'error', text: `播放动作异常：${toMessage(error)}` })
    }
  }

  const handleTestExpression = async (name: string): Promise<void> => {
    const control = window.playLive2D
    if (control === undefined) {
      setHint({ kind: 'error', text: '模型还没加载完成，等画面出现后再点测试' })
      return
    }
    try {
      const applied = await control.expression(name)
      setHint(
        applied
          ? { kind: 'info', text: `已切换表情「${name}」` }
          : { kind: 'error', text: `表情「${name}」设置失败：模型里可能没有这个表情` },
      )
    } catch (error: unknown) {
      setHint({ kind: 'error', text: `设置表情异常：${toMessage(error)}` })
    }
  }

  return (
    <div className="space-y-4">
      {/* ---------- 模型库 ---------- */}
      <HighlightField fieldId="model-library">
        <SettingsSubCard
          title="模型库"
          description="一键导入 .zip / .rar，主进程会解压、净化并落到 userData/models。"
        >
          <div className="flex items-center justify-between">
            <p className="text-[10px] text-ink-faint">
              {models.length > 0 ? `共 ${String(models.length)} 个模型` : '尚未发现模型'}
            </p>
            <button
              type="button"
              aria-label="刷新模型列表"
              title="重新扫描模型目录"
              onClick={() => {
                void refreshModels()
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/60 bg-white/60 text-ink-soft transition-colors hover:bg-white/90"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
            </button>
          </div>

          <select
            aria-label="选择模型"
            value={modelPath}
            onChange={handleModelChange}
            className={`${INPUT_CLASS} cursor-pointer`}
          >
            <option value="">内置默认模型</option>
            {models.map((entry) => (
              <option key={`${entry.source}:${entry.path}`} value={entry.path}>
                {entry.name}
                {entry.source === 'user' ? '（导入）' : '（内置）'}
              </option>
            ))}
            {!currentModelListed && modelPath.trim().length > 0 ? (
              <option value={modelPath}>{modelPath}（清单外）</option>
            ) : null}
          </select>

          <button
            type="button"
            disabled={importing}
            onClick={() => {
              void handleImport()
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
            style={{ backgroundColor: themeColor }}
          >
            {importing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <Download className="h-3.5 w-3.5" strokeWidth={2} />
            )}
            {importing ? '导入中…' : '一键导入模型包（.zip / .rar）'}
          </button>

          <div className="space-y-1.5">
            <label htmlFor="settings-model-path" className={LABEL_CLASS}>
              手动路径（高级）
            </label>
            <input
              id="settings-model-path"
              type="text"
              value={modelPathField.value}
              onChange={(event) => {
                modelPathField.setValue(event.target.value)
              }}
              onBlur={() => {
                modelPathField.flush()
                const next = modelPathField.value.trim()
                if (next !== modelPath) {
                  modelPathField.replace(next)
                  updateModel({ path: next })
                }
              }}
              placeholder={DEFAULT_MODEL_URL}
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono text-xs`}
            />
            <p className="text-[10px] leading-relaxed text-ink-faint">
              停止输入 300ms 后自动生效；路径错误时画布会显示红色提示，不会白屏。
            </p>
          </div>

          {hint !== null ? (
            <p
              className={`whitespace-pre-wrap rounded-lg px-3 py-2 text-[11px] leading-relaxed ${
                hint.kind === 'error' ? 'bg-rose-50/90 text-rose-600' : 'bg-white/70 text-ink-soft'
              }`}
            >
              {hint.text}
            </p>
          ) : null}

          <div className="rounded-xl border border-white/50 bg-white/40 px-3 py-2">
            <p className="text-[10px] leading-relaxed text-ink-faint">
              {descriptorLoading
                ? '正在读取当前模型的动作清单…'
                : descriptor === null
                  ? '读不到当前模型的清单：路径可能不存在，或文件不是合法的 model3.json。'
                  : `当前模型：${String(motionGroups.length)} 组动作 / ${String(
                      descriptor.expressions.length,
                    )} 个表情`}
            </p>
          </div>
        </SettingsSubCard>
      </HighlightField>

      {/* ---------- 动作映射 ---------- */}
      <HighlightField fieldId="motion-map">
        <SettingsSubCard
          title="动作映射"
          description="左列是 AI 输出的意图，右列绑定模型里真实存在的动作组。未绑定时回退 Idle。"
        >
          <div className="space-y-2">
            {motionRows.map((intent) => {
              const value = motionMap[intent] ?? ''
              const known = !knowledgeReady || motionKnown(value)
              const fieldId = `settings-motion-${intent}`
              return (
                <div key={intent} className="flex items-start gap-2">
                  <label
                    htmlFor={fieldId}
                    className="mt-2 w-16 shrink-0 truncate font-mono text-[11px] text-ink-soft"
                    title={intent}
                  >
                    {intent}
                  </label>
                  <div className="min-w-0 flex-1">
                    <ActionCombobox
                      id={fieldId}
                      value={value}
                      options={motionOptions}
                      onChange={(next) => {
                        handleMotionEntryChange(intent, next)
                      }}
                      ariaLabel={`${intent} 对应的动作组`}
                      placeholder="选择或输入动作组…"
                    />
                    <UnknownActionHint
                      value={value}
                      knowledgeReady={knowledgeReady}
                      known={known}
                      fallbackText="将回退 Idle"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={value.length === 0}
                    title="用当前模型试播这个动作组"
                    onClick={() => {
                      void handleTestMotion(value)
                    }}
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" strokeWidth={2} />
                  </button>
                </div>
              )
            })}
          </div>
        </SettingsSubCard>
      </HighlightField>

      {/* ---------- 表情映射 ---------- */}
      <HighlightField fieldId="expression-map">
        <SettingsSubCard
          title="表情映射"
          description="右列来自模型里的 exp3 表情文件；留空表示该情绪不切表情。"
        >
          <div className="space-y-2">
            {expressionRows.map((intent) => {
              const value = expressionMap[intent] ?? ''
              const known =
                !knowledgeReady ||
                descriptor?.expressions.some((expression) => expression.name === value) === true
              const fieldId = `settings-expression-${intent}`
              return (
                <div key={intent} className="flex items-start gap-2">
                  <label
                    htmlFor={fieldId}
                    className="mt-2 w-16 shrink-0 truncate font-mono text-[11px] text-ink-soft"
                    title={intent}
                  >
                    {intent}
                  </label>
                  <div className="min-w-0 flex-1">
                    <ActionCombobox
                      id={fieldId}
                      value={value}
                      options={expressionOptions}
                      onChange={(next) => {
                        handleExpressionEntryChange(intent, next)
                      }}
                      ariaLabel={`${intent} 对应的表情`}
                      placeholder="选择或输入表情名…"
                    />
                    <UnknownActionHint
                      value={value}
                      knowledgeReady={knowledgeReady}
                      known={known}
                      fallbackText="将跳过表情切换"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={value.length === 0}
                    title="用当前模型试播这个表情"
                    onClick={() => {
                      void handleTestExpression(value)
                    }}
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" strokeWidth={2} />
                  </button>
                </div>
              )
            })}
          </div>
        </SettingsSubCard>
      </HighlightField>

      {/* ---------- 点击互动（动态列表） ---------- */}
      <HighlightField fieldId="interaction-map">
        <SettingsSubCard
          title="点击互动"
          description="点击 / 滑动模型部位时触发的动作与台词。列表可自由增删。"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={LABEL_CLASS}>启用点触互动</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
                {descriptorLoading
                  ? '正在读取当前模型的 HitAreas…'
                  : (descriptor?.hitAreas.length ?? 0) > 0
                    ? `模型声明了 ${String(descriptor?.hitAreas.length ?? 0)} 个 HitAreas；下面的键名需要与命中区一致。`
                    : '当前模型没有声明 HitAreas，运行时会降级为 Head / Body。'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enableInteraction}
              aria-label="开启点触互动"
              onClick={handleInteractionToggle}
              className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
                enableInteraction ? '' : 'bg-ink-faint/40'
              }`}
              style={enableInteraction ? { backgroundColor: themeColor } : undefined}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  enableInteraction ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div
            aria-disabled={!enableInteraction}
            className={
              enableInteraction
                ? 'space-y-2'
                : 'pointer-events-none space-y-2 opacity-40 transition-opacity'
            }
          >
            {interactionRows.length === 0 ? (
              <p className="rounded-xl bg-white/50 px-3 py-2 text-[10px] text-ink-faint">
                还没有互动映射。用下方「添加映射」创建 Head / Body / SwipeLeft 等键。
              </p>
            ) : null}

            {interactionRows.map((key) => {
              const config = interactionMap[key] ?? EMPTY_INTERACTION
              const known = !knowledgeReady || motionKnown(config.motion)
              const fieldId = `settings-interaction-motion-${key}`
              const dialogueId = `settings-interaction-dialogues-${key}`
              return (
                <div
                  key={key}
                  className="space-y-1.5 rounded-xl border border-white/50 bg-white/30 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] font-medium text-ink-soft">
                      {key}
                    </span>
                    <span className="text-[10px] text-ink-faint">
                      {config.dialogues.length > 0
                        ? `${String(config.dialogues.length)} 句台词`
                        : '未配置台词'}
                    </span>
                    <button
                      type="button"
                      aria-label={`删除互动映射 ${key}`}
                      title="删除这条映射"
                      onClick={() => {
                        handleDeleteInteraction(key)
                      }}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={2} />
                    </button>
                  </div>

                  <div>
                    <label htmlFor={fieldId} className="sr-only">
                      {key} 触发的动作
                    </label>
                    <ActionCombobox
                      id={fieldId}
                      value={config.motion}
                      options={motionOptions}
                      disabled={!enableInteraction}
                      onChange={(next) => {
                        handleInteractionMotionChange(key, next)
                      }}
                      ariaLabel={`${key} 触发的动作`}
                      placeholder="（不触发动作）或输入动作组"
                    />
                    <UnknownActionHint
                      value={config.motion}
                      knowledgeReady={knowledgeReady}
                      known={known}
                      fallbackText="将回退 Idle"
                    />
                  </div>

                  <div>
                    <label htmlFor={dialogueId} className="sr-only">
                      {key} 的随机台词，逗号分隔
                    </label>
                    <DialogueEditor
                      rowKey={key}
                      dialogues={config.dialogues}
                      disabled={!enableInteraction}
                      onCommit={handleInteractionDialoguesChange}
                    />
                  </div>
                </div>
              )
            })}
          </div>

          <div className="grid gap-2 rounded-xl border border-dashed border-white/70 bg-white/30 p-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
            <input
              type="text"
              value={newInteractionKey}
              onChange={(event) => {
                setNewInteractionKey(event.target.value)
              }}
              placeholder="触发键，例如 Head / LeftEar"
              spellCheck={false}
              className="w-full rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80"
            />
            <ActionCombobox
              value={newInteractionMotion}
              options={motionOptions}
              onChange={setNewInteractionMotion}
              onDraftChange={setNewInteractionMotion}
              ariaLabel="新互动映射的动作"
              placeholder="选择动作（可留空）"
            />
            <button
              type="button"
              onClick={handleAddInteraction}
              className="flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-[10px] font-semibold text-white shadow-card transition-opacity hover:opacity-90"
              style={{ backgroundColor: themeColor }}
            >
              <Plus className="h-3 w-3" strokeWidth={2} />
              添加映射
            </button>
          </div>
        </SettingsSubCard>
      </HighlightField>

      {/* ---------- 手势映射（动态列表） ---------- */}
      <HighlightField fieldId="gesture-map">
        <SettingsSubCard
          title="摄像头手势"
          description="摄像头开启时识别 Victory / Thumbs Up / Open Palm；键名可自由增删。"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={LABEL_CLASS}>启用手势动作</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
                识别到手势后触发右侧动作；1.5 秒冷却防误触。未映射 / 动作不存在时回退 Idle。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={gesturesEnabled}
              aria-label="开启手势动作"
              onClick={handleGestureToggle}
              className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
                gesturesEnabled ? '' : 'bg-ink-faint/40'
              }`}
              style={gesturesEnabled ? { backgroundColor: themeColor } : undefined}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  gesturesEnabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div
            className={
              gesturesEnabled
                ? 'space-y-2'
                : 'pointer-events-none space-y-2 opacity-40 transition-opacity'
            }
          >
            {gestureRows.length === 0 ? (
              <p className="rounded-xl bg-white/50 px-3 py-2 text-[10px] text-ink-faint">
                还没有手势映射。用下方「添加手势」创建 victory / thumbs_up 等键。
              </p>
            ) : null}

            {gestureRows.map((key) => {
              const value = gesturesMotionMap[key] ?? ''
              const known = !knowledgeReady || motionKnown(value)
              const fieldId = `settings-gesture-${key}`
              return (
                <div key={key} className="flex items-start gap-2">
                  <label
                    htmlFor={fieldId}
                    className="mt-2 w-24 shrink-0 truncate text-[11px] text-ink-soft"
                    title={key}
                  >
                    {gestureDisplayName(key)}
                  </label>
                  <div className="min-w-0 flex-1">
                    <ActionCombobox
                      id={fieldId}
                      value={value}
                      options={motionOptions}
                      disabled={!gesturesEnabled}
                      onChange={(next) => {
                        handleGestureMotionChange(key, next)
                      }}
                      ariaLabel={`${key} 触发的动作`}
                      placeholder="（不触发动作）或输入动作组"
                    />
                    <UnknownActionHint
                      value={value}
                      knowledgeReady={knowledgeReady}
                      known={known}
                      fallbackText="将回退 Idle"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={value.length === 0 || !gesturesEnabled}
                    title="用当前模型试播这个动作组"
                    onClick={() => {
                      void handleTestMotion(value)
                    }}
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除手势映射 ${key}`}
                    title="删除这条映射"
                    onClick={() => {
                      handleDeleteGesture(key)
                    }}
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-faint transition-colors hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3 w-3" strokeWidth={2} />
                  </button>
                </div>
              )
            })}
          </div>

          <div className="grid gap-2 rounded-xl border border-dashed border-white/70 bg-white/30 p-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
            <input
              type="text"
              value={newGestureKey}
              onChange={(event) => {
                setNewGestureKey(event.target.value)
              }}
              placeholder="手势键，例如 Thumbs_Down"
              spellCheck={false}
              className="w-full rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80"
            />
            <ActionCombobox
              value={newGestureMotion}
              options={motionOptions}
              onChange={setNewGestureMotion}
              onDraftChange={setNewGestureMotion}
              ariaLabel="新手势映射的动作"
              placeholder="选择动作（可留空）"
            />
            <button
              type="button"
              onClick={handleAddGesture}
              className="flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-[10px] font-semibold text-white shadow-card transition-opacity hover:opacity-90"
              style={{ backgroundColor: themeColor }}
            >
              <Plus className="h-3 w-3" strokeWidth={2} />
              添加手势
            </button>
          </div>

          <p className="text-[10px] leading-relaxed text-ink-faint">
            手势来自 MediaPipe GestureRecognizer；未检测到摄像头或模型缺失时仅禁用此功能，不影响视线追踪。
          </p>
        </SettingsSubCard>
      </HighlightField>

      {/* ---------- 音乐律动 ---------- */}
      <HighlightField fieldId="rhythm-map">
        <SettingsSubCard
          title="音乐律动"
          description="系统媒体播放时按 BPM 轻微摇摆身体与头部；失焦、休眠或停止播放会自动平滑归零。"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className={LABEL_CLASS}>启用律动</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
                BPM 滑块停止拖动 300ms 后才写入，摆动幅度会平滑过渡。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={rhythmEnabled}
              aria-label="开启音乐律动"
              onClick={handleRhythmToggle}
              className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
                rhythmEnabled ? '' : 'bg-ink-faint/40'
              }`}
              style={rhythmEnabled ? { backgroundColor: themeColor } : undefined}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  rhythmEnabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          <div
            className={
              rhythmEnabled
                ? 'space-y-2'
                : 'pointer-events-none space-y-2 opacity-40 transition-opacity'
            }
          >
            <DebouncedRangeField
              label="节拍 BPM"
              htmlFor="settings-rhythm-bpm"
              value={rhythmBpm}
              min={60}
              max={180}
              step={5}
              disabled={!rhythmEnabled}
              onCommit={(next) => {
                const current = useAppStore.getState().model.rhythm
                updateModel({
                  rhythm: {
                    ...current,
                    bpm: Math.min(180, Math.max(60, Math.round(next))),
                  },
                })
              }}
            />

            <label className="flex cursor-pointer items-start gap-2 text-[10px] leading-relaxed text-ink-soft">
              <input
                type="checkbox"
                checked={rhythmUseMicrophone}
                disabled={!rhythmEnabled}
                onChange={handleRhythmMicToggle}
                className="mt-0.5 h-3.5 w-3.5 cursor-pointer accent-halo-600 disabled:cursor-not-allowed"
              />
              <span>
                使用麦克风环境音调制摇摆幅度
                <span className="block text-ink-faint">
                  仅在播放且窗口聚焦时占用麦克风；语音识别进行中会自动让位。
                </span>
              </span>
            </label>
          </div>
        </SettingsSubCard>
      </HighlightField>
    </div>
  )
}
