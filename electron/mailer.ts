import nodemailer from 'nodemailer'
import type { SendMailOptions, Transporter } from 'nodemailer'
import { loadSecureConfig, saveSecureConfig } from './secureStore'
import type { MailResult, SmtpConfig } from '../shared/ipc'

/**
 * SMTP 邮件服务（Sprint 6.2）。
 *
 * 与 MQTT 同样的边界原则：凭据只活在主进程。
 * 渲染进程能拿到的配置里 pass 永远是 '***'（有密码时），
 * 它能表达的只有「不修改密码」，不能表达「把密码设为空」。
 */

const FILE_NAME = 'smtp-config.json'
const PASSWORD_MASK = '***'
const DEFAULT_PORT = 465

let currentConfig: SmtpConfig | null = null

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把磁盘上的裸对象收敛成合法 SmtpConfig */
function normalizeConfig(raw: Record<string, unknown> | null): SmtpConfig | null {
  if (raw === null) {
    return null
  }
  const host = raw['host']
  if (typeof host !== 'string') {
    return null
  }

  const rawPort = raw['port']
  const port =
    typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort > 0
      ? rawPort
      : typeof rawPort === 'string' && /^\d+$/.test(rawPort)
        ? Number.parseInt(rawPort, 10)
        : DEFAULT_PORT

  const user = raw['user']
  const pass = raw['pass']
  const to = raw['to']
  const secure = raw['secure']

  return {
    host: host.trim(),
    port,
    user: typeof user === 'string' ? user : '',
    pass: typeof pass === 'string' ? pass : '',
    to: typeof to === 'string' ? to.trim() : '',
    // 缺省按端口推断：465 走 SSL，其余走 STARTTLS
    secure: typeof secure === 'boolean' ? secure : port === 465,
  }
}

/** 校验配置完整性；返回 null 表示通过。保存配置时要求默认收件人，发信时可单独解析 */
export function validateSmtpConfig(
  config: SmtpConfig,
  requireRecipient = true,
): string | null {
  if (config.host.trim().length === 0) {
    return 'SMTP 主机地址不能为空'
  }
  if (!Number.isInteger(config.port) || config.port <= 0 || config.port > 65535) {
    return 'SMTP 端口必须是 1~65535 之间的整数'
  }
  if (config.user.trim().length === 0) {
    return 'SMTP 账号不能为空'
  }
  if (requireRecipient && config.to.trim().length === 0) {
    return '默认收件人不能为空'
  }
  return null
}

/**
 * 解析收件人：
 * - 单次覆盖值优先；
 * - 覆盖值是空串/纯空白时，必须回落到配置里的默认收件人（`??` 不会处理空串）；
 * - 两者都为空返回空串，由调用方给出明确的中文错误。
 */
export function resolveRecipient(overrideTo: string | undefined, defaultTo: string): string {
  const override = (overrideTo ?? '').trim()
  if (override.length > 0) {
    return override
  }
  return defaultTo.trim()
}

/** 从磁盘读取；读不到或结构不合法返回 null */
export function loadSmtpConfig(): SmtpConfig | null {
  try {
    const config = normalizeConfig(loadSecureConfig(FILE_NAME))
    if (config === null) {
      return null
    }
    currentConfig = config
    return config
  } catch (error: unknown) {
    console.error('[mailer] 读取 SMTP 配置失败:', toMessage(error))
    return null
  }
}

export function saveSmtpConfig(config: SmtpConfig): void {
  try {
    saveSecureConfig(FILE_NAME, config)
    currentConfig = config
  } catch (error: unknown) {
    throw new Error(`保存 SMTP 配置失败：${toMessage(error)}`)
  }
}

/** 渲染进程可见的配置副本：有密码就返回 '***' */
export function getMaskedSmtpConfig(): SmtpConfig {
  const config = currentConfig
  if (config === null) {
    return { host: '', port: DEFAULT_PORT, user: '', pass: '', to: '', secure: true }
  }
  return {
    ...config,
    pass: config.pass.length > 0 ? PASSWORD_MASK : '',
  }
}

/**
 * 仅供主进程诊断包脱敏读取真实密码；不经 IPC、不写日志。
 * 当前没有已加载配置时返回 null。
 */
export function getSmtpPasswordForRedaction(): string | null {
  const pass = currentConfig?.pass ?? ''
  return pass.length > 0 ? pass : null
}

/**
 * 合并渲染进程提交的配置：pass 为 '***' 或空串时沿用已保存的密码。
 * 密码清空目前不支持 —— 需要显式提供一个「清除凭据」的独立动作。
 */
export function mergeIncomingSmtpConfig(incoming: SmtpConfig): SmtpConfig {
  const keepPassword = incoming.pass === PASSWORD_MASK || incoming.pass.trim().length === 0
  return {
    host: incoming.host.trim(),
    port: incoming.port,
    user: incoming.user.trim(),
    pass: keepPassword ? (currentConfig?.pass ?? '') : incoming.pass,
    to: incoming.to.trim(),
    secure: incoming.secure,
  }
}

/** 启动时只加载配置，不建立连接（SMTP 是按需连接，没有长连接概念） */
export function initSmtpFromDisk(): void {
  const config = loadSmtpConfig()
  if (config === null) {
    console.info('[mailer] 尚未配置 SMTP，邮件功能不可用')
    return
  }
  console.info('[mailer] 已加载 SMTP 配置:', config.host, config.port)
}

/**
 * 用已保存的配置发送邮件。
 *
 * 注意签名与需求里写的 `sendMail(config, html, subject, to)` 不同：
 * 凭据不从参数进来，而是永远取主进程内存里的 currentConfig（规范 7.2）。
 * 收件人允许单次覆盖（AI 说「发给张三」时），否则用配置里的默认收件人。
 */
export async function sendMail(
  subject: string,
  html: string,
  overrideTo?: string,
): Promise<MailResult> {
  const config = currentConfig
  if (config === null || config.host.trim().length === 0) {
    return { success: false, msg: 'SMTP 尚未配置，请先在设置 → 外部服务里填写' }
  }

  const configError = validateSmtpConfig(config, false)
  if (configError !== null) {
    return { success: false, msg: configError }
  }
  if (config.pass.length === 0) {
    return { success: false, msg: 'SMTP 密码为空，请重新保存一次配置' }
  }
  if (subject.trim().length === 0) {
    return { success: false, msg: '邮件主题不能为空' }
  }

  const to = resolveRecipient(overrideTo, config.to)
  if (to.length === 0) {
    return { success: false, msg: '未配置收件人邮箱，请前往设置面板填写' }
  }

  const transporter: Transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    // 三个超时都要设：SMTP 服务器黑洞时默认等待极长，会让 UI 卡在"发送中"
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })

  const mailOptions: SendMailOptions = {
    from: config.user,
    to,
    subject,
    html,
  }

  try {
    const info: unknown = await transporter.sendMail(mailOptions)
    const messageId = isRecord(info) && typeof info['messageId'] === 'string' ? info['messageId'] : ''
    return { success: true, msg: messageId.length > 0 ? `邮件已发送（${messageId}）` : '邮件已发送' }
  } catch (error: unknown) {
    const message = toMessage(error)
    console.error('[mailer] 发送失败:', message)

    // nodemailer 在收件人为空/全是无效地址时会抛 "No recipients defined"。
    // 这是用户配置问题，不应把英文底层异常直接甩到 UI。
    if (/no recipients defined/i.test(message)) {
      return { success: false, msg: '未配置收件人邮箱，请前往设置面板填写' }
    }
    return { success: false, msg: `发送失败：${message}` }
  } finally {
    // 每次发送独立建连、发完即关，避免连接池在后台挂着占资源
    try {
      transporter.close()
    } catch (closeError: unknown) {
      console.warn('[mailer] 关闭 SMTP 连接失败:', toMessage(closeError))
    }
  }
}
