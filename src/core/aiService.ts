import { buildWeatherPromptLine } from '@/core/weatherState'
import { buildMediaPromptLine } from '@/core/mediaState'
import { useAppStore } from '@/store/useAppStore'
import { buildAiError } from '../../shared/aiProtocol'
import type {
  AiChatMessage,
  AiError,
  AiErrorCode,
  AiStreamChunkPayload,
} from '../../shared/ipc'
import { GENERIC_EMPTY_REPLY_FALLBACK, normalizeEmptyReplyFallback } from './characterFallback'

/**
 * AI 大脑（Batch A 起网络层在主进程）。
 *
 * 分工：
 * - 主进程 aiClient：鉴权、baseUrl 归一化、fetch、SSE 行缓冲、UTF-8、超时、错误分类；
 * - 渲染层（本文件）：拼装 System Prompt、按 requestId 累积 delta、实时提取 text、
 *   JSON 容错与空回复兜底。
 *
 * 这样 API Key 永远不会进入渲染进程（localStorage / DevTools / 前端日志）。
 */

/** 传给模型的对话消息。role 用 string：OpenAI 兼容服务商对 role 的取值并不完全统一 */
export type ChatMessage = AiChatMessage

/** AI 允许下发的动作类型（封闭枚举） */
export type AIActionType =
  | 'control_mqtt'
  | 'send_email'
  | 'add_expense'
  | 'show_expenses'
  | 'create_saving_goal'
  | 'deposit_saving'
  | 'add_task'
  | 'complete_task'
  | 'create_reminder'
  | 'query_today_todo'
  | 'query_today_expense'
  | 'none'

/** 动作载荷：形状由 type 决定，这一层只保证它是「对象」，不做业务校验 */
export interface AIAction {
  type: AIActionType
  payload?: Record<string, unknown>
}

/** 一次 AI 回复的最终结构（UI 与 actionRouter 都消费这个类型） */
export interface AIResponse {
  text: string
  motion?: string
  expression?: string
  action?: AIAction
}

/** parseAIResponse 的可选兜底配置：当前角色没有可用兜底句时回落通用短句 */
export interface ParseAIResponseOptions {
  emptyReplyFallback?: string | null
}

function resolveFallbackText(value: string | null | undefined): string {
  return normalizeEmptyReplyFallback(value) ?? GENERIC_EMPTY_REPLY_FALLBACK
}

function ensureNonEmptyResponse(response: AIResponse, fallbackText: string): AIResponse {
  if (response.text.trim().length > 0) {
    return response
  }
  // action 非 none 时 text 允许为空（例如 show_expenses 只弹面板）；
  // 没有动作或明确 none 时，必须给用户一句可见的话。
  if (response.action !== undefined && response.action.type !== 'none') {
    return response
  }
  return {
    ...response,
    text: fallbackText,
    action: response.action ?? { type: 'none' },
  }
}

/** 主进程返回的分类错误（渲染层可据此渲染错误卡片） */
export class AiRequestError extends Error {
  readonly code: AiErrorCode
  readonly status?: number

  constructor(error: AiError) {
    super(error.message)
    this.name = 'AiRequestError'
    this.code = error.code
    if (error.status !== undefined) {
      this.status = error.status
    }
  }
}

export function isAiRequestError(error: unknown): error is AiRequestError {
  return error instanceof AiRequestError
}

/** streamChat 的附加 System 上下文（本地记忆 + 主动问候指令等） */
export interface StreamChatOptions {
  /** 本地 RAG 检索出的相关记忆，已由 memoryService 格式化成一段文本 */
  memoryContext?: string | null
  /** 额外的 system 指令，例如主动问候的角色约束 */
  extraSystemLines?: readonly string[]
}

/**
 * 强制 JSON 输出的协议说明。
 *
 * OpenAI 的 response_format=json_object 要求 prompt 中出现 "json" 字样，否则 400；
 * 单独作为 system 消息插入，避免用户改人设时破坏协议。
 */
const JSON_PROTOCOL = [
  '你必须只输出一个合法的 json 对象，禁止输出 Markdown 代码块、禁止 ```json 包裹、禁止任何解释性文字。',
  'json 结构固定为：',
  '{"text": "对主人说的话", "motion": "动作名", "expression": "表情名", "action": {"type": "none", "payload": {}}}',
  '其中 action.type 只能是以下十二个枚举值之一：control_mqtt / send_email / add_expense / show_expenses / create_saving_goal / deposit_saving / add_task / complete_task / create_reminder / query_today_todo / query_today_expense / none。',
  '不允许自定义新的 action 类型；没有动作时 action.type 必须为 "none" 且 payload 为 {}。',
  '当用户要求把行程、简报、清单等内容「发送到我的邮箱」「发我邮箱」时，action.type 必须为 send_email，subject 放进 payload.subject，完整正文放进 payload.html；不要只在 text 里描述。',
  '这种情况下绝对不要在 payload 中填写 to，也不要追问「收件邮箱地址」：系统会自动发送到用户设置里绑定的默认邮箱。',
  '只有当用户明确给出另一个邮箱地址时，才在 payload.to 中填写该地址。',
  '当用户要求查看账单、花销统计、财务报告时，action.type 必须为 show_expenses，payload 为 {}，text 可为「好的主人，这是您的财务报告」。',
  '当主人想设定攒钱目标时，action.type 必须为 create_saving_goal，payload.title 为简短标题（如「换新手机」），payload.targetAmount 为数字目标金额。',
  '当主人想往已有攒钱目标存钱时，action.type 必须为 deposit_saving，payload.titleKeyword 为目标标题关键词，payload.amount 为数字金额。',
  '当用户要求记待办、任务时，action.type 必须为 add_task；payload.title 必填；可选 payload.dueAt（本地时间字符串 YYYY-MM-DD HH:mm）、payload.priority（low / normal / high）、payload.type（todo / event）。',
  '当用户要求完成某个待办时，action.type 必须为 complete_task；payload.title 必填且必须与已有待办标题完全一致；找不到或多条同名时系统会返回说明，不要编造成完成。',
  '当用户要求到点提醒时，action.type 必须为 create_reminder；payload.title、payload.dueAt 必填；payload.dueAt 使用本地时间字符串 YYYY-MM-DD HH:mm，按当前本地时间换算；无法确定或时间已过去时不要编造时间。',
  '当用户询问今天花了多少钱时，action.type 必须为 query_today_expense，payload 为 {}；不要自行编造金额或统计，系统会直接查询并返回回执。',
  '当用户询问今天/还有什么待办时，action.type 必须为 query_today_todo，payload 为 {}；不要自行编造列表，系统会直接查询并返回回执。',
  '财务相关动作也要用温柔、简短的中文 text 说明你做了什么；如果支出会明显影响预算或攒钱目标，应在 text 中温柔提醒。',
].join('\n')

const WEEKDAY_LABELS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 注入模型的时间上下文：只给本地时间字符串 + 星期 + 时区，不给 epoch 主格式，
 * 避免小模型把毫秒时间戳算术作为主要输出路径。
 */
export function buildCurrentTimePromptLine(now: Date = new Date()): string {
  let timeZone = '本地时区'
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof resolved === 'string' && resolved.length > 0) {
      timeZone = resolved
    }
  } catch {
    // 某些运行环境没有 Intl 时区信息时继续使用兜底文案
  }
  const dateText = `${String(now.getFullYear())}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  const weekday = WEEKDAY_LABELS[now.getDay()] ?? ''
  return `当前本地时间：${dateText}（${weekday}，时区 ${timeZone}）。涉及时间换算时以这个本地时间为准；dueAt 使用本地时间字符串 YYYY-MM-DD HH:mm。`
}

/** 判断是否是「主动取消」：Barge-in / 关闭语音时不应把它当成红色错误 */
export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

function createAbortError(): Error {
  const error = new Error('请求已中断')
  error.name = 'AbortError'
  return error
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 从一条 SSE 的 JSON 负载里实时取出 text 的起始位置；真正的解析由下方扫描器完成 */
const TEXT_VALUE_START_PATTERN = /"text"\s*:\s*"/

const ESCAPE_MAP: Record<string, string> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
}

const HEX_4_PATTERN = /^[0-9a-fA-F]{4}$/

/**
 * 从 start 开始解出 JSON 字符串的内容，允许字符串尚未闭合。
 * 单次遍历、零回溯，并能在「流断在转义序列中间」时优雅停下。
 */
function decodeJsonStringBody(source: string, start: number): string {
  const parts: string[] = []
  let index = start

  while (index < source.length) {
    const char = source[index]

    if (char === '"') {
      return parts.join('')
    }

    if (char !== '\\') {
      parts.push(char)
      index += 1
      continue
    }

    if (index + 1 >= source.length) {
      return parts.join('')
    }

    const escaped = source[index + 1]

    if (escaped === 'u') {
      const hex = source.slice(index + 2, index + 6)
      if (!HEX_4_PATTERN.test(hex)) {
        return parts.join('')
      }
      parts.push(String.fromCharCode(Number.parseInt(hex, 16)))
      index += 6
      continue
    }

    const mapped = ESCAPE_MAP[escaped]
    if (mapped !== undefined) {
      parts.push(mapped)
      index += 2
      continue
    }

    // 非法转义宽松处理：保留被转义的字符本身
    parts.push(escaped)
    index += 2
  }

  return parts.join('')
}

/**
 * 从「可能还没闭合」的 JSON 里实时取出 text 字段的值。
 * 流式场景下 {"text":"主人，今天 这种半截 JSON 是常态。
 */
export function extractTextFromPartialJson(partialJson: string): string {
  if (partialJson.length === 0) {
    return ''
  }

  const match = TEXT_VALUE_START_PATTERN.exec(partialJson)
  if (match === null) {
    return ''
  }

  return decodeJsonStringBody(partialJson, match.index + match[0].length)
}

const ACTION_TYPES: readonly AIActionType[] = [
  'control_mqtt',
  'send_email',
  'add_expense',
  'show_expenses',
  'create_saving_goal',
  'deposit_saving',
  'add_task',
  'complete_task',
  'create_reminder',
  'query_today_todo',
  'query_today_expense',
  'none',
]

function isActionType(value: unknown): value is AIActionType {
  return typeof value === 'string' && ACTION_TYPES.some((candidate) => candidate === value)
}

/** 剥掉 Markdown 代码围栏 */
function stripCodeFence(raw: string): string {
  return raw.replace(/```json/gi, '').replace(/```/g, '').trim()
}

/**
 * 从任意文本中提取第一个「括号配平」的 JSON 对象。
 * 识别字符串状态，避免把 {"text":"他说：}"} 里的 } 当结构符号。
 */
function extractBalancedObject(raw: string): string | null {
  const start = raw.indexOf('{')
  if (start === -1) {
    return null
  }

  let depth = 0
  let inString = false
  let escaped = false

  for (let index = start; index < raw.length; index += 1) {
    const char = raw[index]

    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') {
      depth += 1
      continue
    }
    if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return raw.slice(start, index + 1)
      }
    }
  }

  return null
}

/** 去掉对象/数组结尾多余的逗号 */
function stripTrailingCommas(text: string): string {
  return text.replace(/,\s*([}\]])/g, '$1')
}

type JsonParseAttempt = { ok: true; value: unknown } | { ok: false }

function tryJsonParse(text: string): JsonParseAttempt {
  try {
    const value: unknown = JSON.parse(text)
    return { ok: true, value }
  } catch {
    return { ok: false }
  }
}

/** 把任意输入收敛成合法的 AIAction；未知 type 一律降级为 none */
function normalizeAction(value: unknown): AIAction {
  if (!isRecord(value)) {
    return { type: 'none' }
  }

  const rawType = value['type']
  if (rawType !== undefined && !isActionType(rawType)) {
    console.warn('[aiService] AI 返回了未授权的 action.type，已降级为 none')
  }
  const type: AIActionType = isActionType(rawType) ? rawType : 'none'

  const rawPayload = value['payload']
  return isRecord(rawPayload) ? { type, payload: rawPayload } : { type }
}

/**
 * 把 JSON.parse 出来的任意值收敛成 AIResponse。
 * 每个字段单独校验类型，避免模型返回奇怪类型污染下游。
 */
function normalizeAIResponse(value: unknown, fallbackText: string): AIResponse {
  if (!isRecord(value)) {
    return { text: fallbackText, action: { type: 'none' } }
  }

  const rawText = value['text']
  const text = typeof rawText === 'string' ? rawText : fallbackText

  const rawMotion = value['motion']
  const motion = typeof rawMotion === 'string' && rawMotion.length > 0 ? rawMotion : undefined

  const rawExpression = value['expression']
  const expression =
    typeof rawExpression === 'string' && rawExpression.length > 0 ? rawExpression : undefined

  const action = normalizeAction(value['action'])

  const result: AIResponse = { text, action }
  if (motion !== undefined) {
    result.motion = motion
  }
  if (expression !== undefined) {
    result.expression = expression
  }
  return ensureNonEmptyResponse(result, fallbackText)
}

/**
 * 严苛解析 AI 回复：原样 / 去围栏 / 括号配平 / 去尾逗号依次尝试；
 * 全部失败时降级为纯文本模式，保证用户至少能看到 AI 说的话。
 *
 * 空 text 且无有效 action 时使用 options.emptyReplyFallback，
 * 未提供或为空白时回落通用短句；不再写死“收到，主人。”。
 */
export function parseAIResponse(raw: string, options: ParseAIResponseOptions = {}): AIResponse {
  const fallbackText = resolveFallbackText(options.emptyReplyFallback)

  // 去掉 BOM：Windows 剪贴板/文件管道偶尔会带
  const withoutBom = raw.replace(/^\uFEFF/, '')
  const cleaned = stripCodeFence(withoutBom)
  const balanced = extractBalancedObject(cleaned)

  const candidates: string[] = []
  const seen = new Set<string>()
  const pushCandidate = (candidate: string | null): void => {
    if (candidate === null || candidate.length === 0 || seen.has(candidate)) {
      return
    }
    seen.add(candidate)
    candidates.push(candidate)
  }

  pushCandidate(cleaned)
  pushCandidate(stripTrailingCommas(cleaned))
  pushCandidate(balanced)
  if (balanced !== null) {
    pushCandidate(stripTrailingCommas(balanced))
  }

  for (const candidate of candidates) {
    const attempt = tryJsonParse(candidate)
    if (attempt.ok) {
      return normalizeAIResponse(attempt.value, fallbackText)
    }
  }

  console.warn('[aiService] JSON 解析失败，已降级为纯文本模式')
  return ensureNonEmptyResponse(
    {
      text: extractTextFromPartialJson(cleaned),
      action: { type: 'none' },
    },
    fallbackText,
  )
}

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 发起流式对话（网络由主进程完成）。
 *
 * @param messages 对话历史（不含 system，本函数会自动插入人设与 JSON 协议）
 * @param onChunk 文本变化时回调，参数是从 JSON 里实时抠出的 text 全文
 * @param signal Barge-in / 切换请求时用于中断；会桥接为主进程 ai:abort
 * @returns 主进程推送的模型原始 JSON 文本（完整拼接）；空流时为空字符串
 */
export async function streamChat(
  messages: ChatMessage[],
  onChunk: (text: string) => void,
  signal?: AbortSignal,
  options: StreamChatOptions = {},
): Promise<string> {
  const { ai } = useAppStore.getState()

  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.ai
  if (api === undefined) {
    throw new AiRequestError(
      buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
    )
  }

  if (signal?.aborted) {
    throw createAbortError()
  }

  /**
   * 天气作为独立的一条 system 消息注入；数据过旧或走兜底时返回 null。
   */
  const weatherLine = buildWeatherPromptLine()
  const systemMessages: ChatMessage[] = [{ role: 'system', content: ai.prompt }]
  systemMessages.push({ role: 'system', content: buildCurrentTimePromptLine() })
  if (weatherLine !== null) {
    systemMessages.push({ role: 'system', content: weatherLine })
  }
  const mediaLine = buildMediaPromptLine()
  if (mediaLine !== null) {
    systemMessages.push({ role: 'system', content: mediaLine })
  }
  if (
    options.memoryContext !== undefined &&
    options.memoryContext !== null &&
    options.memoryContext.trim().length > 0
  ) {
    systemMessages.push({ role: 'system', content: options.memoryContext })
  }
  for (const line of options.extraSystemLines ?? []) {
    if (line.trim().length > 0) {
      systemMessages.push({ role: 'system', content: line })
    }
  }
  systemMessages.push({ role: 'system', content: JSON_PROTOCOL })

  const requestId = createRequestId()
  const payload = {
    requestId,
    baseUrl: ai.baseUrl,
    model: ai.model,
    temperature: ai.temperature,
    messages: [...systemMessages, ...messages],
  }

  let fullText = ''
  let lastEmittedText = ''

  const handleChunk = (chunk: AiStreamChunkPayload): void => {
    if (chunk.requestId !== requestId) {
      return
    }
    fullText += chunk.chunk

    const extracted = extractTextFromPartialJson(fullText)
    if (extracted === lastEmittedText) {
      return
    }
    lastEmittedText = extracted
    try {
      onChunk(extracted)
    } catch (callbackError: unknown) {
      // UI 回调抛错不能中断网络流；不记录可能包含对话内容的 message
      console.error(
        '[aiService] onChunk 回调抛错:',
        callbackError instanceof Error ? callbackError.name : 'unknown',
      )
    }
  }

  const unsubscribe = api.onStreamChunk(handleChunk)
  const abortHandler = (): void => {
    void api.abort(requestId).catch(() => false)
  }
  if (signal !== undefined) {
    if (signal.aborted) {
      unsubscribe()
      throw createAbortError()
    }
    signal.addEventListener('abort', abortHandler, { once: true })
  }

  try {
    const result = await api.chat(payload)

    if (!result.ok) {
      if (result.error.code === 'aborted' || signal?.aborted) {
        throw createAbortError()
      }
      throw new AiRequestError(result.error)
    }
    if (signal?.aborted) {
      throw createAbortError()
    }
    return fullText
  } catch (error: unknown) {
    if (isAbortError(error) || error instanceof AiRequestError) {
      throw error
    }
    if (signal?.aborted) {
      throw createAbortError()
    }
    // 例如 IPC 通道异常；不把底层错误/堆栈泄露给界面
    console.error(
      '[aiService] 流式请求异常:',
      error instanceof Error ? error.name : 'unknown',
    )
    throw new AiRequestError(
      buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
    )
  } finally {
    if (signal !== undefined) {
      signal.removeEventListener('abort', abortHandler)
    }
    unsubscribe()
  }
}
