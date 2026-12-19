import { redactSensitiveText } from '../shared/redaction'
import {
  DIAGNOSTIC_MAX_LOG_LINES,
  DIAGNOSTIC_MAX_LOG_LINE_LENGTH,
  buildDiagnosticDocument,
  sanitizeDiagnosticLogLine,
  sanitizeDiagnosticText,
  type DiagnosticAppInfo,
  type DiagnosticConfigFlags,
  type DiagnosticDatabaseInfo,
  type DiagnosticDocument,
  type DiagnosticPluginsInfo,
  type DiagnosticRuntimeInfo,
  type DiagnosticSanitizeOptions,
  type DiagnosticTruncationInfo,
} from '../shared/diagnostics'
import type { HealthCapabilityItem } from '../shared/health'
import { createZipArchive, type ZipEntry } from './zipWriter'

/**
 * 诊断包纯组装层（Batch E）。
 *
 * 不接触 Electron / 文件系统：主进程把已读取的数据传进来，本模块负责：
 * 1. 能力说明与日志逐行脱敏（路径占位符 + URL + 插件前缀 + secrets）；
 * 2. 每路日志截断到最近 500 行、单行 4000 字符；
 * 3. 若 ZIP 总大小超过上限，丢弃最旧的日志行并记录 omittedLogLines；
 * 4. 在最终 JSON / 日志文本上再跑一次 redactSensitiveText。
 */

export interface DiagnosticLogStreamInput {
  /** 尚未脱敏的日志行；本模块只取最后 500 行 */
  lines: readonly string[]
  /** 上游已经因 500 行上限丢弃的行数 */
  omittedByLineLimit: number
}

export interface DiagnosticPackageInput {
  generatedAt: number
  app: DiagnosticAppInfo
  capabilities: readonly HealthCapabilityItem[]
  database: DiagnosticDatabaseInfo
  runtime: DiagnosticRuntimeInfo
  plugins: DiagnosticPluginsInfo
  configFlags: DiagnosticConfigFlags
  logs: {
    main: DiagnosticLogStreamInput
    renderer: DiagnosticLogStreamInput
    rendererCache: DiagnosticLogStreamInput
  }
  sanitize: DiagnosticSanitizeOptions
  maxZipBytes: number
}

export interface DiagnosticPackageResult {
  zipBuffer: Buffer
  document: DiagnosticDocument
}

interface PreparedLogLine {
  text: string
  truncated: boolean
}

interface PreparedLogStream {
  lines: PreparedLogLine[]
  omitted: number
}

interface StreamKeyMap {
  main: PreparedLogStream
  renderer: PreparedLogStream
  rendererCache: PreparedLogStream
}

function sanitizeCapabilities(
  capabilities: readonly HealthCapabilityItem[],
  options: DiagnosticSanitizeOptions,
): HealthCapabilityItem[] {
  return capabilities.map((item): HealthCapabilityItem => {
    const sanitized: HealthCapabilityItem = {
      id: item.id,
      label: item.label,
      status: item.status,
    }
    if (item.detail !== undefined) {
      // 能力详情是唯一携带用户环境的诊断文本；导出前再跑一次 secrets 脱敏。
      sanitized.detail = redactSensitiveText(
        sanitizeDiagnosticText(item.detail, options),
        options.knownSecrets,
      )
    }
    if (item.remediation !== undefined) {
      sanitized.remediation = item.remediation
    }
    return sanitized
  })
}

function prepareLogStream(
  input: DiagnosticLogStreamInput,
  options: DiagnosticSanitizeOptions,
): PreparedLogStream {
  const limited = input.lines.slice(-DIAGNOSTIC_MAX_LOG_LINES)
  const extraOmitted = Math.max(0, input.lines.length - limited.length)
  const lines = limited.map((line) =>
    sanitizeDiagnosticLogLine(line, options, DIAGNOSTIC_MAX_LOG_LINE_LENGTH),
  )
  return {
    lines,
    omitted: Math.max(0, input.omittedByLineLimit) + extraOmitted,
  }
}

function countTruncated(stream: PreparedLogStream): number {
  return stream.lines.reduce((total, line) => total + (line.truncated ? 1 : 0), 0)
}

function buildTruncation(
  streams: StreamKeyMap,
  maxZipBytes: number,
  zipSizeTruncated: boolean,
): DiagnosticTruncationInfo {
  return {
    logLineLengthLimit: DIAGNOSTIC_MAX_LOG_LINE_LENGTH,
    logLinesPerStreamLimit: DIAGNOSTIC_MAX_LOG_LINES,
    zipSizeLimitBytes: maxZipBytes,
    zipSizeTruncated,
    omittedLogLines: {
      main: streams.main.omitted,
      renderer: streams.renderer.omitted,
      rendererCache: streams.rendererCache.omitted,
    },
    truncatedLogLines: {
      main: countTruncated(streams.main),
      renderer: countTruncated(streams.renderer),
      rendererCache: countTruncated(streams.rendererCache),
    },
  }
}

function streamText(stream: PreparedLogStream): string {
  if (stream.lines.length === 0) {
    return ''
  }
  return `${stream.lines.map((line) => line.text).join('\n')}\n`
}

function streamBytes(stream: PreparedLogStream): number {
  let bytes = 0
  for (const line of stream.lines) {
    bytes += Buffer.byteLength(line.text, 'utf8')
  }
  return bytes
}

function pickLargestStream(streams: StreamKeyMap): PreparedLogStream | null {
  const candidates: PreparedLogStream[] = [
    streams.main,
    streams.renderer,
    streams.rendererCache,
  ].filter((stream) => stream.lines.length > 0)
  if (candidates.length === 0) {
    return null
  }
  let largest = candidates[0]
  let largestBytes = streamBytes(largest)
  for (const candidate of candidates.slice(1)) {
    const bytes = streamBytes(candidate)
    if (bytes > largestBytes) {
      largest = candidate
      largestBytes = bytes
    }
  }
  return largest
}

/**
 * 组装最终 ZIP。
 *
 * ZIP 内容只包含固定文件名：diagnostics.json、logs/main.log、
 * logs/renderer.log、logs/renderer-cache.log。超过体积上限时按「最旧的日志行」
 * 开始丢弃（保持“最近日志”语义），并同步到 diagnostics.json 的 truncation。
 */
export function buildDiagnosticPackage(input: DiagnosticPackageInput): DiagnosticPackageResult {
  if (!Number.isFinite(input.maxZipBytes) || input.maxZipBytes <= 0) {
    throw new Error('诊断包大小上限必须是正数')
  }

  const streams: StreamKeyMap = {
    main: prepareLogStream(input.logs.main, input.sanitize),
    renderer: prepareLogStream(input.logs.renderer, input.sanitize),
    rendererCache: prepareLogStream(input.logs.rendererCache, input.sanitize),
  }
  const capabilities = sanitizeCapabilities(input.capabilities, input.sanitize)
  const knownSecrets = input.sanitize.knownSecrets
  let zipSizeTruncated = false

  for (;;) {
    const truncation = buildTruncation(streams, input.maxZipBytes, zipSizeTruncated)
    const document = buildDiagnosticDocument({
      generatedAt: input.generatedAt,
      app: input.app,
      capabilities,
      database: input.database,
      runtime: input.runtime,
      plugins: input.plugins,
      configFlags: input.configFlags,
      truncation,
    })

    // 注意：不能对整份 JSON 文本跑 redactSensitiveText —— 通用 key:value 规则会把
    // `apiKey: { type, configured }` 里的 `{` 当成值替换掉，破坏 JSON 结构。
    // 二次脱敏改为分别作用于能力详情与最终日志文本（用户环境唯一可进入诊断包的内容）。
    const jsonText = `${JSON.stringify(document, null, 2)}\n`
    const mainText = redactSensitiveText(streamText(streams.main), knownSecrets)
    const rendererText = redactSensitiveText(streamText(streams.renderer), knownSecrets)
    const rendererCacheText = redactSensitiveText(streamText(streams.rendererCache), knownSecrets)

    const entries: ZipEntry[] = [
      { name: 'diagnostics.json', data: jsonText },
      { name: 'logs/main.log', data: mainText },
      { name: 'logs/renderer.log', data: rendererText },
      { name: 'logs/renderer-cache.log', data: rendererCacheText },
    ]
    const zipBuffer = createZipArchive(entries)
    if (zipBuffer.length <= input.maxZipBytes) {
      return { zipBuffer, document }
    }

    const largest = pickLargestStream(streams)
    if (largest === null) {
      throw new Error(
        `诊断包内容超过大小上限（${String(input.maxZipBytes)} 字节），且没有可继续裁剪的日志`,
      )
    }
    // 每次从最旧的一批开始丢，避免逐行重建 ZIP 导致明显卡顿；至少丢一行。
    const dropCount = Math.max(1, Math.ceil(largest.lines.length * 0.1))
    largest.lines.splice(0, dropCount)
    largest.omitted += dropCount
    zipSizeTruncated = true
  }
}
