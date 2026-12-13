import { buildWeatherPromptLine } from '@/core/weatherState'
import { buildMediaPromptLine } from '@/core/mediaState'
import { useAppStore } from '@/store/useAppStore'

/**
 * AI 大脑（Sprint 4.1）：基于原生 fetch 的 OpenAI 兼容流式请求。
 *
 * 为什么不用 axios：axios 在浏览器端是 XHR，拿不到 `response.body.getReader()`，
 * 做不了真正的逐 token 流式；只能用 `onDownloadProgress` 拿累计文本，延迟差一大截。
 *
 * 为什么本文件不做 JSON 解析：按分层，4.1 只负责「把 SSE 拼成完整字符串」，
 * 4.2 做正则提取 text 字段，4.3 做兜底 JSON.parse。这样每层都能单独测。
 */

/** 传给模型的对话消息。role 用 string 而不是联合类型：OpenAI 兼容服务商对 role 的取值并不完全统一 */
export interface ChatMessage {
  role: string
  content: string
}

/** 请求体结构，显式声明以便复用与检查 */
interface ChatCompletionRequest {
  model: string
  messages: ChatMessage[]
  stream: true
  response_format: { type: 'json_object' }
  temperature: number
}

/** 单行 SSE 的解析结果 */
interface ParsedSseLine {
  /** 收到 [DONE] 标记 */
  done: boolean
  /** 本行携带的增量文本；没有则为 null */
  content: string | null
}

/**
 * AI 允许下发的动作类型（Sprint 4.3）。
 *
 * 这是一个封闭枚举：AI 不允许自定义新类型（规范 7.3）。
 * 解析时任何不在名单里的 type 都会被强制降级为 'none' 并打警告，
 * 而不是放行到 actionRouter 里再炸。
 */
export type AIActionType =
  | 'control_mqtt'
  | 'send_email'
  | 'add_expense'
  | 'show_expenses'
  | 'create_saving_goal'
  | 'deposit_saving'
  | 'none'

/** 动作载荷：形状由 type 决定，这一层只保证它是「对象」，不做业务校验 */
export interface AIAction {
  type: AIActionType
  payload?: Record<string, unknown>
}

/** 一次 AI 回复的最终结构（Sprint 4.3 起，UI 与 actionRouter 都消费这个类型） */
export interface AIResponse {
  text: string
  motion?: string
  expression?: string
  action?: AIAction
}

/**
 * 极短输入（「行」「在吗」「嗯」）的终极兜底。
 *
 * 模型在 response_format=json_object 下偶尔会返回
 * `{"text":"","action":{"type":"none"}}`，甚至整条流没有任何 delta。
 * 聊天框不能因此显示空白气泡或红色错误，所以服务层统一注入一句可播报的回复。
 */
const EMPTY_REPLY_FALLBACK = '收到，主人。'

function ensureNonEmptyResponse(response: AIResponse): AIResponse {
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
    text: EMPTY_REPLY_FALLBACK,
    action: response.action ?? { type: 'none' },
  }
}

/** streamChat 的附加 System 上下文（Sprint 8.3：本地记忆 + 主动问候指令） */
export interface StreamChatOptions {
  /** 本地 RAG 检索出的相关记忆，已由 memoryService 格式化成一段文本 */
  memoryContext?: string | null
  /** 额外的 system 指令，例如主动问候的角色约束 */
  extraSystemLines?: readonly string[]
}

/**
 * 强制 JSON 输出的协议说明。
 *
 * 这段不是可选装饰：OpenAI 的 `response_format: { type: 'json_object' }` 要求
 * prompt 中必须出现 "json" 字样，否则直接 400；DeepSeek 沿用同一约束。
 * 所以协议文本里必须真的写到 json 这个词（而不是仅靠中文「JSON 格式」四个字赌运气）。
 *
 * 单独作为第二条 system 消息插入，而不是拼进用户的人设 prompt —— 人设是用户可改的，
 * 协议不是。混在一起的话，用户把 prompt 改得面目全非就会连锁破坏协议。
 */
const JSON_PROTOCOL = [
  '你必须只输出一个合法的 json 对象，禁止输出 Markdown 代码块、禁止 ```json 包裹、禁止任何解释性文字。',
  'json 结构固定为：',
  '{"text": "对主人说的话", "motion": "动作名", "expression": "表情名", "action": {"type": "none", "payload": {}}}',
  '其中 action.type 只能是以下七个枚举值之一：control_mqtt / send_email / add_expense / show_expenses / create_saving_goal / deposit_saving / none。',
  '不允许自定义新的 action 类型；没有动作时 action.type 必须为 "none" 且 payload 为 {}。',
  '当用户要求把行程、简报、清单等内容「发送到我的邮箱」「发我邮箱」时，action.type 必须为 send_email，subject 放进 payload.subject，完整正文放进 payload.html；不要只在 text 里描述。',
  '这种情况下绝对不要在 payload 中填写 to，也不要追问「收件邮箱地址」：系统会自动发送到用户设置里绑定的默认邮箱。',
  '只有当用户明确给出另一个邮箱地址时，才在 payload.to 中填写该地址。',
  '当用户要求查看账单、花销统计、财务报告时，action.type 必须为 show_expenses，payload 为 {}，text 可为「好的主人，这是您的财务报告」。',
  '当主人想设定攒钱目标时，action.type 必须为 create_saving_goal，payload.title 为简短标题（如「换新手机」），payload.targetAmount 为数字目标金额。',
  '当主人想往已有攒钱目标存钱时，action.type 必须为 deposit_saving，payload.titleKeyword 为目标标题关键词，payload.amount 为数字金额。',
  '财务相关动作也要用温柔、简短的中文 text 说明你做了什么；如果支出会明显影响预算或攒钱目标，应在 text 中温柔提醒。',
].join('\n')

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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

/**
 * 归一化用户填的 baseUrl。
 * 我们自己会拼 `/v1/chat/completions`，所以用户若填了 `https://api.deepseek.com/v1`
 * 就会变成 `/v1/v1/chat/completions`（404）。这里把结尾的 /v1 和多余的斜杠都吃掉。
 */
function normalizeBaseUrl(raw: string): string {
  let base = raw.trim().replace(/\/+$/, '')
  if (base.toLowerCase().endsWith('/v1')) {
    base = base.slice(0, -3).replace(/\/+$/, '')
  }
  return base
}

/** 从一条 SSE 行里提取增量文本；不认识的字段一律返回 null，绝不抛错 */
function extractDeltaContent(payload: unknown): string | null {
  if (!isRecord(payload) || !('choices' in payload)) {
    return null
  }
  const { choices } = payload
  if (!Array.isArray(choices) || choices.length === 0) {
    return null
  }

  const firstChoice: unknown = choices[0]
  if (!isRecord(firstChoice) || !('delta' in firstChoice)) {
    return null
  }
  const { delta } = firstChoice
  if (!isRecord(delta) || !('content' in delta)) {
    return null
  }
  const { content } = delta
  return typeof content === 'string' ? content : null
}

/** 解析单行；非 data 行、心跳、空行都安静跳过 */
function parseSseLine(rawLine: string): ParsedSseLine {
  const line = rawLine.trim()
  if (line.length === 0 || line.startsWith(':')) {
    return { done: false, content: null }
  }
  if (!line.startsWith('data:')) {
    return { done: false, content: null }
  }

  // 有些服务端发的是 `data:{...}`（冒号后没有空格），所以不能用 slice(6)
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
  } catch (error: unknown) {
    // 单行坏掉不该毁掉整条流：部分服务商会插入 ping / 注释行
    console.warn('[aiService] 跳过无法解析的 SSE 行:', toMessage(error))
    return { done: false, content: null }
  }
}

/** 读错误响应体；读不到就返回占位说明，不影响主错误信息 */
async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text()
    return text.slice(0, 500)
  } catch (error: unknown) {
    return `(无法读取错误响应体：${toMessage(error)})`
  }
}

/**
 * 定位 `"text"` 键之后字符串值的起始位置。
 *
 * 这是一个**只用来找起点**的极简正则：两个 `\s*` 都是「量词后接固定字符」，
 * 没有嵌套量词，也没有 `.*`，因此匹配过程是线性的，不存在灾难性回溯。
 * 真正的取值由下面手写的扫描器完成 —— 原因见 decodeJsonStringBody。
 */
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
 * 从 start 开始解出 JSON 字符串的内容，**允许字符串尚未闭合**。
 *
 * 为什么不用正则 `/"text"\s*:\s*"((?:[^"\\]|\\.)*)/`：
 * 这个写法看起来对，但在遇到「反斜杠本身被转义」的情况会出错 ——
 * 文本 `a\` 在 JSON 里写作 `"a\\"`，其中 `\\` 是两个字符的转义序列，
 * 后面那个 `"` 才是真正的结束符。而 `[^"\\]|\\.` 会正确匹配 `\\`，
 * 但如果正则写成常见的 `[^"]*`，就会在 `\\` 之后误把 `"` 当结束符。
 * 更麻烦的是，一旦你想用正则区分「`\"`」和「`\\"`」，
 * 就得依赖不定长后顾（lookbehind），而 V8 的后顾不支持变长，直接抛错。
 *
 * 手写扫描器没有这些问题：单次遍历、每个字符只判断一次、零回溯，
 * 而且能在「流断在转义序列中间」时优雅地停下（返回已解析部分）。
 */
function decodeJsonStringBody(source: string, start: number): string {
  // 用数组收集再 join，避免 `out += ch` 在长文本上产生 O(n²) 的字符串拼接
  const parts: string[] = []
  let index = start

  while (index < source.length) {
    const char = source[index]

    // 未转义的引号 = 字符串正常结束
    if (char === '"') {
      return parts.join('')
    }

    if (char !== '\\') {
      parts.push(char)
      index += 1
      continue
    }

    // 以下处理转义序列。流可能正好断在反斜杠处，此时直接返回已解析部分
    if (index + 1 >= source.length) {
      return parts.join('')
    }

    const escaped = source[index + 1]

    if (escaped === 'u') {
      const hex = source.slice(index + 2, index + 6)
      // 断在 \u 中间（不足 4 位或还没收全合法的十六进制）就先返回，
      // 等下一个 chunk 到齐后再整体重算一次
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

    // 非法转义（例如模型输出了 `\'`）：宽松处理，保留被转义的字符本身，
    // 绝不因为一个不合规的转义就把整段文本吞掉
    parts.push(escaped)
    index += 2
  }

  // 走到这里说明字符串尚未闭合，返回目前已解出的内容
  return parts.join('')
}

/**
 * 从「可能还没闭合」的 JSON 里实时取出 `text` 字段的值（Sprint 4.2）。
 *
 * 流式场景下 `{"text": "主人，今天` 这种半截 JSON 是常态，
 * 所以不能等 JSON 合法再 JSON.parse —— 必须边收边取。
 *
 * @param partialJson 截至目前累计的原始文本
 * @returns text 字段当前的值；还没有该字段时返回空字符串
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
  'none',
]

function isActionType(value: unknown): value is AIActionType {
  return typeof value === 'string' && ACTION_TYPES.some((candidate) => candidate === value)
}

/**
 * 剥掉 Markdown 代码围栏。
 * 规范 6.3 明确要求用 `replace(/```json/g, '').replace(/```/g, '')` 这一套，
 * 这里加了 `i` 标志，因为模型经常输出大写的 ```` ```JSON ````。
 */
function stripCodeFence(raw: string): string {
  return raw.replace(/```json/gi, '').replace(/```/g, '').trim()
}

/**
 * 从任意文本中提取第一个「括号配平」的 JSON 对象。
 *
 * 用于模型在 JSON 前后夹带寒暄的情况（"好的，这是结果：{...} 希望有帮助"）。
 * 关键是必须识别字符串状态：`{"text":"他说：}"}` 里那个 `}` 属于字符串，
 * 不参与配平，否则会提前截断。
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

/** 去掉对象/数组结尾多余的逗号 —— AI 最常见的非法 JSON 写法 */
function stripTrailingCommas(text: string): string {
  return text.replace(/,\s*([}\]])/g, '$1')
}

type JsonParseAttempt = { ok: true; value: unknown } | { ok: false }

function tryJsonParse(text: string): JsonParseAttempt {
  try {
    const value: unknown = JSON.parse(text)
    return { ok: true, value }
  } catch {
    // 解析失败是这里的正常分支，不打印 —— 调用方会用下一个候选继续试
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
    console.warn('[aiService] AI 返回了未授权的 action.type，已降级为 none:', rawType)
  }
  const type: AIActionType = isActionType(rawType) ? rawType : 'none'

  const rawPayload = value['payload']
  return isRecord(rawPayload) ? { type, payload: rawPayload } : { type }
}

/**
 * 把 JSON.parse 出来的任意值收敛成 AIResponse。
 * 每个字段单独校验类型：模型偶尔会把 motion 写成数组、把 payload 写成字符串，
 * 直接信它会让下游 (model.motion(name)) 拿到奇怪的东西。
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

  // 逐个可选字段赋值，而不是塞 undefined —— 保持对象形状干净
  const result: AIResponse = { text, action }
  if (motion !== undefined) {
    result.motion = motion
  }
  if (expression !== undefined) {
    result.expression = expression
  }
  return ensureNonEmptyResponse(result)
}

/**
 * 严苛解析 AI 回复（Sprint 4.3）。
 *
 * 尝试顺序（前一个失败才试下一个）：
 *   1. 原样 trim 后再 parse
 *   2. 剥掉 ```json 围栏
 *   3. 从围栏结果里截出第一个括号配平的对象（应对前后寒暄）
 *   4. 再把结尾多余逗号去掉后 parse
 *
 * 全部失败时**不抛错**，而是降级为「纯文本模式」：
 * 复用 extractTextFromPartialJson 从坏 JSON 里硬抠 text 字段，
 * 保证用户至少能看到 AI 说的话，而不是一个报错弹窗。
 *
 * @param raw streamChat 返回的原始字符串
 */
export function parseAIResponse(raw: string): AIResponse {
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
      return normalizeAIResponse(attempt.value, extractTextFromPartialJson(cleaned))
    }
  }

  console.warn('[aiService] JSON 解析失败，已降级为纯文本模式')
  return ensureNonEmptyResponse({
    text: extractTextFromPartialJson(cleaned),
    action: { type: 'none' },
  })
}

/**
 * 发起流式对话。
 *
 * @param messages 对话历史（不含 system，本函数会自动插入人设与 JSON 协议）
 * @param onChunk 文本变化时回调，参数是从 JSON 里实时抠出的 text 全文（不是原始 JSON）
 * @param signal Barge-in / 切换请求时用于中断 fetch 流
 * @returns 完整拼接后的原始字符串（4.3 再做兜底 JSON.parse）
 */
export async function streamChat(
  messages: ChatMessage[],
  onChunk: (text: string) => void,
  signal?: AbortSignal,
  options: StreamChatOptions = {},
): Promise<string> {
  const { ai } = useAppStore.getState()

  if (ai.apiKey.trim().length === 0) {
    throw new Error('[aiService] 还没有配置 API Key，请先在设置面板里填写')
  }
  if (ai.baseUrl.trim().length === 0) {
    throw new Error('[aiService] 还没有配置 API 地址')
  }

  const url = `${normalizeBaseUrl(ai.baseUrl)}/v1/chat/completions`

  /**
   * 天气作为独立的一条 system 消息注入（Sprint 10）。
   * 不拼进用户人设：人设是长期设定，天气是易变事实，混在一起会让用户改人设时
   * 不小心把天气描述也固化下来；数据过旧或走兜底时 buildWeatherPromptLine 返回 null。
   */
  const weatherLine = buildWeatherPromptLine()
  const systemMessages: ChatMessage[] = [{ role: 'system', content: ai.prompt }]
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

  const body: ChatCompletionRequest = {
    model: ai.model,
    messages: [...systemMessages, ...messages],
    stream: true,
    response_format: { type: 'json_object' },
    temperature: ai.temperature,
  }

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ai.apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error: unknown) {
    // fetch 只在网络层失败时抛错（DNS、断网、CORS、证书）；主动 abort 保持 AbortError
    if (signal?.aborted || isAbortError(error)) {
      throw createAbortError()
    }
    throw new Error(`[aiService] 网络开小差了：${toMessage(error)}`)
  }

  if (!response.ok) {
    const detail = await readErrorBody(response)
    throw new Error(`[aiService] 接口返回 ${response.status}：${detail}`)
  }

  if (response.body === null) {
    throw new Error('[aiService] 响应没有可读的流，无法进行流式解析')
  }

  const reader = response.body.getReader()
  // stream: true 是关键：中文一个字符占 3 字节，很可能被切在两次 read 之间，
  // 不加这个参数会解出 U+FFFD 乱码方块
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let fullText = ''
  let streamDone = false

  // 4.2：onChunk 收到的不再是原始 JSON，而是从 JSON 里实时抠出来的 text。
  // 只有文本真的变化时才回调 —— 流里还会经过 motion / expression / action 等字段，
  // 那些片段不改变 text，若每个 SSE 帧都回调一次，React 会白重渲染几十次。
  let lastEmittedText = ''
  const emitExtractedText = (raw: string): void => {
    const extracted = extractTextFromPartialJson(raw)
    if (extracted === lastEmittedText) {
      return
    }
    lastEmittedText = extracted
    try {
      onChunk(extracted)
    } catch (callbackError: unknown) {
      // UI 回调抛错不能中断网络流，否则用户会看到半截回答
      console.error('[aiService] onChunk 回调抛错:', toMessage(callbackError))
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }

      buffer += decoder.decode(value, { stream: true })

      // 只处理「完整」的行：一行的 JSON 可能被拆在两个 chunk 里，
      // 必须把剩余残片留在 buffer 里等下一次拼接，否则 JSON.parse 必炸
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex !== -1) {
        const rawLine = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)

        const parsedLine = parseSseLine(rawLine)
        if (parsedLine.done) {
          streamDone = true
          break
        }
        if (parsedLine.content !== null) {
          fullText += parsedLine.content
          emitExtractedText(fullText)
        }

        newlineIndex = buffer.indexOf('\n')
      }

      if (streamDone) {
        break
      }
    }

    // 冲刷解码器里残留的多字节字符
    buffer += decoder.decode()

    // 流结束时最后一行可能没有换行符
    if (!streamDone && buffer.trim().length > 0) {
      const tail = parseSseLine(buffer)
      if (tail.content !== null) {
        fullText += tail.content
        emitExtractedText(fullText)
      }
    }
  } catch (error: unknown) {
    if (signal?.aborted || isAbortError(error)) {
      throw createAbortError()
    }
    throw new Error(`[aiService] 读取流式响应失败：${toMessage(error)}`)
  } finally {
    // 提前 break（收到 [DONE]）时连接还挂着，cancel 让底层 socket 立刻释放
    try {
      await reader.cancel()
    } catch (error: unknown) {
      // 流已正常结束或已被中断，cancel 报错没有意义
      console.warn('[aiService] reader.cancel 忽略:', toMessage(error))
    }
  }

  if (fullText.trim().length === 0) {
    if (signal?.aborted) {
      throw createAbortError()
    }
    // 某些服务商对极短输入会返回 200 + 空 SSE，没有 delta 也没有 [DONE]。
    // 不再抛错：返回一个合法 JSON 兜底，让 parseAIResponse / TTS / 记忆链路继续走完。
    console.warn('[aiService] AI 返回空内容，已使用默认兜底回复')
    return JSON.stringify({
      text: EMPTY_REPLY_FALLBACK,
      action: { type: 'none' },
    })
  }

  return fullText
}
