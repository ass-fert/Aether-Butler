import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'

/**
 * 加密配置存储（Sprint 6.2）。
 *
 * 背景：6.1 把 MQTT 密码明文写进了 userData/*.json。虽然它不进渲染进程，
 * 但磁盘上是明文就意味着「任何能读到该文件的进程都能拿到凭据」。
 * 这里改用 Electron 的 safeStorage（Windows 走 DPAPI，绑定当前用户账户），
 * 把配置整体加密后再落盘。
 *
 * 文件格式（信封）：
 *   { "__secure": 1, "encrypted": true,  "data": "<base64 密文>" }
 *   { "__secure": 1, "encrypted": false, "data": "<原始 JSON 文本>" }   ← 系统不支持加密时的降级
 *
 * 兼容：6.1 写出的文件是「裸配置 JSON」，读到时会自动重新以信封格式写回（自动迁移）。
 */

/** 信封版本；将来换算法时用它做迁移判断 */
const ENVELOPE_VERSION = 1

/** 信封标记字段：用来把「新格式」和「6.1 的裸配置」区分开 */
const ENVELOPE_MARKER = '__secure'

interface SecureEnvelope {
  __secure: number
  encrypted: boolean
  data: string
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEnvelope(value: unknown): value is SecureEnvelope {
  if (!isRecord(value)) {
    return false
  }
  return (
    value[ENVELOPE_MARKER] === ENVELOPE_VERSION &&
    typeof value['encrypted'] === 'boolean' &&
    typeof value['data'] === 'string'
  )
}

function getFilePath(fileName: string): string {
  return path.join(app.getPath('userData'), fileName)
}

/** 是否具备加密能力（Linux 无 keyring 时可能为 false） */
export function isSecureStorageAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch (error: unknown) {
    console.warn('[secureStore] 检测加密能力失败:', toMessage(error))
    return false
  }
}

/**
 * 保存配置：能加密就加密，不能加密则降级为明文并在信封里标记 encrypted=false。
 * 降级时不抛错 —— 宁可让功能可用并留一条警告，也不要让用户因为 Linux 没装 keyring 就用不了邮件。
 */
export function saveSecureConfig(fileName: string, data: object): void {
  const filePath = getFilePath(fileName)
  mkdirSync(path.dirname(filePath), { recursive: true })

  const json = JSON.stringify(data)

  if (isSecureStorageAvailable()) {
    const encrypted = safeStorage.encryptString(json)
    // Buffer → base64 是文本安全编码；信封本身仍是可读 JSON，方便备份与排查
    const envelope: SecureEnvelope = {
      __secure: ENVELOPE_VERSION,
      encrypted: true,
      data: encrypted.toString('base64'),
    }
    writeFileSync(filePath, `${JSON.stringify(envelope, null, 2)}\n`, 'utf8')
    return
  }

  console.warn(`[secureStore] 当前系统不支持加密存储，${fileName} 将以明文保存`)
  const plainEnvelope: SecureEnvelope = {
    __secure: ENVELOPE_VERSION,
    encrypted: false,
    data: json,
  }
  writeFileSync(filePath, `${JSON.stringify(plainEnvelope, null, 2)}\n`, 'utf8')
}

/**
 * 删除某个安全配置文件（例如用户主动清除 API Key）。
 * 文件本来就不存在视为成功；其它 I/O 错误交给调用方转成可读提示。
 */
export function clearSecureConfig(fileName: string): void {
  const filePath = getFilePath(fileName)
  try {
    unlinkSync(filePath)
  } catch (error: unknown) {
    const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : ''
    if (code !== 'ENOENT') {
      throw error
    }
  }
}

/**
 * 读取配置。
 *
 * - 文件不存在 → null（首次启动的正常路径，不打印错误）
 * - 6.1 的裸 JSON → 解析后立即按新格式重写（自动迁移），返回原数据
 * - 信封 + encrypted=false → 直接解析 data
 * - 信封 + encrypted=true → 解密后解析
 */
export function loadSecureConfig(fileName: string): Record<string, unknown> | null {
  let raw: string
  try {
    raw = readFileSync(getFilePath(fileName), 'utf8')
  } catch (error: unknown) {
    const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : ''
    if (code !== 'ENOENT') {
      console.error(`[secureStore] 读取 ${fileName} 失败:`, toMessage(error))
    }
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error: unknown) {
    console.error(`[secureStore] ${fileName} 不是合法 JSON，已忽略:`, toMessage(error))
    return null
  }

  // 情况 A：这不是信封，是 6.1 遗留的裸配置 → 迁移
  if (!isEnvelope(parsed)) {
    if (!isRecord(parsed)) {
      console.error(`[secureStore] ${fileName} 结构不合法，已忽略`)
      return null
    }
    try {
      saveSecureConfig(fileName, parsed)
      console.info(`[secureStore] ${fileName} 已从明文迁移到加密信封`)
    } catch (error: unknown) {
      console.warn(`[secureStore] ${fileName} 迁移失败（继续使用明文）:`, toMessage(error))
    }
    return parsed
  }

  // 情况 B：信封但未加密（系统不支持 / 上次降级写入）
  if (!parsed.encrypted) {
    try {
      const plain: unknown = JSON.parse(parsed.data)
      return isRecord(plain) ? plain : null
    } catch (error: unknown) {
      console.error(`[secureStore] ${fileName} 的明文载荷解析失败:`, toMessage(error))
      return null
    }
  }

  // 情况 C：加密信封
  if (!isSecureStorageAvailable()) {
    console.error(`[secureStore] ${fileName} 是加密的，但当前环境无法解密（换机器/换用户会这样）`)
    return null
  }

  try {
    const decrypted = safeStorage.decryptString(Buffer.from(parsed.data, 'base64'))
    const plain: unknown = JSON.parse(decrypted)
    return isRecord(plain) ? plain : null
  } catch (error: unknown) {
    console.error(`[secureStore] ${fileName} 解密失败:`, toMessage(error))
    return null
  }
}
