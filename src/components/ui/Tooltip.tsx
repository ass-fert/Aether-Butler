import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right'

export interface TooltipProps {
  content: ReactNode
  children: ReactElement
  delayMs?: number
  placement?: TooltipPlacement
  disabled?: boolean
}

interface TooltipChildProps {
  'aria-describedby'?: string
}

interface TooltipPosition {
  top: number
  left: number
  transform: string
}

const TOOLTIP_GAP = 8

function resolveDelay(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 300
  }
  return Math.max(0, value)
}

function resolvePosition(
  rect: DOMRect,
  placement: TooltipPlacement,
): TooltipPosition {
  let actual = placement
  if (actual === 'top' && rect.top < 56) {
    actual = 'bottom'
  } else if (
    actual === 'bottom' &&
    window.innerHeight - rect.bottom < 56
  ) {
    actual = 'top'
  } else if (actual === 'left' && rect.left < 120) {
    actual = 'right'
  } else if (
    actual === 'right' &&
    window.innerWidth - rect.right < 120
  ) {
    actual = 'left'
  }

  if (actual === 'top' || actual === 'bottom') {
    return {
      top: actual === 'top' ? rect.top - TOOLTIP_GAP : rect.bottom + TOOLTIP_GAP,
      left: rect.left + rect.width / 2,
      transform: actual === 'top' ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
    }
  }
  return {
    top: rect.top + rect.height / 2,
    left: actual === 'left' ? rect.left - TOOLTIP_GAP : rect.right + TOOLTIP_GAP,
    transform: actual === 'left' ? 'translate(-100%, -50%)' : 'translate(0, -50%)',
  }
}

/** 原生可访问 Tooltip：延迟显示、focus/hover 触发、Esc 隐藏、portal 定位。 */
export default function Tooltip({
  content,
  children,
  delayMs,
  placement = 'top',
  disabled = false,
}: TooltipProps): ReactElement {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<TooltipPosition | null>(null)
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const hoveredRef = useRef(false)
  const focusedRef = useRef(false)
  const tooltipId = useId()
  const delay = resolveDelay(delayMs)

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const hide = useCallback((): void => {
    clearTimer()
    setOpen(false)
    setPosition(null)
  }, [clearTimer])

  const scheduleShow = useCallback((): void => {
    if (disabled) {
      return
    }
    clearTimer()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setOpen(true)
    }, delay)
  }, [clearTimer, delay, disabled])

  useEffect(() => {
    if (disabled) {
      hoveredRef.current = false
      focusedRef.current = false
      hide()
    }
  }, [disabled, hide])

  useEffect(() => {
    return () => {
      clearTimer()
    }
  }, [clearTimer])

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const anchor = triggerRef.current?.firstElementChild
    const trigger = anchor instanceof HTMLElement ? anchor : triggerRef.current
    if (trigger === null) {
      return
    }
    const update = (): void => {
      setPosition(resolvePosition(trigger.getBoundingClientRect(), placement))
    }
    update()
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [hide, open, placement])

  const childProps = children.props as TooltipChildProps
  const describedBy = open
    ? [childProps['aria-describedby'], tooltipId].filter(Boolean).join(' ')
    : childProps['aria-describedby']
  const trigger = cloneElement(children, {
    'aria-describedby': describedBy,
  })

  return (
    <span
      ref={triggerRef}
      data-tooltip-trigger="true"
      className="contents"
      onMouseEnter={() => {
        hoveredRef.current = true
        scheduleShow()
      }}
      onMouseLeave={() => {
        hoveredRef.current = false
        if (!focusedRef.current) {
          hide()
        }
      }}
      onFocus={() => {
        focusedRef.current = true
        scheduleShow()
      }}
      onBlur={() => {
        focusedRef.current = false
        if (!hoveredRef.current) {
          hide()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          hide()
        }
      }}
    >
      {trigger}
      {open && position !== null && !disabled
        ? createPortal(
            <div
              id={tooltipId}
              role="tooltip"
              className="pointer-events-none fixed z-[80] max-w-xs whitespace-pre-line rounded-ui-sm border border-border bg-surface-strong px-2.5 py-1.5 text-caption leading-snug text-main shadow-float backdrop-blur-strong"
              style={{
                top: `${String(position.top)}px`,
                left: `${String(position.left)}px`,
                transform: position.transform,
              }}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </span>
  )
}
