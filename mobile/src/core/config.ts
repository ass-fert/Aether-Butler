export interface LanConfig {
  baseUrl: string
  token: string
}

export interface RelayMobileConfig {
  serverUrl: string
  deviceToken: string
  pcDeviceId: string
}

export interface MobileConfig {
  lan?: LanConfig
  relay?: RelayMobileConfig
}

export function hasLanConfig(config: MobileConfig | null | undefined): config is MobileConfig & {
  lan: LanConfig
} {
  return (
    config !== null &&
    config !== undefined &&
    config.lan !== undefined &&
    config.lan.baseUrl.trim().length > 0 &&
    config.lan.token.trim().length > 0
  )
}

export function hasRelayConfig(config: MobileConfig | null | undefined): config is MobileConfig & {
  relay: RelayMobileConfig
} {
  return (
    config !== null &&
    config !== undefined &&
    config.relay !== undefined &&
    config.relay.serverUrl.trim().length > 0 &&
    config.relay.deviceToken.trim().length > 0
  )
}

export function emptyConfig(): MobileConfig {
  return {}
}
