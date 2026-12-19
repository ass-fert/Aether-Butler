/**
 * 长消息折叠的纯规则层（Batch G）。
 *
 * DOM 测量在单条消息组件里做；这里只负责阈值、溢出判定和"何时可以测"
 * 的条件，方便在不启动浏览器的情况下覆盖边界与防抖语义。
 */

export const MESSAGE_FOLD_MIN_HEIGHT_PX = 160
export const MESSAGE_FOLD_MAX_HEIGHT_PX = 240
export const MESSAGE_FOLD_VIEWPORT_RATIO = 0.22
export const MESSAGE_FOLD_OVERFLOW_TOLERANCE_PX = 2

export type MessageFoldControlKind = 'expand' | 'collapse' | 'none'

export interface MessageFoldMeasurementState {
  text: string
  viewportHeight: number
  measuredText: string | null
  measuredViewportHeight: number | null
  streaming: boolean
  expanded: boolean
}

/** clamp(160px, 22vh, 240px)。 */
export function computeMessageFoldMaxHeight(viewportHeight: number): number {
  const safeViewportHeight =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0
  const preferred = safeViewportHeight * MESSAGE_FOLD_VIEWPORT_RATIO
  return Math.min(
    MESSAGE_FOLD_MAX_HEIGHT_PX,
    Math.max(MESSAGE_FOLD_MIN_HEIGHT_PX, preferred),
  )
}

/** 溢出判定：scrollHeight > clientHeight + 2px。 */
export function isMessageFoldOverflowing(
  scrollHeight: number,
  clientHeight: number,
): boolean {
  return scrollHeight > clientHeight + MESSAGE_FOLD_OVERFLOW_TOLERANCE_PX
}

/**
 * 是否应该发起一次新的折叠测量。
 *
 * - 流式过程中绝不测量；
 * - 用户已展开的消息锁定展开，后续更新不再测量；
 * - 相同内容 + 相同视口高度只测一次，避免每一帧/每次重渲染重复读取布局。
 */
export function shouldMeasureMessageFold(
  state: MessageFoldMeasurementState,
): boolean {
  if (state.streaming || state.expanded) {
    return false
  }
  if (
    state.measuredText === state.text &&
    state.measuredViewportHeight === state.viewportHeight
  ) {
    return false
  }
  return true
}

/** 折叠态显示“展开全文”，展开态显示“收起”；不足一屏时不显示按钮。 */
export function resolveMessageFoldControl(
  overflowing: boolean,
  expanded: boolean,
): MessageFoldControlKind {
  if (expanded) {
    return 'collapse'
  }
  return overflowing ? 'expand' : 'none'
}
