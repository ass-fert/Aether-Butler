import { describe, expect, it } from 'vitest'
import {
  AI_ERROR_MESSAGES,
  buildAiChatCompletionsUrl,
  buildAiError,
  classifyAiHttpStatus,
  normalizeAiApiKey,
  normalizeAiChatPayload,
  normalizeAiChatResult,
  normalizeAiKeyOperationResult,
  normalizeAiKeyStatusResult,
  normalizeAiStreamChunkPayload,
  parseAiSseLine,
} from '../../shared/aiProtocol'

describe('AI 地址归一化', () => {
  it('去掉尾斜杠与结尾 /v1，避免拼出 /v1/v1', () => {
    expect(buildAiChatCompletionsUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(buildAiChatCompletionsUrl('https://api.deepseek.com/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(buildAiChatCompletionsUrl('https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(buildAiChatCompletionsUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(buildAiChatCompletionsUrl(' https://proxy.example.com/openai/v1/ ')).toBe(
      'https://proxy.example.com/openai/v1/chat/completions',
    )
  })

  it('允许 http（本地 Ollama），拒绝非 http(s)、非法地址与带账号密码的地址', () => {
    expect(buildAiChatCompletionsUrl('http://localhost:11434')).toBe(
      'http://localhost:11434/v1/chat/completions',
    )
    expect(buildAiChatCompletionsUrl('file:///tmp/model')).toBeNull()
    expect(buildAiChatCompletionsUrl('not a url')).toBeNull()
    expect(buildAiChatCompletionsUrl('')).toBeNull()
    expect(buildAiChatCompletionsUrl('https://user:pass@example.com/v1')).toBeNull()
  })

  it('丢弃查询串与哈希', () => {
    expect(buildAiChatCompletionsUrl('https://example.com/base?x=1#y')).toBe(
      'https://example.com/base/v1/chat/completions',
    )
  })
})

describe('parseAiSseLine', () => {
  const deltaLine = (content: string): string =>
    `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}`

  it('提取 delta.content，支持 data: 后没有空格的写法', () => {
    expect(parseAiSseLine(deltaLine('{"text":"你好'))).toEqual({
      done: false,
      content: '{"text":"你好',
    })
    expect(parseAiSseLine('data:{"choices":[{"delta":{"content":"a"}}]}')).toEqual({
      done: false,
      content: 'a',
    })
  })

  it('[DONE]、空行、注释与非 data 行', () => {
    expect(parseAiSseLine('data: [DONE]')).toEqual({ done: true, content: null })
    expect(parseAiSseLine('')).toEqual({ done: false, content: null })
    expect(parseAiSseLine(': keep-alive')).toEqual({ done: false, content: null })
    expect(parseAiSseLine('event: ping')).toEqual({ done: false, content: null })
  })

  it('单行坏 JSON 与缺少 delta 的负载被安静忽略', () => {
    expect(parseAiSseLine('data: {bad json')).toEqual({ done: false, content: null })
    expect(parseAiSseLine('data: {"choices":[{"delta":{}}]}')).toEqual({
      done: false,
      content: null,
    })
    expect(parseAiSseLine('data: {"choices":[]}')).toEqual({ done: false, content: null })
  })
})

describe('错误分类与固定文案', () => {
  it('401/403/429 映射到对应 code 与状态码', () => {
    expect(classifyAiHttpStatus(401)).toEqual({
      code: 'unauthorized',
      message: AI_ERROR_MESSAGES.unauthorized,
      status: 401,
    })
    expect(classifyAiHttpStatus(403).code).toBe('forbidden')
    expect(classifyAiHttpStatus(429).code).toBe('rate_limited')
    expect(classifyAiHttpStatus(429).status).toBe(429)
  })

  it('其它 HTTP 状态映射为 unknown，带状态码且不携带响应体', () => {
    const error = classifyAiHttpStatus(500)
    expect(error.code).toBe('unknown')
    expect(error.status).toBe(500)
    expect(error.message).toContain('HTTP 500')
    expect(error.message).not.toContain('stack')
  })

  it('buildAiError 默认使用固定中文文案，并可按需覆盖 message', () => {
    expect(buildAiError('network')).toEqual({
      code: 'network',
      message: AI_ERROR_MESSAGES.network,
    })
    expect(buildAiError('unauthorized', { message: '尚未配置 API Key，请先在设置中填写。' })).toEqual({
      code: 'unauthorized',
      message: '尚未配置 API Key，请先在设置中填写。',
    })
  })
})

describe('IPC 入参校验', () => {
  const validPayload = {
    requestId: ' req-1 ',
    baseUrl: 'https://api.example.com',
    model: 'test-model',
    temperature: 0.7,
    messages: [{ role: 'user', content: '你好' }],
  }

  it('清洗合法请求并保留可选 timeoutMs', () => {
    expect(
      normalizeAiChatPayload({
        ...validPayload,
        timeoutMs: 45_000,
      }),
    ).toEqual({
      requestId: 'req-1',
      baseUrl: 'https://api.example.com',
      model: 'test-model',
      temperature: 0.7,
      messages: [{ role: 'user', content: '你好' }],
      timeoutMs: 45_000,
    })
  })

  it('拒绝缺失字段、空消息、超范围超时与非对象消息', () => {
    expect(normalizeAiChatPayload(null)).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, requestId: '' })).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, messages: [] })).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, messages: [{ role: 'user', content: 1 }] })).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, timeoutMs: 999 })).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, timeoutMs: 120_001 })).toBeNull()
    expect(normalizeAiChatPayload({ ...validPayload, temperature: Number.NaN })).toBeNull()
  })

  it('API Key 去空白并拒绝空串/换行/超长值', () => {
    expect(normalizeAiApiKey('  sk-test-123  ')).toBe('sk-test-123')
    expect(normalizeAiApiKey('')).toBeNull()
    expect(normalizeAiApiKey('sk-a\nb')).toBeNull()
    expect(normalizeAiApiKey('x'.repeat(4_097))).toBeNull()
  })

  it('流式片段 payload 校验', () => {
    expect(normalizeAiStreamChunkPayload({ requestId: 'r1', chunk: 'abc' })).toEqual({
      requestId: 'r1',
      chunk: 'abc',
    })
    expect(normalizeAiStreamChunkPayload({ requestId: 'r1', chunk: '' })).toBeNull()
    expect(normalizeAiStreamChunkPayload({ requestId: '', chunk: 'a' })).toBeNull()
    expect(normalizeAiStreamChunkPayload(null)).toBeNull()
  })

  it('主进程返回值归一化：非法错误回落 unknown 固定文案', () => {
    expect(normalizeAiChatResult({ ok: true })).toEqual({ ok: true })
    expect(
      normalizeAiChatResult({
        ok: false,
        error: { code: 'rate_limited', message: '稍后再试', status: 429 },
      }),
    ).toEqual({
      ok: false,
      error: { code: 'rate_limited', message: '稍后再试', status: 429 },
    })
    expect(normalizeAiChatResult({ ok: false, error: { code: 'weird' } })).toEqual({
      ok: false,
      error: { code: 'unknown', message: AI_ERROR_MESSAGES.unknown },
    })
    expect(normalizeAiKeyOperationResult({ ok: true })).toEqual({ ok: true })
    expect(normalizeAiKeyOperationResult({ ok: false })).toEqual({
      ok: false,
      error: { code: 'unknown', message: AI_ERROR_MESSAGES.unknown },
    })
    expect(normalizeAiKeyStatusResult({ configured: true })).toEqual({ configured: true })
    expect(normalizeAiKeyStatusResult({ configured: 'yes' })).toEqual({ configured: false })
  })
})
