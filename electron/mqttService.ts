import { loadSecureConfig, saveSecureConfig } from './secureStore'
import { connect } from 'mqtt'
import type { IClientOptions, MqttClient } from 'mqtt'
import type { MqttConfig, MqttResult, MqttStatus } from '../shared/ipc'

/**
 * MQTT 服务（Sprint 6.1，6.2 起改为加密存储）。
 *
 * 位置原则：连接、凭据、重连全部留在主进程。
 * 渲染进程只能通过 IPC 拿一份「密码被打码」的配置副本，
 * 以及订阅连接状态 —— 它永远拿不到明文密码。
 *
 * 存储：Sprint 6.2 起走 secureStore（safeStorage 加密），
 * 6.1 写出的明文文件会在首次读取时被自动迁移。
 */

/** 配置文件（位于 userData 下） */
const CONFIG_FILE_NAME = 'mqtt-config.json'

/** 密码占位符：渲染进程看到这个值就表示「有密码，但不告诉你」 */
const PASSWORD_MASK = '***'

/** 允许的协议白名单，避免把 brok`erUrl 写成奇奇怪怪的东西 */
const ALLOWED_PROTOCOLS = ['mqtt://', 'mqtts://', 'ws://', 'wss://']

let client: MqttClient | null = null
let currentConfig: MqttConfig | null = null
let currentStatus: MqttStatus = 'disabled'

/** 状态订阅者；main.ts 注册一个「广播到所有窗口」的回调 */
const statusListeners = new Set<(status: MqttStatus) => void>()

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把任意输入收敛成合法 MqttConfig */
function normalizeConfig(raw: unknown): MqttConfig | null {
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
    brokerUrl: brokerUrl.trim(),
    username: typeof username === 'string' ? username : '',
    password: typeof password === 'string' ? password : '',
  }
}

/** 校验 broker 地址；空字符串视为「不启用 MQTT」 */
export function validateBrokerUrl(brokerUrl: string): string | null {
  const trimmed = brokerUrl.trim()
  if (trimmed.length === 0) {
    return null
  }
  const matched = ALLOWED_PROTOCOLS.some((protocol) => trimmed.toLowerCase().startsWith(protocol))
  if (!matched) {
    return `地址必须以 ${ALLOWED_PROTOCOLS.join(' / ')} 开头`
  }
  return null
}

/**
 * 读取磁盘配置（Sprint 6.2 起走 secureStore 的加密信封）。
 * 文件不存在或损坏都返回 null，不抛错。
 */
export function loadMqttConfig(): MqttConfig | null {
  try {
    const config = normalizeConfig(loadSecureConfig(CONFIG_FILE_NAME))
    if (config === null) {
      return null
    }
    currentConfig = config
    return config
  } catch (error: unknown) {
    console.error('[mqttService] 读取 MQTT 配置失败:', toMessage(error))
    return null
  }
}

/** 写盘（加密）；失败时抛错由 IPC 层转成 { success:false } */
export function saveMqttConfig(config: MqttConfig): void {
  saveSecureConfig(CONFIG_FILE_NAME, config)
  currentConfig = config
}

/**
 * 给渲染进程看的配置副本：密码存在就返回 '***'。
 * 不存在密码时返回空串，前端据此判断「从没配过」。
 */
export function getMaskedConfig(): MqttConfig {
  const config = currentConfig
  if (config === null) {
    return { brokerUrl: '', username: '', password: '' }
  }
  return {
    brokerUrl: config.brokerUrl,
    username: config.username,
    password: config.password.length > 0 ? PASSWORD_MASK : '',
  }
}

/**
 * 仅供主进程诊断包脱敏读取真实密码；不经 IPC、不写日志。
 * 当前没有已加载配置时返回 null。
 */
export function getMqttPasswordForRedaction(): string | null {
  const password = currentConfig?.password ?? ''
  return password.length > 0 ? password : null
}

/**
 * 合并渲染进程提交的配置：
 * - password 为 '***' 或空串 → 沿用已保存的密码（前端不可能知道真密码）
 * - 其余字段以新提交的为准
 */
export function mergeIncomingConfig(incoming: MqttConfig): MqttConfig {
  const keepPassword =
    incoming.password === PASSWORD_MASK || incoming.password.trim().length === 0
  return {
    brokerUrl: incoming.brokerUrl.trim(),
    username: incoming.username.trim(),
    password: keepPassword ? (currentConfig?.password ?? '') : incoming.password,
  }
}

export function getMqttStatus(): MqttStatus {
  return currentStatus
}

/** 只读：当前是否还持有 MQTT client（不暴露 broker、凭据或主题）。 */
export function isMqttClientActive(): boolean {
  return client !== null
}

export function onMqttStatusChange(listener: (status: MqttStatus) => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

function setStatus(next: MqttStatus): void {
  if (currentStatus === next) {
    return
  }
  currentStatus = next
  for (const listener of statusListeners) {
    try {
      listener(next)
    } catch (error: unknown) {
      console.error('[mqttService] 状态监听器抛错:', toMessage(error))
    }
  }
}

/** 断开并释放旧连接；重复调用安全 */
export function disconnectMQTT(): void {
  const oldClient = client
  client = null
  if (oldClient === null) {
    return
  }
  try {
    // force = true：退出流程里不等未确认的报文，避免卡住 app.quit()
    oldClient.end(true)
  } catch (error: unknown) {
    console.error('[mqttService] 断开 MQTT 失败:', toMessage(error))
  }
  setStatus('disconnected')
}

/**
 * 建立连接（或在已有连接上重建）。
 *
 * 注意：mqtt.js 的 connect() 是「立即返回、异步连上」，
 * 所以这里同步返回「已发起连接」，真正的成败通过状态事件推给 UI。
 */
export function connectMQTT(config: MqttConfig): MqttResult {
  disconnectMQTT()

  if (config.brokerUrl.length === 0) {
    setStatus('disabled')
    return { success: true, msg: '已清空 Broker 地址，MQTT 未启用' }
  }

  const urlError = validateBrokerUrl(config.brokerUrl)
  if (urlError !== null) {
    setStatus('error')
    return { success: false, msg: urlError }
  }

  const options: IClientOptions = {
    clientId: `ai-butler-${Math.random().toString(16).slice(2, 10)}`,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 10_000,
    // 用户名密码为空时不传，避免某些 broker 把空用户名当成非法凭据
    ...(config.username.length > 0 ? { username: config.username } : {}),
    ...(config.password.length > 0 ? { password: config.password } : {}),
  }

  try {
    const nextClient = connect(config.brokerUrl, options)
    client = nextClient
    setStatus('connecting')

    nextClient.on('connect', () => {
      setStatus('connected')
      console.info('[mqttService] 已连接:', config.brokerUrl)
    })

    nextClient.on('reconnect', () => {
      setStatus('reconnecting')
    })

    nextClient.on('close', () => {
      // close 在 reconnect 之前也会触发，只有非重连状态才标记为断开
      if (currentStatus !== 'reconnecting') {
        setStatus('disconnected')
      }
    })

    nextClient.on('offline', () => {
      setStatus('disconnected')
    })

    nextClient.on('error', (error: Error) => {
      setStatus('error')
      console.error('[mqttService] 连接错误:', toMessage(error))
    })

    return { success: true, msg: '已发起连接，请留意状态指示灯' }
  } catch (error: unknown) {
    setStatus('error')
    return { success: false, msg: `连接失败：${toMessage(error)}` }
  }
}

/** 发布消息；未连接时直接返回失败，绝不排队堆积 */
export function publishMQTT(topic: string, payload: string): Promise<MqttResult> {
  const activeClient = client
  if (activeClient === null || !activeClient.connected) {
    return Promise.resolve({ success: false, msg: 'MQTT 未连接，请先在设置里配置并连接' })
  }

  return new Promise<MqttResult>((resolve) => {
    try {
      activeClient.publish(topic, payload, { qos: 0, retain: false }, (error) => {
        if (error === undefined) {
          resolve({ success: true, msg: '已发送' })
        } else {
          resolve({ success: false, msg: toMessage(error) })
        }
      })
    } catch (error: unknown) {
      resolve({ success: false, msg: toMessage(error) })
    }
  })
}

/**
 * 启动时静默连接：有历史配置就尝试，失败也只打日志、不弹窗。
 * 用户没配过 MQTT 时状态保持 'disabled'，UI 显示灰色即可。
 */
export function initMqttFromDisk(): void {
  const config = loadMqttConfig()
  if (config === null || config.brokerUrl.length === 0) {
    setStatus('disabled')
    return
  }
  const result = connectMQTT(config)
  if (!result.success) {
    console.warn('[mqttService] 历史配置连接失败:', result.msg)
  }
}
