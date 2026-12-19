import {
  parseLocalCommand,
  type LocalCommand,
  type LocalCommandContext,
} from './localCommandRouter'

/**
 * 快捷输入条的纯路由：
 * - 命中现有 Batch B 本地路由 → 交给同一执行器（回执/撤销走现有聊天流）；
 * - 未命中 → 只返回 draft，绝不进入 LLM。
 *
 * App 在 draft 分支写回 ChatArea 并聚焦；本函数不接触 AI 服务。
 */
export type QuickInputDispatchResult = 'local' | 'draft'

export interface QuickInputDispatchDeps {
  executeLocal: (command: LocalCommand) => Promise<void>
}

export async function dispatchQuickInput(
  text: string,
  context: LocalCommandContext,
  deps: QuickInputDispatchDeps,
): Promise<QuickInputDispatchResult> {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return 'draft'
  }
  const command = parseLocalCommand(trimmed, context)
  if (command === null) {
    return 'draft'
  }
  await deps.executeLocal(command)
  return 'local'
}
