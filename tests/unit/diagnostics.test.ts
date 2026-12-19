import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDiagnosticPackage } from '../../electron/diagnosticsPackage'
import { extractZip } from '../../electron/zip'
import {
  DIAGNOSTIC_MAX_LOG_LINE_LENGTH,
  DIAGNOSTIC_MAX_LOG_LINES,
  DIAGNOSTIC_MAX_ZIP_BYTES,
  buildDiagnosticDocument,
  sanitizeDiagnosticLogLine,
  sanitizeDiagnosticText,
  type DiagnosticAppInfo,
  type DiagnosticConfigFlags,
  type DiagnosticConfigValue,
  type DiagnosticDatabaseInfo,
  type DiagnosticDocument,
  type DiagnosticDocumentInput,
  type DiagnosticPluginsInfo,
  type DiagnosticRuntimeInfo,
  type DiagnosticSanitizeOptions,
  type DiagnosticTruncationInfo,
} from '../../shared/diagnostics'
import type { HealthCapabilityItem } from '../../shared/health'

const APP_INFO: DiagnosticAppInfo = {
  version: '1.0.0',
  electron: '45.7.0',
  chrome: '142.0.0.0',
  node: '22.12.0',
  platform: 'win32',
  arch: 'x64',
  locale: 'zh-CN',
  timezone: 'Asia/Shanghai',
}

const ALL_CONFIG_FLAGS: DiagnosticConfigFlags = {
  aiBaseUrlConfigured: true,
  aiModelConfigured: true,
  voiceEngineConfigured: true,
  voiceModelIdConfigured: true,
  modelPathConfigured: true,
  aiApiKeyConfigured: true,
  mqttBrokerUrlConfigured: true,
  mqttUsernameConfigured: true,
  mqttPasswordConfigured: true,
  smtpHostConfigured: true,
  smtpUserConfigured: true,
  smtpPassConfigured: true,
  smtpToConfigured: true,
  relayServerUrlConfigured: true,
  relayDeviceTokenConfigured: true,
}

const DATABASE_INFO: DiagnosticDatabaseInfo = {
  userVersion: 3,
  degraded: false,
  counts: { expenses: 4, tasks: 5, reminders: 6 },
}

const RUNTIME_INFO: DiagnosticRuntimeInfo = {
  lan: { running: true, port: 8080 },
  mqtt: { connected: false },
  relay: { configured: true, connected: false },
  voiceHostRunning: true,
}

const PLUGINS_INFO: DiagnosticPluginsInfo = {
  loaded: 2,
  enabled: 1,
  disabled: 1,
  timerCount: 3,
}

const TRUNCATION_INFO: DiagnosticTruncationInfo = {
  logLineLengthLimit: DIAGNOSTIC_MAX_LOG_LINE_LENGTH,
  logLinesPerStreamLimit: DIAGNOSTIC_MAX_LOG_LINES,
  zipSizeLimitBytes: DIAGNOSTIC_MAX_ZIP_BYTES,
  zipSizeTruncated: false,
  omittedLogLines: { main: 0, renderer: 0, rendererCache: 0 },
  truncatedLogLines: { main: 0, renderer: 0, rendererCache: 0 },
}

const USER_DATA_ROOT = 'C:\\Users\\Alice\\AppData\\Roaming\\AI 管家'
const PROGRAM_DATA_ROOT = 'C:\\ProgramData\\ai-butler'
const MODEL_ROOT = 'C:\\app\\dist\\models'
const USER_HOME = 'C:\\Users\\Alice'
const MODEL_PATH = `${MODEL_ROOT}\\Blue cat\\Blue cat.model3.json`

const tempDirs: string[] = []

afterEach(async () => {
  const dirs = tempDirs.splice(0)
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

function sanitizeOptions(knownSecrets: readonly string[] = []): DiagnosticSanitizeOptions {
  return {
    knownSecrets,
    pathPlaceholders: [
      { root: USER_DATA_ROOT, token: '<userData>' },
      { root: PROGRAM_DATA_ROOT, token: '<programData>' },
      { root: MODEL_ROOT, token: '<models>' },
      { root: USER_HOME, token: '<userHome>' },
    ],
  }
}

function makeCapabilities(): HealthCapabilityItem[] {
  return [
    {
      id: 'live2d',
      label: 'Live2D 模型',
      status: 'missing',
      detail: `模型不可读：${MODEL_PATH}；key sk-package-secret；url https://example.com/sdk；[plugin:hidden.js]；${USER_DATA_ROOT}\\secret.txt`,
      remediation: 'openDir',
    },
    {
      id: 'relay',
      label: '服务器中继',
      status: 'ready',
      detail: '服务器中继已注册：wss://relay.example.com（设备：Test PC）。',
    },
  ]
}

function makeDocumentInput(): DiagnosticDocumentInput {
  return {
    generatedAt: 1_700_000_000_000,
    app: APP_INFO,
    capabilities: makeCapabilities(),
    database: DATABASE_INFO,
    runtime: RUNTIME_INFO,
    plugins: PLUGINS_INFO,
    configFlags: ALL_CONFIG_FLAGS,
    truncation: TRUNCATION_INFO,
  }
}

async function extractPackage(zipBuffer: Uint8Array): Promise<{
  result: Awaited<ReturnType<typeof extractZip>>
  outputDir: string
}> {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'butler-diagnostic-'))
  tempDirs.push(rootDir)
  const zipPath = path.join(rootDir, 'diagnostics.zip')
  const outputDir = path.join(rootDir, 'out')
  await mkdir(outputDir)
  await writeFile(zipPath, zipBuffer)
  const extracted = await extractZip(zipPath, outputDir)
  return { result: extracted, outputDir }
}

function packageInput(
  overrides: {
    logs?: {
      main?: { lines: readonly string[]; omittedByLineLimit: number }
      renderer?: { lines: readonly string[]; omittedByLineLimit: number }
      rendererCache?: { lines: readonly string[]; omittedByLineLimit: number }
    }
    maxZipBytes?: number
  } = {},
): Parameters<typeof buildDiagnosticPackage>[0] {
  const logs = overrides.logs ?? {}
  return {
    generatedAt: 1_700_000_000_000,
    app: APP_INFO,
    capabilities: makeCapabilities(),
    database: DATABASE_INFO,
    runtime: RUNTIME_INFO,
    plugins: PLUGINS_INFO,
    configFlags: ALL_CONFIG_FLAGS,
    logs: {
      main: logs.main ?? { lines: [], omittedByLineLimit: 0 },
      renderer: logs.renderer ?? { lines: [], omittedByLineLimit: 0 },
      rendererCache: logs.rendererCache ?? { lines: [], omittedByLineLimit: 0 },
    },
    sanitize: sanitizeOptions([
      'sk-package-secret',
      'lan-token-123',
      'smtp-pass-456',
      'mqtt-pass-789',
      'relay-token-abc',
      'plugin-secret.js',
    ]),
    maxZipBytes: overrides.maxZipBytes ?? DIAGNOSTIC_MAX_ZIP_BYTES,
  }
}

function parseDocument(raw: string): DiagnosticDocument {
  return JSON.parse(raw) as DiagnosticDocument
}

function configLeaves(document: DiagnosticDocument): DiagnosticConfigValue[] {
  const { ai, mqtt, smtp, relay, voice, model } = document.config
  return [
    ai.apiKey,
    ai.baseUrl,
    ai.model,
    mqtt.brokerUrl,
    mqtt.username,
    mqtt.password,
    smtp.host,
    smtp.user,
    smtp.pass,
    smtp.to,
    relay.serverUrl,
    relay.deviceToken,
    voice.engine,
    voice.modelId,
    model.path,
  ]
}

describe('诊断包脱敏纯函数', () => {
  it('替换路径占位符、URL、插件前缀、未知绝对路径与已知秘密值', () => {
    const text = [
      `[plugin:hidden.js] ${USER_DATA_ROOT}\\logs\\main.log`,
      `${PROGRAM_DATA_ROOT}\\voice\\models\\x`,
      `${MODEL_ROOT}\\Blue cat\\Blue cat.model3.json`,
      `${USER_HOME}\\Documents\\secret.txt`,
      'https://example.com/private?token=abc',
      'app://local/models3d/Blue%20cat.vrm',
      'D:\\unlisted\\secret.txt',
      '\\\\server\\share\\secret.txt',
      'sk-package-secret',
    ].join(' ')
    const sanitized = sanitizeDiagnosticText(text, sanitizeOptions(['sk-package-secret']))

    expect(sanitized).toContain('[plugin]')
    expect(sanitized).toContain('<userData>')
    expect(sanitized).toContain('<programData>')
    expect(sanitized).toContain('<models>')
    expect(sanitized).toContain('<userHome>')
    expect(sanitized).toContain('<url>')
    expect(sanitized).toContain('<path>')
    expect(sanitized).not.toContain('hidden.js')
    expect(sanitized).not.toContain('example.com')
    expect(sanitized).not.toContain('Alice')
    expect(sanitized).not.toContain('D:\\unlisted')
    expect(sanitized).not.toContain('server\\share')
    expect(sanitized).not.toContain('sk-package-secret')
  })

  it('单条日志超过 4000 字符会截断，短行不截断', () => {
    const options = sanitizeOptions()
    const long = sanitizeDiagnosticLogLine('x'.repeat(4_500), options)
    expect(long.truncated).toBe(true)
    expect(long.text).toHaveLength(DIAGNOSTIC_MAX_LOG_LINE_LENGTH)

    const short = sanitizeDiagnosticLogLine('hello', options)
    expect(short).toEqual({ text: 'hello', truncated: false })
  })
})

describe('诊断包文档白名单', () => {
  it('只输出固定顶层字段，配置快照仅输出 type/configured', () => {
    const document = buildDiagnosticDocument(makeDocumentInput())
    expect(Object.keys(document)).toEqual([
      'formatVersion',
      'generatedAt',
      'app',
      'capabilities',
      'database',
      'runtime',
      'plugins',
      'config',
      'truncation',
    ])
    expect(document.formatVersion).toBe(1)
    expect(document.config.ai.apiKey).toEqual({ type: 'secret', configured: true })
    expect(document.config.mqtt.password).toEqual({ type: 'secret', configured: true })
    expect(document.config.voice.engine).toEqual({ type: 'string', configured: true })
    expect(document.config.relay.serverUrl).toEqual({ type: 'string', configured: true })
    expect(document.config.relay.deviceToken).toEqual({ type: 'secret', configured: true })
    expect(document.runtime.relay).toEqual({ configured: true, connected: false })

    for (const leaf of configLeaves(document)) {
      expect(Object.keys(leaf).sort()).toEqual(['configured', 'type'])
      expect(typeof leaf.configured).toBe('boolean')
    }

    expect(document.database).toEqual(DATABASE_INFO)
    expect(document.plugins).toEqual(PLUGINS_INFO)
    expect(document.runtime).toEqual(RUNTIME_INFO)
    expect(document.capabilities[0]).toMatchObject({
      id: 'live2d',
      label: 'Live2D 模型',
      status: 'missing',
      remediation: 'openDir',
    })
  })
})

describe('诊断包 ZIP 组装', () => {
  it('固定 ZIP 条目、能力/日志脱敏、配置无值、记录截断与行数', async () => {
    const cacheLine = 'cache-'.concat('x'.repeat(4_500))
    const input = packageInput({
      logs: {
        main: {
          lines: [
            `[error] key=sk-package-secret file=${USER_DATA_ROOT}\\logs\\main.log`,
            'LAN token=lan-token-123 smtp password=smtp-pass-456 mqtt password=mqtt-pass-789',
            `[plugin:hidden.js] at ${MODEL_PATH}`,
            'GET https://example.com/private?token=abc',
          ],
          omittedByLineLimit: 2,
        },
        renderer: {
          lines: [`[renderer] ${PROGRAM_DATA_ROOT}\\voice\\models\\x`],
          omittedByLineLimit: 0,
        },
        rendererCache: {
          lines: [`cache ${USER_HOME}\\Documents\\secret.txt`, cacheLine],
          omittedByLineLimit: 0,
        },
      },
    })

    const packageResult = buildDiagnosticPackage(input)
    expect(packageResult.zipBuffer.length).toBeLessThanOrEqual(DIAGNOSTIC_MAX_ZIP_BYTES)
    const { result, outputDir } = await extractPackage(packageResult.zipBuffer)
    expect(result.files).toEqual([
      'diagnostics.json',
      'logs/main.log',
      'logs/renderer.log',
      'logs/renderer-cache.log',
    ])
    expect(result.skipped).toEqual([])

    const rawJson = await readFile(path.join(outputDir, 'diagnostics.json'), 'utf8')
    const document = parseDocument(rawJson)
    expect(rawJson).not.toContain('sk-package-secret')
    expect(rawJson).not.toContain('lan-token-123')
    expect(rawJson).not.toContain('smtp-pass-456')
    expect(rawJson).not.toContain('mqtt-pass-789')
    expect(rawJson).not.toContain('example.com')
    expect(rawJson).not.toContain('hidden.js')
    expect(rawJson).not.toContain(USER_DATA_ROOT)
    expect(rawJson).not.toContain('Alice')
    expect(document.capabilities[0].detail).toContain('<models>')
    expect(document.capabilities[0].detail).toContain('[plugin]')
    expect(document.capabilities[0].detail).toContain('<url>')
    expect(document.capabilities[0].detail).toContain('[REDACTED]')
    expect(document.capabilities[0].detail).toContain('<userData>')
    expect(document.capabilities[0].detail).not.toContain('hidden.js')
    expect(document.capabilities[0].detail).not.toContain('example.com')
    expect(document.capabilities[1].detail).toContain('<url>')
    expect(document.capabilities[1].detail).not.toContain('relay.example.com')

    expect(document.config.ai.apiKey).toEqual({ type: 'secret', configured: true })
    for (const leaf of configLeaves(document)) {
      expect(Object.keys(leaf).sort()).toEqual(['configured', 'type'])
    }
    expect(document.truncation.omittedLogLines.main).toBe(2)
    expect(document.truncation.truncatedLogLines.rendererCache).toBe(1)

    const mainLog = await readFile(path.join(outputDir, 'logs', 'main.log'), 'utf8')
    const rendererLog = await readFile(path.join(outputDir, 'logs', 'renderer.log'), 'utf8')
    const cacheLog = await readFile(path.join(outputDir, 'logs', 'renderer-cache.log'), 'utf8')
    expect(mainLog).not.toContain('sk-package-secret')
    expect(mainLog).not.toContain('lan-token-123')
    expect(mainLog).not.toContain('smtp-pass-456')
    expect(mainLog).not.toContain('mqtt-pass-789')
    expect(mainLog).not.toContain(USER_DATA_ROOT)
    expect(mainLog).not.toContain(MODEL_PATH)
    expect(mainLog).not.toContain('hidden.js')
    expect(mainLog).not.toContain('example.com')
    expect(mainLog).toContain('key=[REDACTED]')
    expect(mainLog).toContain('<userData>')
    expect(mainLog).toContain('[plugin]')
    expect(mainLog).toContain('<url>')
    expect(rendererLog).toContain('<programData>')
    expect(rendererLog).not.toContain(PROGRAM_DATA_ROOT)
    expect(cacheLog).toContain('<userHome>')
    expect(cacheLog).not.toContain('Alice')
    const cacheLines = cacheLog.split('\n').filter((line) => line.length > 0)
    expect(cacheLines.some((line) => line.length === DIAGNOSTIC_MAX_LOG_LINE_LENGTH)).toBe(true)
    expect(cacheLines.every((line) => line.length <= DIAGNOSTIC_MAX_LOG_LINE_LENGTH)).toBe(true)
  })

  it('ZIP 总大小超限时丢弃最旧日志并记录 zipSizeTruncated', () => {
    const hugeLines = Array.from({ length: 40 }, (_, index) => `line-${String(index)}-${'y'.repeat(4_000)}`)
    const input = packageInput({
      logs: {
        main: { lines: hugeLines, omittedByLineLimit: 0 },
        renderer: { lines: hugeLines.slice(0, 20), omittedByLineLimit: 0 },
        rendererCache: { lines: hugeLines.slice(0, 20), omittedByLineLimit: 0 },
      },
      maxZipBytes: 50_000,
    })

    const packageResult = buildDiagnosticPackage(input)
    expect(packageResult.zipBuffer.length).toBeLessThanOrEqual(50_000)
    expect(packageResult.document.truncation.zipSizeTruncated).toBe(true)
    expect(packageResult.document.truncation.zipSizeLimitBytes).toBe(50_000)
    const omitted = packageResult.document.truncation.omittedLogLines
    expect(omitted.main + omitted.renderer + omitted.rendererCache).toBeGreaterThan(0)
  })
})
