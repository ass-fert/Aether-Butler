import type {
  PluginActionRequest,
  PluginDispatchResult,
  PluginEmitPayload,
  PluginEventName,
  PluginHookResult,
} from '../../shared/ipc'

/**
 * 渲染进程侧的轻量事件总线（Sprint 8.5）。
 *
 * 职责：
 * - 把 onUserInput / onAIResponse / onActionTriggered 转给主进程插件；
 * - 订阅插件 api.emit() 广播过来的自定义事件；
 * - 把多个插件的返回值收口成 block / text / messages / actions。
 *
 * 插件执行永远不抛到调用方：网络、超时、脚本错误都只返回 errors。
 */

export interface AggregatedPluginResult {
  block: boolean
  /** 最后一个非空 text（onUserInput 用来替换用户输入） */
  text: string | null
  messages: string[]
  actions: PluginActionRequest[]
  errors: string[]
}

export async function dispatchPluginEvent(
  event: PluginEventName,
  data: unknown,
): Promise<PluginDispatchResult> {
  const bridge = window.electronAPI
  if (bridge === undefined) {
    return { results: [], errors: [] }
  }
  try {
    return await bridge.dispatchPluginEvent(event, data)
  } catch (error: unknown) {
    console.warn(
      '[eventBus] 插件事件派发失败:',
      error instanceof Error ? error.message : String(error),
    )
    return { results: [], errors: [error instanceof Error ? error.message : String(error)] }
  }
}

export function aggregatePluginResults(result: PluginDispatchResult): AggregatedPluginResult {
  const aggregated: AggregatedPluginResult = {
    block: false,
    text: null,
    messages: [],
    actions: [],
    errors: [...result.errors],
  }

  for (const item of result.results) {
    if (item.block === true) {
      aggregated.block = true
    }
    if (typeof item.text === 'string' && item.text.trim().length > 0) {
      aggregated.text = item.text
    }
    if (typeof item.message === 'string' && item.message.trim().length > 0) {
      aggregated.messages.push(item.message)
    }
    if (item.action !== undefined) {
      aggregated.actions.push(item.action)
    }
  }

  return aggregated
}

/** 订阅插件广播的自定义事件；Desktop 之外的环境返回 no-op */
export function subscribePluginEvents(
  callback: (payload: PluginEmitPayload) => void,
): () => void {
  const bridge = window.electronAPI
  if (bridge === undefined) {
    return () => undefined
  }
  return bridge.onPluginEvent(callback)
}

/** 把插件返回的 action 收敛成可读描述，供日志/提示使用 */
export function describePluginResult(item: PluginHookResult): string {
  if (item.action !== undefined) {
    return `${item.action.type} ${JSON.stringify(item.action.payload ?? {})}`
  }
  return item.message ?? item.text ?? '（无返回值）'
}
