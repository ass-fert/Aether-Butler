/**
 * 角色化空回复兜底（Batch A）。
 *
 * 规则：
 * - 角色配置了非空 emptyReplyFallback → 使用它（去首尾空白、最多 40 个 Unicode 字符）；
 * - 未配置或为空 → 按角色名生成“嗯，${角色名}在呢。”；
 * - 角色名也为空 → 通用短句“嗯，我在。”。
 */

export const GENERIC_EMPTY_REPLY_FALLBACK = '嗯，我在。'
export const MAX_EMPTY_REPLY_FALLBACK_LENGTH = 40

export interface EmptyReplyFallbackSource {
  name?: string
  emptyReplyFallback?: string
}

function clampFallbackText(value: string): string {
  return Array.from(value).slice(0, MAX_EMPTY_REPLY_FALLBACK_LENGTH).join('')
}

/** 规范化显式兜底句：去首尾空白、限长；空串/非法类型返回 null（表示自动生成） */
export function normalizeEmptyReplyFallback(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return null
  }
  return clampFallbackText(trimmed)
}

/** 按角色名生成默认兜底句 */
export function buildDefaultEmptyReplyFallback(name: string | undefined): string {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  if (trimmed.length === 0) {
    return GENERIC_EMPTY_REPLY_FALLBACK
  }
  return clampFallbackText(`嗯，${trimmed}在呢。`)
}

/** 运行时解析当前角色实际使用的兜底句 */
export function resolveEmptyReplyFallback(
  character: EmptyReplyFallbackSource | null | undefined,
): string {
  const custom = normalizeEmptyReplyFallback(character?.emptyReplyFallback)
  if (custom !== null) {
    return custom
  }
  return buildDefaultEmptyReplyFallback(character?.name)
}
