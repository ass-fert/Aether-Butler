import { RotateCcw, ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, IconButton, Input, Slider, Textarea } from '@/components/ui'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import {
  clearAiApiKey,
  importLegacyAiKeyIfAny,
  refreshAiKeyStatus,
  setAiApiKey,
} from '@/core/aiKeyService'
import { readLegacyAiKey } from '@/core/aiKeyMigration'
import { useAppStore } from '@/store/useAppStore'
import { SettingField, SettingsSubCard } from '../SettingsUi'
import type { SettingsSectionProps } from '../settingsTypes'

const DEFAULT_TEMPERATURE = 0.7

type KeyBusy = 'save' | 'clear' | 'legacy' | null

interface KeyNotice {
  kind: 'success' | 'error' | 'info'
  text: string
}

/**
 * AI 引擎设置。
 *
 * 性能约定：
 * - 每个字段只订阅自己那一格状态，改 Prompt 不会让其它字段重渲染；
 * - 文本 / 滑块先写本地草稿，300ms 后再写 Zustand + persist；
 * - onBlur 立即 flush，切到别的分类时 Hook 的卸载清理也会提交。
 *
 * API Key（Batch A）：
 * - 不再保存在 localStorage / store，也不回显；
 * - 输入新 Key → 保存到主进程 secureStore，保存后清空输入；
 * - 支持清除 Key；旧版暂存 Key 可在此重试导入。
 */
export default function AiEngineSection(_props: SettingsSectionProps): ReactElement {
  const baseUrl = useAppStore((state) => state.ai.baseUrl)
  const modelName = useAppStore((state) => state.ai.model)
  const temperature = useAppStore((state) => state.ai.temperature)
  const prompt = useAppStore((state) => state.ai.prompt)
  const aiKeyStatus = useAppStore((state) => state.aiKeyStatus)
  const updateAi = useAppStore((state) => state.updateAi)

  const [keyDraft, setKeyDraft] = useState<string>('')
  const [keyBusy, setKeyBusy] = useState<KeyBusy>(null)
  const [keyNotice, setKeyNotice] = useState<KeyNotice | null>(null)
  const [legacyPending, setLegacyPending] = useState<boolean>(false)

  const baseUrlField = useDebouncedField<string>(baseUrl, (next) => {
    updateAi({ baseUrl: next })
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

  useEffect(() => {
    setLegacyPending(readLegacyAiKey() !== null)
    void refreshAiKeyStatus()
  }, [])

  const handleResetTemperature = (): void => {
    temperatureField.replace(DEFAULT_TEMPERATURE)
    updateAi({ temperature: DEFAULT_TEMPERATURE })
  }

  const handleSaveKey = async (): Promise<void> => {
    const key = keyDraft.trim()
    if (key.length === 0) {
      setKeyNotice({ kind: 'error', text: '请输入新的 API Key。' })
      return
    }
    if (keyBusy !== null) {
      return
    }
    setKeyBusy('save')
    setKeyNotice(null)
    try {
      const result = await setAiApiKey(key)
      if (result.ok) {
        // 保存后立即清空输入，不保留/回显 Key
        setKeyDraft('')
        setKeyNotice({ kind: 'success', text: 'API Key 已保存到主进程安全存储。' })
      } else {
        setKeyNotice({ kind: 'error', text: result.error.message })
      }
    } finally {
      setKeyBusy(null)
    }
  }

  const handleClearKey = async (): Promise<void> => {
    if (keyBusy !== null) {
      return
    }
    setKeyBusy('clear')
    setKeyNotice(null)
    try {
      const result = await clearAiApiKey()
      if (result.ok) {
        setKeyDraft('')
        setKeyNotice({ kind: 'success', text: '已从主进程安全存储中清除 API Key。' })
      } else {
        setKeyNotice({ kind: 'error', text: result.error.message })
      }
    } finally {
      setKeyBusy(null)
    }
  }

  const handleRetryLegacyImport = async (): Promise<void> => {
    if (keyBusy !== null) {
      return
    }
    setKeyBusy('legacy')
    setKeyNotice(null)
    try {
      const outcome = await importLegacyAiKeyIfAny()
      await refreshAiKeyStatus()
      if (outcome === 'imported') {
        setKeyNotice({ kind: 'success', text: '旧版 API Key 已导入主进程安全存储。' })
      } else if (outcome === 'none') {
        setKeyNotice({ kind: 'info', text: '没有检测到待迁移的旧版 API Key。' })
      } else {
        setKeyNotice({
          kind: 'error',
          text: '旧版 API Key 导入失败，暂存副本仍保留；请稍后重试或重启应用后自动重试。',
        })
      }
      setLegacyPending(readLegacyAiKey() !== null)
    } finally {
      setKeyBusy(null)
    }
  }

  const pending =
    baseUrlField.pending ||
    modelField.pending ||
    temperatureField.pending ||
    promptField.pending

  const configured = aiKeyStatus === 'configured'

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
          <Input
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
          />
        </SettingField>

        <SettingField
          fieldId="ai-api-key"
          label="API Key"
          htmlFor="settings-api-key"
          hint="Key 只保存在主进程安全存储（Windows 使用 DPAPI）。输入新 Key 保存后不会回显；渲染层、日志与诊断包都不包含 Key。请求由主进程发往你填的 API 地址。"
        >
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-halo-600" strokeWidth={2} />
              <span className="text-ink-soft">主进程安全存储：</span>
              <span className={configured ? 'font-medium text-emerald-600' : 'font-medium text-amber-600'}>
                {configured ? '已配置' : '未配置'}
              </span>
            </div>

            <div className="flex items-end gap-2">
              <Input
                id="settings-api-key"
                type="password"
                value={keyDraft}
                onChange={(event) => {
                  setKeyDraft(event.target.value)
                }}
                placeholder="输入新的 API Key（保存后不会回显）"
                spellCheck={false}
                autoComplete="new-password"
                disabled={keyBusy !== null}
                className="min-w-0 flex-1 font-mono"
              />
              <Button
                variant="primary"
                size="md"
                loading={keyBusy === 'save'}
                disabled={keyBusy !== null || keyDraft.trim().length === 0}
                onClick={() => {
                  void handleSaveKey()
                }}
                className="shrink-0"
              >
                保存
              </Button>
            </div>

            {configured ? (
              <Button
                variant="danger"
                size="sm"
                loading={keyBusy === 'clear'}
                disabled={keyBusy !== null}
                onClick={() => {
                  void handleClearKey()
                }}
                icon={<Trash2 className="h-3 w-3" strokeWidth={2} />}
              >
                清除 Key
              </Button>
            ) : null}

            {legacyPending ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] leading-relaxed text-amber-700">
                <p>检测到旧版 API Key 待迁移，当前暂存在本机独立键中。</p>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={keyBusy === 'legacy'}
                  disabled={keyBusy !== null}
                  onClick={() => {
                    void handleRetryLegacyImport()
                  }}
                  className="mt-1.5"
                >
                  重试导入
                </Button>
              </div>
            ) : null}

            {keyNotice !== null ? (
              <p
                className={`rounded-lg px-3 py-2 text-[11px] leading-relaxed ${
                  keyNotice.kind === 'success'
                    ? 'bg-emerald-50/80 text-emerald-700'
                    : keyNotice.kind === 'error'
                      ? 'bg-rose-50/80 text-rose-700'
                      : 'bg-white/70 text-ink-soft'
                }`}
              >
                {keyNotice.text}
              </p>
            ) : null}
          </div>
        </SettingField>

        <SettingField
          fieldId="ai-model"
          label="模型名称"
          htmlFor="settings-model"
          hint="例如 deepseek-chat / deepseek-reasoner"
        >
          <Input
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
            <IconButton
              label="恢复默认温度"
              tooltip="恢复默认 0.7"
              title="恢复默认 0.7"
              size="sm"
              onClick={handleResetTemperature}
              icon={<RotateCcw className="h-3 w-3" strokeWidth={2} />}
            />
          }
        >
          <Slider
            id="settings-temperature"
            value={temperatureField.value}
            min={0}
            max={1.5}
            step={0.1}
            label="温度"
            formatValue={(value) => value.toFixed(1)}
            onChange={(next) => {
              temperatureField.setValue(next)
            }}
            onBlur={temperatureField.flush}
          />
        </SettingField>
      </SettingsSubCard>

      <SettingsSubCard
        title="人格与协议"
        description="只写性格与说话方式；JSON 输出协议由程序自动追加，无需你维护。"
      >
        <SettingField fieldId="ai-prompt" label="系统人设" htmlFor="settings-prompt">
          <Textarea
            id="settings-prompt"
            value={promptField.value}
            onChange={(event) => {
              promptField.setValue(event.target.value)
            }}
            onBlur={promptField.flush}
            rows={6}
            placeholder="你是主人的 AI 管家…"
            resize="none"
            className="leading-relaxed"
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
