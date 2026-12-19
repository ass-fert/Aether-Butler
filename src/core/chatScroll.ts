/**
 * 聊天消息列表的自动滚动纯规则（Batch G）。
 *
 * 具体滚动容器、程序化 smooth 的中间 scroll 忽略和 messages 引用比较
 * 在 ChatArea 内完成；这里固定容易回归的阈值与判断。
 */

export const CHAT_BOTTOM_THRESHOLD_PX = 48

export type ChatScrollBehavior = 'auto' | 'smooth'

export function isNearChatBottom(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= CHAT_BOTTOM_THRESHOLD_PX
}

/** 流式期间用 auto，避免每一帧的 smooth 动画互相打断。 */
export function chooseChatAutoScrollBehavior(isGenerating: boolean): ChatScrollBehavior {
  return isGenerating ? 'auto' : 'smooth'
}

/** 只有用户当前在底部时才允许自动跟随；上滑后不强制拉回。 */
export function shouldAutoFollowChat(atBottom: boolean): boolean {
  return atBottom
}

/** “有新内容 ↓”仅在不在底部且 messages 引用相比上次底部位置发生变化时出现。 */
export function shouldShowNewContentButton(
  atBottom: boolean,
  hasUnseenMessages: boolean,
): boolean {
  return !atBottom && hasUnseenMessages
}
