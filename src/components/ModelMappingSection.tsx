import { Download, Loader2, Play, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import {
  HAND_GESTURE_LABELS,
  type HandGestureKind,
} from '@/core/gestureTypes'
import { DEFAULT_MODEL_URL } from '@/core/modelDefaults'
import { useAppStore } from '@/store/useAppStore'
import type { InteractionConfig } from '@/store/useAppStore'
import type { ModelDescriptor, ModelEntry } from '../../shared/ipc'

/**
 * 模型库 & 动作映射（Sprint 9）。
 *
 * 这里解决两件事：
 * 1. 一键导入：选 .zip/.rar，主进程解压 + 净化后落到 userData/models；
 * 2. 让用户「看见」模型真正有什么：动作组和表情列表来自主进程扫描的
 *    model3.json（散装文件也会被扫出来），映射表格因此是下拉框而不是自由文本。
 */

export interface ModelMappingSectionProps {
  themeColor: string
  /** 当前 Tab 是否激活：抽屉没打开就不发 IPC */
  active: boolean
}

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

/** AI 会输出的动作意图；值必须与 aiService 的协议/actionRouter 对得上 */
const MOTION_INTENTS: ReadonlyArray<string> = ['Happy', 'Sad', 'Thinking']

/** AI 会输出的表情意图 */
const EXPRESSION_INTENTS: ReadonlyArray<string> = ['smile', 'happy', 'sad', 'angry', 'surprised', 'shy']

type HintKind = 'info' | 'error'

const GESTURE_ROWS: ReadonlyArray<{ kind: HandGestureKind; label: string }> = [
  { kind: 'victory', label: 'Victory' },
  { kind: 'thumbs_up', label: 'Thumbs Up' },
  { kind: 'open_palm', label: 'Open Palm' },
]

interface HintState {
  kind: HintKind
  text: string
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default function ModelMappingSection({
  themeColor,
  active,
}: ModelMappingSectionProps): ReactElement {
  const model = useAppStore((state) => state.model)
  const updateModel = useAppStore((state) => state.updateModel)

  const [models, setModels] = useState<ModelEntry[]>([])
  const [descriptor, setDescriptor] = useState<ModelDescriptor | null>(null)
  const [descriptorLoading, setDescriptorLoading] = useState<boolean>(false)
  const [importing, setImporting] = useState<boolean>(false)
  const [hint, setHint] = useState<HintState | null>(null)
  const [dialogueDrafts, setDialogueDrafts] = useState<Record<string, string>>({})

  /** 空字符串表示「用内置默认模型」 */
  const effectivePath = model.path.trim().length > 0 ? model.path.trim() : DEFAULT_MODEL_URL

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

  /** 已映射但模型里不存在的旧值也要显示出来，否则用户无法发现映射已失效 */
  const motionRows = useMemo(() => {
    const extras = Object.keys(model.motionMap).filter(
      (key) => !MOTION_INTENTS.some((intent) => intent === key),
    )
    return [...MOTION_INTENTS, ...extras]
  }, [model.motionMap])

  const expressionRows = useMemo(() => {
    const extras = Object.keys(model.expressionMap).filter(
      (key) => !EXPRESSION_INTENTS.some((intent) => intent === key),
    )
    return [...EXPRESSION_INTENTS, ...extras]
  }, [model.expressionMap])

  /** 模型真实 HitAreas + 固定滑动手势；没有 HitAreas 时降级为 Head/Body */
  const interactionKeys = useMemo(() => {
    const hitAreas = descriptor?.hitAreas ?? []
    const base = hitAreas.length > 0 ? hitAreas : ['Head', 'Body']
    return [...new Set([...base, 'SwipeLeft', 'SwipeRight'])]
  }, [descriptor])

  // 切换模型时清掉旧输入框草稿，避免显示上一个模型的台词
  useEffect(() => {
    setDialogueDrafts({})
  }, [descriptor?.path])

  const emptyInteraction: InteractionConfig = { motion: '', dialogues: [] }

  const currentModelListed = models.some((entry) => entry.path === model.path)

  const handleModelChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    updateModel({ path: event.target.value })
    setHint(null)
  }

  const handlePathInput = (event: ChangeEvent<HTMLInputElement>): void => {
    updateModel({ path: event.target.value })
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
    updateModel({ motionMap: { ...model.motionMap, [intent]: value } })
  }

  const handleExpressionEntryChange = (intent: string, value: string): void => {
    updateModel({ expressionMap: { ...model.expressionMap, [intent]: value } })
  }

  const handleInteractionToggle = (): void => {
    const enabled = useAppStore.getState().model.enableInteraction
    updateModel({ enableInteraction: !enabled })
  }

  const handleRhythmToggle = (): void => {
    updateModel({ rhythm: { ...model.rhythm, enabled: !model.rhythm.enabled } })
  }

  const handleRhythmBpmChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const next = Number(event.target.value)
    if (!Number.isFinite(next)) {
      return
    }
    updateModel({
      rhythm: { ...model.rhythm, bpm: Math.min(180, Math.max(60, Math.round(next))) },
    })
  }

  const handleRhythmMicToggle = (): void => {
    updateModel({ rhythm: { ...model.rhythm, useMicrophone: !model.rhythm.useMicrophone } })
  }

  const handleGestureToggle = (): void => {
    updateModel({ gestures: { ...model.gestures, enabled: !model.gestures.enabled } })
  }

  const handleGestureMotionChange = (kind: HandGestureKind, value: string): void => {
    updateModel({
      gestures: {
        ...model.gestures,
        motionMap: { ...model.gestures.motionMap, [kind]: value },
      },
    })
  }

  const handleInteractionMotionChange = (key: string, motion: string): void => {
    const map = useAppStore.getState().model.interactionMap
    const existing = map[key] ?? { motion: '', dialogues: [] }
    updateModel({ interactionMap: { ...map, [key]: { ...existing, motion } } })
  }

  const handleInteractionDialoguesChange = (key: string, value: string): void => {
    setDialogueDrafts((previous) => ({ ...previous, [key]: value }))

    const dialogues = value
      .split(/[,，]/)
      .map((dialogue) => dialogue.trim())
      .filter((dialogue) => dialogue.length > 0)
      .slice(0, 20)

    const map = useAppStore.getState().model.interactionMap
    const existing = map[key] ?? { motion: '', dialogues: [] }
    updateModel({ interactionMap: { ...map, [key]: { ...existing, dialogues } } })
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
    <div className="space-y-4 rounded-2xl border border-white/60 bg-white/35 p-3.5">
      <div className="flex items-center justify-between">
        <div>
          <p className={LABEL_CLASS}>模型库</p>
          <p className="mt-0.5 text-[10px] text-ink-faint">
            {models.length > 0 ? `共 ${String(models.length)} 个模型` : '尚未发现模型'}
          </p>
        </div>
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
        value={model.path}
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
        {!currentModelListed && model.path.trim().length > 0 ? (
          <option value={model.path}>{model.path}（清单外）</option>
        ) : null}
      </select>

      <div className="flex gap-2">
        <button
          type="button"
          disabled={importing}
          onClick={() => {
            void handleImport()
          }}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
          style={{ backgroundColor: themeColor }}
        >
          {importing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
          ) : (
            <Download className="h-3.5 w-3.5" strokeWidth={2} />
          )}
          {importing ? '导入中…' : '一键导入模型包（.zip / .rar）'}
        </button>
      </div>

      <p className="text-[10px] leading-relaxed text-ink-faint">
        导入时会自动搜索 model3.json，把骨架/贴图/动作/表情统一改名收进
        <span className="font-mono"> userData/models </span>
        下的标准目录；中文名与空格不会再导致加载失败。
      </p>

      <div className="space-y-1.5">
        <label htmlFor="settings-model-path" className={LABEL_CLASS}>
          手动路径（高级）
        </label>
        <input
          id="settings-model-path"
          type="text"
          value={model.path}
          onChange={handlePathInput}
          placeholder={DEFAULT_MODEL_URL}
          spellCheck={false}
          className={`${INPUT_CLASS} font-mono text-xs`}
        />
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

      <div className="space-y-2">
        <p className={LABEL_CLASS}>动作映射</p>
        <p className="text-[10px] leading-relaxed text-ink-faint">
          左列是 AI 输出的意图，右列绑定模型里真实存在的动作组。未绑定时回退 Idle。
        </p>
        <div className="space-y-1.5">
          {motionRows.map((intent) => {
            const value = model.motionMap[intent] ?? ''
            const known = motionGroups.some((group) => group.name === value)
            const selectId = `settings-motion-${intent}`
            return (
              <div key={intent} className="flex items-center gap-2">
                <label
                  htmlFor={selectId}
                  className="w-16 shrink-0 truncate font-mono text-[11px] text-ink-soft"
                  title={intent}
                >
                  {intent}
                </label>
                <select
                  id={selectId}
                  value={value}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                    handleMotionEntryChange(intent, event.target.value)
                  }}
                  className="min-w-0 flex-1 cursor-pointer rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-white/80"
                >
                  <option value="">（未映射，回退 Idle）</option>
                  {motionGroups.map((group) => (
                    <option key={group.name} value={group.name}>
                      {group.name}（{String(group.count)} 个动作）
                    </option>
                  ))}
                  {value.length > 0 && !known ? (
                    <option value={value}>{value}（模型里不存在）</option>
                  ) : null}
                </select>
                <button
                  type="button"
                  disabled={value.length === 0}
                  title="用当前模型试播这个动作组"
                  onClick={() => {
                    void handleTestMotion(value)
                  }}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3 w-3" strokeWidth={2} />
                </button>
              </div>
            )
          })}
        </div>
      </div>

      <div className="space-y-2">
        <p className={LABEL_CLASS}>表情映射</p>
        <p className="text-[10px] leading-relaxed text-ink-faint">
          右列来自模型里的 exp3 表情文件；留空表示该情绪不切表情。
        </p>
        <div className="space-y-1.5">
          {expressionRows.map((intent) => {
            const value = model.expressionMap[intent] ?? ''
            const known =
              descriptor === null
                ? false
                : descriptor.expressions.some((expression) => expression.name === value)
            const selectId = `settings-expression-${intent}`
            return (
              <div key={intent} className="flex items-center gap-2">
                <label
                  htmlFor={selectId}
                  className="w-16 shrink-0 truncate font-mono text-[11px] text-ink-soft"
                  title={intent}
                >
                  {intent}
                </label>
                <select
                  id={selectId}
                  value={value}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                    handleExpressionEntryChange(intent, event.target.value)
                  }}
                  className="min-w-0 flex-1 cursor-pointer rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-white/80"
                >
                  <option value="">（不播放表情）</option>
                  {(descriptor?.expressions ?? []).map((expression) => (
                    <option key={expression.name} value={expression.name}>
                      {expression.name}
                    </option>
                  ))}
                  {value.length > 0 && !known ? (
                    <option value={value}>{value}（模型里不存在）</option>
                  ) : null}
                </select>
                <button
                  type="button"
                  disabled={value.length === 0}
                  title="用当前模型试播这个表情"
                  onClick={() => {
                    void handleTestExpression(value)
                  }}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3 w-3" strokeWidth={2} />
                </button>
              </div>
            )
          })}
        </div>
      </div>

      <div className="space-y-2 border-t border-white/50 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={LABEL_CLASS}>互动配置</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
              开启点触互动（点击/滑动触发动作和台词）
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={model.enableInteraction}
            aria-label="开启点触互动"
            onClick={handleInteractionToggle}
            className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
              model.enableInteraction ? '' : 'bg-ink-faint/40'
            }`}
            style={model.enableInteraction ? { backgroundColor: themeColor } : undefined}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                model.enableInteraction ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <p className="text-[10px] leading-relaxed text-ink-faint">
          {descriptorLoading
            ? '正在读取当前模型的 HitAreas…'
            : (descriptor?.hitAreas.length ?? 0) > 0
              ? `已读取 ${String(descriptor?.hitAreas.length ?? 0)} 个 HitAreas；另加固定的左右滑动。`
              : '当前模型没有声明 HitAreas，已降级为 Head / Body 两个区域。'}
        </p>

        <div
          aria-disabled={!model.enableInteraction}
          className={
            model.enableInteraction
              ? 'space-y-2'
              : 'pointer-events-none space-y-2 opacity-40 transition-opacity'
          }
        >
          {interactionKeys.map((key) => {
            const config = model.interactionMap[key] ?? emptyInteraction
            const motionKnown = motionGroups.some((group) => group.name === config.motion)
            const selectId = `settings-interaction-motion-${key}`
            const inputId = `settings-interaction-dialogues-${key}`
            const draft = dialogueDrafts[key]
            return (
              <div
                key={key}
                className="space-y-1.5 rounded-xl border border-white/50 bg-white/30 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-medium text-ink-soft">{key}</span>
                  <span className="text-[10px] text-ink-faint">
                    {config.dialogues.length > 0 ? `${String(config.dialogues.length)} 句台词` : '未配置台词'}
                  </span>
                </div>

                <div>
                  <label htmlFor={selectId} className="sr-only">
                    {key} 触发的动作
                  </label>
                  <select
                    id={selectId}
                    value={config.motion}
                    disabled={!model.enableInteraction}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                      handleInteractionMotionChange(key, event.target.value)
                    }}
                    className="w-full cursor-pointer rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed"
                  >
                    <option value="">（不触发动作）</option>
                    {motionGroups.map((group) => (
                      <option key={group.name} value={group.name}>
                        {group.name}（{String(group.count)} 个动作）
                      </option>
                    ))}
                    {config.motion.length > 0 && !motionKnown ? (
                      <option value={config.motion}>{config.motion}（模型里不存在）</option>
                    ) : null}
                  </select>
                </div>

                <div>
                  <label htmlFor={inputId} className="sr-only">
                    {key} 的随机台词，逗号分隔
                  </label>
                  <input
                    id={inputId}
                    type="text"
                    value={draft ?? config.dialogues.join('，')}
                    disabled={!model.enableInteraction}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => {
                      handleInteractionDialoguesChange(key, event.target.value)
                    }}
                    onBlur={() => {
                      setDialogueDrafts((previous) => {
                        const next = { ...previous }
                        delete next[key]
                        return next
                      })
                    }}
                    placeholder="随机台词，用逗号分隔，例如：别捏耳朵，好痒"
                    spellCheck={false}
                    className="w-full rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed"
                  />
                </div>
              </div>
            )
          })}
        </div>
      </div>

      {/* ---------- 音乐律动（Sprint 8.4） ---------- */}
      <div className="space-y-2.5 border-t border-white/50 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={LABEL_CLASS}>音乐律动</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
              系统媒体播放时按 BPM 轻微摇摆身体与头部；失焦、休眠或停止播放会自动平滑归零。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={model.rhythm.enabled}
            aria-label="开启音乐律动"
            onClick={handleRhythmToggle}
            className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
              model.rhythm.enabled ? '' : 'bg-ink-faint/40'
            }`}
            style={model.rhythm.enabled ? { backgroundColor: themeColor } : undefined}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                model.rhythm.enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <div
          className={
            model.rhythm.enabled
              ? 'space-y-2'
              : 'pointer-events-none space-y-2 opacity-40 transition-opacity'
          }
        >
          <div className="flex items-center justify-between">
            <label htmlFor="settings-rhythm-bpm" className={LABEL_CLASS}>
              节拍 BPM
            </label>
            <span className="font-mono text-[11px] text-ink-soft">{model.rhythm.bpm}</span>
          </div>
          <input
            id="settings-rhythm-bpm"
            type="range"
            min={60}
            max={180}
            step={5}
            value={model.rhythm.bpm}
            disabled={!model.rhythm.enabled}
            onChange={handleRhythmBpmChange}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600 disabled:cursor-not-allowed"
          />

          <label className="flex cursor-pointer items-start gap-2 text-[10px] leading-relaxed text-ink-soft">
            <input
              type="checkbox"
              checked={model.rhythm.useMicrophone}
              disabled={!model.rhythm.enabled}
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
      </div>

      {/* ---------- 摄像头手势映射（Sprint 8.4） ---------- */}
      <div className="space-y-2.5 border-t border-white/50 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={LABEL_CLASS}>摄像头手势</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">
              摄像头开启时识别 Victory / Thumbs Up / Open Palm，触发对应动作；1.5 秒冷却防误触。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={model.gestures.enabled}
            aria-label="开启手势动作"
            onClick={handleGestureToggle}
            className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${
              model.gestures.enabled ? '' : 'bg-ink-faint/40'
            }`}
            style={model.gestures.enabled ? { backgroundColor: themeColor } : undefined}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                model.gestures.enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <div
          className={
            model.gestures.enabled
              ? 'space-y-1.5'
              : 'pointer-events-none space-y-1.5 opacity-40 transition-opacity'
          }
        >
          {GESTURE_ROWS.map((row) => {
            const value = model.gestures.motionMap[row.kind] ?? ''
            const known = motionGroups.some((group) => group.name === value)
            const selectId = `settings-gesture-${row.kind}`
            return (
              <div key={row.kind} className="flex items-center gap-2">
                <label
                  htmlFor={selectId}
                  className="w-20 shrink-0 truncate text-[11px] text-ink-soft"
                  title={`${row.label}（${HAND_GESTURE_LABELS[row.kind]}）`}
                >
                  {row.label}
                </label>
                <select
                  id={selectId}
                  value={value}
                  disabled={!model.gestures.enabled}
                  onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                    handleGestureMotionChange(row.kind, event.target.value)
                  }}
                  className="min-w-0 flex-1 cursor-pointer rounded-lg border border-white/70 bg-white/70 px-2 py-1.5 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed"
                >
                  <option value="">（不触发动作）</option>
                  {motionGroups.map((group) => (
                    <option key={group.name} value={group.name}>
                      {group.name}（{String(group.count)} 个动作）
                    </option>
                  ))}
                  {value.length > 0 && !known ? (
                    <option value={value}>{value}（模型里不存在）</option>
                  ) : null}
                </select>
                <button
                  type="button"
                  disabled={value.length === 0 || !model.gestures.enabled}
                  title="用当前模型试播这个动作组"
                  onClick={() => {
                    void handleTestMotion(value)
                  }}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/60 bg-white/70 text-ink-soft transition-colors hover:bg-white/95 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-3 w-3" strokeWidth={2} />
                </button>
              </div>
            )
          })}
          <p className="text-[10px] leading-relaxed text-ink-faint">
            手势来自 MediaPipe GestureRecognizer；未检测到摄像头或模型缺失时仅禁用此功能，不影响视线追踪。
          </p>
        </div>
      </div>
    </div>
  )
}
