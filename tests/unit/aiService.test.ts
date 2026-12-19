import { describe, expect, it, vi } from 'vitest'
import {
  buildCurrentTimePromptLine,
  extractTextFromPartialJson,
  parseAIResponse,
} from '@/core/aiService'

describe('extractTextFromPartialJson', () => {
  it('解析完整 JSON 的 text', () => {
    expect(extractTextFromPartialJson('{"text":"你好"}')).toBe('你好')
  })

  it('解析流式截断、尚未闭合的 JSON', () => {
    expect(extractTextFromPartialJson('{"text":"主人，今天')).toBe('主人，今天')
  })

  it('正确处理转义引号与反斜杠', () => {
    expect(extractTextFromPartialJson('{"text":"他说：\\"你好\\"\\\\"}')).toBe('他说："你好"\\')
  })

  it('没有 text 字段或输入为空时返回空字符串', () => {
    expect(extractTextFromPartialJson('{"motion":"Happy"}')).toBe('')
    expect(extractTextFromPartialJson('')).toBe('')
  })
})

describe('parseAIResponse：JSON 容错', () => {
  it('解析标准 JSON 的 text / motion / expression / action', () => {
    const result = parseAIResponse(
      '{"text":"你好","motion":"Happy","expression":"smile","action":{"type":"none"}}',
    )
    expect(result.text).toBe('你好')
    expect(result.motion).toBe('Happy')
    expect(result.expression).toBe('smile')
    expect(result.action?.type).toBe('none')
  })

  it('剥离 ```json 代码围栏', () => {
    expect(parseAIResponse('```json\n{"text":"围栏内"}\n```').text).toBe('围栏内')
  })

  it('容忍前后寒暄与尾随逗号', () => {
    expect(parseAIResponse('好的：{"text":"内容",} 希望有帮助').text).toBe('内容')
    expect(parseAIResponse('{"text":"内容",}').text).toBe('内容')
  })

  it('忽略非法类型的 motion / expression，不污染下游', () => {
    const result = parseAIResponse('{"text":"x","motion":["Happy"],"expression":42}')
    expect(result.motion).toBeUndefined()
    expect(result.expression).toBeUndefined()
  })

  it('JSON 损坏时降级为纯文本，而不是抛错', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const truncated = parseAIResponse('{"text":"半截内容')
    expect(truncated.text).toBe('半截内容')
    expect(truncated.action?.type).toBe('none')

    const notJson = parseAIResponse('完全不是 JSON')
    expect(notJson.text.trim().length).toBeGreaterThan(0)
  })
})

describe('parseAIResponse：动作白名单', () => {
  const allowedTypes = [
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
  ] as const

  for (const type of allowedTypes) {
    it(`保留白名单动作 ${type}`, () => {
      const result = parseAIResponse(
        JSON.stringify({ text: 'ok', action: { type, payload: { topic: 't', msg: 'm' } } }),
      )
      expect(result.action?.type).toBe(type)
    })
  }

  it('未授权动作降级为 none 并打警告', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = parseAIResponse('{"text":"x","action":{"type":"delete_everything"}}')
    expect(result.action?.type).toBe('none')
    expect(warn).toHaveBeenCalled()
  })

  it('非对象 payload 被丢弃，对象 payload 原样保留', () => {
    const badPayload = parseAIResponse(
      '{"text":"x","action":{"type":"send_email","payload":"not-object"}}',
    )
    expect(badPayload.action?.payload).toBeUndefined()

    const goodPayload = parseAIResponse(
      '{"text":"x","action":{"type":"add_expense","payload":{"amount":12,"desc":"午饭"}}}',
    )
    expect(goodPayload.action?.payload).toEqual({ amount: 12, desc: '午饭' })
  })
})

describe('Prompt 时间上下文', () => {
  it('包含本地时间字符串、星期、时区与 dueAt 格式说明，不注入 epoch 主格式', () => {
    const line = buildCurrentTimePromptLine(new Date(2026, 11, 19, 16, 5, 0, 0))

    expect(line).toContain('2026-12-19 16:05')
    expect(line).toContain('星期六')
    expect(line).toContain('时区')
    expect(line).toContain('YYYY-MM-DD HH:mm')
    expect(line).not.toMatch(/\b\d{13}\b/)
  })
})

describe('空 text 兜底', () => {
  it('text 为空且无有效动作时使用当前角色的兜底句', () => {
    const result = parseAIResponse('{"text":"","action":{"type":"none"}}', {
      emptyReplyFallback: '嗯，小春在呢。',
    })
    expect(result.text).toBe('嗯，小春在呢。')
    expect(result.action?.type).toBe('none')
  })

  it('切换角色（不同兜底句）后兜底文本随之变化', () => {
    const first = parseAIResponse('{"text":"","action":{"type":"none"}}', {
      emptyReplyFallback: '嗯，小春在呢。',
    })
    const second = parseAIResponse('{"text":"","action":{"type":"none"}}', {
      emptyReplyFallback: '嗯，小夏在呢。',
    })
    expect(first.text).toBe('嗯，小春在呢。')
    expect(second.text).toBe('嗯，小夏在呢。')
    expect(first.text).not.toBe(second.text)
  })

  it('空白或未提供兜底句时回落通用短句，不再写死“收到，主人。”', () => {
    const blank = parseAIResponse('{"text":"","action":{"type":"none"}}', {
      emptyReplyFallback: '   ',
    })
    expect(blank.text).toBe('嗯，我在。')
    expect(blank.text).not.toBe('收到，主人。')
  })

  it('整条输出为空时仍得到非空回复', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = parseAIResponse('', { emptyReplyFallback: '嗯，我在。' })
    expect(result.text).toBe('嗯，我在。')
  })

  it('存在真实动作时允许 text 为空（例如只弹财务面板）', () => {
    const result = parseAIResponse('{"text":"","action":{"type":"show_expenses"}}')
    expect(result.text).toBe('')
    expect(result.action?.type).toBe('show_expenses')
  })
})
