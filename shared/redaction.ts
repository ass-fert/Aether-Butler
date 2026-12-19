/**
 * 文本脱敏工具（Batch D0）。
 *
 * 主进程（日志 / 诊断包）与渲染进程（错误卡片详情）共用；只依赖字符串，
 * 不引入 Node / Electron 模块，因此放在 shared/ 下。
 *
 * 设计原则：宁可误伤，不可漏出。覆盖：
 * 1. 调用方显式传入的秘密值（当前 API Key、局域网 Token 等）——原样替换；
 * 2. Authorization: ... 头；
 * 3. Bearer xxx 令牌；
 * 4. key=value / key: "value" 形式的凭据字段（apiKey/api_key、token、password 等）；
 * 5. URL 查询参数里的 token / key / secret（由第 4 条覆盖，如 ?token=654321）。
 *
 * 普通文本（日期、金额、中文对话）不应被改动；`token 已包含在二维码中`
 * 这类没有 `:` / `=` 的叙述也不会命中。
 */

export const REDACTED = '[REDACTED]'

/** 凭据字段名；大小写不敏感，兼容 snake_case / kebab-case / camelCase */
const SECRET_KEY_NAMES =
  'api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|id[_-]?token|token|secret|password|passwd|pwd|credential|session[_-]?id'

/**
 * Authorization 头：值可以是带 Bearer 前缀的裸 token，也可以是 JSON 字符串。
 * 注意这里不放进 SECRET_KEY_NAMES：Bearer 值与普通 key=value 的空格规则不同。
 */
const AUTHORIZATION_PATTERN =
  /\b(authorization\s*["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:bearer\s+)?[^\s"',;}]+)/gi

/** 独立出现的 Bearer xxx（例如请求日志里只留了 header 值） */
const BEARER_PATTERN = /\b(bearer\s+)[A-Za-z0-9._~+/=-]+/gi

/**
 * 凭据字段：键名 + 可选引号 + `:`/`=` + 值。
 * 值是 JSON 字符串、单引号字符串或不含分隔符的裸值。
 */
const KEY_VALUE_PATTERN = new RegExp(
  `(\\b(?:${SECRET_KEY_NAMES})\\b\\s*["']?\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;&"'}]+)`,
  'gi',
)

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 对文本做脱敏。
 *
 * @param text 原始文本
 * @param knownSecrets 调用方明确知道的秘密值（例如当前 API Key / LAN Token）；
 *                     这些值即使出现在没有字段名的普通句子中也会被替换
 */
export function redactSensitiveText(
  text: string,
  knownSecrets: readonly string[] = [],
): string {
  if (text.length === 0) {
    return text
  }

  let result = text

  // 先按长度从长到短替换显式秘密：避免短串先替换后留下长串残片
  const secrets = Array.from(new Set(knownSecrets.filter((secret) => secret.length > 0))).sort(
    (left, right) => right.length - left.length,
  )
  for (const secret of secrets) {
    result = result.replace(new RegExp(escapeForRegExp(secret), 'g'), REDACTED)
  }

  result = result.replace(AUTHORIZATION_PATTERN, `$1${REDACTED}`)
  result = result.replace(BEARER_PATTERN, `$1${REDACTED}`)
  result = result.replace(KEY_VALUE_PATTERN, `$1${REDACTED}`)

  return result
}
