import { Check, ChevronDown, X } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'

/**
 * 可搜索的组合框。
 *
 * 与原生 <select> 的区别：
 * 1. 既能从模型真实存在的动作组里选，也能直接输入自定义动作名；
 * 2. 输入过程 300ms 防抖，避免每敲一个字符就重建一次映射表；
 * 3. 失焦 / 回车 / 选中选项时立即提交，不会丢最后一次输入。
 */

export interface ComboboxOption {
  value: string
  label: string
  hint?: string
}

export interface ActionComboboxProps {
  id?: string
  value: string
  options: readonly ComboboxOption[]
  onChange: (next: string) => void
  /**
   * 每次键入 / 选择时立即回调，供「添加映射」这类需要即时读取草稿的按钮使用。
   * 真正写入 store 仍然走 300ms 防抖的 onChange。
   */
  onDraftChange?: (next: string) => void
  placeholder?: string
  disabled?: boolean
  ariaLabel: string
  /** 允许清空（默认 true） */
  allowClear?: boolean
  /** 选错动作时的黄色提示文案；由父组件根据模型清单计算 */
  className?: string
}

const COMMIT_DELAY_MS = 300

export default function ActionCombobox({
  id,
  value,
  options,
  onChange,
  onDraftChange,
  placeholder = '输入或选择动作…',
  disabled = false,
  ariaLabel,
  allowClear = true,
  className = '',
}: ActionComboboxProps): ReactElement {
  const listboxId = useId()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const timerRef = useRef<number | null>(null)
  const draftRef = useRef<string>(value)
  const onChangeRef = useRef<(next: string) => void>(onChange)
  onChangeRef.current = onChange
  const onDraftChangeRef = useRef<((next: string) => void) | undefined>(onDraftChange)
  onDraftChangeRef.current = onDraftChange

  const [draft, setDraft] = useState<string>(value)
  const [open, setOpen] = useState<boolean>(false)
  const [highlighted, setHighlighted] = useState<number>(-1)

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const commit = useCallback((next: string): void => {
    clearTimer()
    const normalized = next.trim()
    draftRef.current = normalized
    setDraft(normalized)
    onDraftChangeRef.current?.(normalized)
    onChangeRef.current(normalized)
  }, [clearTimer])

  const commitSoon = useCallback(
    (next: string): void => {
      draftRef.current = next
      setDraft(next)
      onDraftChangeRef.current?.(next)
      clearTimer()
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        onChangeRef.current(draftRef.current.trim())
      }, COMMIT_DELAY_MS)
    },
    [clearTimer],
  )

  const flush = useCallback((): void => {
    if (timerRef.current === null) {
      return
    }
    commit(draftRef.current)
  }, [commit])

  // 外部值变化（切换角色 / 切换模型）时同步；正在编辑（定时器未结束）时不打扰
  useEffect(() => {
    if (timerRef.current !== null) {
      return
    }
    if (value !== draftRef.current) {
      draftRef.current = value
      setDraft(value)
    }
  }, [value])

  // 卸载时提交尚未落盘的输入
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
        onChangeRef.current(draftRef.current.trim())
      }
    }
  }, [])

  // 点击组件外部：提交并收起
  useEffect(() => {
    if (!open) {
      return
    }
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target) === true) {
        return
      }
      flush()
      setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open, flush])

  const needle = draft.trim().toLocaleLowerCase()
  const filteredOptions = useMemo<readonly ComboboxOption[]>(() => {
    if (needle.length === 0) {
      return options
    }
    return options.filter((option) => {
      return (
        option.value.toLocaleLowerCase().includes(needle) ||
        option.label.toLocaleLowerCase().includes(needle)
      )
    })
  }, [needle, options])

  const hasExactOption = options.some((option) => option.value === draft.trim())
  const showCustomValue = draft.trim().length > 0 && !hasExactOption

  const selectOption = useCallback(
    (option: ComboboxOption): void => {
      commit(option.value)
      setOpen(false)
      setHighlighted(-1)
    },
    [commit],
  )

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setHighlighted((previous) => {
        if (filteredOptions.length === 0) {
          return -1
        }
        return Math.min(filteredOptions.length - 1, previous + 1)
      })
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setHighlighted((previous) => {
        if (filteredOptions.length === 0) {
          return -1
        }
        return Math.max(0, previous <= 0 ? 0 : previous - 1)
      })
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = filteredOptions[highlighted]
      if (open && option !== undefined) {
        selectOption(option)
        return
      }
      commit(draftRef.current)
      setOpen(false)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      // 不要让 Esc 冒泡到设置面板的全局监听，否则会顺手把整个面板关掉
      event.stopPropagation()
      flush()
      setOpen(false)
    }
  }

  return (
    <div ref={containerRef} className={`relative min-w-0 ${className}`.trim()}>
      <div className="relative">
        <input
          id={id}
          type="text"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && highlighted >= 0 ? `${listboxId}-option-${String(highlighted)}` : undefined
          }
          value={draft}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          onChange={(event) => {
            commitSoon(event.target.value)
            setOpen(true)
            setHighlighted(-1)
          }}
          onFocus={() => {
            setOpen(true)
          }}
          onBlur={() => {
            flush()
            setOpen(false)
          }}
          onKeyDown={handleKeyDown}
          className="w-full rounded-lg border border-white/70 bg-white/70 py-1.5 pl-2.5 pr-14 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-50"
        />
        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
          {allowClear && draft.length > 0 && !disabled ? (
            <button
              type="button"
              aria-label="清空"
              onMouseDown={(event) => {
                event.preventDefault()
              }}
              onClick={() => {
                commit('')
                setOpen(false)
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-ink-faint transition-colors hover:bg-white/80 hover:text-ink-soft"
            >
              <X className="h-3 w-3" strokeWidth={2} />
            </button>
          ) : null}
          <button
            type="button"
            aria-label={open ? '收起动作列表' : '展开动作列表'}
            tabIndex={-1}
            disabled={disabled}
            onMouseDown={(event) => {
              event.preventDefault()
            }}
            onClick={() => {
              setOpen((previous) => !previous)
            }}
            className="flex h-5 w-5 items-center justify-center rounded text-ink-faint transition-colors hover:bg-white/80 hover:text-ink-soft disabled:opacity-40"
          >
            <ChevronDown
              className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`}
              strokeWidth={2}
            />
          </button>
        </div>
      </div>

      {open ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className="settings-scroll absolute left-0 right-0 z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border border-white/80 bg-white/95 p-1 shadow-xl backdrop-blur-xl"
        >
          {filteredOptions.length === 0 && !showCustomValue ? (
            <p className="px-2.5 py-2 text-[10px] leading-relaxed text-ink-faint">
              模型清单里没有匹配项，可以直接输入自定义动作名。
            </p>
          ) : null}

          {filteredOptions.map((option, index) => {
            const selected = option.value === value
            return (
              <button
                key={`${option.value}-${String(index)}`}
                id={`${listboxId}-option-${String(index)}`}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(event) => {
                  event.preventDefault()
                }}
                onMouseEnter={() => {
                  setHighlighted(index)
                }}
                onClick={() => {
                  selectOption(option)
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors ${
                  highlighted === index ? 'bg-halo-50 text-ink' : 'text-ink-soft hover:bg-halo-50/70'
                }`}
              >
                <span className="min-w-0 truncate">
                  {option.label}
                  {option.hint !== undefined ? (
                    <span className="ml-1 text-[9px] text-ink-faint">{option.hint}</span>
                  ) : null}
                </span>
                {selected ? (
                  <Check className="h-3 w-3 shrink-0 text-emerald-500" strokeWidth={2} />
                ) : null}
              </button>
            )
          })}

          {showCustomValue ? (
            <button
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(event) => {
                event.preventDefault()
              }}
              onClick={() => {
                commit(draftRef.current)
                setOpen(false)
              }}
              className="mt-0.5 flex w-full items-center gap-1.5 rounded-lg border border-dashed border-white/80 px-2.5 py-1.5 text-left text-[10px] text-ink-soft transition-colors hover:bg-halo-50/70"
            >
              使用自定义值：
              <span className="min-w-0 truncate font-mono text-ink">{draft.trim()}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
