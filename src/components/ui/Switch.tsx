import type { ReactElement } from 'react'

export interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
  id?: string
  className?: string
}

/** 无障碍开关：原生 button + role=switch，键盘与读屏语义完整。 */
export default function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  id,
  className = '',
}: SwitchProps): ReactElement {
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
      className={`relative h-6 w-11 shrink-0 rounded-ui-pill border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:cursor-not-allowed disabled:opacity-40 app-no-drag ${
        checked
          ? 'border-transparent bg-accent shadow-panel'
          : 'border-border bg-surface-muted hover:bg-surface'
      } ${className}`.trim()}
    >
      <span
        aria-hidden
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-panel transition-transform duration-200 ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}
