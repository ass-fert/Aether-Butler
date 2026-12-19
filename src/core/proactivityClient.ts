import type {
  ProactivityDecision,
  ProactivityKind,
} from '../../shared/proactivity'

/**
 * 渲染层发起主动行为的唯一闸门，主进程 ProactivityGovernor 负责最终放行。
 *
 * 桥不可用时按拒绝处理（fail-closed）：主动提示宁可少一次，也不要绕过治理。
 * 这不影响正常聊天或用户显式触发的动作。
 */
export async function requestProactivity(
  kind: ProactivityKind,
): Promise<ProactivityDecision> {
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
  if (bridge === undefined) {
    return { allowed: false, reason: 'invalid_request', category: null }
  }
  try {
    return await bridge.proactivity.request(kind)
  } catch (error: unknown) {
    console.warn(
      '[proactivity] 请求放行失败:',
      error instanceof Error ? error.message : String(error),
    )
    return { allowed: false, reason: 'invalid_request', category: null }
  }
}
