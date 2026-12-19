import { forwardRef } from 'react'
import type {
  InputHTMLAttributes,
  ReactElement,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react'

export type ControlSize = 'sm' | 'md'

const FIELD_BASE =
  'w-full rounded-ui-md border bg-surface text-body text-main placeholder:text-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--ui-accent)] focus-visible:ring-offset-0 disabled:cursor-not-allowed disabled:opacity-60 app-no-drag'

const FIELD_SIZE: Record<ControlSize, string> = {
  sm: 'h-8 px-2.5 py-1.5 text-caption',
  md: 'min-h-10 px-3 py-2.5',
}

function fieldTone(invalid: boolean): string {
  return invalid
    ? 'border-danger focus-visible:ring-danger'
    : 'border-border hover:border-white/80 focus-visible:border-white/80'
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean
  controlSize?: ControlSize
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
  controlSize?: ControlSize
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean
  controlSize?: ControlSize
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  function Input(
    {
      invalid = false,
      controlSize = 'md',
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
        className={`${FIELD_BASE} ${fieldTone(invalid)} ${FIELD_SIZE[controlSize]} ${className}`.trim()}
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
      className = '',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <textarea
        ref={ref}
        aria-invalid={invalid || undefined}
        className={`${FIELD_BASE} ${fieldTone(invalid)} resize-y ${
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
      className = '',
      ...props
    },
    ref,
  ): ReactElement {
    return (
      <select
        ref={ref}
        aria-invalid={invalid || undefined}
        className={`${FIELD_BASE} ${fieldTone(invalid)} ${FIELD_SIZE[controlSize]} pr-8 ${className}`.trim()}
        {...props}
      />
    )
  },
)
