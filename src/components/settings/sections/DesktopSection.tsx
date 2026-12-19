import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import {
  INPUT_CLASS,
  SettingField,
  SettingsCard,
} from '@/components/settings/SettingsUi'
import type { SettingsSectionProps } from '@/components/settings/settingsTypes'
import { useAppStore } from '@/store/useAppStore'
import type {
  DesktopApplyResult,
  DesktopRuntimeState,
  DesktopSettings,
} from '../../../../shared/ipc'

function sameDesktopSettings(a: DesktopSettings, b: DesktopSettings): boolean {
  return (
    a.closeToTray === b.closeToTray &&
    a.launchAtLogin === b.launchAtLogin &&
    a.quickInputShortcut === b.quickInputShortcut
  )
}

function ToggleSwitch({
  checked,
  label,
  themeColor,
  disabled = false,
  onToggle,
}: {
  checked: boolean
  label: string
  themeColor: string
  disabled?: boolean
  onToggle: () => void
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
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

export default function DesktopSection({
  themeColor,
}: SettingsSectionProps): ReactElement {
  const desktop = useAppStore((state) => state.desktop)
  const updateDesktop = useAppStore((state) => state.updateDesktop)
  const [shortcutDraft, setShortcutDraft] = useState<string>(
    desktop.quickInputShortcut,
  )
  const [runtime, setRuntime] = useState<DesktopRuntimeState | null>(null)
  const [shortcutError, setShortcutError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState<boolean>(false)

  useEffect(() => {
    setShortcutDraft(desktop.quickInputShortcut)
  }, [desktop.quickInputShortcut])

  useEffect(() => {
    const bridge = window.electronAPI
    if (bridge === undefined) {
      return
    }
    const desktopAtMount = useAppStore.getState().desktop
    let cancelled = false
    void bridge.desktop
      .getState()
      .then((state) => {
        if (cancelled) {
          return
        }
        setRuntime(state)
        setShortcutError(state.shortcutError)
        if (state.platform !== 'unknown') {
          const current = useAppStore.getState().desktop
          // 扫描期间用户已经改过设置时，不能用旧的 getState 响应把它覆盖回去。
          if (
            sameDesktopSettings(current, desktopAtMount) &&
            !sameDesktopSettings(current, state.settings)
          ) {
            updateDesktop(state.settings)
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessage('无法读取桌面集成状态，请稍后重试。')
        }
      })
    return () => {
      cancelled = true
    }
  }, [updateDesktop])

  const apply = async (next: DesktopSettings): Promise<void> => {
    const bridge = window.electronAPI
    if (bridge === undefined) {
      setShortcutError('无法与主进程通信，请稍后重试。')
      return
    }
    setBusy(true)
    try {
      const result: DesktopApplyResult = await bridge.desktop.apply(next)
      setShortcutError(result.shortcutError)
      setMessage(result.message)
      setRuntime((previous) => {
        if (previous === null) {
          return previous
        }
        return {
          ...previous,
          settings: result.settings,
          shortcutRegistered: result.shortcutRegistered,
          shortcutError: result.shortcutError,
        }
      })
      // 主进程可能把非法快捷键回落默认，或保留旧绑定；以主进程最终生效值为准。
      updateDesktop(result.settings)
      setShortcutDraft(result.settings.quickInputShortcut)
    } catch (error: unknown) {
      setShortcutError(
        `应用桌面设置失败：${error instanceof Error ? error.message : '请稍后重试。'}`,
      )
    } finally {
      setBusy(false)
    }
  }

  const applyShortcut = (): void => {
    const current = useAppStore.getState().desktop
    void apply({ ...current, quickInputShortcut: shortcutDraft })
  }

  const shortcutRegistered = runtime?.shortcutRegistered ?? null
  const trayAvailable = runtime?.trayAvailable ?? true
  const supportsAutostart = runtime?.supportsAutostart ?? true

  return (
    <SettingsCard className="space-y-5">
      <SettingField
        fieldId="desktop-shortcut"
        label="快捷输入快捷键"
        hint="输入 Electron accelerator，例如 Alt+Space / Control+Alt+K。格式非法会回落 Alt+Space；被系统或其他应用占用时保留旧绑定并显示错误。"
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={shortcutDraft}
            onChange={(event) => {
              setShortcutDraft(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                applyShortcut()
              }
            }}
            aria-label="快捷输入快捷键"
            spellCheck={false}
            autoComplete="off"
            className={`${INPUT_CLASS} min-w-0 flex-1`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={applyShortcut}
            className="rounded-xl px-3 py-2.5 text-xs font-semibold text-white shadow-card transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            style={{ backgroundColor: themeColor }}
          >
            保存快捷键
          </button>
        </div>
        <p className="text-[10px] leading-relaxed text-ink-faint">
          {shortcutRegistered === null
            ? '当前状态：尚未查询'
            : shortcutRegistered
              ? '当前状态：已注册'
              : '当前状态：未注册（启动后冲突或尚未应用）'}
        </p>
        {shortcutError !== null ? (
          <p className="rounded-lg border border-rose-200/80 bg-rose-50/80 px-2.5 py-1.5 text-[10px] leading-relaxed text-rose-700">
            {shortcutError}
          </p>
        ) : null}
      </SettingField>

      <SettingField
        fieldId="desktop-close-to-tray"
        label="关闭到托盘"
        aside={
          <ToggleSwitch
            checked={desktop.closeToTray}
            label="关闭到托盘"
            themeColor={themeColor}
            disabled={busy}
            onToggle={() => {
              const current = useAppStore.getState().desktop
              void apply({ ...current, closeToTray: !current.closeToTray })
            }}
          />
        }
        hint="默认关闭：点击窗口关闭即退出。开启后，关窗只隐藏到托盘；必须在托盘菜单选择“退出”才会真正退出并执行异步清理。"
      >
        <p className="text-[10px] leading-relaxed text-ink-soft">
          {trayAvailable
            ? '托盘常驻，菜单包含：显示主窗口 / 隐藏 / 静默切换 / 退出。'
            : '未创建托盘时不会拦截关窗，避免应用不可达。'}
        </p>
        {!trayAvailable ? (
          <p className="text-[10px] leading-relaxed text-amber-700">
            当前托盘不可用，关闭窗口仍会退出应用。
          </p>
        ) : null}
      </SettingField>

      <SettingField
        fieldId="desktop-autostart"
        label="开机自启"
        aside={
          <ToggleSwitch
            checked={desktop.launchAtLogin}
            label="开机自启"
            themeColor={themeColor}
            disabled={busy || !supportsAutostart}
            onToggle={() => {
              const current = useAppStore.getState().desktop
              void apply({ ...current, launchAtLogin: !current.launchAtLogin })
            }}
          />
        }
        hint="仅 Windows 生效。同时开启“关闭到托盘”时，下次登录以 --hidden 静默启动到托盘；否则正常显示窗口。"
      >
        <p className="text-[10px] leading-relaxed text-ink-soft">
          {supportsAutostart
            ? '开发模式使用当前可执行文件 + app 路径注册；打包版直接注册应用 exe。'
            : '当前系统不支持开机自启（F 仅 Windows 实现），设置不会生效。'}
        </p>
      </SettingField>

      <SettingField
        fieldId="desktop-tray-info"
        label="托盘菜单"
        hint="关闭到托盘开启后，系统注销、关机、更新重启会进入 before-quit 异步清理，不会被误拦截为隐藏。"
      >
        <p className="text-[10px] leading-relaxed text-ink-soft">
          显示主窗口会恢复最小化并聚焦；隐藏只隐藏主窗口；“静默切换”复用 Batch B
          的 silentMode；退出走现有 Batch D 异步清理。
        </p>
      </SettingField>

      {message !== null ? (
        <p className="rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-[10px] leading-relaxed text-amber-800">
          {message}
        </p>
      ) : null}
    </SettingsCard>
  )
}
