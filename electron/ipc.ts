import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { IPC_CHANNELS } from '../shared/ipc'
import type {
  DbAction,
  DbStatus,
  IpcResult,
  MailResult,
  MediaSelection,
  ModelDescriptor,
  ModelEntry,
  ModelImportResult,
  MqttConfig,
  MqttResult,
  SmtpConfig,
  WeatherResult,
} from '../shared/ipc'
import {
  getDatabaseStatus,
  getExpensesByCategory,
  getRecentExpensesTrend,
  runDbOperation,
} from './db'
import { selectMediaFile } from './media'
import { describeModel, importModelArchive, listModels } from './modelLibrary'
import { fetchWeather } from './weatherService'
import {
  getMaskedSmtpConfig,
  mergeIncomingSmtpConfig,
  saveSmtpConfig,
  sendMail,
  validateSmtpConfig,
} from './mailer'
import {
  connectMQTT,
  getMaskedConfig,
  mergeIncomingConfig,
  publishMQTT,
  saveMqttConfig,
  validateBrokerUrl,
} from './mqttService'
import { registerLoggerIpc } from './logger'
import { registerUpdaterIpc } from './updater'
import { registerHeartbeatIpc } from './heartbeat'
import { registerMemoryIpc } from './memoryStore'
import { registerMediaIpc } from './mediaSession'
import { registerPluginIpc } from './plugins'
import { registerLanIpc } from './lanRemote'
import {
  notifyRelaySyncDbChange,
  registerRelayIpcHandlers,
} from './relayClient'
import { registerAiIpc } from './aiClient'
import { registerFocusIpc } from './focusTimer'
import { registerReminderSchedulerIpc } from './reminderScheduler'
import { registerHealthIpc } from './capabilityRegistry'
import { registerDiagnosticsIpc } from './diagnostics'
import { registerProactivityIpc } from './proactivityGovernor'
import { registerDesktopIpc } from './desktopIntegration'

/**
 * IPC 注册（Sprint 6.1）。
 *
 * 安全边界：渲染进程传来的一切都是不可信的。
 * 这里对每个参数做运行时校验，校验失败返回结构化失败结果，
 * 而不是让异常穿过 ipcMain.handle 变成一个没有上下文的 Promise rejection。
 */

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把 IPC 收到的裸对象收敛成 MqttConfig；不合法返回 null */function parseConfigPayload(raw: unknown): MqttConfig | null {
  if (!isRecord(raw)) {
    return null
  }
  const brokerUrl = raw['brokerUrl']
  const username = raw['username']
  const password = raw['password']
  if (typeof brokerUrl !== 'string') {
    return null
  }
  return {
    brokerUrl,
    username: typeof username === 'string' ? username : '',
    password: typeof password === 'string' ? password : '',
  }
}

/** 把 IPC 收到的裸对象收敛成 SmtpConfig；不合法返回 null */
function parseSmtpPayload(raw: unknown): SmtpConfig | null {
  if (!isRecord(raw)) {
    return null
  }
  const host = raw['host']
  const port = raw['port']
  const user = raw['user']
  const pass = raw['pass']
  const to = raw['to']
  const secure = raw['secure']
  if (typeof host !== 'string' || typeof user !== 'string' || typeof pass !== 'string') {
    return null
  }
  if (typeof to !== 'string' || typeof secure !== 'boolean') {
    return null
  }
  if (typeof port !== 'number' || !Number.isFinite(port)) {
    return null
  }
  return { host, port, user, pass, to, secure }
}

/** 邮件发送负载 */
interface MailPayload {
  subject: string
  html: string
  to?: string
}

function parseMailPayload(raw: unknown): MailPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const subject = raw['subject']
  const html = raw['html']
  const to = raw['to']
  if (typeof subject !== 'string' || typeof html !== 'string') {
    return null
  }
  if (typeof to === 'string' && to.trim().length > 0) {
    return { subject, html, to }
  }
  return { subject, html }
}

const DB_ACTIONS: readonly DbAction[] = [
  'add_expense',
  'get_today_expenses',
  'add_task',
  'get_today_tasks',
  'delete_expense',
  'delete_task',
  'complete_task',
  'reopen_task',
  'add_reminder',
  'delete_reminder',
  'list_reminders',
  'mark_reminder_notified',
  'snooze_reminder',
  'list_recent_expenses',
  'list_tasks',
  'update_task',
]

/** 数据库动作白名单：类型层面已限制，运行时再挡一次（防止渲染进程传任意字符串） */
function isDbAction(value: unknown): value is DbAction {
  return typeof value === 'string' && DB_ACTIONS.some((action) => action === value)
}

export function registerIpcHandlers(): void {
  // 日志与自动更新各自把「主进程能力 + IPC」收在一个模块里，
  // 这里只负责在窗口创建前统一调用，避免忘了注册某条通道
  registerAiIpc()
  registerFocusIpc()
  registerReminderSchedulerIpc()
  registerLoggerIpc()
  registerUpdaterIpc()
  registerHeartbeatIpc()
  registerProactivityIpc()
  registerDesktopIpc()
  registerMemoryIpc()
  registerMediaIpc()
  registerPluginIpc()
  registerLanIpc()
  registerRelayIpcHandlers()
  registerHealthIpc()
  registerDiagnosticsIpc()

  // ---- 恢复默认设置后的重启 ----
  // 先把 IPC 回应发出去，再在下一轮事件循环重启；如果同步 app.exit(0)，
  // 渲染进程的 Promise 可能永远等不到 resolve，用户会以为按钮没反应。
  ipcMain.handle(IPC_CHANNELS.appRelaunch, (): boolean => {
    setTimeout(() => {
      app.relaunch()
      app.exit(0)
    }, 120)
    return true
  })

  // 读取配置：密码以 '***' 返回，渲染进程永远拿不到明文
  ipcMain.handle(IPC_CHANNELS.mqttGetConfig, () => getMaskedConfig())

  // 保存并连接
  ipcMain.handle(IPC_CHANNELS.mqttSetConfig, (_event, raw: unknown): MqttResult => {
    const parsed = parseConfigPayload(raw)
    if (parsed === null) {
      return { success: false, msg: '配置格式不正确' }
    }

    const urlError = validateBrokerUrl(parsed.brokerUrl)
    if (urlError !== null) {
      return { success: false, msg: urlError }
    }

    try {
      // 密码传 '***' 或空串时沿用旧密码，前端不可能知道真实密码
      const merged = mergeIncomingConfig(parsed)
      saveMqttConfig(merged)
      return connectMQTT(merged)
    } catch (error: unknown) {
      return { success: false, msg: `保存配置失败：${toMessage(error)}` }
    }
  })

  // 发布消息
  ipcMain.handle(
    IPC_CHANNELS.mqttPublish,
    async (_event, topic: unknown, payload: unknown): Promise<MqttResult> => {
      if (typeof topic !== 'string' || topic.trim().length === 0) {
        return { success: false, msg: 'topic 不能为空' }
      }
      if (typeof payload !== 'string') {
        return { success: false, msg: 'payload 必须是字符串' }
      }
      try {
        return await publishMQTT(topic.trim(), payload)
      } catch (error: unknown) {
        return { success: false, msg: `发布失败：${toMessage(error)}` }
      }
    },
  )

  // ---- SMTP ----
  ipcMain.handle(IPC_CHANNELS.smtpGetConfig, () => getMaskedSmtpConfig())

  ipcMain.handle(IPC_CHANNELS.smtpSetConfig, (_event, raw: unknown): MailResult => {
    const parsed = parseSmtpPayload(raw)
    if (parsed === null) {
      return { success: false, msg: 'SMTP 配置格式不正确' }
    }

    const configError = validateSmtpConfig(parsed)
    if (configError !== null) {
      return { success: false, msg: configError }
    }

    try {
      // pass 传 '***' 或空串时沿用旧密码，前端不可能知道真实密码
      const merged = mergeIncomingSmtpConfig(parsed)
      saveSmtpConfig(merged)
      return { success: true, msg: 'SMTP 配置已保存' }
    } catch (error: unknown) {
      return { success: false, msg: `保存 SMTP 配置失败：${toMessage(error)}` }
    }
  })

  // 发信：凭据取主进程内存中的配置，渲染进程只提供内容
  ipcMain.handle(IPC_CHANNELS.mailSend, async (_event, raw: unknown): Promise<MailResult> => {
    const payload = parseMailPayload(raw)
    if (payload === null) {
      return { success: false, msg: '邮件负载格式不正确' }
    }
    try {
      return await sendMail(payload.subject, payload.html, payload.to)
    } catch (error: unknown) {
      return { success: false, msg: `发送失败：${toMessage(error)}` }
    }
  })

  // ---- 数据库 ----
  // 白名单在 DbAction 类型里，运行时再挡一次（类型只在编译期有效）
  ipcMain.handle(
    IPC_CHANNELS.dbOperation,
    (_event, action: unknown, payload: unknown): IpcResult => {
      if (!isDbAction(action)) {
        return { ok: false, error: `未授权的数据库动作: ${String(action)}` }
      }
      const result = runDbOperation(action, payload)
      if (result.ok) {
        notifyRelaySyncDbChange(action, result)
      }
      return result
    },
  )

  ipcMain.handle(IPC_CHANNELS.dbStatus, (): DbStatus => getDatabaseStatus())

  // ---- 财务图表统计（只读） ----
  ipcMain.handle(
    IPC_CHANNELS.expensesByCategory,
    (_event, raw: unknown): IpcResult => {
      if (typeof raw !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) {
        return { ok: false, error: '月份格式必须是 YYYY-MM' }
      }
      try {
        return { ok: true, data: getExpensesByCategory(raw) }
      } catch (error: unknown) {
        return { ok: false, error: toMessage(error) }
      }
    },
  )

  ipcMain.handle(
    IPC_CHANNELS.expensesTrend,
    (_event, raw: unknown): IpcResult => {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 365) {
        return { ok: false, error: '天数必须是 1~365 的整数' }
      }
      try {
        return { ok: true, data: getRecentExpensesTrend(raw) }
      } catch (error: unknown) {
        return { ok: false, error: toMessage(error) }
      }
    },
  )

  // ---- 背景媒体选择 ----
  ipcMain.handle(
    IPC_CHANNELS.dialogSelectMedia,
    async (event): Promise<MediaSelection | null> => {
      // 用触发调用的那个窗口作为模态父窗口
      const parent = BrowserWindow.fromWebContents(event.sender)
      return selectMediaFile(parent)
    },
  )

  // ---- 模型库（Sprint 9）----
  ipcMain.handle(IPC_CHANNELS.modelList, async (): Promise<ModelEntry[]> => {
    try {
      return await listModels()
    } catch (error: unknown) {
      console.error('[ipc] 扫描模型失败:', toMessage(error))
      return []
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.modelDescribe,
    async (_event, raw: unknown): Promise<ModelDescriptor | null> => {
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null
      }
      try {
        return await describeModel(raw)
      } catch (error: unknown) {
        console.error('[ipc] 读取模型描述失败:', toMessage(error))
        return null
      }
    },
  )

  ipcMain.handle(IPC_CHANNELS.modelImport, async (event): Promise<ModelImportResult> => {
    // 用触发调用的那个窗口作为模态父窗口，避免对话框跑到窗口后面
    const parent = BrowserWindow.fromWebContents(event.sender)
    try {
      return await importModelArchive(parent)
    } catch (error: unknown) {
      return { ok: false, message: `导入失败：${toMessage(error)}` }
    }
  })

  // ---- 天气（Sprint 10）----
  ipcMain.handle(
    IPC_CHANNELS.weatherFetch,
    async (_event, raw: unknown): Promise<WeatherResult> => {
      // 城市名是唯一入参：非字符串直接按空城市处理，fetchWeather 会降级为默认晴天。
      // 这里不做更细的校验 —— 真正的清洗（trim / 长度上限）在 weatherService 里。
      return fetchWeather(typeof raw === 'string' ? raw : '')
    },
  )

  // ---- 外部链接（Sprint 14：语音模型下载引导）----
  // 渲染进程里的 <a href> 点不动（主进程的 will-navigate 会把跳转拦掉），
  // 所以「去下载模型」这类链接必须走 shell.openExternal。域名白名单是硬约束：
  // 只允许模型托管站，避免被 AI 输出或用户数据诱导打开任意 URL。
  ipcMain.handle(IPC_CHANNELS.openExternal, async (_event, raw: unknown): Promise<boolean> => {
    if (typeof raw !== 'string') {
      return false
    }
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      return false
    }
    if (parsed.protocol !== 'https:') {
      return false
    }
    const allowed = new Set([
      'huggingface.co',
      'hf.co',
      'github.com',
      'objects.githubusercontent.com',
      'www.live2d.com',
    ])
    if (!allowed.has(parsed.hostname)) {
      console.warn('[ipc] 拒绝打开非白名单外链:', parsed.hostname)
      return false
    }
    try {
      await shell.openExternal(parsed.toString())
      return true
    } catch (error: unknown) {
      console.error('[ipc] 打开外链失败:', toMessage(error))
      return false
    }
  })
}
