import type {
  AiChatMessage,
  AiChatPayload,
  AiChatResult,
  AiError,
  AiErrorCode,
  AiKeyOperationResult,
  AiKeyStatusResult,
  AiStreamChunkPayload,
} from './ipc'

/**
 * AI 协议纯函数（Batch A）。
 *
 * 主进程的 aiClient、preload 的入参/返回值校验以及单元测试共用；
 * 只依赖字符串与 Web 标准对象（URL / TextDecoder 之外的解析部分不使用），
 * 不引入 Electron / Node 模块。
 */

export const AI_TIMEOUT_DEFAULT_MS = 30_000
export const AI_TIMEOUT_MIN_MS = 1_000
export const AI_TIMEOUT_MAX_MS = 120_000

const MAX_AI_MESSAGES = 200
const MAX_AI_MESSAGE_CONTENT = 200_000
const MAX_AI_TOTAL_CONTENT = 1_000_000
const MAX_REQUEST_ID_LENGTH = 120
const MAX_BASE_URL_LENGTH = 2_048
const MAX_MODEL_LENGTH = 200
const MAX_API_KEY_LENGTH = 4_096
const MAX_ERROR_MESSAGE_LENGTH = 500

export const AI_ERROR_MESSAGES: Record<AiErrorCode, string> = {
  network: '无法连接 AI 服务，请检查网络或 API 地址后重试。',
  unauthorized: 'API Key 无效或已过期，请在设置中更新。',
  forbidden: '当前账号无权访问该模型或地址（403），请检查权限或 API 地址。',
  rate_limited: '请求过于频繁或额度不足（429），请稍后重试。',
  timeout: 'AI 服务响应超时，请稍后重试。',
  parse: 'AI 服务返回了无法解析的响应，请重试或切换模型。',
  unknown: 'AI 请求失败，请稍后重试。',
  aborted: '请求已取消。',
}

const AI_ERROR_CODES: readonly AiErrorCode[] = [
  'network',
  'unauthorized',
  'forbidden',
  'rate_limited',
  'timeout',
  'parse',
  'unknown',
  'aborted',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isAiErrorCode(value: unknown): value is AiErrorCode {
  return typeof value === 'string' && AI_ERROR_CODES.some((code) => code === value)
}

export interface BuildAiErrorOptions {
  status?: number
  message?: string
}

export function buildAiError(code: AiErrorCode, options: BuildAiErrorOptions = {}): AiError {
  const error: AiError = {
    code,
    message: options.message ?? AI_ERROR_MESSAGES[code],
  }
  if (options.status !== undefined && Number.isFinite(options.status)) {
    error.status = options.status
  }
  return error
}

/** HTTP 状态 → 分类错误；不携带响应体内容 */
export function classifyAiHttpStatus(status: number): AiError {
  if (status === 401) {
    return buildAiError('unauthorized', { status })
  }
  if (status === 403) {
    return buildAiError('forbidden', { status })
  }
  if (status === 429) {
    return buildAiError('rate_limited', { status })
  }
  return buildAiError('unknown', {
    status,
    message: `AI 请求失败（HTTP ${String(status)}），请稍后重试。`,
  })
}

/**
 * 归一化用户填写的 API 根地址：只允许 http/https，去掉尾斜杠与结尾的 /v1，
 * 避免渲染层/旧逻辑拼出 /v1/v1/chat/completions。
 * 返回 null 表示地址不合法（主进程会给出固定中文提示，不回显原始输入）。
 */
export function normalizeAiBaseUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_BASE_URL_LENGTH) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null
  }

  let pathname = parsed.pathname.replace(/\/+$/, '')
  if (pathname.toLowerCase().endsWith('/v1')) {
    pathname = pathname.slice(0, -3).replace(/\/+$/, '')
  }
  return `${parsed.origin}${pathname}`
}

/** 根据用户根地址拼出 OpenAI 兼容的 chat/completions 端点 */
export function buildAiChatCompletionsUrl(baseUrl: string): string | null {
  const normalized = normalizeAiBaseUrl(baseUrl)
  if (normalized === null) {
    return null
  }
  return `${normalized}/v1/chat/completions`
}

export interface ParsedAiSseLine {
  done: boolean
  content: string | null
}

/** 从一条 SSE 的 JSON 负载里提取 choices[0].delta.content；不认识的字段返回 null */
function extractDeltaContent(payload: unknown): string | null {
  if (!isRecord(payload) || !('choices' in payload)) {
    return null
  }
  const choices = payload['choices']
  if (!Array.isArray(choices) || choices.length === 0) {
    return null
  }
  const first: unknown = choices[0]
  if (!isRecord(first) || !('delta' in first)) {
    return null
  }
  const delta: unknown = first['delta']
  if (!isRecord(delta) || !('content' in delta)) {
    return null
  }
  const content: unknown = delta['content']
  return typeof content === 'string' ? content : null
}

/**
 * 解析单行 SSE；与旧渲染层实现保持一致：空行/注释/非 data 行安静跳过，
 * 单行 JSON 损坏只忽略该行（返回 content=null），不会让整条流失败。
 */
export function parseAiSseLine(rawLine: string): ParsedAiSseLine {
  const line = rawLine.trim()
  if (line.length === 0 || line.startsWith(':')) {
    return { done: false, content: null }
  }
  if (!line.startsWith('data:')) {
    return { done: false, content: null }
  }
  const payload = line.slice('data:'.length).trim()
  if (payload === '[DONE]') {
    return { done: true, content: null }
  }
  if (payload.length === 0) {
    return { done: false, content: null }
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    return { done: false, content: extractDeltaContent(parsed) }
  } catch {
    return { done: false, content: null }
  }
}

/** 校验并清洗来自 IPC / 渲染层的对话请求；非法结构返回 null */
export function normalizeAiChatPayload(raw: unknown): AiChatPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const requestId = raw['requestId']
  if (
    typeof requestId !== 'string' ||
    requestId.trim().length === 0 ||
    requestId.length > MAX_REQUEST_ID_LENGTH
  ) {
    return null
  }
  const baseUrl = raw['baseUrl']
  if (typeof baseUrl !== 'string' || baseUrl.length > MAX_BASE_URL_LENGTH) {
    return null
  }
  const model = raw['model']
  if (typeof model !== 'string' || model.trim().length === 0 || model.length > MAX_MODEL_LENGTH) {
    return null
  }
  const temperature = raw['temperature']
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) {
    return null
  }
  const rawMessages = raw['messages']
  if (!Array.isArray(rawMessages) || rawMessages.length === 0 || rawMessages.length > MAX_AI_MESSAGES) {
    return null
  }

  const messages: AiChatMessage[] = []
  let totalChars = 0
  for (const item of rawMessages) {
    if (!isRecord(item)) {
      return null
    }
    const role = item['role']
    const content = item['content']
    if (typeof role !== 'string' || role.trim().length === 0 || role.length > 40) {
      return null
    }
    if (typeof content !== 'string' || content.length > MAX_AI_MESSAGE_CONTENT) {
      return null
    }
    totalChars += content.length
    if (totalChars > MAX_AI_TOTAL_CONTENT) {
      return null
    }
    messages.push({ role, content })
  }

  const payload: AiChatPayload = {
    requestId: requestId.trim(),
    baseUrl,
    model: model.trim(),
    temperature,
    messages,
  }

  const rawTimeout = raw['timeoutMs']
  if (rawTimeout !== undefined) {
    if (
      typeof rawTimeout !== 'number' ||
      !Number.isFinite(rawTimeout) ||
      !Number.isInteger(rawTimeout) ||
      rawTimeout < AI_TIMEOUT_MIN_MS ||
      rawTimeout > AI_TIMEOUT_MAX_MS
    ) {
      return null
    }
    payload.timeoutMs = rawTimeout
  }
  return payload
}

/** 校验 API Key：去首尾空白，拒绝空串、换行和超长值；不写日志 */
export function normalizeAiApiKey(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_API_KEY_LENGTH) {
    return null
  }
  if (/[\r\n]/.test(trimmed)) {
    return null
  }
  return trimmed
}

function normalizeAiError(raw: unknown): AiError {
  if (!isRecord(raw)) {
    return buildAiError('unknown')
  }
  const rawCode = raw['code']
  const code: AiErrorCode = isAiErrorCode(rawCode) ? rawCode : 'unknown'
  const rawMessage = raw['message']
  const message =
    typeof rawMessage === 'string' && rawMessage.trim().length > 0
      ? rawMessage.slice(0, MAX_ERROR_MESSAGE_LENGTH)
      : AI_ERROR_MESSAGES[code]
  const rawStatus = raw['status']
  const status =
    typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : undefined
  return buildAiError(code, status === undefined ? { message } : { message, status })
}

export function normalizeAiChatResult(raw: unknown): AiChatResult {
  if (!isRecord(raw)) {
    return { ok: false, error: buildAiError('unknown') }
  }
  if (raw['ok'] === true) {
    return { ok: true }
  }
  return { ok: false, error: normalizeAiError(raw['error']) }
}

export function normalizeAiKeyOperationResult(raw: unknown): AiKeyOperationResult {
  if (!isRecord(raw)) {
    return { ok: false, error: buildAiError('unknown') }
  }
  if (raw['ok'] === true) {
    return { ok: true }
  }
  return { ok: false, error: normalizeAiError(raw['error']) }
}

export function normalizeAiKeyStatusResult(raw: unknown): AiKeyStatusResult {
  return { configured: isRecord(raw) && raw['configured'] === true }
}

export function normalizeAiStreamChunkPayload(raw: unknown): AiStreamChunkPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const requestId = raw['requestId']
  const chunk = raw['chunk']
  if (
    typeof requestId !== 'string' ||
    requestId.length === 0 ||
    requestId.length > MAX_REQUEST_ID_LENGTH ||
    typeof chunk !== 'string' ||
    chunk.length === 0
  ) {
    return null
  }
  return { requestId, chunk }
}
