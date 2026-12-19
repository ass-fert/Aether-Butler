import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  lastFileName: '',
  lastSaved: null as Record<string, unknown> | null,
}))

vi.mock('../../electron/secureStore', () => ({
  loadSecureConfig: vi.fn(() => mockState.stored),
  saveSecureConfig: vi.fn(
    (fileName: string, data: Record<string, unknown>) => {
      mockState.lastFileName = fileName
      mockState.lastSaved = data
    },
  ),
  clearSecureConfig: vi.fn(),
}))

import {
  defaultRelayConfig,
  getRelayConfigView,
  loadRelayConfigFromDisk,
  mergeRelayConfig,
  saveRelayConfigToDisk,
} from '../../electron/relayConfig'

beforeEach(() => {
  mockState.stored = null
  mockState.lastFileName = ''
  mockState.lastSaved = null
})

describe('relayConfig', () => {
  it('无文件时返回默认配置（autoConnect=false，Token 为空）', () => {
    expect(loadRelayConfigFromDisk()).toEqual(defaultRelayConfig())
    expect(loadRelayConfigFromDisk()).toEqual({
      serverUrl: '',
      deviceToken: '',
      deviceName: '',
      autoConnect: false,
    })
  })

  it('读取已有文件时做类型限制与 trim', () => {
    mockState.stored = {
      serverUrl: '  wss://relay.example.com  ',
      deviceToken: '  pc-token  ',
      deviceName: '  My PC  ',
      autoConnect: true,
    }
    expect(loadRelayConfigFromDisk()).toEqual({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'pc-token',
      deviceName: 'My PC',
      autoConnect: true,
    })
  })

  it('合并配置：空 Token 沿用旧值，非空替换，clearDeviceToken 清除', () => {
    const base = {
      serverUrl: 'wss://old.example.com',
      deviceToken: 'old-token',
      deviceName: 'Old PC',
      autoConnect: false,
    }
    expect(mergeRelayConfig(base, { deviceToken: '' })).toMatchObject({
      deviceToken: 'old-token',
    })
    expect(mergeRelayConfig(base, { deviceToken: 'new-token' })).toMatchObject({
      deviceToken: 'new-token',
    })
    expect(
      mergeRelayConfig(base, {
        clearDeviceToken: true,
        deviceName: 'New PC',
        autoConnect: true,
      }),
    ).toEqual({
      serverUrl: 'wss://old.example.com',
      deviceToken: '',
      deviceName: 'New PC',
      autoConnect: true,
    })
    expect(mergeRelayConfig(base, { serverUrl: 'wss://new.example.com' })).toMatchObject({
      serverUrl: 'wss://new.example.com',
    })
  })

  it('视图只返回 deviceTokenConfigured，不返回 Token 原值', () => {
    const view = getRelayConfigView({
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'pc-secret-token',
      deviceName: '',
      autoConnect: true,
    })
    expect(view).toEqual({
      serverUrl: 'wss://relay.example.com',
      deviceTokenConfigured: true,
      deviceName: '',
      autoConnect: true,
    })
    expect(JSON.stringify(view)).not.toContain('pc-secret-token')
  })

  it('保存写入 relay-config.json 安全信封', () => {
    const config = {
      serverUrl: 'wss://relay.example.com',
      deviceToken: 'pc-secret-token',
      deviceName: 'My PC',
      autoConnect: true,
    }
    saveRelayConfigToDisk(config)
    expect(mockState.lastFileName).toBe('relay-config.json')
    expect(mockState.lastSaved).toEqual(config)
  })
})
