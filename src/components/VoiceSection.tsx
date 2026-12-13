import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Laptop,
  Loader2,
  RefreshCw,
  WifiOff,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { HighlightField } from '@/components/settings/SettingsSearchContext'
import { DebouncedRangeField } from '@/components/settings/SettingsUi'
import type { VoiceModelInspection } from '../../shared/ipc'
import { isWebSpeechSupported } from '@/core/useWebSpeech'
import { findVoiceModelPreset, VOICE_MODEL_PRESETS } from '@/core/voiceModel'
import { STT_ENGINE_KINDS, type SttEngineKind } from '@/core/voice.types'
import { useAppStore } from '@/store/useAppStore'

export interface VoiceSectionProps {
  themeColor: string
}

const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

const ENGINE_META: Record<
  SttEngineKind,
  { label: string; tagline: string; icon: ReactElement }
> = {
  offline: {
    label: '离线本地引擎',
    tagline: 'Sherpa-ONNX 本地推理，不联网，需要先放好模型',
    icon: <Laptop className="h-4 w-4" strokeWidth={1.9} />,
  },
  online: {
    label: '在线 Web Speech',
    tagline: '浏览器云端识别，无需模型，但需要网络且受构建限制',
    icon: <WifiOff className="h-4 w-4" strokeWidth={1.9} />,
  },
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 语音识别设置（Sprint 14）。
 *
 * 只做三件事：选引擎、给离线引擎一个「模型到底有没有就位」的真相、
 * 把两条路各自的坑写在用户眼皮底下（离线=要下模型；在线=要网络/可能不可用）。
 *
 * 不改 `voice.enabled`：切换引擎由 `useVoiceEngine` 统一处理（强制停旧引擎 +
 * 关语音模式），这里只写 `voiceModel` 配置。
 */
export default function VoiceSection({ themeColor }: VoiceSectionProps): ReactElement {
  const engine = useAppStore((state) => state.voiceModel.sttEngine)
  const modelId = useAppStore((state) => state.voiceModel.modelId)
  const silenceMs = useAppStore((state) => state.voiceModel.silenceMs)
  const bargeIn = useAppStore((state) => state.voiceModel.bargeIn)
  const updateVoiceModel = useAppStore((state) => state.updateVoiceModel)
  const voiceError = useAppStore((state) => state.voice.error)

  const [inspection, setInspection] = useState<VoiceModelInspection | null>(null)
  const [checking, setChecking] = useState<boolean>(false)
  const [hint, setHint] = useState<string>('')

  const webSupported = isWebSpeechSupported()
  const preset = findVoiceModelPreset(modelId)

  const inspect = useCallback(async (): Promise<void> => {
    const api = window.electronAPI
    if (api === undefined) {
      return
    }
    setChecking(true)
    try {
      const result = await api.inspectVoiceModel(modelId)
      setInspection(result)
      setHint(result.ready ? '模型已就位，可以开始语音对话' : '模型还没有就位')
    } catch (error: unknown) {
      setHint(`检查失败：${toMessage(error)}`)
    } finally {
      setChecking(false)
    }
  }, [modelId])

  // 进入本 Tab / 换模型 id 时自动体检一次，用户不用先点按钮才知道行不行
  useEffect(() => {
    void inspect()
  }, [inspect])

  const handleEngineChange = (next: SttEngineKind): void => {
    if (next === engine) {
      return
    }
    updateVoiceModel({ sttEngine: next })
    setHint(
      next === 'offline'
        ? '已切到离线引擎：语音已关闭，需要重新点麦克风开启'
        : '已切到在线引擎：语音已关闭，需要重新点麦克风开启',
    )
  }

  const handleOpenModelDir = (): void => {
    void window.electronAPI.openVoiceModelDir()
  }

  const handleOpenDownload = (url: string): void => {
    void window.electronAPI.openExternal(url)
  }

  return (
    <div className="space-y-4">
      {/* ---------- 引擎选择 ---------- */}
      <HighlightField fieldId="voice-engine">
        <div className="space-y-2">
          <p className={LABEL_CLASS}>语音识别引擎</p>
          <div className="space-y-2">
            {STT_ENGINE_KINDS.map((kind) => {
              const meta = ENGINE_META[kind]
              const active = engine === kind
              return (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    handleEngineChange(kind)
                  }}
                  className={`flex w-full items-start gap-3 rounded-2xl border p-3 text-left transition-colors ${
                    active
                      ? 'border-transparent bg-white/90 shadow-card'
                      : 'border-white/60 bg-white/45 hover:bg-white/70'
                  }`}
                >
                  <span
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border"
                    style={{
                      borderColor: active ? themeColor : 'rgba(126,144,166,0.5)',
                      backgroundColor: active ? themeColor : 'transparent',
                    }}
                  >
                    {active ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                      {meta.icon}
                      {meta.label}
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-ink-faint">
                      {meta.tagline}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
          <p className="text-[10px] leading-relaxed text-ink-faint">
            切换引擎会先停掉当前引擎并释放麦克风，语音模式随之关闭，需要重新点麦克风开启。
          </p>
        </div>
      </HighlightField>

      {/* ---------- 离线引擎缺模型：红色拦截提示 ---------- */}
      {engine === 'offline' && inspection !== null && inspection.ready === false ? (
        <div
          role="alert"
          className="rounded-2xl border border-rose-300/80 bg-rose-50/95 p-4 shadow-card backdrop-blur-md"
        >
          <div className="flex items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
              <AlertTriangle className="h-4 w-4" strokeWidth={2} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-rose-700">离线语音引擎缺少模型</p>
              <p className="mt-0.5 text-[10px] leading-relaxed text-rose-700/90">
                当前选择的是离线引擎，但没有在模型目录里找到可加载的 Sherpa-ONNX 模型。
                语音功能将无法启动，请先把模型解压到模型文件夹。
              </p>
              <p className="mt-1 select-text break-all rounded-lg bg-white/60 px-2 py-1 font-mono text-[10px] leading-relaxed text-rose-700/80">
                {inspection.dir}
              </p>
              <button
                type="button"
                onClick={handleOpenModelDir}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-semibold text-white shadow-card transition-colors hover:bg-rose-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
              >
                <FolderOpen className="h-3.5 w-3.5" strokeWidth={2} />
                打开模型文件夹
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---------- 离线引擎：模型状态 ---------- */}
      {engine === 'offline' ? (
        <HighlightField fieldId="voice-model">
          <div className="space-y-2 rounded-2xl border border-white/60 bg-white/45 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                  {inspection?.ready === true ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" strokeWidth={2} />
                  ) : (
                    <RefreshCw className="h-4 w-4 text-amber-500" strokeWidth={2} />
                  )}
                  模型状态
                </p>
                <p className="mt-0.5 break-all text-[10px] leading-relaxed text-ink-faint">
                  {inspection?.dir ?? '读取中…'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  void inspect()
                }}
                disabled={checking}
                className="shrink-0 rounded-md border border-white/70 bg-white/80 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                {checking ? '检查中…' : '检查模型文件'}
              </button>
            </div>

          <p
            className={`text-[11px] leading-relaxed ${
              inspection?.ready === true ? 'text-emerald-600' : 'text-amber-600'
            }`}
          >
            {inspection === null
              ? '正在检查模型目录…'
              : inspection.ready
                ? `已识别到 ${String(inspection.files.length)} 个模型文件（${inspection.layout}）`
                : '模型不可用，点下方「打开语音模型文件夹」把模型解压进去'}
          </p>

          {inspection !== null && inspection.ready === false && inspection.message !== null ? (
            <p className="whitespace-pre-line rounded-lg bg-amber-50/80 px-3 py-2 text-[10px] leading-relaxed text-amber-700">
              {inspection.message}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleOpenModelDir}
              className="flex items-center gap-1.5 rounded-lg border border-white/70 bg-white/80 px-2.5 py-1.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
            >
              <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.9} />
              打开语音模型文件夹
            </button>
          </div>

            {inspection !== null && inspection.ready === false ? (
              <div className="space-y-1.5 border-t border-white/50 pt-2">
                <p className="text-[10px] font-medium text-ink-soft">还没下载？点一下用浏览器打开：</p>
                {VOICE_MODEL_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      handleOpenDownload(item.url)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/70 bg-white/70 px-2.5 py-1.5 text-left text-[10px] text-ink-soft transition-colors hover:bg-white"
                  >
                    <span className="min-w-0 truncate">
                      {item.label}（约 {String(item.sizeMB)} MB）
                    </span>
                    <ExternalLink className="h-3 w-3 shrink-0" strokeWidth={2} />
                  </button>
                ))}
                {preset === null ? (
                  <p className="text-[10px] leading-relaxed text-ink-faint">
                    当前模型 id 不在推荐清单里，请自行下载对应的 Sherpa-ONNX 离线模型。
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </HighlightField>
      ) : null}

      {/* ---------- 在线引擎：提示与检测 ---------- */}
      {engine === 'online' ? (
        <div className="space-y-2 rounded-2xl border border-white/60 bg-white/45 p-4">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
            <WifiOff className="h-4 w-4 text-sky-500" strokeWidth={2} />
            在线识别前提
          </p>
          <ul className="space-y-1 text-[10px] leading-relaxed text-ink-soft">
            <li>• 需保持网络畅通（国内部分网络需代理），识别请求会发送到浏览器厂商的云端服务。</li>
            <li>• 本 Electron 构建是否可用取决于打包时的语音服务凭据，见下方检测结果。</li>
            <li>• 失败时应用会提示并自动关闭语音，不会卡在「正在聆听」。</li>
          </ul>
          <p
            className={`rounded-lg px-3 py-2 text-[10px] leading-relaxed ${
              webSupported ? 'bg-sky-50/80 text-sky-700' : 'bg-rose-50/90 text-rose-600'
            }`}
          >
            {webSupported
              ? '检测结果：当前构建暴露了 SpeechRecognition 接口。若 start() 后立刻报 network，说明服务端不可达（Electron 构建常见），请改用离线引擎。'
              : '检测结果：当前构建没有 window.SpeechRecognition，在线引擎不可用，请改用离线引擎。'}
          </p>
        </div>
      ) : null}

      {/* ---------- 通用参数 ---------- */}
      <DebouncedRangeField
        fieldId="voice-silence"
        label="静音断句阈值"
        htmlFor="settings-voice-silence"
        hint="连续静音超过这个时长就认为一句话说完（仅离线引擎生效）。拖动时只更新本地草稿，停止 300ms 后再写入。"
        value={silenceMs}
        min={300}
        max={3000}
        step={50}
        onCommit={(next) => {
          updateVoiceModel({ silenceMs: next })
        }}
        formatValue={(next) => `${String(Math.round(next))} ms`}
        inputClassName="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
      />

      <HighlightField fieldId="voice-barge-in">
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/60 bg-white/45 p-4">
          <div>
            <p className="text-sm font-semibold text-ink">开口即打断（Barge-in）</p>
            <p className="mt-0.5 text-[10px] text-ink-faint">
              播报时检测到用户开口就立刻停下，两种引擎都生效
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={bargeIn}
            aria-label="开口即打断"
            onClick={() => {
              updateVoiceModel({ bargeIn: !bargeIn })
            }}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
              bargeIn ? '' : 'bg-ink-faint/40'
            }`}
            style={bargeIn ? { backgroundColor: themeColor } : undefined}
          >
            <span
              className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                bargeIn ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
      </HighlightField>

      {voiceError !== null ? (
        <p className="whitespace-pre-line rounded-lg bg-rose-50/90 px-3 py-2 text-[10px] leading-relaxed text-rose-600">
          ⚠️ {voiceError}
        </p>
      ) : null}

      {hint.length > 0 ? (
        <p className="flex items-center gap-1.5 text-[10px] text-ink-faint">
          {checking ? <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} /> : null}
          {hint}
        </p>
      ) : null}
    </div>
  )
}
