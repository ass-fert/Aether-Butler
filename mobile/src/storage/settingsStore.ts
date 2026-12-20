import type { MobileConfig } from '../core/config'
import type { StorageLike, TokenKind, TokenStore } from './tokenStore'

export const SETTINGS_STORAGE_KEY = 'ai-butler.mobile.settings'

export interface StoredMobileSettings {
  lanBaseUrl: string
  relayServerUrl: string
  relayPcDeviceId: string
}

export function defaultMobileSettings(): StoredMobileSettings {
  return {
    lanBaseUrl: '',
    relayServerUrl: '',
    relayPcDeviceId: '',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function loadStoredSettings(storage: StorageLike): StoredMobileSettings {
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY)
    if (raw === null) {
      return defaultMobileSettings()
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return defaultMobileSettings()
    }
    return {
      lanBaseUrl: typeof parsed['lanBaseUrl'] === 'string' ? parsed['lanBaseUrl'] : '',
      relayServerUrl:
        typeof parsed['relayServerUrl'] === 'string' ? parsed['relayServerUrl'] : '',
      relayPcDeviceId:
        typeof parsed['relayPcDeviceId'] === 'string' ? parsed['relayPcDeviceId'] : '',
    }
  } catch {
    return defaultMobileSettings()
  }
}

export function saveStoredSettings(
  storage: StorageLike,
  settings: StoredMobileSettings,
): void {
  storage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify({
      lanBaseUrl: settings.lanBaseUrl,
      relayServerUrl: settings.relayServerUrl,
      relayPcDeviceId: settings.relayPcDeviceId,
    }),
  )
}

export function composeMobileConfig(
  settings: StoredMobileSettings,
  tokens: TokenStore,
): MobileConfig {
  const lanToken = tokens.get('lan')
  const relayToken = tokens.get('relay')
  return {
    ...(settings.lanBaseUrl.trim().length > 0 && lanToken !== null
      ? {
          lan: {
            baseUrl: settings.lanBaseUrl.trim(),
            token: lanToken,
          },
        }
      : {}),
    ...(settings.relayServerUrl.trim().length > 0 && relayToken !== null
      ? {
          relay: {
            serverUrl: settings.relayServerUrl.trim(),
            deviceToken: relayToken,
            pcDeviceId: settings.relayPcDeviceId.trim(),
          },
        }
      : {}),
  }
}

export function readTokenForConfig(
  tokens: TokenStore,
  kind: TokenKind,
): string | null {
  return tokens.get(kind)
}
