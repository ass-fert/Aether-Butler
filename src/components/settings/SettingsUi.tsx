import { AlertTriangle, Loader2 } from 'lucide-react'
import type { ReactElement, ReactNode } from 'react'
import { Skeleton, Slider, Switch } from '@/components/ui'
import { useDebouncedField } from '@/hooks/useDebouncedValue'
import { useSettingsSearch } from './SettingsSearchContext'

/**
 * 设置面板的视觉基元。
 *
 * 所有 Section 共用这里的卡片、字段排版、开关与骨架，
 * 避免每个组件各写一套 padding / 边框 / 焦点环导致观感漂移。
 */

export const LABEL_CLASS = 'text-caption font-medium tracking-wider text-muted'

/** 右侧内容区唯一的主卡片：毛玻璃 + 大留白，保证透明背景下文字清晰 */
export interface SettingsCardProps {
  children: ReactNode
  className?: string
}

export function SettingsCard({ children, className = '' }: SettingsCardProps): ReactElement {
  return (
    <section
      className={`rounded-ui-xl border border-border bg-surface p-5 shadow-float backdrop-blur-strong sm:p-6 ${className}`.trim()}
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
      className={`space-y-3 rounded-ui-lg border border-border bg-surface-muted p-4 ${className}`.trim()}
    >
      {title !== undefined || description !== undefined ? (
        <div className="min-w-0">
          {title !== undefined ? (
            <p className="text-title font-semibold tracking-wide text-main">{title}</p>
          ) : null}
          {description !== undefined ? (
            <p className="mt-0.5 text-caption leading-relaxed text-muted">{description}</p>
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
        className={`space-y-1.5 rounded-ui-md transition-colors ${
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
        <p className="text-caption leading-relaxed text-muted">{hint}</p>
      ) : null}
    </div>
  )
}

export interface SettingsToggleProps {
  id: string
  label: string
  checked: boolean
  disabled?: boolean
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
}: DebouncedRangeFieldProps): ReactElement {
  const field = useDebouncedField<number>(value, onCommit)

  return (
    <SettingField
      fieldId={fieldId}
      label={label}
      htmlFor={htmlFor}
      hint={hint}
    >
      <Slider
        id={htmlFor}
        value={field.value}
        min={min}
        max={max}
        step={step}
        label={label}
        formatValue={
          formatValue ??
          ((value) => String(Math.round(value)))
        }
        disabled={disabled}
        onChange={(next) => {
          field.setValue(next)
        }}
        onBlur={field.flush}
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
  onChange,
}: SettingsToggleProps): ReactElement {
  return (
    <Switch
      id={id}
      checked={checked}
      label={label}
      disabled={disabled}
      onChange={onChange}
    />
  )
}

/** 搜索命中但字段被折叠 / 内容为空时的轻量提示 */
export function SettingsInlineWarning({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="flex items-start gap-1.5 rounded-ui-sm bg-amber-50/90 px-3 py-2 text-caption leading-relaxed text-warning">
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
      <div className="flex items-center gap-2 text-caption tracking-wider text-muted">
        <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" strokeWidth={2} />
        {label}
      </div>
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-2 rounded-ui-lg border border-border bg-surface-muted p-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-2.5 w-2/3" />
        </div>
      ))}
    </div>
  )
}
