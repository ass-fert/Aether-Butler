import {
  loadSecureConfig,
  saveSecureConfig,
} from './secureStore'
import {
  MAX_RELAY_DEVICE_NAME_LENGTH,
  type RelayConfigUpdate,
  type RelayConfigView,
} from '../shared/relay'

/**
 * 中继客户端配置，整份写入 secureStore 的安全信封。
 * 仅主进程持有 deviceToken；渲染层只拿 RelayConfigView。
 */
export interface RelayStoredConfig {
  serverUrl: string
  deviceToken: string
  deviceName: string
  autoConnect: boolean
}

const CONFIG_FILE_NAME = 'relay-config.json'

export function defaultRelayConfig(): RelayStoredConfig {
  return {
    serverUrl: '',
    deviceToken: '',
    deviceName: '',
    autoConnect: false,
  }
}

export function loadRelayConfigFromDisk(): RelayStoredConfig {
  const raw = loadSecureConfig(CONFIG_FILE_NAME)
  const fallback = defaultRelayConfig()
  if (raw === null) {
    return fallback
  }
  return {
    serverUrl: typeof raw['serverUrl'] === 'string' ? raw['serverUrl'].trim() : '',
    deviceToken:
      typeof raw['deviceToken'] === 'string' ? raw['deviceToken'].trim() : '',
    deviceName:
      typeof raw['deviceName'] === 'string'
        ? raw['deviceName'].trim().slice(0, MAX_RELAY_DEVICE_NAME_LENGTH)
        : '',
    autoConnect: raw['autoConnect'] === true,
  }
}

export function saveRelayConfigToDisk(config: RelayStoredConfig): void {
  saveSecureConfig(CONFIG_FILE_NAME, config)
}

export function mergeRelayConfig(
  current: RelayStoredConfig,
  update: RelayConfigUpdate,
): RelayStoredConfig {
  const next: RelayStoredConfig = { ...current }
  if (update.serverUrl !== undefined) {
    next.serverUrl = update.serverUrl
  }
  if (update.deviceName !== undefined) {
    next.deviceName = update.deviceName
  }
  if (update.autoConnect !== undefined) {
    next.autoConnect = update.autoConnect
  }
  if (update.clearDeviceToken === true) {
    next.deviceToken = ''
  } else if (
    update.deviceToken !== undefined &&
    update.deviceToken.length > 0
  ) {
    next.deviceToken = update.deviceToken
  }
  return next
}

export function getRelayConfigView(config: RelayStoredConfig): RelayConfigView {
  return {
    serverUrl: config.serverUrl,
    deviceTokenConfigured: config.deviceToken.length > 0,
    deviceName: config.deviceName,
    autoConnect: config.autoConnect,
  }
}
