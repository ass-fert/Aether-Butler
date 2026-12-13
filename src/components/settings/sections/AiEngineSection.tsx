import { Eye, EyeOff, RotateCcw, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useAppStore } from '@/store/useAppStore'
import { INPUT_CLASS, SettingField, SettingsSubCard } from '../SettingsUi'
import type { SettingsSectionProps } from '../settingsTypes'

const DEFAULT_TEMPERATURE = 0.7

/**
 * AI 引擎设置。
 *
 * 性能约定：
 * - 每个字段只订阅自己那一格状态，改 Prompt 不会让 API Key 输入框重渲染；
 * - 文本 / 滑块先写本地草稿，300ms 后再写 Zustand + persist；
 * - onBlur 立即 flush，切到别的分类时 Hook 的卸载清理也会提交。
 */
export default function AiEngineSection(_props: SettingsSectionProps): ReactElement {
  const baseUrl = useAppStore((state) => state.ai.baseUrl)
  const apiKey = useAppStore((state) => state.ai.apiKey)
  const modelName = useAppStore((state) => state.ai.model)
  const temperature = useAppStore((state) => state.ai.temperature)
  const prompt = useAppStore((state) => state.ai.prompt)
  const updateAi = useAppStore((state) => state.updateAi)

  const [keyVisible, setKeyVisible] = useState<boolean>(false)

  const baseUrlField = useDebouncedField<string>(baseUrl, (next) => {
    updateAi({ baseUrl: next })
  })
  const apiKeyField = useDebouncedField<string>(apiKey, (next) => {
    updateAi({ apiKey: next })
  })
  const modelField = useDebouncedField<string>(modelName, (next) => {
    updateAi({ model: next })
  })
  const temperatureField = useDebouncedField<number>(temperature, (next) => {
    updateAi({ temperature: next })
  })
  const promptField = useDebouncedField<string>(prompt, (next) => {
    updateAi({ prompt: next })
  })

  const handleResetTemperature = (): void => {
    temperatureField.replace(DEFAULT_TEMPERATURE)
    updateAi({ temperature: DEFAULT_TEMPERATURE })
  }

  const pending =
    baseUrlField.pending ||
    apiKeyField.pending ||
    modelField.pending ||
    temperatureField.pending ||
    promptField.pending

  return (
    <div className="space-y-5">
      <SettingsSubCard
        title="服务连接"
        description="兼容任意 OpenAI 标准接口（DeepSeek / Kimi / 本地 Ollama 等）。"
      >
        <SettingField
          fieldId="ai-base-url"
          label="API 地址"
          htmlFor="settings-base-url"
          hint="填根地址，不要带 /v1（代码会自动补 /v1/chat/completions）"
        >
          <input
            id="settings-base-url"
            type="text"
            value={baseUrlField.value}
            onChange={(event) => {
              baseUrlField.setValue(event.target.value)
            }}
            onBlur={() => {
              baseUrlField.flush()
              const next = baseUrlField.value.trim()
              if (next !== baseUrl) {
                baseUrlField.replace(next)
                updateAi({ baseUrl: next })
              }
            }}
            placeholder="https://api.deepseek.com"
            spellCheck={false}
            className={INPUT_CLASS}
          />
        </SettingField>

        <SettingField
          fieldId="ai-api-key"
          label="API Key"
          htmlFor="settings-api-key"
          hint="Key 仅存本机 localStorage，不上传任何服务器；请求由渲染进程直连你填的 API 地址。"
        >
          <div className="relative">
            <input
              id="settings-api-key"
              type={keyVisible ? 'text' : 'password'}
              value={apiKeyField.value}
              onChange={(event) => {
                apiKeyField.setValue(event.target.value)
              }}
              onBlur={apiKeyField.flush}
              placeholder="sk-..."
              spellCheck={false}
              autoComplete="off"
              className={`${INPUT_CLASS} pr-11 font-mono`}
            />
            <button
              type="button"
              aria-label={keyVisible ? '隐藏 API Key' : '显示 API Key'}
              onClick={() => {
                setKeyVisible((previous) => !previous)
              }}
              className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
            >
              {keyVisible ? (
                <EyeOff className="h-4 w-4" strokeWidth={2} />
              ) : (
                <Eye className="h-4 w-4" strokeWidth={2} />
              )}
            </button>
          </div>
          <div className="flex items-start gap-1.5 pt-1">
            <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0 text-halo-600" strokeWidth={2} />
            <p className="text-[10px] leading-relaxed text-ink-faint">
              凭据只写入本机持久化存储；更换设备或恢复默认设置后需要重新填写。
            </p>
          </div>
        </SettingField>

        <SettingField
          fieldId="ai-model"
          label="模型名称"
          htmlFor="settings-model"
          hint="例如 deepseek-chat / deepseek-reasoner"
        >
          <input
            id="settings-model"
            type="text"
            value={modelField.value}
            onChange={(event) => {
              modelField.setValue(event.target.value)
            }}
            onBlur={() => {
              modelField.flush()
              const next = modelField.value.trim()
              if (next !== modelName) {
                modelField.replace(next)
                updateAi({ model: next })
              }
            }}
            placeholder="deepseek-chat"
            spellCheck={false}
            className={INPUT_CLASS}
          />
        </SettingField>
      </SettingsSubCard>

      <SettingsSubCard
        title="生成参数"
        description="温度越低越稳定保守，越高越发散；日常管家建议 0.6 ~ 0.8。"
      >
        <SettingField
          fieldId="ai-temperature"
          label="温度 (temperature)"
          htmlFor="settings-temperature"
          hint="拖到松手 300ms 后才写入持久化，拖动过程不会触发 localStorage 高频写入。"
          aside={
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-ink-soft">
                {temperatureField.value.toFixed(1)}
              </span>
              <button
                type="button"
                aria-label="恢复默认温度"
                title="恢复默认 0.7"
                onClick={handleResetTemperature}
                className="flex h-6 w-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-white/70 hover:text-ink-soft"
              >
                <RotateCcw className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>
          }
        >
          <input
            id="settings-temperature"
            type="range"
            min={0}
            max={1.5}
            step={0.1}
            value={temperatureField.value}
            onChange={(event) => {
              const next = Number(event.target.value)
              if (Number.isFinite(next)) {
                temperatureField.setValue(next)
              }
            }}
            onBlur={temperatureField.flush}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600"
          />
        </SettingField>
      </SettingsSubCard>

      <SettingsSubCard
        title="人格与协议"
        description="只写性格与说话方式；JSON 输出协议由程序自动追加，无需你维护。"
      >
        <SettingField fieldId="ai-prompt" label="系统人设" htmlFor="settings-prompt">
          <textarea
            id="settings-prompt"
            value={promptField.value}
            onChange={(event) => {
              promptField.setValue(event.target.value)
            }}
            onBlur={promptField.flush}
            rows={6}
            placeholder="你是主人的 AI 管家…"
            className={`${INPUT_CLASS} resize-none leading-relaxed`}
          />
        </SettingField>
      </SettingsSubCard>

      <p className="flex items-center gap-1.5 text-[10px] text-ink-faint">
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${pending ? 'animate-pulse bg-amber-400' : 'bg-emerald-500'}`}
        />
        {pending ? '正在保存…（停止输入 300ms 后自动写入）' : '所有修改已保存'}
      </p>
    </div>
  )
}
