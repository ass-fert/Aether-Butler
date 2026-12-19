import { Loader2 } from 'lucide-react'
import { forwardRef } from 'react'
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react'
import Tooltip from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md'
export type ButtonAlign = 'center' | 'start'
export type ButtonJustify = 'center' | 'start' | 'between'

const BASE_CLASS =
  'inline-flex gap-1.5 rounded-ui-md border text-body font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:cursor-not-allowed disabled:opacity-50 app-no-drag select-none'

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary:
    'border-transparent bg-accent text-accent-contrast shadow-panel hover:brightness-110 active:brightness-95',
  secondary:
    'border-border bg-surface text-main hover:bg-surface-strong active:bg-surface-muted',
  ghost:
    'border-transparent bg-transparent text-muted hover:bg-surface-muted hover:text-main active:bg-surface-muted',
  danger:
    'border-transparent bg-danger text-white shadow-panel hover:brightness-110 active:brightness-95',
}

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-caption',
  md: 'h-9 px-3 text-body',
}

const ALIGN_CLASS: Record<ButtonAlign, string> = {
  center: 'items-center',
  start: 'items-start',
}

const JUSTIFY_CLASS: Record<ButtonJustify, string> = {
  center: 'justify-center',
  start: 'justify-start',
  between: 'justify-between',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  align?: ButtonAlign
  justify?: ButtonJustify
  loading?: boolean
  icon?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = 'secondary',
      size = 'md',
      align = 'center',
      justify = 'center',
      loading = false,
      icon,
      children,
      className = '',
      disabled = false,
      type = 'button',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={`${BASE_CLASS} ${ALIGN_CLASS[align]} ${JUSTIFY_CLASS[justify]} ${VARIANT_CLASS[variant]} ${SIZE_CLASS[size]} ${className}`.trim()}
        {...props}
      >
        {loading ? (
          <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin" strokeWidth={2} />
        ) : icon !== undefined ? (
          <span aria-hidden className="shrink-0">
            {icon}
          </span>
        ) : null}
        {children}
      </button>
    )
  },
)

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  tooltip?: string
  icon: ReactNode
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}

const ICON_SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'h-8 w-8',
  md: 'h-9 w-9',
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton(
    {
      label,
      tooltip,
      icon,
      variant = 'ghost',
      size = 'md',
      loading = false,
      className = '',
      disabled = false,
      type = 'button',
      ...props
    },
    ref,
  ): ReactElement {
    const button = (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-label={label}
        aria-busy={loading || undefined}
        className={`${BASE_CLASS} ${ALIGN_CLASS.center} ${JUSTIFY_CLASS.center} ${VARIANT_CLASS[variant]} ${ICON_SIZE_CLASS[size]} ${className}`.trim()}
        {...props}
      >
        {loading ? (
          <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin" strokeWidth={2} />
        ) : (
          <span aria-hidden className="flex shrink-0 items-center justify-center">
            {icon}
          </span>
        )}
      </button>
    )

    return (
      <Tooltip content={tooltip ?? label} disabled={disabled || loading}>
        {button}
      </Tooltip>
    )
  },
)
