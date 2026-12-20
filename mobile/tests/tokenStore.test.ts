import { describe, expect, it } from 'vitest'
import { LocalStorageTokenStore } from '../src/storage/localStorageTokenStore'
import {
  SETTINGS_STORAGE_KEY,
  composeMobileConfig,
  defaultMobileSettings,
  loadStoredSettings,
  saveStoredSettings,
} from '../src/storage/settingsStore'
import {
  TOKEN_STORAGE_KEYS,
  type StorageLike,
  type TokenStore,
} from '../src/storage/tokenStore'

class FakeStorage implements StorageLike {
  readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }
}

describe('mobile TokenStore / settings', () => {
  it('Token 键名固定；读写、单删、全删都只操作两个 Token 键', () => {
    const storage = new FakeStorage()
    const store = new LocalStorageTokenStore(storage)
    expect(TOKEN_STORAGE_KEYS).toEqual({
      lan: 'ai-butler.mobile.token.lan',
      relay: 'ai-butler.mobile.token.relay',
    })
    store.set('lan', ' 123456 ')
    store.set('relay', ' relay-token ')
    expect(store.get('lan')).toBe('123456')
    expect(store.get('relay')).toBe('relay-token')
    expect([...storage.values.keys()].sort()).toEqual([
      'ai-butler.mobile.token.lan',
      'ai-butler.mobile.token.relay',
    ])

    store.clear('lan')
    expect(store.get('lan')).toBeNull()
    expect(store.get('relay')).toBe('relay-token')
    store.clearAll()
    expect(store.get('relay')).toBeNull()
    expect(storage.values.size).toBe(0)
  })

  it('空 Token 写入等同清除，不留下空字符串', () => {
    const storage = new FakeStorage()
    const store = new LocalStorageTokenStore(storage)
    store.set('relay', 'abc')
    store.set('relay', '   ')
    expect(store.get('relay')).toBeNull()
    expect(storage.values.size).toBe(0)
  })

  it('非敏感设置不含 Token；composeMobileConfig 从 TokenStore 读取凭据', () => {
    const storage = new FakeStorage()
    const store = new LocalStorageTokenStore(storage)
    saveStoredSettings(storage, {
      lanBaseUrl: 'http://192.168.1.10:8080',
      relayServerUrl: 'wss://relay.example.com',
      relayPcDeviceId: 'pc-device-1',
    })
    store.set('lan', '123456')
    store.set('relay', 'relay-token')

    const raw = storage.getItem(SETTINGS_STORAGE_KEY) ?? ''
    expect(raw).not.toContain('123456')
    expect(raw).not.toContain('relay-token')
    expect(raw.toLowerCase()).not.toContain('apikey')
    expect(raw.toLowerCase()).not.toContain('api_key')

    expect(loadStoredSettings(storage)).toEqual({
      lanBaseUrl: 'http://192.168.1.10:8080',
      relayServerUrl: 'wss://relay.example.com',
      relayPcDeviceId: 'pc-device-1',
    })
    expect(composeMobileConfig(loadStoredSettings(storage), store)).toEqual({
      lan: { baseUrl: 'http://192.168.1.10:8080', token: '123456' },
      relay: {
        serverUrl: 'wss://relay.example.com',
        deviceToken: 'relay-token',
        pcDeviceId: 'pc-device-1',
      },
    })
    expect(defaultMobileSettings()).toEqual({
      lanBaseUrl: '',
      relayServerUrl: '',
      relayPcDeviceId: '',
    })
  })

  it('TokenStore 不提供 API Key 存储入口，任何键名都不包含 apiKey', () => {
    const storage = new FakeStorage()
    const store: TokenStore = new LocalStorageTokenStore(storage)
    store.set('lan', '123456')
    store.set('relay', 'relay-token')
    const keys = [...storage.values.keys()]
    expect(keys).toEqual([
      'ai-butler.mobile.token.lan',
      'ai-butler.mobile.token.relay',
    ])
    expect(keys.some((key) => /api[-_]?key/i.test(key))).toBe(false)
  })
})
