import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 设置面板的防抖 Hook。
 *
 * 背景：滑块 onInput / 输入框 onChange 会以 60~120Hz 触发。如果每次都
 * updateXxx → Zustand persist → localStorage.setItem，主线程会被序列化
 * 和磁盘写入切碎，拖动时肉眼可见掉帧。
 *
 * 这个 Hook 把「本地草稿」与「提交到 store」拆开：
 * - 输入时只改本地 state，UI 立刻响应；
 * - 停止输入 delayMs 后才写一次 store（默认 300ms）；
 * - onBlur / 切换分类 / 组件卸载时 flush，保证不丢最后一次编辑；
 * - 外部值变化（角色切换、导入模型等）在非编辑状态下自动同步回草稿。
 */

export const DEFAULT_SETTINGS_DEBOUNCE_MS = 300

export interface DebouncedFieldController<T> {
  /** 立即渲染用的本地草稿 */
  value: T
  /** 是否有尚未提交的编辑（用于显示「保存中…」） */
  pending: boolean
  /** 编辑：更新草稿并在 delayMs 后提交 */
  setValue: (next: T) => void
  /** 用外部值覆盖草稿并取消待提交任务（用于文件选择器等非键入写入） */
  replace: (next: T) => void
  /** 立即提交当前草稿（onBlur / 点击保存） */
  flush: () => void
  /** 取消待提交任务，但不回滚草稿 */
  cancel: () => void
}

export function useDebouncedField<T>(
  externalValue: T,
  commit: (value: T) => void,
  delayMs: number = DEFAULT_SETTINGS_DEBOUNCE_MS,
): DebouncedFieldController<T> {
  const [draft, setDraft] = useState<T>(externalValue)
  const [pending, setPending] = useState<boolean>(false)

  const draftRef = useRef<T>(externalValue)
  const timerRef = useRef<number | null>(null)
  const commitRef = useRef<(value: T) => void>(commit)
  // commit 通常是内联箭头函数，每次渲染都会变；放进 ref 避免定时器被反复重建
  commitRef.current = commit

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // 外部值变化：只在「没有待提交编辑」时同步，避免把用户正在输入的内容冲掉
  useEffect(() => {
    if (timerRef.current !== null) {
      return
    }
    if (!Object.is(externalValue, draftRef.current)) {
      draftRef.current = externalValue
      setDraft(externalValue)
    }
  }, [externalValue])

  const scheduleCommit = useCallback(
    (next: T): void => {
      draftRef.current = next
      setDraft(next)
      setPending(true)
      clearTimer()
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setPending(false)
        commitRef.current(draftRef.current)
      }, delayMs)
    },
    [clearTimer, delayMs],
  )

  const replace = useCallback(
    (next: T): void => {
      clearTimer()
      draftRef.current = next
      setDraft(next)
      setPending(false)
    },
    [clearTimer],
  )

  const flush = useCallback((): void => {
    if (timerRef.current === null) {
      return
    }
    clearTimer()
    setPending(false)
    commitRef.current(draftRef.current)
  }, [clearTimer])

  const cancel = useCallback((): void => {
    clearTimer()
    setPending(false)
  }, [clearTimer])

  // 卸载（切换分类 / 关闭面板）时提交未落盘的编辑；此时不能再 setState
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
        commitRef.current(draftRef.current)
      }
    }
  }, [])

  return { value: draft, pending, setValue: scheduleCommit, replace, flush, cancel }
}

/**
 * 低频消费的防抖值：搜索结果、懒加载依赖等场景直接用它，
 * 不需要本地草稿与提交回调。
 */
export function useDebouncedValue<T>(value: T, delayMs: number = DEFAULT_SETTINGS_DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState<T>(value)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value)
    }, delayMs)
    return () => {
      window.clearTimeout(timer)
    }
  }, [value, delayMs])

  return debounced
}
