import { BrowserWindow, ipcMain } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import log from 'electron-log/main'
import {
  IPC_CHANNELS,
  RELAY_MESSAGE_CHANNEL,
  RELAY_STATUS_CHANNEL,
  SYNC_PC_RECEIPT_CHANNEL,
  type DbAction,
  type IpcResult,
  type MediaControlAction,
  type SyncPcReceiptNotice,
} from '../shared/ipc'
import {
  validateRelayConfigUpdate,
  validateRelayDeviceToken,
  validateRelaySendMessageRequest,
  validateRelayServerUrl,
  type RelayConfigSaveResult,
  type RelayConfigUpdate,
  type RelayConfigView,
  type RelayConnectResult,
  type RelayEnvelope,
  type RelayErrorKind,
  type RelayInboundEvent,
  type RelayOutboundMessage,
  type RelaySendMessageRequest,
  type RelaySendMessageResult,
  type RelayState,
  type RelayStatus,
} from '../shared/relay'
import {
  SYNC_CAPABILITY,
  SYNC_EVENT_TYPES,
  syncDomainForDbAction,
  type SyncDomain,
  type SyncSnapshotPayload,
  type SyncReceiptPayload,
  type SyncChangedPayload,
} from '../shared/sync'
import { controlMedia } from './mediaSession'
import {
  dispatchRelayEnvelope,
  type RelaySyncEvent,
} from './relayDispatch'
import {
  getRelayConfigView as buildRelayConfigView,
  loadRelayConfigFromDisk,
  mergeRelayConfig,
  saveRelayConfigToDisk,
  type RelayStoredConfig,
  defaultRelayConfig,
} from './relayConfig'
import { RelayConnection } from './relayConnection'
import { createSyncService } from './syncService'

interface RelayLifecycleSnapshot {
  socketActive: boolean
  retrying: boolean
  pendingRequests: number
}

let storedConfig: RelayStoredConfig = defaultRelayConfig()
let initialized = false
let disposed = false
let latestRawStatus: RelayStatus | null = null
let latestErrorKind: RelayErrorKind | null = null
let lastLoggedState: RelayState | 'none' = 'none'
let lastLoggedErrorKind: RelayErrorKind | null = null
let ipcRegistered = false
let syncWriteChain: Promise<void> = Promise.resolve()
const syncService = createSyncService()

const connection = new RelayConnection({
  getConfig: () => ({
    serverUrl: storedConfig.serverUrl,
    deviceToken: storedConfig.deviceToken,
  }),
  onStatus: handleConnectionStatus,
  onEnvelope: handleEnvelope,
})

function isRelayConfigured(): boolean {
  return storedConfig.serverUrl.length > 0 && storedConfig.deviceToken.length > 0
}

function relayOrigin(url: string): string | null {
  if (url.length === 0) {
    return null
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return null
    }
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}

function buildPublicStatus(raw: RelayStatus): RelayStatus {
  const status: RelayStatus = { ...raw }
  const localName = storedConfig.deviceName.trim()
  if (localName.length > 0) {
    status.deviceName = localName
  } else if (raw.deviceName === undefined) {
    delete status.deviceName
  }
  if (!isRelayConfigured() && raw.state === 'disconnected') {
    status.state = 'disabled'
  }
  return status
}

function broadcastRelayStatus(status: RelayStatus): void {
  if (disposed) {
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RELAY_STATUS_CHANNEL, status)
    } catch {
      // Window may be closing while the last status is delivered.
    }
  }
}

function logRelayStatus(
  raw: RelayStatus,
  errorKind: RelayErrorKind | null,
): void {
  if (raw.state === lastLoggedState && errorKind === lastLoggedErrorKind) {
    return
  }
  const fields: Record<string, string | number> = {
    fromState: lastLoggedState,
    toState: raw.state,
    errorCode: errorKind ?? 'none',
  }
  if (raw.retryCount !== undefined) {
    fields['retryCount'] = raw.retryCount
  }
  if (raw.deviceId !== undefined) {
    fields['deviceId'] = raw.deviceId
  }
  const origin = relayOrigin(storedConfig.serverUrl)
  if (origin !== null) {
    fields['origin'] = origin
  }
  lastLoggedState = raw.state
  lastLoggedErrorKind = errorKind
  log.info('[relay] state', fields)
}

function applyRawStatus(
  raw: RelayStatus,
  errorKind: RelayErrorKind | null,
): void {
  latestRawStatus = raw
  latestErrorKind = errorKind
  logRelayStatus(raw, errorKind)
  broadcastRelayStatus(buildPublicStatus(raw))
}

function refreshPublicStatus(): void {
  if (latestRawStatus === null) {
    return
  }
  broadcastRelayStatus(buildPublicStatus(latestRawStatus))
}

function handleConnectionStatus(
  raw: RelayStatus,
  errorKind: RelayErrorKind | null,
): void {
  if (disposed) {
    return
  }
  applyRawStatus(raw, errorKind)
}

function broadcastRelayMessage(event: RelayInboundEvent): void {
  if (disposed) {
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RELAY_MESSAGE_CHANNEL, event)
    } catch {
      // Window may be closing while the last event is delivered.
    }
  }
}

function broadcastSyncPcReceipt(notice: SyncPcReceiptNotice): void {
  if (disposed) {
    return
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(SYNC_PC_RECEIPT_CHANNEL, notice)
    } catch {
      // Window may be closing while the last receipt is delivered.
    }
  }
}

async function sendSyncSnapshot(
  deviceId: string,
  snapshot: SyncSnapshotPayload,
): Promise<void> {
  if (disposed) {
    return
  }
  await connection
    .sendMessage({
      toDeviceId: deviceId,
      type: SYNC_EVENT_TYPES.snapshot,
      capability: SYNC_CAPABILITY,
      payload: snapshot,
    })
    .catch(() => undefined)
}

async function sendSyncReceipt(
  deviceId: string,
  receipt: SyncReceiptPayload,
): Promise<void> {
  if (disposed) {
    return
  }
  await connection
    .sendMessage({
      toDeviceId: deviceId,
      type: SYNC_EVENT_TYPES.receipt,
      capability: SYNC_CAPABILITY,
      payload: receipt,
    })
    .catch(() => undefined)
}

async function broadcastSyncChanged(domain: SyncDomain): Promise<void> {
  if (disposed) {
    return
  }
  const payload: SyncChangedPayload = { domain, at: Date.now() }
  await connection
    .sendMessage({
      toDeviceId: 'broadcast',
      type: SYNC_EVENT_TYPES.changed,
      capability: SYNC_CAPABILITY,
      payload,
    })
    .catch(() => undefined)
}

/**
 * PC 本地（IPC / AI 动作 / 命令）写库成功后触发。
 * 只发送 domain 变更提示，不携带实体内容或删除标记；服务器会排除 PC 自身。
 */
export function notifyRelaySyncDbChange(
  action: DbAction,
  result: IpcResult,
): void {
  if (!result.ok || disposed) {
    return
  }
  const domain = syncDomainForDbAction(action)
  if (domain === null) {
    return
  }
  void broadcastSyncChanged(domain)
}

function handleSyncPull(event: RelaySyncEvent): void {
  const snapshot = syncService.handlePull(event.eventId, event.payload)
  void sendSyncSnapshot(event.deviceId, snapshot)
}

async function handleSyncWrite(event: RelaySyncEvent): Promise<void> {
  const outcome = syncService.handleWrite(event.eventId, event.payload)
  if (outcome.pcNotice !== null) {
    broadcastSyncPcReceipt(outcome.pcNotice)
  }
  await sendSyncReceipt(event.deviceId, outcome.receipt)
  if (outcome.changedDomain !== null) {
    await broadcastSyncChanged(outcome.changedDomain)
  }
}

function handleSyncEvent(event: RelaySyncEvent): void {
  if (disposed) {
    return
  }
  if (event.type === SYNC_EVENT_TYPES.pull) {
    handleSyncPull(event)
    return
  }
  if (event.type === SYNC_EVENT_TYPES.write) {
    syncWriteChain = syncWriteChain
      .then(() => handleSyncWrite(event))
      .catch(() => undefined)
  }
}

function sendMediaStatus(
  event: { eventId: string; deviceId: string; action: MediaControlAction },
  result: { ok: boolean; message: string },
): void {
  if (disposed) {
    return
  }
  const outbound: RelayOutboundMessage = {
    toDeviceId: event.deviceId,
    type: 'media.status',
    capability: 'media',
    payload: {
      ok: result.ok,
      action: event.action,
      message: result.message,
      replyTo: event.eventId,
    },
  }
  void connection.sendMessage(outbound).catch(() => undefined)
}

function handleEnvelope(envelope: RelayEnvelope): void {
  if (disposed) {
    return
  }
  dispatchRelayEnvelope(envelope, {
    onChat: (event) => {
      broadcastRelayMessage(event)
    },
    onMotion: (event) => {
      broadcastRelayMessage(event)
    },
    onMedia: (event) => {
      void controlMedia(event.action)
        .then((result) => {
          sendMediaStatus(event, result)
        })
        .catch(() => {
          sendMediaStatus(event, { ok: false, message: '媒体控制失败' })
        })
    },
    onSync: (event) => {
      handleSyncEvent(event)
    },
    onPassthrough: (event) => {
      broadcastRelayMessage(event)
    },
  })
}

export function initRelayFromDisk(): void {
  if (initialized || disposed) {
    return
  }
  initialized = true
  storedConfig = loadRelayConfigFromDisk()

  const serverResult = validateRelayServerUrl(storedConfig.serverUrl)
  const tokenResult = validateRelayDeviceToken(storedConfig.deviceToken)
  if (storedConfig.serverUrl.length > 0 && !serverResult.ok) {
    applyRawStatus(
      { state: 'error', lastError: '服务器地址格式无效' },
      'invalid_config',
    )
    return
  }
  if (storedConfig.deviceToken.length > 0 && !tokenResult.ok) {
    applyRawStatus(
      { state: 'error', lastError: '设备 Token 格式无效' },
      'invalid_config',
    )
    return
  }
  if (!isRelayConfigured()) {
    applyRawStatus({ state: 'disabled' }, null)
    return
  }
  if (!storedConfig.autoConnect) {
    applyRawStatus({ state: 'disconnected' }, null)
    return
  }
  connection.start()
}

function ensureInitialized(): void {
  if (!initialized && !disposed) {
    initRelayFromDisk()
  }
}

export function getRelayConfigView(): RelayConfigView {
  ensureInitialized()
  return buildRelayConfigView(storedConfig)
}

function initialDisposedStatus(): RelayStatus {
  return { state: isRelayConfigured() ? 'disconnected' : 'disabled' }
}

export function getRelayStatus(): RelayStatus {
  if (disposed) {
    return initialDisposedStatus()
  }
  ensureInitialized()
  if (latestRawStatus === null) {
    return { state: isRelayConfigured() ? 'disconnected' : 'disabled' }
  }
  return buildPublicStatus(latestRawStatus)
}

export function setRelayConfig(
  update: RelayConfigUpdate,
): RelayConfigSaveResult {
  ensureInitialized()
  if (disposed) {
    return { ok: false, message: '应用正在退出' }
  }
  const previous = storedConfig
  const next = mergeRelayConfig(previous, update)

  const serverResult = validateRelayServerUrl(next.serverUrl)
  const tokenResult = validateRelayDeviceToken(next.deviceToken)
  if (!serverResult.ok || !tokenResult.ok) {
    return { ok: false, message: '服务器地址或 Token 配置无效' }
  }
  const complete = next.serverUrl.length > 0 && next.deviceToken.length > 0
  const credentialsChanged =
    previous.serverUrl !== next.serverUrl ||
    previous.deviceToken !== next.deviceToken
  const clearTokenRequested =
    update.clearDeviceToken === true && next.deviceToken.length === 0
  const autoConnectTurnedOn =
    previous.autoConnect !== true && next.autoConnect === true

  try {
    saveRelayConfigToDisk(next)
  } catch {
    return { ok: false, message: '保存中继配置失败，请稍后重试' }
  }
  storedConfig = next

  let message = '已保存'
  if (clearTokenRequested) {
    connection.stop()
    message = 'Token 已清除'
  } else if (credentialsChanged) {
    connection.stop()
    if (complete && next.autoConnect) {
      connection.start()
      message = '已保存，正在连接'
    } else if (!complete) {
      message = '已保存；服务器地址或 Token 未配置'
    } else {
      message = '已保存，可点击测试并连接'
    }
  } else if (autoConnectTurnedOn) {
    if (complete) {
      connection.start()
      message = '已保存，正在连接'
    } else {
      message = '已保存；服务器地址或 Token 未配置'
    }
  } else if (update.deviceName !== undefined) {
    refreshPublicStatus()
    message = '设备名已更新'
  } else if (update.autoConnect === false) {
    refreshPublicStatus()
    message = '已保存，自动连接已关闭'
  } else {
    refreshPublicStatus()
  }

  return {
    ok: true,
    message,
    config: buildRelayConfigView(next),
  }
}

export function connectRelay(): RelayConnectResult {
  ensureInitialized()
  const status = getRelayStatus()
  if (disposed) {
    return { ok: false, message: '应用正在退出', status }
  }
  const serverResult = validateRelayServerUrl(storedConfig.serverUrl)
  const tokenResult = validateRelayDeviceToken(storedConfig.deviceToken)
  if (
    storedConfig.serverUrl.length === 0 ||
    storedConfig.deviceToken.length === 0
  ) {
    return {
      ok: false,
      message: '请先配置服务器地址和 Token',
      status,
    }
  }
  if (!serverResult.ok || !tokenResult.ok) {
    applyRawStatus(
      { state: 'error', lastError: '服务器地址或 Token 配置无效' },
      'invalid_config',
    )
    return {
      ok: false,
      message: '服务器地址或 Token 配置无效',
      status: getRelayStatus(),
    }
  }
  if (status.state === 'registered') {
    return { ok: true, message: '已连接', status }
  }
  if (status.state === 'connecting' || status.state === 'connected') {
    return { ok: true, message: '正在连接', status }
  }
  connection.start()
  return { ok: true, message: '正在连接', status: getRelayStatus() }
}

export function disconnectRelay(): RelayStatus {
  ensureInitialized()
  if (disposed) {
    return initialDisposedStatus()
  }
  connection.stop()
  return getRelayStatus()
}

export function sendRelayMessage(
  request: RelaySendMessageRequest,
): Promise<RelaySendMessageResult> {
  if (disposed) {
    return Promise.reject(new Error('中继连接正在关闭'))
  }
  return connection.sendMessage(request)
}

export function isRelayDisposed(): boolean {
  return disposed
}

export function getRelayHealthProbe(): {
  configured: boolean
  state: RelayState
  errorKind: RelayErrorKind | null
  serverUrl: string | null
  deviceName: string | null
} {
  ensureInitialized()
  const status = getRelayStatus()
  return {
    configured: isRelayConfigured(),
    state: status.state,
    errorKind: disposed ? null : latestErrorKind,
    serverUrl:
      storedConfig.serverUrl.length > 0 ? storedConfig.serverUrl : null,
    deviceName: status.deviceName ?? null,
  }
}

export function getRelayRuntimeSnapshot(): {
  configured: boolean
  connected: boolean
} {
  const status = getRelayStatus()
  return {
    configured: isRelayConfigured(),
    connected: status.state === 'registered',
  }
}

export function getRelayDiagnosticsFlags(): {
  relayServerUrlConfigured: boolean
  relayDeviceTokenConfigured: boolean
} {
  ensureInitialized()
  return {
    relayServerUrlConfigured: storedConfig.serverUrl.length > 0,
    relayDeviceTokenConfigured: storedConfig.deviceToken.length > 0,
  }
}

export function getRelayTokenForRedaction(): string | null {
  ensureInitialized()
  return storedConfig.deviceToken.length > 0
    ? storedConfig.deviceToken
    : null
}

export function getRelayLifecycleSnapshot(): RelayLifecycleSnapshot {
  return connection.getLifecycleSnapshot()
}

/**
 * 退出清理：幂等、不抛错。重复调用直接返回。
 * connection.dispose 会拒绝所有未完成的 relay:send-message Promise。
 */
export function disposeRelayClient(): void {
  if (disposed) {
    return
  }
  disposed = true
  try {
    connection.dispose()
  } catch {
    // Quit cleanup must never throw.
  }
  latestRawStatus = initialDisposedStatus()
  latestErrorKind = null
}

export function registerRelayIpcHandlers(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.relayGetConfig, () => getRelayConfigView())
  ipcMain.handle(
    IPC_CHANNELS.relaySetConfig,
    (_event: IpcMainInvokeEvent, raw: unknown) => {
      const parsed = validateRelayConfigUpdate(raw)
      if (!parsed.ok) {
        return { ok: false, message: parsed.message }
      }
      return setRelayConfig(parsed.value)
    },
  )
  ipcMain.handle(IPC_CHANNELS.relayGetStatus, () => getRelayStatus())
  ipcMain.handle(IPC_CHANNELS.relayConnect, () => connectRelay())
  ipcMain.handle(IPC_CHANNELS.relayDisconnect, () => disconnectRelay())
  ipcMain.handle(
    IPC_CHANNELS.relaySendMessage,
    (_event: IpcMainInvokeEvent, raw: unknown) => {
      const parsed = validateRelaySendMessageRequest(raw)
      if (!parsed.ok) {
        return { ok: false, message: parsed.message }
      }
      if (disposed) {
        return { ok: false, message: '应用正在退出' }
      }
      return sendRelayMessage(parsed.value)
    },
  )
}
