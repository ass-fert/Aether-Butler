import { useEffect, useRef } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useFocusTrap } from '@/hooks/useFocusTrap'

const DEFAULT_OVERLAY_CLASS =
  'fixed inset-0 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm'

const DEFAULT_PANEL_CLASS =
  'relative max-h-[94vh] w-full max-w-[min(980px,94vw)] overflow-y-auto rounded-ui-xl border border-border bg-surface-strong p-6 text-main shadow-modal backdrop-blur-strong'

const modalStack: symbol[] = []

export interface ModalProps {
  open: boolean
  onClose: () => void
  role?: 'dialog' | 'alertdialog'
  ariaLabel?: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  closeOnBackdrop?: boolean
  closeOnEsc?: boolean
  trapFocus?: boolean
  restoreFocus?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  overlayClassName?: string
  panelClassName?: string
  zIndexClassName?: string
  children: ReactNode
}

/** portal Modal：focus trap、ESC、遮罩、焦点恢复与 z-index 都可控。 */
export default function Modal({
  open,
  onClose,
  role = 'dialog',
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  closeOnBackdrop = true,
  closeOnEsc = true,
  trapFocus = true,
  restoreFocus = true,
  initialFocusRef,
  overlayClassName,
  panelClassName,
  zIndexClassName = 'z-50',
  children,
}: ModalProps): ReactElement | null {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const modalIdRef = useRef<symbol | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  if (modalIdRef.current === null) {
    modalIdRef.current = Symbol('modal')
  }

  useFocusTrap(panelRef, {
    enabled: open && trapFocus,
    initialFocusRef,
    restoreFocus,
  })

  useEffect(() => {
    if (!open) {
      return
    }
    const modalId = modalIdRef.current
    if (modalId === null) {
      return
    }
    modalStack.push(modalId)
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      if (modalStack[modalStack.length - 1] !== modalId) {
        return
      }
      if (!closeOnEsc || event.defaultPrevented) {
        return
      }
      onCloseRef.current()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      const index = modalStack.lastIndexOf(modalId)
      if (index >= 0) {
        modalStack.splice(index, 1)
      }
    }
  }, [closeOnEsc, open])

  if (!open) {
    return null
  }

  return createPortal(
    <div
      data-modal-backdrop="true"
      className={`${overlayClassName ?? DEFAULT_OVERLAY_CLASS} ${zIndexClassName}`.trim()}
      onMouseDown={(event) => {
        if (
          closeOnBackdrop &&
          event.target === event.currentTarget
        ) {
          onClose()
        }
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        tabIndex={-1}
        className={panelClassName ?? DEFAULT_PANEL_CLASS}
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}
