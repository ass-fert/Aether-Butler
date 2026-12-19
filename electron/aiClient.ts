import { ipcMain, type WebContents } from 'electron'
import {
  AI_STREAM_CHUNK_CHANNEL,
  IPC_CHANNELS,
  type AiChatPayload,
  type AiChatResult,
  type AiError,
  type AiKeyOperationResult,
  type AiKeyStatusResult,
  type AiStreamChunkPayload,
} from '../shared/ipc'
import {
  AI_TIMEOUT_DEFAULT_MS,
  buildAiChatCompletionsUrl,
  buildAiError,
  classifyAiHttpStatus,
  normalizeAiApiKey,
  normalizeAiChatPayload,
  parseAiSseLine,
} from '../shared/aiProtocol'
import { clearSecureConfig, loadSecureConfig, saveSecureConfig } from './secureStore'

/**
 * AI 网络层（Batch A）。
 *
 * 安全边界：
 * - API Key 只保存在主进程 secureStore（Windows 走 DPAPI），请求头由主进程拼接；
 * - 渲染层只发 requestId / 非敏感配置 / 消息，不接触 Key；
 * - 日志只记录错误码与 HTTP 状态，不记录请求体、Authorization、Key 或响应体；
 * - 错误 message 只使用 shared/aiProtocol 中的固定中文文案。
 *
 * 流式协议：
 * - ai:chat 由 ipcMain.handle 返回最终结果；
 * - 模型输出的原始 JSON 文本增量通过 ai:stream-chunk 发给发起请求的 webContents；
 * - 渲染层按 requestId 过滤、累积，并继续保留原有 JSON 容错。
 */

const AI_CONFIG_FILE_NAME = 'ai-config.json'
const MAX_REQUEST_ID_LENGTH = 120

const MESSAGE_MISSING_KEY = '尚未配置 API Key，请先在设置中填写。'
const MESSAGE_INVALID_REQUEST = 'AI 请求参数不合法，请重试。'
const MESSAGE_INVALID_BASE_URL = 'API 地址格式不正确，请在设置中检查。'
const MESSAGE_INVALID_KEY = 'API Key 不能为空。'
const MESSAGE_SAVE_KEY_FAILED = '保存 API Key 失败，请重试。'
const MESSAGE_CLEAR_KEY_FAILED = '清除 API Key 失败，请重试。'
const MESSAGE_REQUEST_CONFLICT = '请求标识冲突，请重试。'

interface ActiveRequest {
  controller: AbortController
  timedOut: boolean
  sender: WebContents
  onDestroyed: () => void
}

const activeRequests = new Map<string, ActiveRequest>()
let cachedKey: string | null | undefined
let ipcRegistered = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 从 secureStore 读取 Key（带进程内缓存）。
 * 绝不在日志里输出返回值；任何读取异常都按“未配置”降级。
 */
function readStoredKey(): string | null {
  if (cachedKey !== undefined) {
    return cachedKey
  }
  try {
    const config = loadSecureConfig(AI_CONFIG_FILE_NAME)
    const raw = config === null ? undefined : config['apiKey']
    cachedKey = normalizeAiApiKey(raw)
  } catch (error: unknown) {
    console.error('[ai] 读取 API Key 失败:', error instanceof Error ? error.name : 'unknown')
    cachedKey = null
  }
  return cachedKey
}

/** 供日志/诊断导出脱敏使用；不得写入日志或回传给渲染层 */
export function getAiKeyForRedaction(): string | null {
  try {
    return readStoredKey()
  } catch {
    return null
  }
}

function saveKey(apiKey: string): void {
  saveSecureConfig(AI_CONFIG_FILE_NAME, { apiKey })
  cachedKey = apiKey
}

function extractApiKeyFromPayload(raw: unknown): string | null {
  if (!isRecord(raw)) {
    return null
  }
  return normalizeAiApiKey(raw['apiKey'])
}

function extractRequestId(raw: unknown): string | null {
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
  return requestId.trim()
}

function sendChunk(sender: WebContents, payload: AiStreamChunkPayload): void {
  if (sender.isDestroyed()) {
    return
  }
  try {
    sender.send(AI_STREAM_CHUNK_CHANNEL, payload)
  } catch (error: unknown) {
    console.warn('[ai] 发送流式片段失败:', error instanceof Error ? error.name : 'unknown')
  }
}

function fail(error: AiError): AiChatResult {
  // 日志只记录错误码与状态；不记录请求体、响应体、Key、Authorization
  if (error.code !== 'aborted') {
    const status = error.status === undefined ? '-' : String(error.status)
    console.warn('[ai] 请求失败:', error.code, status)
  }
  return { ok: false, error }
}

function buildAbortResult(request: ActiveRequest): AiChatResult {
  return fail(buildAiError(request.timedOut ? 'timeout' : 'aborted'))
}

async function runAiChat(sender: WebContents, payload: AiChatPayload): Promise<AiChatResult> {
  if (activeRequests.has(payload.requestId)) {
    return fail(buildAiError('unknown', { message: MESSAGE_REQUEST_CONFLICT }))
  }

  const apiKey = readStoredKey()
  if (apiKey === null) {
    return fail(buildAiError('unauthorized', { message: MESSAGE_MISSING_KEY }))
  }

  const url = buildAiChatCompletionsUrl(payload.baseUrl)
  if (url === null) {
    return fail(buildAiError('unknown', { message: MESSAGE_INVALID_BASE_URL }))
  }

  const timeoutMs = payload.timeoutMs ?? AI_TIMEOUT_DEFAULT_MS
  const controller = new AbortController()
  const request: ActiveRequest = {
    controller,
    timedOut: false,
    sender,
    onDestroyed: () => {
      controller.abort()
    },
  }
  activeRequests.set(payload.requestId, request)
  if (sender.isDestroyed()) {
    controller.abort()
  } else {
    sender.once('destroyed', request.onDestroyed)
  }

  let timer: NodeJS.Timeout | null = null
  const armTimeout = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      request.timedOut = true
      controller.abort()
    }, timeoutMs)
  }
  const clearTimeoutIfAny = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  try {
    armTimeout()

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: payload.model,
          messages: payload.messages,
          stream: true,
          response_format: { type: 'json_object' },
          temperature: payload.temperature,
        }),
        signal: controller.signal,
      })
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return buildAbortResult(request)
      }
      console.warn('[ai] 网络请求失败:', error instanceof Error ? error.name : 'unknown')
      return fail(buildAiError('network'))
    }

    if (!response.ok) {
      try {
        await response.body?.cancel()
      } catch {
        // 丢弃错误响应体即可，不能把内容写进日志/返回给渲染层
      }
      return fail(classifyAiHttpStatus(response.status))
    }

    if (response.body === null) {
      return fail(buildAiError('parse'))
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''
    let streamDone = false

    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (value !== undefined) {
          // 任意数据到达都重置“无数据空闲超时”，总时长不设上限
          armTimeout()
          buffer += decoder.decode(value, { stream: true })
        }

        let newlineIndex = buffer.indexOf('\n')
        while (newlineIndex !== -1) {
          const rawLine = buffer.slice(0, newlineIndex)
          buffer = buffer.slice(newlineIndex + 1)

          const parsedLine = parseAiSseLine(rawLine)
          if (parsedLine.done) {
            streamDone = true
            break
          }
          if (parsedLine.content !== null && parsedLine.content.length > 0) {
            sendChunk(sender, { requestId: payload.requestId, chunk: parsedLine.content })
          }
          newlineIndex = buffer.indexOf('\n')
        }

        if (streamDone) {
          break
        }
      }

      // 冲刷解码器中残留的多字节字符
      buffer += decoder.decode()
      if (!streamDone && buffer.trim().length > 0) {
        const tail = parseAiSseLine(buffer)
        if (tail.content !== null && tail.content.length > 0) {
          sendChunk(sender, { requestId: payload.requestId, chunk: tail.content })
        }
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return buildAbortResult(request)
      }
      console.warn('[ai] 读取流式响应失败:', error instanceof Error ? error.name : 'unknown')
      return fail(buildAiError('network'))
    } finally {
      try {
        await reader.cancel()
      } catch {
        // 流已结束/已取消时 cancel 失败没有意义
      }
    }

    return { ok: true }
  } finally {
    clearTimeoutIfAny()
    activeRequests.delete(payload.requestId)
    if (!sender.isDestroyed()) {
      sender.removeListener('destroyed', request.onDestroyed)
    }
  }
}

export function registerAiIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(
    IPC_CHANNELS.aiChat,
    async (event, raw: unknown): Promise<AiChatResult> => {
      const payload = normalizeAiChatPayload(raw)
      if (payload === null) {
        return fail(buildAiError('unknown', { message: MESSAGE_INVALID_REQUEST }))
      }
      return runAiChat(event.sender, payload)
    },
  )

  ipcMain.handle(IPC_CHANNELS.aiAbort, (event, raw: unknown): boolean => {
    const requestId = extractRequestId(raw)
    if (requestId === null) {
      return false
    }
    const active = activeRequests.get(requestId)
    if (active === undefined || active.sender.isDestroyed() || active.sender.id !== event.sender.id) {
      return false
    }
    active.controller.abort()
    return true
  })

  ipcMain.handle(IPC_CHANNELS.aiGetKeyStatus, (): AiKeyStatusResult => {
    return { configured: readStoredKey() !== null }
  })

  ipcMain.handle(IPC_CHANNELS.aiSetKey, (_event, raw: unknown): AiKeyOperationResult => {
    const apiKey = extractApiKeyFromPayload(raw)
    if (apiKey === null) {
      return { ok: false, error: buildAiError('unknown', { message: MESSAGE_INVALID_KEY }) }
    }
    try {
      saveKey(apiKey)
      return { ok: true }
    } catch (error: unknown) {
      console.error('[ai] 保存 API Key 失败:', error instanceof Error ? error.name : 'unknown')
      return { ok: false, error: buildAiError('unknown', { message: MESSAGE_SAVE_KEY_FAILED }) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.aiClearKey, (): AiKeyOperationResult => {
    try {
      clearSecureConfig(AI_CONFIG_FILE_NAME)
      cachedKey = null
      return { ok: true }
    } catch (error: unknown) {
      console.error('[ai] 清除 API Key 失败:', error instanceof Error ? error.name : 'unknown')
      return { ok: false, error: buildAiError('unknown', { message: MESSAGE_CLEAR_KEY_FAILED }) }
    }
  })

  ipcMain.handle(IPC_CHANNELS.aiImportLegacyKey, (_event, raw: unknown): AiKeyOperationResult => {
    const apiKey = extractApiKeyFromPayload(raw)
    if (apiKey === null) {
      return { ok: false, error: buildAiError('unknown', { message: MESSAGE_INVALID_KEY }) }
    }
    // 主进程已有 Key 时不覆盖旧配置，但按成功返回，让渲染层可以清理暂存副本
    if (readStoredKey() !== null) {
      return { ok: true }
    }
    try {
      saveKey(apiKey)
      return { ok: true }
    } catch (error: unknown) {
      console.error('[ai] 导入旧 API Key 失败:', error instanceof Error ? error.name : 'unknown')
      return { ok: false, error: buildAiError('unknown', { message: MESSAGE_SAVE_KEY_FAILED }) }
    }
  })
}

/** 退出/重置时中止所有在途请求；与 main.ts 的 before-quit 清理一起调用 */
export function disposeAiClients(): void {
  for (const request of activeRequests.values()) {
    try {
      request.controller.abort()
    } catch {
      // 已完成的请求无需处理
    }
  }
  activeRequests.clear()
}

/** 只读：当前在途 AI 请求数量，供退出日志和测试确认全部中止。 */
export function getActiveAiRequestCount(): number {
  return activeRequests.size
}
