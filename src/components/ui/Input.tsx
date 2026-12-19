import { forwardRef } from 'react'
import type {
  InputHTMLAttributes,
  ReactElement,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react'

export type ControlSize = 'sm' | 'md'
export type ControlWidth = 'full' | 'auto' | 'fit'
export type TextareaResize = 'none' | 'vertical' | 'both' | 'horizontal'

const FIELD_BASE =
  'rounded-ui-md border bg-surface text-body text-main placeholder:text-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)] focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-60 app-no-drag'

const FIELD_SIZE: Record<ControlSize, string> = {
  sm: 'h-8 px-2.5 py-1.5 text-caption',
  md: 'min-h-10 px-3 py-2.5',
}

const FIELD_WIDTH: Record<ControlWidth, string> = {
  full: 'w-full',
  auto: 'w-auto',
  fit: 'w-fit',
}

const TEXTAREA_RESIZE: Record<TextareaResize, string> = {
  none: 'resize-none',
  vertical: 'resize-y',
  both: 'resize',
  horizontal: 'resize-x',
}

function fieldTone(invalid: boolean): string {
  return invalid
    ? 'border-danger focus-visible:ring-danger'
    : 'border-border hover:border-white/80 focus-visible:border-white/80'
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
  controlSize?: ControlSize
  width?: ControlWidth
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
  controlSize?: ControlSize
  width?: ControlWidth
  resize?: TextareaResize
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean
  controlSize?: ControlSize
  width?: ControlWidth
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input(
    {
      invalid = false,
      controlSize = 'md',
      width = 'full',
      className = '',
      type = 'text',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <input
        ref={ref}
        type={type}
        aria-invalid={invalid || undefined}
        className={`${FIELD_BASE} ${FIELD_WIDTH[width]} ${fieldTone(invalid)} ${FIELD_SIZE[controlSize]} ${className}`.trim()}
        {...props}
      />
    )
  },
)

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea(
    {
      invalid = false,
      controlSize = 'md',
      width = 'full',
      resize = 'vertical',
      className = '',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <textarea
        ref={ref}
        aria-invalid={invalid || undefined}
        className={`${FIELD_BASE} ${FIELD_WIDTH[width]} ${fieldTone(invalid)} ${TEXTAREA_RESIZE[resize]} ${
          controlSize === 'sm' ? 'px-2.5 py-1.5 text-caption' : 'px-3 py-2.5'
        } ${className}`.trim()}
        {...props}
      />
    )
  },
)

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  function Select(
    {
      invalid = false,
      controlSize = 'md',
      width = 'full',
      className = '',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <select
        ref={ref}
        aria-invalid={invalid || undefined}
        className={`${FIELD_BASE} ${FIELD_WIDTH[width]} ${fieldTone(invalid)} ${FIELD_SIZE[controlSize]} pr-8 ${className}`.trim()}
        {...props}
      />
    )
  },
)
