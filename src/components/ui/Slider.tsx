import type { FocusEventHandler, KeyboardEvent, ReactElement } from 'react'

export interface SliderProps {
  value: number
  min: number
  max: number
  step: number
  onChange: (next: number) => void
  label: string
  formatValue?: (value: number) => string
  disabled?: boolean
  id?: string
  onBlur?: FocusEventHandler<HTMLInputElement>
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeStepValue(next: number): number {
  return Number(next.toFixed(6))
}

/** 带当前值显示与显式键盘步进的原生 range。 */
export default function Slider({
  value,
  min,
  max,
  step,
  onChange,
  label,
  formatValue,
  disabled = false,
  id,
  onBlur,
}: SliderProps): ReactElement {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1
  const display = formatValue === undefined ? String(value) : formatValue(value)

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (disabled) {
      return
    }
    let next: number | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      next = value - safeStep
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      next = value + safeStep
    } else if (event.key === 'Home') {
      next = min
    } else if (event.key === 'End') {
      next = max
    }
    if (next === null) {
      return
    }
    event.preventDefault()
    onChange(normalizeStepValue(clamp(next, min, max)))
  }

  return (
    <div className="flex min-w-0 items-center gap-3">
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={safeStep}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={display}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) {
            onChange(next)
          }
        }}
        onKeyDown={handleKeyDown}
        onBlur={onBlur}
        className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-ui-pill bg-surface-muted accent-[color:var(--ui-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:cursor-not-allowed disabled:opacity-50 app-no-drag"
      />
      <output
        htmlFor={id}
        className="min-w-10 shrink-0 text-right font-mono text-caption text-muted tabular-nums"
      >
        {display}
      </output>
    </div>
  )
}
