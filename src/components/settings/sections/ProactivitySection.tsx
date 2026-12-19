import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import {
  INPUT_CLASS,
  SettingField,
  SettingsCard,
} from '@/components/settings/SettingsUi'
import type { SettingsSectionProps } from '@/components/settings/settingsTypes'
import { pushOverlay } from '@/core/overlayQueue'
import { useAppStore } from '@/store/useAppStore'

function formatDateTime(timestamp: number): string {
  if (timestamp <= 0) {
    return '尚未记录'
  }
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function ToggleSwitch({
  checked,
  label,
  themeColor,
  onToggle,
}: {
  checked: boolean
  label: string
  themeColor: string
  onToggle: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        checked ? '' : 'bg-ink-faint/40'
      }`}
      style={checked ? { backgroundColor: themeColor } : undefined}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}

export default function ProactivitySection({
  themeColor,
}: SettingsSectionProps): ReactElement {
  const proactive = useAppStore((state) => state.proactive)
  const updateProactive = useAppStore((state) => state.updateProactive)
  const silentMode = useAppStore((state) => state.silentMode)
  const setSilentMode = useAppStore((state) => state.setSilentMode)
  const lastActiveInteractionTime = useAppStore(
    (state) => state.lastActiveInteractionTime,
  )
  const lastProactiveGreetingAt = useAppStore(
    (state) => state.lastProactiveGreetingAt,
  )

  const [heartbeatDraft, setHeartbeatDraft] = useState<string>(
    String(proactive.dailyLimits.heartbeat),
  )
  const [weatherDraft, setWeatherDraft] = useState<string>(
    String(proactive.dailyLimits.weather),
  )

  useEffect(() => {
    setHeartbeatDraft(String(proactive.dailyLimits.heartbeat))
  }, [proactive.dailyLimits.heartbeat])

  useEffect(() => {
    setWeatherDraft(String(proactive.dailyLimits.weather))
  }, [proactive.dailyLimits.weather])

  const commitDailyLimit = (kind: 'heartbeat' | 'weather', raw: string): void => {
    const parsed = Number(raw)
    const current = proactive.dailyLimits[kind]
    const clamped = Number.isInteger(parsed) ? Math.min(20, Math.max(1, parsed)) : current
    updateProactive({
      dailyLimits: {
        ...proactive.dailyLimits,
        [kind]: clamped,
      },
    })
    if (kind === 'heartbeat') {
      setHeartbeatDraft(String(clamped))
    } else {
      setWeatherDraft(String(clamped))
    }
  }

  return (
    <SettingsCard className="space-y-5">
      <SettingField
        fieldId="proactivity-master"
        label="主动问候"
        aside={
          <ToggleSwitch
            checked={proactive.enabled}
            label="开启主动问候"
            themeColor={themeColor}
            onToggle={() => {
              updateProactive({ enabled: !proactive.enabled })
            }}
          />
        }
        hint="关闭后心跳（闲置/定时）与天气突变 AI 问候不再发起；天气粒子建议、记账超支提醒、插件消息仍由下方抑制源治理。"
      >
        <p className="text-[10px] leading-relaxed text-ink-faint">
          心跳保留 2 小时冷却；是否真正打扰还要经过 Governor 的勿扰、静默、专注、全屏、连续忽略与每日上限判断。
        </p>
      </SettingField>

      <SettingField
        fieldId="proactivity-quiet"
        label="勿扰时段"
        aside={
          <ToggleSwitch
            checked={proactive.quietHours.enabled}
            label="开启勿扰时段"
            themeColor={themeColor}
            onToggle={() => {
              updateProactive({
                quietHours: {
                  ...proactive.quietHours,
                  enabled: !proactive.quietHours.enabled,
                },
              })
            }}
          />
        }
        hint="本地时间。时段内所有主动行为都不放行；提醒到点、专注结束等用户显式设置的行为不受影响。"
      >
        <div className="flex items-center gap-2">
          <input
            type="time"
            aria-label="勿扰开始时间"
            value={proactive.quietHours.start}
            disabled={!proactive.quietHours.enabled}
            onChange={(event) => {
              updateProactive({
                quietHours: { ...proactive.quietHours, start: event.target.value },
              })
            }}
            className={`${INPUT_CLASS} w-auto`}
          />
          <span className="text-xs text-ink-faint">至</span>
          <input
            type="time"
            aria-label="勿扰结束时间"
            value={proactive.quietHours.end}
            disabled={!proactive.quietHours.enabled}
            onChange={(event) => {
              updateProactive({
                quietHours: { ...proactive.quietHours, end: event.target.value },
              })
            }}
            className={`${INPUT_CLASS} w-auto`}
          />
        </div>
      </SettingField>

      <SettingField
        fieldId="proactivity-limits"
        label="每日上限"
        hint="按本地日期 0 点重置；主动问候与天气突变 AI 问候分别计数。天气粒子建议不占用天气额度。"
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="block text-[10px] text-ink-faint">主动问候最多</span>
            <input
              type="number"
              min={1}
              max={20}
              step={1}
              inputMode="numeric"
              value={heartbeatDraft}
              onChange={(event) => {
                setHeartbeatDraft(event.target.value)
              }}
              onBlur={() => {
                commitDailyLimit('heartbeat', heartbeatDraft)
              }}
              className={INPUT_CLASS}
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[10px] text-ink-faint">天气突变最多</span>
            <input
              type="number"
              min={1}
              max={20}
              step={1}
              inputMode="numeric"
              value={weatherDraft}
              onChange={(event) => {
                setWeatherDraft(event.target.value)
              }}
              onBlur={() => {
                commitDailyLimit('weather', weatherDraft)
              }}
              className={INPUT_CLASS}
            />
          </label>
        </div>
      </SettingField>

      <SettingField
        fieldId="proactivity-ignore"
        label="连续忽略降频"
        aside={
          <ToggleSwitch
            checked={proactive.ignoreDowngradeEnabled}
            label="开启连续忽略降频"
            themeColor={themeColor}
            onToggle={() => {
              updateProactive({
                ignoreDowngradeEnabled: !proactive.ignoreDowngradeEnabled,
              })
            }}
          />
        }
        hint="连续 2 次主动问候没有被用户交互回应时暂停 4 小时；用户任何真实交互都会重置连续忽略和暂停。关闭开关则不启用降频。"
      >
        <p className="text-[10px] leading-relaxed text-ink-faint">
          “用户交互”包括在应用内点击、按键、滚轮、发消息、本地命令、语音终稿、点击模型、打开快捷条和托盘静默切换。
        </p>
      </SettingField>

      <SettingField fieldId="proactivity-suppression" label="抑制源">
        <div className="space-y-1.5 rounded-2xl border border-white/60 bg-white/45 p-3.5 text-[10px] leading-relaxed text-ink-soft">
          <p>强制抑制：勿扰时段、静默模式、专注进行中、全屏应用。</p>
          <p>
            全屏检测在 Windows 下复用 PowerShell 查询 Shell 通知状态；非 Windows、PowerShell
            不可用或查询失败时回落 Electron 近似并标记 degraded，不会因此拒绝所有主动行为。
          </p>
          <p>会议/通话自动抑制当前不实现（缺少可靠系统接口），只能手动使用静默模式或勿扰时段。</p>
        </div>
      </SettingField>

      <SettingField
        fieldId="proactivity-silence"
        label="立即静默"
        aside={
          <ToggleSwitch
            checked={silentMode}
            label="立即静默"
            themeColor={themeColor}
            onToggle={() => {
              useAppStore.getState().markActiveInteraction()
              const next = !silentMode
              setSilentMode(next)
              pushOverlay({
                id: 'silent-mode',
                kind: 'silent',
                title: next ? '已进入静默模式' : '已恢复发声',
                tone: 'info',
                dismissible: true,
              })
            }}
          />
        }
        hint="复用 Batch B 的 silentMode：静默时所有主动行为停止，恢复后按原规则恢复；语音播报同时静音。"
      >
        <p className="text-[10px] text-ink-faint">
          当前状态：{silentMode ? '静默中' : '正常'}。也可以使用托盘菜单或今日面板的静默快捷入口。
        </p>
      </SettingField>

      <SettingField fieldId="proactivity-last" label="上次交互与主动问候">
        <div className="space-y-1 rounded-2xl border border-white/60 bg-white/45 p-3.5 text-[10px] leading-relaxed text-ink-soft">
          <p>上次交互：{formatDateTime(lastActiveInteractionTime)}</p>
          <p>上次主动问候：{formatDateTime(lastProactiveGreetingAt)}</p>
        </div>
      </SettingField>
    </SettingsCard>
  )
}
