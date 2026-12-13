import { AlertTriangle, Loader2 } from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useSettingsSearch } from './SettingsSearchContext'

/**
 * 设置面板的视觉基元。
 *
 * 所有 Section 共用这里的卡片、字段排版、开关与骨架，
 * 避免每个组件各写一套 padding / 边框 / 焦点环导致观感漂移。
 */

export const LABEL_CLASS = 'text-[11px] font-medium tracking-wider text-ink-soft'

export const INPUT_CLASS =
  'w-full rounded-xl border border-white/70 bg-white/70 px-3 py-2.5 text-sm text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60'

/** 右侧内容区唯一的主卡片：毛玻璃 + 大留白，保证透明背景下文字清晰 */
export interface SettingsCardProps {
  children: ReactNode
  className?: string
}

export function SettingsCard({ children, className = '' }: SettingsCardProps): ReactElement {
  return (
    <section
      className={`rounded-3xl border border-white/75 bg-white/80 p-5 shadow-glass backdrop-blur-xl sm:p-6 ${className}`.trim()}
    >
      {children}
    </section>
  )
}

export interface SettingsSubCardProps {
  title?: string
  description?: string
  children: ReactNode
  className?: string
}

/** 卡片内部的分组块：比主卡片更轻，仍保留边框与内边距 */
export function SettingsSubCard({
  title,
  description,
  children,
  className = '',
}: SettingsSubCardProps): ReactElement {
  return (
    <section
      className={`space-y-3 rounded-2xl border border-white/60 bg-white/45 p-4 ${className}`.trim()}
    >
      {title !== undefined || description !== undefined ? (
        <div className="min-w-0">
          {title !== undefined ? (
            <p className="text-sm font-semibold tracking-wide text-ink">{title}</p>
          ) : null}
          {description !== undefined ? (
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-faint">{description}</p>
          ) : null}
        </div>
      ) : null}
      {children}
    </section>
  )
}

export interface SettingFieldProps {
  /** 与 settingsNav.ts 的 field.id 一致；用于搜索高亮。省略时由外层 HighlightField 负责 */
  fieldId?: string
  label: string
  htmlFor?: string
  hint?: ReactNode
  /** 标签右侧的附加元素（当前值、快捷按钮等） */
  aside?: ReactNode
  children: ReactNode
}

/**
 * 一个标准表单项。
 *
 * 搜索命中时只给根节点加 outline + 背景，不改变 padding / 尺寸，
 * 所以不会因为搜索导致布局跳动。
 */
export function SettingField({
  fieldId,
  label,
  htmlFor,
  hint,
  aside,
  children,
}: SettingFieldProps): ReactElement {
  const { hasQuery, isMatched } = useSettingsSearch()
  const matched = fieldId !== undefined && hasQuery && isMatched(fieldId)

  return (
    <div
      data-settings-field={fieldId}
      data-settings-match={matched ? 'true' : 'false'}
      className={`space-y-1.5 rounded-xl transition-colors ${
        matched ? 'settings-search-hit' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        {htmlFor !== undefined ? (
          <label htmlFor={htmlFor} className={LABEL_CLASS}>
            {label}
          </label>
        ) : (
          <span className={LABEL_CLASS}>{label}</span>
        )}
        {aside !== undefined ? <div className="shrink-0">{aside}</div> : null}
      </div>
      {children}
      {hint !== undefined ? (
        <p className="text-[10px] leading-relaxed text-ink-faint">{hint}</p>
      ) : null}
    </div>
  )
}

export interface SettingsToggleProps {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
  accentColor: string
  onChange: (next: boolean) => void
}

export interface DebouncedRangeFieldProps {
  fieldId?: string
  label: string
  htmlFor: string
  hint?: ReactNode
  value: number
  min: number
  max: number
  step: number
  disabled?: boolean
  onCommit: (next: number) => void
  /** 数值展示；默认取整 */
  formatValue?: (value: number) => string
  inputClassName?: string
}

/**
 * 自带本地草稿的滑块。
 *
 * 关键点：草稿 state 放在这个叶子里，拖动时只有滑块自己重渲染，
 * 父 Section、其它卡片与整个设置树都不参与。停止拖动 300ms 后才 onCommit。
 */
export function DebouncedRangeField({
  fieldId,
  label,
  htmlFor,
  hint,
  value,
  min,
  max,
  step,
  disabled = false,
  onCommit,
  formatValue,
  inputClassName = 'h-1.5 w-full cursor-pointer appearance-none rounded-full bg-halo-200 accent-halo-600',
}: DebouncedRangeFieldProps): ReactElement {
  const field = useDebouncedField<number>(value, onCommit)

  return (
    <SettingField
      fieldId={fieldId}
      label={label}
      htmlFor={htmlFor}
      hint={hint}
      aside={
        <span className="font-mono text-[11px] text-ink-soft">
          {formatValue === undefined ? String(Math.round(field.value)) : formatValue(field.value)}
        </span>
      }
    >
      <input
        id={htmlFor}
        type="range"
        min={min}
        max={max}
        step={step}
        value={field.value}
        disabled={disabled}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) {
            field.setValue(next)
          }
        }}
        onBlur={field.flush}
        className={inputClassName}
      />
    </SettingField>
  )
}

/** 无障碍开关：button + role="switch"，键盘语义完整且不依赖 label 包裹 */
export function SettingsToggle({
  id,
  label,
  checked,
  disabled = false,
  accentColor,
  onChange,
}: SettingsToggleProps): ReactElement {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => {
        onChange(!checked)
      }}
      className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white/90 ${
        checked
          ? 'border-transparent shadow-card'
          : 'border-white/80 bg-ink-faint/30 hover:bg-ink-faint/40'
      } ${disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer'}`}
      style={checked ? { backgroundColor: accentColor } : undefined}
    >
      <span
        aria-hidden
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}

/** 搜索命中但字段被折叠 / 内容为空时的轻量提示 */
export function SettingsInlineWarning({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="flex items-start gap-1.5 rounded-lg bg-amber-50/90 px-3 py-2 text-[10px] leading-relaxed text-amber-700">
      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={2} />
      <span>{children}</span>
    </p>
  )
}

export interface SectionSkeletonProps {
  label: string
}

/** Section 懒加载占位：结构固定，不会因为加载中的高度变化把滚动位置顶飞 */
export function SectionSkeleton({ label }: SectionSkeletonProps): ReactElement {
  return (
    <div className="space-y-5" role="status" aria-live="polite" aria-busy="true">
      <div className="flex items-center gap-2 text-[11px] tracking-wider text-ink-faint">
        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
        {label}
      </div>
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-2 rounded-2xl border border-white/50 bg-white/30 p-4">
          <div className="h-3 w-24 animate-pulse rounded-full bg-white/70" />
          <div className="h-9 w-full animate-pulse rounded-xl bg-white/60" />
          <div className="h-2.5 w-2/3 animate-pulse rounded-full bg-white/50" />
        </div>
      ))}
    </div>
  )
}
