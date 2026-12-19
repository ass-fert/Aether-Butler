/**
 * 聊天输入框的纯规则层（Batch G）。
 *
 * 高度按 border-box 计算：scrollHeight 已包含 padding，但 style.height
 * 还需要抵消上下边框；行高/内边距由调用方从 computed style 读取。
 */

export const COMPOSER_MIN_LINES = 1
export const COMPOSER_MAX_LINES = 6

export interface ComposerBoxMetrics {
  lineHeight: number
  paddingTop: number
  paddingBottom: number
  borderTop: number
  borderBottom: number
}

export interface ComposerHeightResult {
  height: number
  minHeight: number
  maxHeight: number
  shouldScroll: boolean
}

export interface ComposerKeyInput {
  key: string
  shiftKey: boolean
  isComposing: boolean
}

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 1–6 行自动增高。高度向下取整为整数 px；超过第 6 行后停在 maxHeight，
 * 由 textarea 自己滚动。
 */
export function computeComposerHeight(
  metrics: ComposerBoxMetrics,
  scrollHeight: number,
  minLines: number = COMPOSER_MIN_LINES,
  maxLines: number = COMPOSER_MAX_LINES,
): ComposerHeightResult {
  const lineHeight = nonNegativeFinite(metrics.lineHeight)
  const verticalPadding =
    nonNegativeFinite(metrics.paddingTop) + nonNegativeFinite(metrics.paddingBottom)
  const verticalBorder =
    nonNegativeFinite(metrics.borderTop) + nonNegativeFinite(metrics.borderBottom)
  const safeMinLines = Math.max(1, Math.trunc(Number.isFinite(minLines) ? minLines : 1))
  const safeMaxLines = Math.max(
    safeMinLines,
    Math.trunc(Number.isFinite(maxLines) ? maxLines : COMPOSER_MAX_LINES),
  )
  const minHeight = lineHeight * safeMinLines + verticalPadding + verticalBorder
  const maxHeight = lineHeight * safeMaxLines + verticalPadding + verticalBorder
  const naturalHeight =
    nonNegativeFinite(scrollHeight) + verticalBorder
  const height = Math.ceil(
    Math.min(maxHeight, Math.max(minHeight, naturalHeight)),
  )
  return {
    height,
    minHeight,
    maxHeight,
    shouldScroll: naturalHeight > maxHeight + 0.01,
  }
}

/** 保持 Batch A/B 的行为：Enter 发送、Shift+Enter 换行、IME 组合态不发送。 */
export function shouldSubmitComposerOnEnter(input: ComposerKeyInput): boolean {
  return input.key === 'Enter' && !input.shiftKey && !input.isComposing
}
