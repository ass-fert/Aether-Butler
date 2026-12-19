import { describe, expect, it } from 'vitest'
import {
  deriveHealthCapabilities,
  normalizeHealthCapabilitiesResult,
  normalizeHealthRendererContext,
  type HealthCapabilityItem,
  type HealthProbeData,
} from '../../shared/health'

const GENERATED_AT = 1_700_000_000_000

const baseProbes: HealthProbeData = {
  ai: {
    contextAvailable: true,
    apiKeyConfigured: true,
    baseUrlConfigured: true,
    modelConfigured: true,
  },
  cubismCore: {
    state: 'ready',
    path: 'C:\\app\\public\\live2dcubismcore.min.js',
  },
  live2d: {
    model: 'ready',
    path: 'C:\\app\\public\\models\\Blue cat\\Blue cat.model3.json',
  },
  live2dModel3d: {
    state: 'ready',
    path: 'C:\\app\\public\\models3d\\avatar.vrm',
  },
  offlineVoice: {
    state: 'ready',
    path: 'D:\\ai-butler\\voice\\models\\sherpa\\sherpa-onnx-whisper-small',
  },
  onlineVoice: {
    supported: true,
    hasError: false,
  },
  microphone: { permission: 'granted' },
  camera: { permission: 'granted' },
  database: { ok: true, schemaVersion: 1 },
  nativeModules: {
    betterSqlite3: true,
    runanywhereHost: true,
    sherpaPlugin: true,
  },
  lan: { running: true, port: 8080 },
  reminders: {
    ok: true,
    total: 3,
    pending: 1,
    lastNotifiedAt: GENERATED_AT - 60_000,
  },
  mqtt: { configured: true },
  smtp: { configured: true },
  relay: {
    configured: true,
    state: 'registered',
    errorKind: null,
    serverUrl: 'wss://relay.example.com',
    deviceName: 'Test PC',
  },
  updater: {
    isPackaged: true,
    firstCheckTimerActive: false,
    autoCheckTimerActive: true,
  },
  rag: { status: 'ready', count: 12 },
  plugins: {
    shuttingDown: false,
    loaded: 2,
    enabled: 1,
    timerCount: 3,
  },
}

function probes(overrides: Partial<HealthProbeData> = {}): HealthProbeData {
  return { ...baseProbes, ...overrides }
}

function itemsOf(value: HealthProbeData): HealthCapabilityItem[] {
  return deriveHealthCapabilities(value, GENERATED_AT)
}

function itemOf(value: HealthProbeData, id: string): HealthCapabilityItem {
  const item = itemsOf(value).find((candidate) => candidate.id === id)
  if (item === undefined) {
    throw new Error(`缺少能力项: ${id}`)
  }
  return item
}

describe('deriveHealthCapabilities', () => {
  it('返回固定顺序的 18 项能力（确认稿分离 mqtt/smtp + 新增 ai/relay）', () => {
    expect(itemsOf(probes()).map((item) => item.id)).toEqual([
      'cubismCore',
      'live2d',
      'live2dModel3d',
      'offlineVoice',
      'onlineVoice',
      'microphone',
      'camera',
      'database',
      'nativeModules',
      'rag',
      'ai',
      'lan',
      'mqtt',
      'smtp',
      'relay',
      'reminders',
      'updater',
      'plugins',
    ])
  })

  it('所有输入 ready 时，各能力映射为 ready 且没有 remediation', () => {
    for (const item of itemsOf(probes())) {
      expect(item.status).toBe('ready')
      expect(item.remediation).toBeUndefined()
    }
  })

  it('cubismCore 缺失 → downloadCore；读取错误 → openDir', () => {
    const missing = itemOf(probes({ cubismCore: { state: 'missing', path: 'C:\\expected\\core.js' } }), 'cubismCore')
    expect(missing.status).toBe('missing')
    expect(missing.remediation).toBe('downloadCore')

    const broken = itemOf(probes({ cubismCore: { state: 'error', path: 'C:\\broken\\core.js' } }), 'cubismCore')
    expect(broken.status).toBe('error')
    expect(broken.remediation).toBe('openDir')
  })

  it('live2d：模型缺失/不可读 → missing openDir；core 缺失时模型可用 → degraded downloadCore', () => {
    expect(itemOf(probes({ live2d: { model: 'missing', path: 'C:\\models\\missing.json' } }), 'live2d')).toMatchObject({
      status: 'missing',
      remediation: 'openDir',
    })
    expect(
      itemOf(probes({ live2d: { model: 'unreadable', path: 'C:\\models\\unreadable.json' } }), 'live2d'),
    ).toMatchObject({ status: 'missing', remediation: 'openDir' })

    const coreMissing = itemOf(probes({ cubismCore: { state: 'missing', path: 'C:\\core.js' } }), 'live2d')
    expect(coreMissing.status).toBe('degraded')
    expect(coreMissing.remediation).toBe('downloadCore')
    expect(coreMissing.detail).toContain('运行库')
  })

  it('live2d 远端路径/未知上下文降级，且不把 URL 写进说明', () => {
    const remote = itemOf(probes({ live2d: { model: 'remote', path: '' } }), 'live2d')
    expect(remote.status).toBe('degraded')
    expect(remote.remediation).toBeUndefined()
    expect(remote.detail).not.toMatch(/^https?:\/\//)

    const unknown = itemOf(probes({ live2d: { model: 'unknown', path: '' } }), 'live2d')
    expect(unknown.status).toBe('degraded')
    expect(unknown.detail).toContain('未提供当前 Live2D 模型路径')
  })

  it('3D 模型为可选能力：缺失/远端降级且没有 remediation', () => {
    expect(itemOf(probes({ live2dModel3d: { state: 'missing', path: 'C:\\models3d\\missing.vrm' } }), 'live2dModel3d')).toMatchObject({
      status: 'missing',
    })
    const remote = itemOf(probes({ live2dModel3d: { state: 'degraded', path: '' } }), 'live2dModel3d')
    expect(remote.status).toBe('degraded')
    expect(remote.remediation).toBeUndefined()
  })

  it('离线语音模型：missing/degraded/error 都指向语音设置', () => {
    for (const state of ['missing', 'degraded', 'error'] as const) {
      const item = itemOf(probes({ offlineVoice: { state, path: 'D:\\voice' } }), 'offlineVoice')
      expect(item.status).toBe(state)
      expect(item.remediation).toBe('openSettings:voice')
    }
    const unknown = itemOf(probes({ offlineVoice: { state: 'unknown', path: '' } }), 'offlineVoice')
    expect(unknown.status).toBe('degraded')
    expect(unknown.remediation).toBe('openSettings:voice')
  })

  it('在线语音只反映接口可用性和最近错误，不宣称网络已连接', () => {
    expect(itemOf(probes(), 'onlineVoice').detail).toContain('未主动探测网络连接')
    expect(itemOf(probes({ onlineVoice: { supported: false, hasError: false } }), 'onlineVoice')).toMatchObject({
      status: 'missing',
      remediation: 'openSettings:voice',
    })
    const errored = itemOf(probes({ onlineVoice: { supported: true, hasError: true } }), 'onlineVoice')
    expect(errored.status).toBe('degraded')
    expect(errored.detail).toContain('最近一次')
    expect(itemOf(probes({ onlineVoice: { supported: null, hasError: false } }), 'onlineVoice')).toMatchObject({
      status: 'degraded',
    })
  })

  it('麦克风/摄像头权限：granted ready、not-determined/unknown/unsupported degraded、denied/restricted error', () => {
    expect(itemOf(probes({ microphone: { permission: 'granted' } }), 'microphone').status).toBe('ready')
    expect(itemOf(probes({ microphone: { permission: 'not-determined' } }), 'microphone').status).toBe('degraded')
    expect(itemOf(probes({ microphone: { permission: 'unknown' } }), 'microphone').status).toBe('degraded')
    expect(itemOf(probes({ microphone: { permission: 'unsupported' } }), 'microphone').status).toBe('degraded')
    expect(itemOf(probes({ camera: { permission: 'denied' } }), 'camera').status).toBe('error')
    expect(itemOf(probes({ camera: { permission: 'restricted' } }), 'camera').status).toBe('error')
  })

  it('数据库不可用映射 error + restartApp，原生模块分别检测 sqlite 与语音宿主', () => {
    expect(itemOf(probes({ database: { ok: false, schemaVersion: 0 } }), 'database')).toMatchObject({
      status: 'error',
      remediation: 'restartApp',
    })
    expect(
      itemOf(
        probes({ nativeModules: { betterSqlite3: false, runanywhereHost: false, sherpaPlugin: false } }),
        'nativeModules',
      ),
    ).toMatchObject({ status: 'error', remediation: 'restartApp' })
    expect(
      itemOf(
        probes({ nativeModules: { betterSqlite3: true, runanywhereHost: false, sherpaPlugin: true } }),
        'nativeModules',
      ),
    ).toMatchObject({ status: 'degraded', remediation: 'restartApp' })
  })

  it('LAN 未启动为 disabled；MQTT/SMTP 未配置为 disabled 并提供去服务设置', () => {
    expect(itemOf(probes({ lan: { running: false, port: null } }), 'lan').status).toBe('disabled')
    expect(itemOf(probes({ lan: { running: true, port: 9000 } }), 'lan').detail).toContain('端口 9000')
    const mqtt = itemOf(probes({ mqtt: { configured: false } }), 'mqtt')
    expect(mqtt).toMatchObject({ status: 'disabled', remediation: 'openSettings:services' })
    const smtp = itemOf(probes({ smtp: { configured: false } }), 'smtp')
    expect(smtp).toMatchObject({ status: 'disabled', remediation: 'openSettings:services' })
  })

  it('中继：未配置/认证失败/配置错误/重连中/已注册分别映射并保留 URL 与设备名', () => {
    const relay = (overrides: Partial<HealthProbeData['relay']>): HealthProbeData['relay'] => ({
      configured: true,
      state: 'registered',
      errorKind: null,
      serverUrl: 'wss://relay.example.com',
      deviceName: 'Test PC',
      ...overrides,
    })

    expect(
      itemOf(probes({ relay: relay({ configured: false, state: 'disabled' }) }), 'relay'),
    ).toMatchObject({ status: 'disabled', remediation: 'openSettings:services' })
    expect(
      itemOf(
        probes({ relay: relay({ state: 'error', errorKind: 'revoked' }) }),
        'relay',
      ),
    ).toMatchObject({ status: 'missing', remediation: 'openSettings:services' })
    expect(
      itemOf(
        probes({ relay: relay({ state: 'error', errorKind: 'invalid_config' }) }),
        'relay',
      ),
    ).toMatchObject({ status: 'error', remediation: 'openSettings:services' })
    const degraded = itemOf(
      probes({
        relay: relay({
          state: 'connecting',
          errorKind: 'network',
        }),
      }),
      'relay',
    )
    expect(degraded).toMatchObject({ status: 'degraded', remediation: 'retry' })
    expect(degraded.detail).toContain('wss://relay.example.com')
    expect(degraded.detail).toContain('Test PC')
    expect(
      itemOf(
        probes({ relay: relay({ state: 'registered', errorKind: null }) }),
        'relay',
      ),
    ).toMatchObject({ status: 'ready' })
  })

  it('更新器：定时器启用 ready、开发模式 disabled、打包但无定时器 degraded；提醒含数量与耗时', () => {
    expect(
      itemOf(
        probes({ updater: { isPackaged: true, firstCheckTimerActive: false, autoCheckTimerActive: true } }),
        'updater',
      ).status,
    ).toBe('ready')
    expect(
      itemOf(
        probes({ updater: { isPackaged: false, firstCheckTimerActive: false, autoCheckTimerActive: false } }),
        'updater',
      ),
    ).toMatchObject({ status: 'disabled' })
    expect(
      itemOf(
        probes({ updater: { isPackaged: true, firstCheckTimerActive: false, autoCheckTimerActive: false } }),
        'updater',
      ),
    ).toMatchObject({ status: 'degraded', remediation: 'restartApp' })

    const reminders = itemOf(probes(), 'reminders')
    expect(reminders.status).toBe('ready')
    expect(reminders.detail).toContain('未删除提醒 3 条')
    expect(reminders.detail).toContain('待提醒 1 条')
    expect(reminders.detail).toContain('本次检查时间')
    expect(itemOf(probes({ reminders: { ok: false, total: 0, pending: 0, lastNotifiedAt: null } }), 'reminders')).toMatchObject({
      status: 'error',
      remediation: 'restartApp',
    })
  })

  it('RAG 状态映射：unavailable 才提供 retry，未知上下文只降级', () => {
    expect(itemOf(probes({ rag: { status: 'unavailable', count: 0 } }), 'rag')).toMatchObject({
      status: 'degraded',
      remediation: 'retry',
    })
    expect(itemOf(probes({ rag: { status: 'unknown', count: 0 } }), 'rag')).toMatchObject({
      status: 'degraded',
    })
    expect(itemOf(probes({ rag: { status: 'loading', count: 0 } }), 'rag').status).toBe('loading')
    expect(itemOf(probes({ rag: { status: 'idle', count: 0 } }), 'rag').status).toBe('disabled')
  })

  it('AI：缺失 context 时 degraded；缺 Key → configureAi；仅缺模型地址 → openSettings:ai', () => {
    expect(
      itemOf(
        probes({
          ai: {
            contextAvailable: false,
            apiKeyConfigured: true,
            baseUrlConfigured: false,
            modelConfigured: false,
          },
        }),
        'ai',
      ),
    ).toMatchObject({ status: 'degraded', remediation: 'openSettings:ai' })

    expect(
      itemOf(
        probes({
          ai: {
            contextAvailable: true,
            apiKeyConfigured: false,
            baseUrlConfigured: true,
            modelConfigured: true,
          },
        }),
        'ai',
      ),
    ).toMatchObject({ status: 'missing', remediation: 'configureAi' })

    expect(
      itemOf(
        probes({
          ai: {
            contextAvailable: true,
            apiKeyConfigured: true,
            baseUrlConfigured: true,
            modelConfigured: false,
          },
        }),
        'ai',
      ),
    ).toMatchObject({ status: 'missing', remediation: 'openSettings:ai' })
  })

  it('插件数量只做计数，不泄露插件名/文件名', () => {
    const plugins = itemOf(probes(), 'plugins')
    expect(plugins.status).toBe('ready')
    expect(plugins.detail).toContain('加载 2 个')
    expect(plugins.detail).not.toContain('.js')
    expect(itemOf(probes({ plugins: { shuttingDown: true, loaded: 0, enabled: 0, timerCount: 0 } }), 'plugins').status).toBe(
      'disabled',
    )
  })
})

describe('normalizeHealthCapabilitiesResult', () => {
  it('整体结构非法时返回一条合成 error 项（retry）而不是伪造 ready', () => {
    const result = normalizeHealthCapabilitiesResult(null)
    expect(result.generatedAt).toBeGreaterThan(0)
    expect(result.capabilities).toHaveLength(1)
    expect(result.capabilities[0]).toMatchObject({
      id: 'health',
      label: '健康状态',
      status: 'error',
      remediation: 'retry',
    })
  })

  it('单个 item 非法 status/remediation 回落/省略，label 回落为 id，detail 限长', () => {
    const result = normalizeHealthCapabilitiesResult({
      generatedAt: 123,
      capabilities: [
        {
          id: 'live2d',
          label: '',
          status: 'not-a-status',
          detail: 'x'.repeat(2500),
          remediation: 'not-an-action',
        },
      ],
    })
    expect(result.generatedAt).toBe(123)
    expect(result.capabilities[0]).toMatchObject({
      id: 'live2d',
      label: 'live2d',
      status: 'error',
    })
    expect(result.capabilities[0].detail).toHaveLength(2000)
    expect(result.capabilities[0].remediation).toBeUndefined()
  })

  it('丢弃非法 id；全部丢弃时合成 error；合法未知 id 保留', () => {
    const allDropped = normalizeHealthCapabilitiesResult({
      capabilities: [{ id: '', status: 'ready' }, { id: 5, status: 'ready' }],
    })
    expect(allDropped.capabilities[0]).toMatchObject({ id: 'health', status: 'error' })

    const unknown = normalizeHealthCapabilitiesResult({
      generatedAt: 456,
      capabilities: [{ id: 'future-capability', label: '未来能力', status: 'ready' }],
    })
    expect(unknown.capabilities).toEqual([
      { id: 'future-capability', label: '未来能力', status: 'ready' },
    ])

    expect(normalizeHealthCapabilitiesResult({ capabilities: [] }).capabilities).toEqual([])
  })
})

describe('normalizeHealthRendererContext', () => {
  it('非对象返回 null；非法字段回落为保守默认值', () => {
    expect(normalizeHealthRendererContext(null)).toBeNull()
    expect(normalizeHealthRendererContext('x')).toBeNull()

    const context = normalizeHealthRendererContext({
      modelPath: `  ${'p'.repeat(3000)}  `,
      model3DPath: 123,
      voiceEngine: 'unexpected',
      voiceModelId: `  ${'v'.repeat(200)} `,
      webSpeechSupported: 'yes',
      hasOnlineVoiceError: 1,
      ragStatus: 'broken',
      ragCount: -1,
      aiBaseUrlConfigured: 1,
    })
    expect(context).not.toBeNull()
    if (context === null) {
      return
    }
    expect(context.modelPath).toHaveLength(2048)
    expect(context.model3DPath).toBe('')
    expect(context.voiceEngine).toBe('offline')
    expect(context.voiceModelId).toHaveLength(120)
    expect(context.webSpeechSupported).toBe(false)
    expect(context.hasOnlineVoiceError).toBe(false)
    expect(context.ragStatus).toBe('unknown')
    expect(context.ragCount).toBe(0)
    expect(context.aiBaseUrlConfigured).toBe(false)
    expect(context.aiModelConfigured).toBe(false)
  })
})
