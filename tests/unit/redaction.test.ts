import { describe, expect, it } from 'vitest'
import { REDACTED, redactSensitiveText } from '../../shared/redaction'

describe('redactSensitiveText', () => {
  it('脱敏 key: value 形式的 API Key', () => {
    expect(redactSensitiveText('apiKey: sk-secret-123')).toBe(`apiKey: ${REDACTED}`)
  })

  it('脱敏 JSON 中的凭据，同时保留其它字段', () => {
    expect(
      redactSensitiveText('{"apiKey":"sk-secret-123","model":"deepseek-chat","token":"abc"}'),
    ).toBe(`{"apiKey":${REDACTED},"model":"deepseek-chat","token":${REDACTED}}`)
  })

  it('脱敏 password 字段', () => {
    expect(redactSensitiveText('{"password":"p@ssw0rd","user":"me"}')).toBe(
      `{"password":${REDACTED},"user":"me"}`,
    )
  })

  it('脱敏 Authorization 头与独立 Bearer 令牌', () => {
    expect(redactSensitiveText('Authorization: Bearer sk-live-987')).toBe(
      `Authorization: ${REDACTED}`,
    )
    expect(redactSensitiveText('Bearer sk-live-987')).toBe(`Bearer ${REDACTED}`)
  })

  it('脱敏 URL 查询参数中的 token', () => {
    expect(redactSensitiveText('http://192.168.1.5:8080/?token=654321')).toBe(
      `http://192.168.1.5:8080/?token=${REDACTED}`,
    )
  })

  it('替换调用方传入的显式秘密值（优先替换更长的秘密）', () => {
    expect(redactSensitiveText('请求 Key 为 sk-explicit-777，其余正常', ['sk-explicit-777'])).toBe(
      `请求 Key 为 ${REDACTED}，其余正常`,
    )
    expect(redactSensitiveText('sk-abc and sk-abcdef', ['sk-abc', 'sk-abcdef'])).toBe(
      `${REDACTED} and ${REDACTED}`,
    )
  })

  it('不误伤普通文本与没有分隔符的叙述', () => {
    const text = '今天花了 20 元，下午 3 点开会；token 已包含在二维码中'
    expect(redactSensitiveText(text)).toBe(text)
  })

  it('重复脱敏结果保持不变（幂等）', () => {
    const once = redactSensitiveText('apiKey=sk-secret-123&x=1')
    expect(redactSensitiveText(once)).toBe(once)
  })

  it('空字符串原样返回', () => {
    expect(redactSensitiveText('')).toBe('')
  })

  it('脱敏日志行中的 Authorization 头与 apiKey 字段', () => {
    const line = 'request failed Authorization: Bearer sk-log-123; apiKey=sk-log-456'
    const sanitized = redactSensitiveText(line)
    expect(sanitized).not.toContain('sk-log-123')
    expect(sanitized).not.toContain('sk-log-456')
    expect(sanitized).toContain(REDACTED)
  })

  it('脱敏局域网启动 URL 中的 token 与单独传入的 Token', () => {
    const line = 'lan started: http://192.168.1.5:8080/?token=654321'
    expect(redactSensitiveText(line)).not.toContain('654321')
    expect(redactSensitiveText('token 654321', ['654321'])).toBe(`token ${REDACTED}`)
  })
})
