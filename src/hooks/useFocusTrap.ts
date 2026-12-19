import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

const trapStack: symbol[] = []

function isVisible(element: HTMLElement): boolean {
  if (element.closest('[aria-hidden="true"]') !== null) {
    return false
  }
  const style = window.getComputedStyle(element)
  return style.display !== 'none' && style.visibility !== 'hidden'
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => isVisible(element),
  )
}

export interface FocusTrapOptions {
  enabled?: boolean
  initialFocusRef?: RefObject<HTMLElement | null>
  restoreFocus?: boolean
}

/**
 * 将 Tab 焦点限制在容器内；嵌套 Modal 使用同一个全局栈，只有最上层响应 Tab。
 * 关闭时把焦点还给打开前的元素。ESC 由 Modal/SettingsPanel 自己处理。
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  {
    enabled = true,
    initialFocusRef,
    restoreFocus = true,
  }: FocusTrapOptions = {},
): void {
  const trapIdRef = useRef<symbol | null>(null)
  if (trapIdRef.current === null) {
    trapIdRef.current = Symbol('focus-trap')
  }

  useEffect(() => {
    if (!enabled) {
      return
    }
    const container = containerRef.current
    const trapId = trapIdRef.current
    if (container === null || trapId === null) {
      return
    }
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    trapStack.push(trapId)

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || trapStack[trapStack.length - 1] !== trapId) {
        return
      }
      const focusable = getFocusableElements(container)
      if (focusable.length === 0) {
        event.preventDefault()
        container.focus()
        return
      }
      const active = document.activeElement
      const currentIndex =
        active instanceof HTMLElement ? focusable.indexOf(active) : -1
      if (event.shiftKey) {
        if (currentIndex <= 0) {
          event.preventDefault()
          focusable[focusable.length - 1]?.focus()
        }
        return
      }
      if (currentIndex === -1 || currentIndex === focusable.length - 1) {
        event.preventDefault()
        focusable[0]?.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)

    const preferred = initialFocusRef?.current
    if (preferred !== undefined && preferred !== null && container.contains(preferred)) {
      preferred.focus()
    } else {
      const first = getFocusableElements(container)[0]
      ;(first ?? container).focus()
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      const index = trapStack.lastIndexOf(trapId)
      if (index >= 0) {
        trapStack.splice(index, 1)
      }
      if (restoreFocus && previous !== null && previous.isConnected) {
        previous.focus()
      }
    }
  }, [containerRef, enabled, initialFocusRef, restoreFocus])
}
