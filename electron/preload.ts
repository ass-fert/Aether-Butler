import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import {
  DEFAULT_DESKTOP_SETTINGS,
  AI_STREAM_CHUNK_CHANNEL,
  FOCUS_ENDED_CHANNEL,
  HEARTBEAT_CHANNEL,
  IPC_CHANNELS,
  LAN_MESSAGE_CHANNEL,
  LAN_STATUS_CHANNEL,
  MEDIA_CHANGED_CHANNEL,
  MQTT_STATUS_CHANNEL,
  PLUGIN_EVENT_CHANNEL,
  QUICK_INPUT_OPEN_CHANNEL,
  RELAY_MESSAGE_CHANNEL,
  RELAY_STATUS_CHANNEL,
  REMINDER_MISSED_CHANNEL,
  REMINDER_TRIGGERED_CHANNEL,
  SILENT_MODE_TOGGLE_CHANNEL,
  SYNC_PC_RECEIPT_CHANNEL,
  SYSTEM_CHANNELS,
  UPDATE_STATUS_CHANNEL,
  WEATHER_CONDITIONS,
  type AiChatPayload,
  type AiChatResult,
  type AiKeyOperationResult,
  type AiKeyStatusResult,
  type AiStreamChunkPayload,
  type FocusCancelResult,
  type FocusEndedPayload,
  type FocusStartResult,
  type AppInfo,
  type ButlerApi,
  type CategoryExpenseTotal,
  type DailyExpenseTotal,
  type DbAction,
  type DbStatus,
  type DesktopApplyResult,
  type DesktopRuntimeState,
  type DesktopSettings,
  type HeartbeatTrigger,
  type HeartbeatTriggerType,
  type IpcResult,
  type LogExportResult,
  type LanClientMessage,
  type LanMessageEnvelope,
  type LanRemoteStatus,
  type LanServerMessage,
  type MailResult,
  type MailSendPayload,
  type MediaControlAction,
  type MediaControlResult,
  type MediaInfo,
  type MediaPlaybackStatus,
  type MediaSelection,
  type ModelDescriptor,
  type ModelEntry,
  type ModelExpressionOption,
  type ModelImportResult,
  type ModelMotionOption,
  type MqttConfig,
  type MqttResult,
  type MqttStatus,
  type PluginDispatchResult,
  type PluginEmitPayload,
  type PluginEventName,
  type PluginHookResult,
  type PluginInfo,
  type PluginListResult,
  type PluginToggleResult,
  type ProactivitySyncPayload,
  type ReminderMissedItem,
  type ReminderMissedPayload,
  type ReminderTriggeredPayload,
  type RendererLogLevel,
  type RendererLogPayload,
  type SmtpConfig,
  type SyncPcReceiptNotice,
  type UpdateActionResult,
  type UpdateCheckResult,
  type UpdateEvent,
  type UpdatePhase,
  type WeatherCondition,
  type WeatherResult,
  type VoiceModelInspection,
  type VoiceRuntimePaths,
} from '../shared/ipc'
import {
  normalizeRelayConfigSaveResult,
  normalizeRelayConfigView,
  normalizeRelayConnectResult,
  normalizeRelayInboundEvent,
  normalizeRelaySendMessageResult,
  normalizeRelayStatus,
  validateRelayConfigUpdate,
  validateRelaySendMessageRequest,
  type RelayConfigSaveResult,
  type RelayConfigUpdate,
  type RelayConfigView,
  type RelayConnectResult,
  type RelayInboundEvent,
  type RelaySendMessageRequest,
  type RelaySendMessageResult,
  type RelayStatus,
} from '../shared/relay'
import {
  isProactivityDenialReason,
  isProactivityKind,
  sanitizeProactiveConfig,
  type ProactivityDecision,
  type ProactivityKind,
} from '../shared/proactivity'
import {
  buildAiError,
  normalizeAiApiKey,
  normalizeAiChatPayload,
  normalizeAiChatResult,
  normalizeAiKeyOperationResult,
  normalizeAiKeyStatusResult,
  normalizeAiStreamChunkPayload,
} from '../shared/aiProtocol'
import {
  normalizeDiagnosticExportRequest,
  type DiagnosticExportRequest,
} from '../shared/diagnostics'
import {
  isHealthOpenDirTarget,
  normalizeHealthCapabilitiesResult,
  type HealthCapabilitiesResult,
  type HealthOpenDirTarget,
  type HealthRendererContext,
} from '../shared/health'

/**
 * Sprint 13：先挂官方离线语音桥。
 *
 * `@runanywhere/electron/preload` 是一个「有副作用」的模块 —— 它监听主进程投递的
 * MessagePort，然后用 contextBridge 把 `window.runanywhere`（llm / stt / vad /
 * models …）挂到页面主世界，并把 RPC 请求转发给 utility 进程里的原生运行时。
 *
 * 它自己会 require SDK 的模块（含 node:fs 的传递依赖），所以窗口必须是
 * sandbox: false —— 见 electron/main.ts 里 webPreferences 的注释。
 *
 * 这一行必须留在文件顶层：页面代码（以及下面我们自己的 exposeInMainWorld）
 * 执行时，window.runanywhere 必须已经存在。
 */
require('@runanywhere/electron/preload')

/**
 * sandbox: true 下 preload 只能 require('electron') 与极少数 polyfill，
 * 因此这里绝对不出现 fs / path / process 等 Node 能力。
 * 所有系统能力一律走 ipcRenderer.invoke，由主进程校验后执行。
 */

type Listener = () => void
type StatusListener = (status: MqttStatus) => void
type UpdateListener = (event: UpdateEvent) => void
type HeartbeatListener = (trigger: HeartbeatTrigger) => void
type MediaListener = (media: MediaInfo) => void
type PluginEventListener = (payload: PluginEmitPayload) => void
type AiStreamChunkListener = (payload: AiStreamChunkPayload) => void
type FocusEndedListener = (payload: FocusEndedPayload) => void
type ReminderTriggeredListener = (payload: ReminderTriggeredPayload) => void
type ReminderMissedListener = (payload: ReminderMissedPayload) => void

/** 每个通道只向 ipcRenderer 注册一次，内部用 Set 分发，避免重复挂载累积监听器 */
const sleepListeners = new Set<Listener>()
const wakeListeners = new Set<Listener>()
const mqttStatusListeners = new Set<StatusListener>()
const updateStatusListeners = new Set<UpdateListener>()
const heartbeatListeners = new Set<HeartbeatListener>()
const mediaListeners = new Set<MediaListener>()
const pluginEventListeners = new Set<PluginEventListener>()
const lanMessageListeners = new Set<(envelope: LanMessageEnvelope) => void>()
const lanStatusListeners = new Set<(status: LanRemoteStatus) => void>()
const relayMessageListeners = new Set<(event: RelayInboundEvent) => void>()
const relayStatusListeners = new Set<(status: RelayStatus) => void>()
const syncPcReceiptListeners = new Set<(notice: SyncPcReceiptNotice) => void>()
const aiStreamChunkListeners = new Set<AiStreamChunkListener>()
const focusEndedListeners = new Set<FocusEndedListener>()
const reminderTriggeredListeners = new Set<ReminderTriggeredListener>()
const reminderMissedListeners = new Set<ReminderMissedListener>()
const quickInputOpenListeners = new Set<Listener>()
const silentModeToggleListeners = new Set<Listener>()
const pendingReminderTriggered: ReminderTriggeredPayload[] = []
const pendingReminderMissed: ReminderMissedPayload[] = []
const REMINDER_EVENT_BUFFER_LIMIT = 50

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function notifyAll(listeners: Set<Listener>): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch (error: unknown) {
      // 单个渲染层回调抛错不能影响其它监听者
      console.error('[preload] 生命周期回调抛错:', toMessage(error))
    }
  }
}

function notifyStatus(status: MqttStatus): void {
  for (const listener of mqttStatusListeners) {
    try {
      listener(status)
    } catch (error: unknown) {
      console.error('[preload] MQTT 状态回调抛错:', toMessage(error))
    }
  }
}

function notifyUpdateStatus(event: UpdateEvent): void {
  for (const listener of updateStatusListeners) {
    try {
      listener(event)
    } catch (error: unknown) {
      console.error('[preload] 更新状态回调抛错:', toMessage(error))
    }
  }
}

function notifyHeartbeat(trigger: HeartbeatTrigger): void {
  for (const listener of heartbeatListeners) {
    try {
      listener(trigger)
    } catch (error: unknown) {
      console.error('[preload] 主动心跳回调抛错:', toMessage(error))
    }
  }
}

function notifyMedia(media: MediaInfo): void {
  for (const listener of mediaListeners) {
    try {
      listener(media)
    } catch (error: unknown) {
      console.error('[preload] 媒体状态回调抛错:', toMessage(error))
    }
  }
}

function notifyPluginEvent(payload: PluginEmitPayload): void {
  for (const listener of pluginEventListeners) {
    try {
      listener(payload)
    } catch (error: unknown) {
      console.error('[preload] 插件事件回调抛错:', toMessage(error))
    }
  }
}

function notifyLanMessage(envelope: LanMessageEnvelope): void {
  for (const listener of lanMessageListeners) {
    try {
      listener(envelope)
    } catch (error: unknown) {
      console.error('[preload] 局域网消息回调抛错:', toMessage(error))
    }
  }
}

function notifyLanStatus(status: LanRemoteStatus): void {
  for (const listener of lanStatusListeners) {
    try {
      listener(status)
    } catch (error: unknown) {
      console.error('[preload] 局域网状态回调抛错:', toMessage(error))
    }
  }
}

function notifyRelayMessage(event: RelayInboundEvent): void {
  for (const listener of relayMessageListeners) {
    try {
      listener(event)
    } catch (error: unknown) {
      console.error(
        '[preload] 中继消息回调抛错:',
        error instanceof Error ? error.name : 'unknown',
      )
    }
  }
}

function notifyRelayStatus(status: RelayStatus): void {
  for (const listener of relayStatusListeners) {
    try {
      listener(status)
    } catch (error: unknown) {
      console.error(
        '[preload] 中继状态回调抛错:',
        error instanceof Error ? error.name : 'unknown',
      )
    }
  }
}

function notifySyncPcReceipt(notice: SyncPcReceiptNotice): void {
  for (const listener of syncPcReceiptListeners) {
    try {
      listener(notice)
    } catch (error: unknown) {
      console.error('[preload] 同步回执回调抛错:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

function notifyAiStreamChunk(payload: AiStreamChunkPayload): void {
  for (const listener of aiStreamChunkListeners) {
    try {
      listener(payload)
    } catch (error: unknown) {
      // 不记录 chunk 内容，避免把模型/用户文本写进日志
      console.error('[preload] AI 流式回调抛错:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

function notifyFocusEnded(payload: FocusEndedPayload): void {
  for (const listener of focusEndedListeners) {
    try {
      listener(payload)
    } catch (error: unknown) {
      console.error('[preload] 专注结束回调抛错:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

function notifyReminderTriggered(payload: ReminderTriggeredPayload): void {
  if (reminderTriggeredListeners.size === 0) {
    if (pendingReminderTriggered.length >= REMINDER_EVENT_BUFFER_LIMIT) {
      pendingReminderTriggered.shift()
    }
    pendingReminderTriggered.push(payload)
    return
  }
  for (const listener of reminderTriggeredListeners) {
    try {
      listener(payload)
    } catch (error: unknown) {
      console.error('[preload] 提醒到点回调抛错:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

function notifyReminderMissed(payload: ReminderMissedPayload): void {
  if (reminderMissedListeners.size === 0) {
    if (pendingReminderMissed.length >= REMINDER_EVENT_BUFFER_LIMIT) {
      pendingReminderMissed.shift()
    }
    pendingReminderMissed.push(payload)
    return
  }
  for (const listener of reminderMissedListeners) {
    try {
      listener(payload)
    } catch (error: unknown) {
      console.error('[preload] 错过提醒回调抛错:', error instanceof Error ? error.name : 'unknown')
    }
  }
}

const handleSleep: (event: IpcRendererEvent) => void = () => {
  notifyAll(sleepListeners)
}

const handleWake: (event: IpcRendererEvent) => void = () => {
  notifyAll(wakeListeners)
}

const handleMqttStatus: (event: IpcRendererEvent, status: MqttStatus) => void = (_event, status) => {
  notifyStatus(status)
}

const handleUpdateStatus: (event: IpcRendererEvent, update: UpdateEvent) => void = (
  _event,
  update,
) => {
  notifyUpdateStatus(normalizeUpdateEvent(update))
}

const handleHeartbeat: (event: IpcRendererEvent, trigger: unknown) => void = (
  _event,
  trigger,
) => {
  const normalized = normalizeHeartbeatTrigger(trigger)
  if (normalized !== null) {
    notifyHeartbeat(normalized)
  }
}

const handleMediaChanged: (event: IpcRendererEvent, media: unknown) => void = (
  _event,
  media,
) => {
  notifyMedia(normalizeMediaInfo(media))
}

const handlePluginEvent: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  if (!isRecord(payload)) {
    return
  }
  const eventName = payload['event']
  if (typeof eventName !== 'string' || eventName.length === 0) {
    return
  }
  notifyPluginEvent({ event: eventName.slice(0, 80), data: payload['data'] })
}

const handleLanMessage: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const envelope = normalizeLanEnvelope(payload)
  if (envelope !== null) {
    notifyLanMessage(envelope)
  }
}

const handleLanStatus: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  notifyLanStatus(normalizeLanStatus(payload))
}

const handleRelayMessage: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const event = normalizeRelayInboundEvent(payload)
  if (event !== null) {
    notifyRelayMessage(event)
  }
}

const handleRelayStatus: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  notifyRelayStatus(normalizeRelayStatus(payload))
}

const handleSyncPcReceipt: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return
  }
  const record = payload as Record<string, unknown>
  const summary = record['summary']
  const at = record['at']
  if (typeof summary !== 'string' || summary.length === 0 || typeof at !== 'number') {
    return
  }
  notifySyncPcReceipt({ summary, at })
}

const handleAiStreamChunk: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const normalized = normalizeAiStreamChunkPayload(payload)
  if (normalized !== null) {
    notifyAiStreamChunk(normalized)
  }
}

const handleFocusEnded: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const normalized = normalizeFocusEndedPayload(payload)
  if (normalized !== null) {
    notifyFocusEnded(normalized)
  }
}

const handleReminderTriggered: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const normalized = normalizeReminderTriggeredPayload(payload)
  if (normalized !== null) {
    notifyReminderTriggered(normalized)
  }
}

const handleReminderMissed: (event: IpcRendererEvent, payload: unknown) => void = (
  _event,
  payload,
) => {
  const normalized = normalizeReminderMissedPayload(payload)
  if (normalized !== null) {
    notifyReminderMissed(normalized)
  }
}

ipcRenderer.on(SYSTEM_CHANNELS.sleep, handleSleep)
ipcRenderer.on(SYSTEM_CHANNELS.wake, handleWake)
ipcRenderer.on(MQTT_STATUS_CHANNEL, handleMqttStatus)
ipcRenderer.on(UPDATE_STATUS_CHANNEL, handleUpdateStatus)
ipcRenderer.on(HEARTBEAT_CHANNEL, handleHeartbeat)
ipcRenderer.on(MEDIA_CHANGED_CHANNEL, handleMediaChanged)
ipcRenderer.on(PLUGIN_EVENT_CHANNEL, handlePluginEvent)
ipcRenderer.on(LAN_MESSAGE_CHANNEL, handleLanMessage)
ipcRenderer.on(LAN_STATUS_CHANNEL, handleLanStatus)
ipcRenderer.on(RELAY_MESSAGE_CHANNEL, handleRelayMessage)
ipcRenderer.on(RELAY_STATUS_CHANNEL, handleRelayStatus)
ipcRenderer.on(SYNC_PC_RECEIPT_CHANNEL, handleSyncPcReceipt)
ipcRenderer.on(AI_STREAM_CHUNK_CHANNEL, handleAiStreamChunk)
ipcRenderer.on(FOCUS_ENDED_CHANNEL, handleFocusEnded)
ipcRenderer.on(REMINDER_TRIGGERED_CHANNEL, handleReminderTriggered)
ipcRenderer.on(REMINDER_MISSED_CHANNEL, handleReminderMissed)
ipcRenderer.on(QUICK_INPUT_OPEN_CHANNEL, () => {
  notifyAll(quickInputOpenListeners)
})
ipcRenderer.on(SILENT_MODE_TOGGLE_CHANNEL, () => {
  notifyAll(silentModeToggleListeners)
})

/** 注册监听：拒绝非函数入参，并返回可用于 useEffect 清理的取消函数 */
function subscribe<T>(target: Set<T>, callback: T, channel: string): () => void {
  if (typeof callback !== 'function') {
    throw new TypeError(`[preload] ${channel} 的监听器必须是函数`)
  }
  target.add(callback)
  return () => {
    target.delete(callback)
  }
}

function subscribeReminderTriggered(
  callback: (payload: ReminderTriggeredPayload) => void,
): () => void {
  if (typeof callback !== 'function') {
    throw new TypeError('[preload] reminder:triggered 的监听器必须是函数')
  }
  reminderTriggeredListeners.add(callback)
  if (pendingReminderTriggered.length > 0) {
    const buffered = pendingReminderTriggered.splice(0, pendingReminderTriggered.length)
    for (const payload of buffered) {
      try {
        callback(payload)
      } catch (error: unknown) {
        console.error('[preload] 提醒到点回调抛错:', error instanceof Error ? error.name : 'unknown')
      }
    }
  }
  return () => {
    reminderTriggeredListeners.delete(callback)
  }
}

function subscribeReminderMissed(callback: (payload: ReminderMissedPayload) => void): () => void {
  if (typeof callback !== 'function') {
    throw new TypeError('[preload] reminder:missed 的监听器必须是函数')
  }
  reminderMissedListeners.add(callback)
  if (pendingReminderMissed.length > 0) {
    const buffered = pendingReminderMissed.splice(0, pendingReminderMissed.length)
    for (const payload of buffered) {
      try {
        callback(payload)
      } catch (error: unknown) {
        console.error('[preload] 错过提醒回调抛错:', error instanceof Error ? error.name : 'unknown')
      }
    }
  }
  return () => {
    reminderMissedListeners.delete(callback)
  }
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`[preload] 参数 ${field} 必须是非空字符串`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMqttResult(value: unknown): value is MqttResult {
  if (!isRecord(value)) {
    return false
  }
  return typeof value['success'] === 'boolean' && typeof value['msg'] === 'string'
}

/** 主进程某条通道还没实现时的兜底，避免渲染层收到 undefined */
function toMqttResult(raw: unknown): MqttResult {
  return isMqttResult(raw) ? raw : { success: false, msg: '主进程返回了非预期的结果' }
}

function isIpcResult(value: unknown): value is IpcResult {
  if (!isRecord(value) || !('ok' in value)) {
    return false
  }
  const { ok } = value
  return typeof ok === 'boolean'
}

function normalizeResult(raw: unknown): IpcResult {
  return isIpcResult(raw) ? raw : { ok: true, data: raw }
}

function toMailResult(raw: unknown): MailResult {
  if (!isRecord(raw)) {
    return { success: false, msg: '主进程返回了非预期的结果' }
  }
  const success = raw['success']
  const msg = raw['msg']
  if (typeof success !== 'boolean' || typeof msg !== 'string') {
    return { success: false, msg: '主进程返回了非预期的结果' }
  }
  return { success, msg }
}

/** 邮件发送负载校验：subject / html 必填，to 可选 */
function validateMailPayload(input: unknown): MailSendPayload {
  if (!isRecord(input)) {
    throw new TypeError('[preload] 邮件负载必须是对象')
  }
  const subject = assertNonEmptyString(input['subject'], 'subject')
  const html = assertNonEmptyString(input['html'], 'html')
  const to = input['to']
  if (typeof to === 'string' && to.trim().length > 0) {
    return { subject, html, to }
  }
  return { subject, html }
}

/** SMTP 配置入参校验（pass 允许为空 / '***'） */
function validateSmtpConfig(input: unknown): SmtpConfig {
  if (!isRecord(input)) {
    throw new TypeError('[preload] SMTP 配置必须是对象')
  }
  const host = input['host']
  const port = input['port']
  const user = input['user']
  const pass = input['pass']
  const to = input['to']
  const secure = input['secure']
  if (
    typeof host !== 'string' ||
    typeof user !== 'string' ||
    typeof pass !== 'string' ||
    typeof to !== 'string' ||
    typeof secure !== 'boolean' ||
    typeof port !== 'number' ||
    !Number.isFinite(port)
  ) {
    throw new TypeError('[preload] SMTP 配置字段类型不正确')
  }
  return { host, port, user, pass, to, secure }
}

/** MQTT 配置入参校验：三个字段都必须是字符串（密码允许为空） */
function validateMqttConfig(input: unknown): MqttConfig {
  if (!isRecord(input)) {
    throw new TypeError('[preload] MQTT 配置必须是对象')
  }
  const brokerUrl = input['brokerUrl']
  const username = input['username']
  const password = input['password']
  if (typeof brokerUrl !== 'string' || typeof username !== 'string' || typeof password !== 'string') {
    throw new TypeError('[preload] MQTT 配置的 brokerUrl / username / password 必须是字符串')
  }
  return { brokerUrl, username, password }
}

const DB_ACTIONS: readonly DbAction[] = [
  'add_expense',
  'get_today_expenses',
  'add_task',
  'get_today_tasks',
  'delete_expense',
  'delete_task',
  'complete_task',
  'reopen_task',
  'add_reminder',
  'delete_reminder',
  'list_reminders',
  'mark_reminder_notified',
  'snooze_reminder',
  'list_recent_expenses',
  'list_tasks',
  'update_task',
]

function isDbAction(value: unknown): value is DbAction {
  if (typeof value !== 'string') {
    return false
  }
  return DB_ACTIONS.some((action) => action === value)
}

function asUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : []
}

function normalizeCategoryTotal(raw: unknown): CategoryExpenseTotal | null {
  if (!isRecord(raw)) {
    return null
  }
  const category = raw['category']
  const total = raw['total']
  if (typeof category !== 'string' || typeof total !== 'number' || !Number.isFinite(total)) {
    return null
  }
  return { category, total }
}

function normalizeDailyTotal(raw: unknown): DailyExpenseTotal | null {
  if (!isRecord(raw)) {
    return null
  }
  const date = raw['date']
  const total = raw['total']
  if (typeof date !== 'string' || typeof total !== 'number' || !Number.isFinite(total)) {
    return null
  }
  return { date, total }
}

function normalizeModelEntry(raw: unknown): ModelEntry | null {
  if (!isRecord(raw)) {
    return null
  }
  const pathValue = raw['path']
  const name = raw['name']
  const source = raw['source']
  if (typeof pathValue !== 'string' || pathValue.length === 0) {
    return null
  }
  if (typeof name !== 'string') {
    return null
  }
  if (source !== 'user' && source !== 'bundled') {
    return null
  }
  return { path: pathValue, name, source }
}

function normalizeMotionOption(raw: unknown): ModelMotionOption | null {
  if (!isRecord(raw)) {
    return null
  }
  const group = raw['group']
  const index = raw['index']
  const file = raw['file']
  if (typeof group !== 'string' || typeof file !== 'string') {
    return null
  }
  if (typeof index !== 'number' || !Number.isFinite(index)) {
    return null
  }
  return { group, index, file }
}

function normalizeExpressionOption(raw: unknown): ModelExpressionOption | null {
  if (!isRecord(raw)) {
    return null
  }
  const name = raw['name']
  const file = raw['file']
  if (typeof name !== 'string' || typeof file !== 'string') {
    return null
  }
  return { name, file }
}

function normalizeDescriptor(raw: unknown): ModelDescriptor | null {
  if (!isRecord(raw)) {
    return null
  }
  const pathValue = raw['path']
  if (typeof pathValue !== 'string' || pathValue.length === 0) {
    return null
  }

  const motions = asUnknownArray(raw['motions'])
    .map(normalizeMotionOption)
    .filter((item): item is ModelMotionOption => item !== null)
  const expressions = asUnknownArray(raw['expressions'])
    .map(normalizeExpressionOption)
    .filter((item): item is ModelExpressionOption => item !== null)
  const hitAreas = asUnknownArray(raw['hitAreas'])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)

  return {
    path: pathValue,
    motions,
    expressions,
    hitAreas: [...new Set(hitAreas)],
    manifestMotions: raw['manifestMotions'] === true,
    manifestExpressions: raw['manifestExpressions'] === true,
  }
}

function normalizeImportResult(raw: unknown): ModelImportResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }
  const ok = raw['ok']
  const message = raw['message']
  if (typeof ok !== 'boolean' || typeof message !== 'string') {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }

  const result: ModelImportResult = { ok, message }
  if (raw['canceled'] === true) {
    result.canceled = true
  }
  const model = normalizeModelEntry(raw['model'])
  if (model !== null) {
    result.model = model
  }
  const warnings = asUnknownArray(raw['warnings']).filter(
    (item): item is string => typeof item === 'string',
  )
  if (warnings.length > 0) {
    result.warnings = warnings
  }
  return result
}

function isWeatherCondition(value: unknown): value is WeatherCondition {
  return typeof value === 'string' && WEATHER_CONDITIONS.some((condition) => condition === value)
}

function fallbackWeather(city: string): WeatherResult {
  return {
    success: false,
    weather: 'Clear',
    temp: 25,
    city: city.trim().length > 0 ? city.trim() : 'Beijing',
    description: '晴',
    fetchedAt: Date.now(),
  }
}

/** 主进程返回值同样不可信：逐字段校验，坏字段回落到安全的默认天气 */
function normalizeWeatherResult(raw: unknown, requestedCity: string): WeatherResult {
  if (!isRecord(raw)) {
    return fallbackWeather(requestedCity)
  }
  const success = raw['success']
  const weather = raw['weather']
  const temp = raw['temp']
  if (
    typeof success !== 'boolean' ||
    !isWeatherCondition(weather) ||
    typeof temp !== 'number' ||
    !Number.isFinite(temp)
  ) {
    return fallbackWeather(requestedCity)
  }

  const rawCity = raw['city']
  const city =
    typeof rawCity === 'string' && rawCity.trim().length > 0 ? rawCity.trim() : requestedCity
  const rawDescription = raw['description']
  const description =
    typeof rawDescription === 'string' && rawDescription.trim().length > 0
      ? rawDescription.trim()
      : '晴'
  const rawFetchedAt = raw['fetchedAt']
  const fetchedAt =
    typeof rawFetchedAt === 'number' && Number.isFinite(rawFetchedAt)
      ? rawFetchedAt
      : Date.now()

  return {
    success,
    weather,
    temp: Math.round(temp),
    city,
    description,
    fetchedAt,
  }
}

const RENDERER_LOG_LEVELS: readonly RendererLogLevel[] = ['info', 'warn', 'error']

function isRendererLogLevel(value: unknown): value is RendererLogLevel {
  return typeof value === 'string' && RENDERER_LOG_LEVELS.some((level) => level === value)
}

/**
 * 日志负载入参校验。
 * 主进程还会再做一次长度截断与校验；这里只挡住类型明显不对的调用，
 * 让它尽早失败在渲染进程，而不是把垃圾数据送进日志文件。
 */
function validateRendererLogPayload(input: unknown): RendererLogPayload {
  if (!isRecord(input)) {
    throw new TypeError('[preload] 日志负载必须是对象')
  }
  const level = input['level']
  const message = input['message']
  const source = input['source']
  const at = input['at']
  if (!isRendererLogLevel(level)) {
    throw new TypeError('[preload] 日志级别必须是 info / warn / error')
  }
  if (typeof message !== 'string' || typeof source !== 'string') {
    throw new TypeError('[preload] 日志 message / source 必须是字符串')
  }
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    throw new TypeError('[preload] 日志时间戳必须是有限数字')
  }

  const payload: RendererLogPayload = { level, message, source, at }
  const stack = input['stack']
  if (typeof stack === 'string' && stack.trim().length > 0) {
    payload.stack = stack
  }
  return payload
}

const UPDATE_PHASES: readonly UpdatePhase[] = [
  'idle',
  'checking',
  'available',
  'downloaded',
  'error',
  'not-available',
]

function isUpdatePhase(value: unknown): value is UpdatePhase {
  return typeof value === 'string' && UPDATE_PHASES.some((phase) => phase === value)
}

function normalizeUpdateEvent(raw: unknown): UpdateEvent {
  const fallback: UpdateEvent = {
    phase: 'idle',
    version: null,
    message: '主进程返回了非预期的更新状态',
    progress: null,
  }
  if (!isRecord(raw) || !isUpdatePhase(raw['phase'])) {
    return fallback
  }

  const version = raw['version']
  const message = raw['message']
  const progress = raw['progress']
  return {
    phase: raw['phase'],
    version: typeof version === 'string' && version.length > 0 ? version : null,
    message: typeof message === 'string' ? message : '',
    progress:
      typeof progress === 'number' && Number.isFinite(progress) ? Math.round(progress) : null,
  }
}

function normalizeAppInfo(raw: unknown): AppInfo {
  const pick = (key: string, fallback: string): string => {
    if (!isRecord(raw)) {
      return fallback
    }
    const value = raw[key]
    return typeof value === 'string' ? value : fallback
  }
  return {
    name: pick('name', 'AI 管家'),
    version: pick('version', ''),
    electron: pick('electron', 'unknown'),
    chrome: pick('chrome', 'unknown'),
    node: pick('node', 'unknown'),
    platform: pick('platform', 'unknown'),
    arch: pick('arch', 'unknown'),
    isPackaged: isRecord(raw) && raw['isPackaged'] === true,
    logPath: pick('logPath', ''),
  }
}

function normalizeLogExportResult(raw: unknown): LogExportResult {
  if (!isRecord(raw)) {
    return { ok: false, path: '', message: '主进程返回了非预期的结果' }
  }
  return {
    ok: raw['ok'] === true,
    path: typeof raw['path'] === 'string' ? raw['path'] : '',
    message: typeof raw['message'] === 'string' ? raw['message'] : '导出诊断包失败',
  }
}

function normalizeUpdateCheckResult(raw: unknown): UpdateCheckResult {
  if (!isRecord(raw) || !isUpdatePhase(raw['phase'])) {
    return {
      ok: false,
      phase: 'error',
      version: null,
      message: '主进程返回了非预期的检查结果',
    }
  }
  return {
    ok: raw['ok'] === true,
    phase: raw['phase'],
    version: typeof raw['version'] === 'string' && raw['version'].length > 0 ? raw['version'] : null,
    message: typeof raw['message'] === 'string' ? raw['message'] : '',
  }
}

function normalizeUpdateActionResult(raw: unknown): UpdateActionResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的结果' }
  }
  return {
    ok: raw['ok'] === true,
    message: typeof raw['message'] === 'string' ? raw['message'] : '',
  }
}

const HEARTBEAT_TRIGGER_TYPES: readonly HeartbeatTriggerType[] = [
  'idle_too_long',
  'scheduled_time',
  'weather_changed',
]

function isHeartbeatTriggerType(value: unknown): value is HeartbeatTriggerType {
  return (
    typeof value === 'string' &&
    HEARTBEAT_TRIGGER_TYPES.some((candidate) => candidate === value)
  )
}

/** 主进程发来的触发同样不可信：字段不全时直接丢弃，不让渲染层拿到半截对象 */
function normalizeHeartbeatTrigger(raw: unknown): HeartbeatTrigger | null {
  if (!isRecord(raw)) {
    return null
  }
  const type = raw['type']
  const detail = raw['detail']
  const at = raw['at']
  if (!isHeartbeatTriggerType(type)) {
    return null
  }
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    return null
  }
  return {
    type,
    detail: typeof detail === 'string' ? detail.slice(0, 200) : '',
    at: Math.trunc(at),
  }
}

function validateProactivitySyncPayload(input: unknown): ProactivitySyncPayload {
  if (!isRecord(input)) {
    throw new TypeError('[preload] 主动行为同步负载必须是对象')
  }
  const silentMode = input['silentMode']
  const lastActive = input['lastActiveInteractionTime']
  const lastProactive = input['lastProactiveGreetingAt']
  if (typeof silentMode !== 'boolean') {
    throw new TypeError('[preload] 主动行为同步 silentMode 必须是布尔值')
  }
  if (typeof lastActive !== 'number' || !Number.isFinite(lastActive)) {
    throw new TypeError('[preload] 主动行为同步 lastActiveInteractionTime 必须是有限数字')
  }
  if (typeof lastProactive !== 'number' || !Number.isFinite(lastProactive)) {
    throw new TypeError('[preload] 主动行为同步 lastProactiveGreetingAt 必须是有限数字')
  }
  return {
    proactive: sanitizeProactiveConfig(input['proactive']),
    silentMode,
    lastActiveInteractionTime: Math.max(0, Math.trunc(lastActive)),
    lastProactiveGreetingAt: Math.max(0, Math.trunc(lastProactive)),
  }
}

function normalizeProactivityDecision(raw: unknown): ProactivityDecision {
  if (!isRecord(raw) || typeof raw['allowed'] !== 'boolean') {
    return { allowed: false, reason: 'invalid_request', category: null }
  }
  const category =
    raw['category'] === 'heartbeat' || raw['category'] === 'weather'
      ? raw['category']
      : null
  if (raw['allowed']) {
    return { allowed: true, reason: null, category }
  }
  return {
    allowed: false,
    reason: isProactivityDenialReason(raw['reason'])
      ? raw['reason']
      : 'invalid_request',
    category,
  }
}

function readDesktopSettings(input: unknown): DesktopSettings | null {
  if (!isRecord(input)) {
    return null
  }
  if (
    typeof input['closeToTray'] !== 'boolean' ||
    typeof input['launchAtLogin'] !== 'boolean' ||
    typeof input['quickInputShortcut'] !== 'string'
  ) {
    return null
  }
  return {
    closeToTray: input['closeToTray'],
    launchAtLogin: input['launchAtLogin'],
    quickInputShortcut: input['quickInputShortcut'].trim().slice(0, 80),
  }
}

function normalizeDesktopSettings(
  input: unknown,
  fallback: DesktopSettings,
): DesktopSettings {
  const read = readDesktopSettings(input)
  if (read === null) {
    return { ...fallback }
  }
  return {
    closeToTray: read.closeToTray,
    launchAtLogin: read.launchAtLogin,
    quickInputShortcut:
      read.quickInputShortcut.length > 0
        ? read.quickInputShortcut
        : fallback.quickInputShortcut,
  }
}

function normalizeDesktopRuntimeState(raw: unknown): DesktopRuntimeState {
  if (!isRecord(raw)) {
    return {
      settings: { ...DEFAULT_DESKTOP_SETTINGS },
      platform: 'unknown',
      supportsAutostart: false,
      shortcutRegistered: false,
      shortcutError: null,
      trayAvailable: false,
    }
  }
  return {
    settings: normalizeDesktopSettings(raw['settings'], DEFAULT_DESKTOP_SETTINGS),
    platform: typeof raw['platform'] === 'string' ? raw['platform'] : 'unknown',
    supportsAutostart: raw['supportsAutostart'] === true,
    shortcutRegistered: raw['shortcutRegistered'] === true,
    shortcutError:
      typeof raw['shortcutError'] === 'string' ? raw['shortcutError'] : null,
    trayAvailable: raw['trayAvailable'] === true,
  }
}

function normalizeDesktopApplyResult(
  raw: unknown,
  fallback: DesktopSettings,
): DesktopApplyResult {
  if (!isRecord(raw)) {
    return {
      ok: false,
      settings: { ...fallback },
      shortcutRegistered: false,
      shortcutError: '主进程返回了非预期的桌面设置结果',
      message: null,
    }
  }
  return {
    ok: raw['ok'] === true,
    settings: normalizeDesktopSettings(raw['settings'], fallback),
    shortcutRegistered: raw['shortcutRegistered'] === true,
    shortcutError:
      typeof raw['shortcutError'] === 'string' ? raw['shortcutError'] : null,
    message: typeof raw['message'] === 'string' ? raw['message'] : null,
  }
}

/** 天气上报：字段必须完整，避免主进程把坏数据当作「突变」依据 */
function validateWeatherReport(input: unknown): WeatherResult | null {
  if (!isRecord(input)) {
    return null
  }
  const success = input['success']
  const weather = input['weather']
  const temp = input['temp']
  const city = input['city']
  const description = input['description']
  const fetchedAt = input['fetchedAt']
  if (typeof success !== 'boolean' || !isWeatherCondition(weather)) {
    return null
  }
  if (typeof temp !== 'number' || !Number.isFinite(temp)) {
    return null
  }
  if (typeof city !== 'string' || typeof description !== 'string') {
    return null
  }
  if (typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt)) {
    return null
  }
  return { success, weather, temp, city, description, fetchedAt }
}

const MEDIA_PLAYBACK_STATUSES: readonly MediaPlaybackStatus[] = [
  'playing',
  'paused',
  'stopped',
  'unknown',
]

function isMediaPlaybackStatus(value: unknown): value is MediaPlaybackStatus {
  return (
    typeof value === 'string' &&
    MEDIA_PLAYBACK_STATUSES.some((status) => status === value)
  )
}

/** 主进程发来的媒体快照同样逐字段校验，坏数据回落为「不支持/无媒体」 */
function normalizeMediaInfo(raw: unknown): MediaInfo {
  const fallback: MediaInfo = {
    available: false,
    supported: false,
    title: '',
    artist: '',
    album: '',
    isPlaying: false,
    playbackStatus: 'unknown',
    sourceAppId: '',
    updatedAt: Date.now(),
  }
  if (!isRecord(raw)) {
    return fallback
  }

  const text = (key: string): string => {
    const value = raw[key]
    return typeof value === 'string' ? value.slice(0, 200) : ''
  }

  const playbackStatus = isMediaPlaybackStatus(raw['playbackStatus'])
    ? raw['playbackStatus']
    : 'unknown'
  const updatedAt = raw['updatedAt']

  return {
    available: raw['available'] === true,
    supported: raw['supported'] === true,
    title: text('title'),
    artist: text('artist'),
    album: text('album'),
    isPlaying: raw['isPlaying'] === true,
    playbackStatus,
    sourceAppId: text('sourceAppId'),
    updatedAt:
      typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  }
}

function isMediaControlAction(value: unknown): value is MediaControlAction {
  return (
    value === 'play' ||
    value === 'pause' ||
    value === 'toggle' ||
    value === 'next' ||
    value === 'previous'
  )
}

function normalizeMediaControlResult(raw: unknown): MediaControlResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的媒体控制结果' }
  }
  return {
    ok: raw['ok'] === true,
    message: typeof raw['message'] === 'string' ? raw['message'].slice(0, 300) : '',
  }
}

const PLUGIN_EVENT_NAMES: readonly PluginEventName[] = [
  'onUserInput',
  'onAIResponse',
  'onActionTriggered',
]

function isPluginEventName(value: unknown): value is PluginEventName {
  return (
    typeof value === 'string' &&
    PLUGIN_EVENT_NAMES.some((candidate) => candidate === value)
  )
}

function normalizePluginHookResult(raw: unknown): PluginHookResult | null {
  if (!isRecord(raw)) {
    return null
  }
  const result: PluginHookResult = {}
  if (raw['block'] === true) {
    result.block = true
  }
  if (typeof raw['text'] === 'string') {
    result.text = raw['text'].slice(0, 4_000)
  }
  if (typeof raw['message'] === 'string') {
    result.message = raw['message'].slice(0, 500)
  }
  if (typeof raw['action'] === 'string' && raw['action'].length > 0) {
    const action: { type: string; payload?: Record<string, unknown> } = {
      type: raw['action'].slice(0, 60),
    }
    if (isRecord(raw['payload'])) {
      action.payload = raw['payload']
    }
    result.action = action
  } else if (isRecord(raw['action']) && typeof raw['action']['type'] === 'string') {
    const action: { type: string; payload?: Record<string, unknown> } = {
      type: raw['action']['type'].slice(0, 60),
    }
    if (isRecord(raw['action']['payload'])) {
      action.payload = raw['action']['payload']
    }
    result.action = action
  }
  return Object.keys(result).length > 0 ? result : null
}

function normalizePluginDispatchResult(raw: unknown): PluginDispatchResult {
  if (!isRecord(raw)) {
    return { results: [], errors: ['主进程返回了非预期的插件结果'] }
  }
  const results = asUnknownArray(raw['results'])
    .map(normalizePluginHookResult)
    .filter((result): result is PluginHookResult => result !== null)
    .slice(0, 10)
  const errors = asUnknownArray(raw['errors'])
    .filter((error): error is string => typeof error === 'string')
    .map((error) => error.slice(0, 500))
    .slice(0, 10)
  return { results, errors }
}

function normalizePluginInfo(raw: unknown): PluginInfo | null {
  if (!isRecord(raw)) {
    return null
  }
  const file = raw['file']
  const name = raw['name']
  if (typeof file !== 'string' || typeof name !== 'string') {
    return null
  }
  const hooks = asUnknownArray(raw['hooks'])
    .filter((hook): hook is PluginEventName => isPluginEventName(hook))
  return {
    file: file.slice(0, 200),
    name: name.slice(0, 80),
    hooks: [...new Set(hooks)],
    error: typeof raw['error'] === 'string' ? raw['error'].slice(0, 500) : null,
    enabled: raw['enabled'] !== false,
    lastLoadedAt:
      typeof raw['lastLoadedAt'] === 'number' &&
      Number.isFinite(raw['lastLoadedAt']) &&
      raw['lastLoadedAt'] >= 0
        ? Math.trunc(raw['lastLoadedAt'])
        : null,
    timerCount:
      typeof raw['timerCount'] === 'number' &&
      Number.isFinite(raw['timerCount']) &&
      raw['timerCount'] > 0
        ? Math.trunc(raw['timerCount'])
        : 0,
  }
}

function normalizePluginListResult(raw: unknown): PluginListResult {
  if (!isRecord(raw)) {
    return { dir: '', plugins: [] }
  }
  return {
    dir: typeof raw['dir'] === 'string' ? raw['dir'] : '',
    plugins: asUnknownArray(raw['plugins'])
      .map(normalizePluginInfo)
      .filter((plugin): plugin is PluginInfo => plugin !== null),
  }
}

function normalizePluginToggleResult(raw: unknown): PluginToggleResult {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: '插件状态返回格式不正确',
      list: { dir: '', plugins: [] },
    }
  }
  const list = normalizePluginListResult(raw['list'])
  if (raw['ok'] === true) {
    return { ok: true, list }
  }
  const error =
    typeof raw['error'] === 'string' && raw['error'].length > 0
      ? raw['error'].slice(0, 300)
      : '切换插件状态失败'
  return { ok: false, error, list }
}

function normalizeLanClientMessage(raw: unknown): LanClientMessage | null {
  if (!isRecord(raw)) {
    return null
  }
  if (raw['type'] === 'chat') {
    const text = raw['text']
    if (typeof text !== 'string') {
      return null
    }
    const trimmed = text.trim().slice(0, 2_000)
    return trimmed.length > 0 ? { type: 'chat', text: trimmed } : null
  }
  if (raw['type'] === 'media' && isMediaControlAction(raw['action'])) {
    return { type: 'media', action: raw['action'] }
  }
  if (raw['type'] === 'motion') {
    const action = raw['action']
    if (typeof action !== 'string') {
      return null
    }
    const trimmed = action.trim().slice(0, 80)
    return trimmed.length > 0 ? { type: 'motion', action: trimmed } : null
  }
  return null
}

function normalizeLanEnvelope(raw: unknown): LanMessageEnvelope | null {
  if (!isRecord(raw)) {
    return null
  }
  const message = normalizeLanClientMessage(raw['message'])
  if (message === null) {
    return null
  }
  const receivedAt = raw['receivedAt']
  return {
    message,
    receivedAt:
      typeof receivedAt === 'number' && Number.isFinite(receivedAt) ? receivedAt : Date.now(),
  }
}

function normalizeLanStatus(raw: unknown): LanRemoteStatus {
  if (!isRecord(raw)) {
    return {
      running: false,
      port: null,
      token: null,
      lanIp: null,
      url: null,
      qrDataUrl: null,
      clients: 0,
      message: '主进程返回了非预期的局域网状态',
    }
  }
  const textOrNull = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0 ? value : null
  const port = raw['port']
  const clients = raw['clients']
  return {
    running: raw['running'] === true,
    port: typeof port === 'number' && Number.isFinite(port) ? Math.trunc(port) : null,
    token: textOrNull(raw['token']),
    lanIp: textOrNull(raw['lanIp']),
    url: textOrNull(raw['url']),
    qrDataUrl: textOrNull(raw['qrDataUrl']),
    clients:
      typeof clients === 'number' && Number.isFinite(clients)
        ? Math.max(0, Math.trunc(clients))
        : 0,
    message: typeof raw['message'] === 'string' ? raw['message'].slice(0, 300) : '',
  }
}

function normalizeLanServerMessage(raw: unknown): LanServerMessage | null {
  if (!isRecord(raw)) {
    return null
  }
  if (raw['type'] === 'ai_reply' && typeof raw['text'] === 'string') {
    return { type: 'ai_reply', text: raw['text'].slice(0, 20_000), at: Date.now() }
  }
  if (raw['type'] === 'info' && typeof raw['message'] === 'string') {
    return { type: 'info', message: raw['message'].slice(0, 500), at: Date.now() }
  }
  return null
}

function normalizeFocusStartResult(raw: unknown): FocusStartResult {
  if (!isRecord(raw)) {
    return { ok: false, message: '主进程返回了非预期的专注结果' }
  }
  if (raw['ok'] === true) {
    const startedAt = raw['startedAt']
    const endsAt = raw['endsAt']
    const minutes = raw['minutes']
    if (
      typeof startedAt === 'number' &&
      Number.isFinite(startedAt) &&
      typeof endsAt === 'number' &&
      Number.isFinite(endsAt) &&
      typeof minutes === 'number' &&
      Number.isFinite(minutes)
    ) {
      return { ok: true, startedAt, endsAt, minutes }
    }
    return { ok: false, message: '主进程返回的专注结果不完整' }
  }
  const message =
    typeof raw['message'] === 'string' && raw['message'].trim().length > 0
      ? raw['message'].slice(0, 200)
      : '开始专注失败'
  return { ok: false, message }
}

function normalizeFocusCancelResult(raw: unknown): FocusCancelResult {
  if (!isRecord(raw)) {
    return { ok: false, cancelled: false }
  }
  return { ok: raw['ok'] === true, cancelled: raw['cancelled'] === true }
}

function normalizeFocusEndedPayload(raw: unknown): FocusEndedPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const startedAt = raw['startedAt']
  const endedAt = raw['endedAt']
  const minutes = raw['minutes']
  if (
    typeof startedAt !== 'number' ||
    !Number.isFinite(startedAt) ||
    typeof endedAt !== 'number' ||
    !Number.isFinite(endedAt) ||
    typeof minutes !== 'number' ||
    !Number.isFinite(minutes)
  ) {
    return null
  }
  return { startedAt, endedAt, minutes }
}

function normalizeReminderTriggeredPayload(raw: unknown): ReminderTriggeredPayload | null {
  if (!isRecord(raw)) {
    return null
  }
  const id = raw['id']
  const title = raw['title']
  const dueAt = raw['dueAt']
  if (
    typeof id !== 'string' ||
    id.trim().length === 0 ||
    typeof title !== 'string' ||
    title.trim().length === 0 ||
    typeof dueAt !== 'number' ||
    !Number.isFinite(dueAt)
  ) {
    return null
  }
  return {
    id: id.slice(0, 80),
    title: title.slice(0, 200),
    dueAt: Math.trunc(dueAt),
  }
}

function normalizeReminderMissedPayload(raw: unknown): ReminderMissedPayload | null {
  if (!isRecord(raw) || !Array.isArray(raw['items'])) {
    return null
  }
  const items: ReminderMissedItem[] = []
  for (const item of raw['items'].slice(0, 200)) {
    const normalized = normalizeReminderTriggeredPayload(item)
    if (normalized !== null) {
      items.push(normalized)
    }
  }
  return items.length === 0 ? null : { items }
}

/**
 * 白名单 API 实现。
 * 用 `satisfies` 与共享契约对齐：既拿到类型检查，又不会把实现细节写进契约。
 */
const api = {
  onSystemSleep: (callback: () => void): (() => void) =>
    subscribe(sleepListeners, callback, SYSTEM_CHANNELS.sleep),

  onSystemWake: (callback: () => void): (() => void) =>
    subscribe(wakeListeners, callback, SYSTEM_CHANNELS.wake),

  getMqttConfig: async (): Promise<MqttConfig> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttGetConfig)
      if (!isRecord(raw)) {
        throw new TypeError('[preload] 主进程返回的 MQTT 配置不是对象')
      }
      const brokerUrl = raw['brokerUrl']
      const username = raw['username']
      const password = raw['password']
      return {
        brokerUrl: typeof brokerUrl === 'string' ? brokerUrl : '',
        username: typeof username === 'string' ? username : '',
        password: typeof password === 'string' ? password : '',
      }
    } catch (error: unknown) {
      console.error('[preload] 读取 MQTT 配置失败:', toMessage(error))
      return { brokerUrl: '', username: '', password: '' }
    }
  },

  setMqttConfig: async (config: MqttConfig): Promise<MqttResult> => {
    try {
      const safeConfig = validateMqttConfig(config)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttSetConfig, safeConfig)
      return toMqttResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  mqttPublish: async (topic: string, payload: string): Promise<MqttResult> => {
    try {
      const safeTopic = assertNonEmptyString(topic, 'topic')
      if (typeof payload !== 'string') {
        throw new TypeError('[preload] 参数 payload 必须是字符串')
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mqttPublish, safeTopic, payload)
      return toMqttResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  onMqttStatus: (callback: (status: MqttStatus) => void): (() => void) =>
    subscribe(mqttStatusListeners, callback, MQTT_STATUS_CHANNEL),

  getSmtpConfig: async (): Promise<SmtpConfig> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.smtpGetConfig)
      if (!isRecord(raw)) {
        throw new TypeError('[preload] 主进程返回的 SMTP 配置不是对象')
      }
      const host = raw['host']
      const port = raw['port']
      const user = raw['user']
      const pass = raw['pass']
      const to = raw['to']
      const secure = raw['secure']
      return {
        host: typeof host === 'string' ? host : '',
        port: typeof port === 'number' && Number.isFinite(port) ? port : 465,
        user: typeof user === 'string' ? user : '',
        pass: typeof pass === 'string' ? pass : '',
        to: typeof to === 'string' ? to : '',
        secure: typeof secure === 'boolean' ? secure : true,
      }
    } catch (error: unknown) {
      console.error('[preload] 读取 SMTP 配置失败:', toMessage(error))
      return { host: '', port: 465, user: '', pass: '', to: '', secure: true }
    }
  },

  setSmtpConfig: async (config: SmtpConfig): Promise<MailResult> => {
    try {
      const safeConfig = validateSmtpConfig(config)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.smtpSetConfig, safeConfig)
      return toMailResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  sendMail: async (payload: MailSendPayload): Promise<MailResult> => {
    try {
      const safePayload = validateMailPayload(payload)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mailSend, safePayload)
      return toMailResult(raw)
    } catch (error: unknown) {
      return { success: false, msg: toMessage(error) }
    }
  },

  dbOperation: async (action: DbAction, data: unknown): Promise<IpcResult> => {
    try {
      if (!isDbAction(action)) {
        throw new TypeError(`[preload] 未知的数据库动作: ${String(action)}`)
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.dbOperation, action, data)
      return normalizeResult(raw)
    } catch (error: unknown) {
      return { ok: false, error: toMessage(error) }
    }
  },

  dbStatus: async (): Promise<DbStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.dbStatus)
      if (!isRecord(raw)) {
        return { ok: false, schemaVersion: 0, message: '无法读取数据库状态。' }
      }
      const schemaVersion = raw['schemaVersion']
      const message = raw['message']
      return {
        ok: raw['ok'] === true,
        schemaVersion:
          typeof schemaVersion === 'number' && Number.isInteger(schemaVersion) && schemaVersion >= 0
            ? schemaVersion
            : 0,
        message: typeof message === 'string' ? message.slice(0, 500) : '',
      }
    } catch (error: unknown) {
      return {
        ok: false,
        schemaVersion: 0,
        message: `无法读取数据库状态：${toMessage(error)}`,
      }
    }
  },

  getExpensesByCategory: async (month: string): Promise<CategoryExpenseTotal[]> => {
    try {
      if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return []
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.expensesByCategory, month)
      const result = normalizeResult(raw)
      if (!result.ok) {
        console.warn('[preload] 读取分类支出失败:', result.error ?? '未知错误')
        return []
      }
      return asUnknownArray(result.data)
        .map(normalizeCategoryTotal)
        .filter((item): item is CategoryExpenseTotal => item !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取分类支出异常:', toMessage(error))
      return []
    }
  },

  getRecentExpensesTrend: async (days: number): Promise<DailyExpenseTotal[]> => {
    try {
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        return []
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.expensesTrend, days)
      const result = normalizeResult(raw)
      if (!result.ok) {
        console.warn('[preload] 读取支出趋势失败:', result.error ?? '未知错误')
        return []
      }
      return asUnknownArray(result.data)
        .map(normalizeDailyTotal)
        .filter((item): item is DailyExpenseTotal => item !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取支出趋势异常:', toMessage(error))
      return []
    }
  },

  selectMedia: async (): Promise<MediaSelection | null> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.dialogSelectMedia)
      if (!isRecord(raw)) {
        return null
      }
      const url = raw['url']
      const kind = raw['kind']
      const fileName = raw['fileName']
      if (typeof url !== 'string' || url.length === 0) {
        return null
      }
      if (kind !== 'image' && kind !== 'video') {
        return null
      }
      return { url, kind, fileName: typeof fileName === 'string' ? fileName : '' }
    } catch (error: unknown) {
      console.error('[preload] 选择背景媒体失败:', toMessage(error))
      return null
    }
  },

  listModels: async (): Promise<ModelEntry[]> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelList)
      return asUnknownArray(raw)
        .map(normalizeModelEntry)
        .filter((entry): entry is ModelEntry => entry !== null)
    } catch (error: unknown) {
      console.error('[preload] 读取模型列表失败:', toMessage(error))
      return []
    }
  },

  describeModel: async (modelPath: string): Promise<ModelDescriptor | null> => {
    try {
      if (typeof modelPath !== 'string' || modelPath.trim().length === 0) {
        return null
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelDescribe, modelPath)
      return normalizeDescriptor(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取模型描述失败:', toMessage(error))
      return null
    }
  },

  importModel: async (): Promise<ModelImportResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.modelImport)
      return normalizeImportResult(raw)
    } catch (error: unknown) {
      return { ok: false, message: toMessage(error) }
    }
  },

  fetchWeather: async (city: string): Promise<WeatherResult> => {
    try {
      if (typeof city !== 'string') {
        throw new TypeError('[preload] city 必须是字符串')
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.weatherFetch, city)
      return normalizeWeatherResult(raw, city)
    } catch (error: unknown) {
      console.error('[preload] 获取天气失败:', toMessage(error))
      return fallbackWeather(typeof city === 'string' ? city : '')
    }
  },

  getVoiceRuntimePaths: async (): Promise<VoiceRuntimePaths> => {
    const fallback: VoiceRuntimePaths = {
      voiceModelsDir: '',
      sdkModelsDir: '',
      sdkBaseDir: '',
      sdkSecureDir: '',
      platform: 'unknown',
      arch: 'unknown',
      modelPathIsAsciiSafe: false,
    }
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceRuntimePaths)
      if (!isRecord(raw)) {
        return fallback
      }
      const pick = (key: string): string =>
        typeof raw[key] === 'string' ? (raw[key] as string) : ''
      return {
        voiceModelsDir: pick('voiceModelsDir'),
        sdkModelsDir: pick('sdkModelsDir'),
        sdkBaseDir: pick('sdkBaseDir'),
        sdkSecureDir: pick('sdkSecureDir'),
        platform: pick('platform') || 'unknown',
        arch: pick('arch') || 'unknown',
        modelPathIsAsciiSafe: raw['modelPathIsAsciiSafe'] === true,
      }
    } catch (error: unknown) {
      console.error('[preload] 读取语音运行时目录失败:', toMessage(error))
      return fallback
    }
  },

  inspectVoiceModel: async (modelId: string): Promise<VoiceModelInspection> => {
    const empty: VoiceModelInspection = {
      modelId: typeof modelId === 'string' ? modelId : '',
      dir: '',
      exists: false,
      ready: false,
      layout: 'unknown',
      files: [],
      message: '无法检查语音模型目录，请重启应用后重试。',
    }
    try {
      if (typeof modelId !== 'string' || modelId.trim().length === 0) {
        return empty
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceInspectModel, modelId.trim())
      if (!isRecord(raw)) {
        return empty
      }
      const layout = raw['layout']
      return {
        modelId: typeof raw['modelId'] === 'string' ? raw['modelId'] : modelId,
        dir: typeof raw['dir'] === 'string' ? raw['dir'] : '',
        exists: raw['exists'] === true,
        ready: raw['ready'] === true,
        layout:
          layout === 'whisper' || layout === 'paraformer' || layout === 'streaming-transducer'
            ? layout
            : 'unknown',
        files: asUnknownArray(raw['files']).filter(
          (item): item is string => typeof item === 'string',
        ),
        message: typeof raw['message'] === 'string' ? raw['message'] : null,
      }
    } catch (error: unknown) {
      console.error('[preload] 检查语音模型失败:', toMessage(error))
      return empty
    }
  },

  openVoiceModelDir: async (): Promise<boolean> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.voiceOpenModelDir)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开语音模型目录失败:', toMessage(error))
      return false
    }
  },

  getHealthCapabilities: async (
    context?: HealthRendererContext,
  ): Promise<HealthCapabilitiesResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(
        IPC_CHANNELS.healthGetCapabilities,
        context ?? null,
      )
      return normalizeHealthCapabilitiesResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取健康状态失败:', toMessage(error))
      return normalizeHealthCapabilitiesResult(null)
    }
  },

  openHealthDir: async (target: HealthOpenDirTarget): Promise<boolean> => {
    try {
      if (!isHealthOpenDirTarget(target)) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.healthOpenDir, target)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开健康中心目录失败:', toMessage(error))
      return false
    }
  },

  openExternal: async (url: string): Promise<boolean> => {
    try {
      if (typeof url !== 'string' || url.length === 0) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.openExternal, url)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开外链失败:', toMessage(error))
      return false
    }
  },

  reportRendererError: async (payload: RendererLogPayload): Promise<boolean> => {
    try {
      const safePayload = validateRendererLogPayload(payload)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.rendererError, safePayload)
      return raw === true
    } catch (error: unknown) {
      // 这个 API 本身是「异常上报」的最后一环，它自己绝不能再抛：
      // ErrorBoundary 的 componentDidCatch 里抛错会让 React 直接卸载整棵树
      console.warn('[preload] 上报渲染进程日志失败:', toMessage(error))
      return false
    }
  },

  exportDiagnostics: async (request: DiagnosticExportRequest): Promise<LogExportResult> => {
    try {
      const safeRequest = normalizeDiagnosticExportRequest(request)
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.exportDiagnostics, safeRequest)
      return normalizeLogExportResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 导出诊断包失败:', toMessage(error))
      return { ok: false, path: '', message: `导出诊断包失败：${toMessage(error)}` }
    }
  },

  getAppInfo: async (): Promise<AppInfo> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.appInfo)
      return normalizeAppInfo(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取应用信息失败:', toMessage(error))
      return normalizeAppInfo(null)
    }
  },

  relaunchApp: async (): Promise<boolean> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.appRelaunch)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 重启应用失败:', toMessage(error))
      return false
    }
  },

  checkForUpdates: async (): Promise<UpdateCheckResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.updateCheck)
      return normalizeUpdateCheckResult(raw)
    } catch (error: unknown) {
      return { ok: false, phase: 'error', version: null, message: toMessage(error) }
    }
  },

  downloadUpdate: async (restartWhenDone: boolean = false): Promise<UpdateActionResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(
        IPC_CHANNELS.updateDownload,
        restartWhenDone === true,
      )
      return normalizeUpdateActionResult(raw)
    } catch (error: unknown) {
      return { ok: false, message: toMessage(error) }
    }
  },

  quitAndInstallUpdate: async (): Promise<boolean> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.updateQuitAndInstall)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 重启安装更新失败:', toMessage(error))
      return false
    }
  },

  getUpdateSnapshot: async (): Promise<UpdateEvent> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.updateSnapshot)
      return normalizeUpdateEvent(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取更新状态失败:', toMessage(error))
      return normalizeUpdateEvent(null)
    }
  },

  onUpdateStatus: (callback: (event: UpdateEvent) => void): (() => void) =>
    subscribe(updateStatusListeners, callback, UPDATE_STATUS_CHANNEL),

  loadMemoryIndex: async (): Promise<string | null> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.memoryLoad)
      return typeof raw === 'string' && raw.length > 0 ? raw : null
    } catch (error: unknown) {
      console.error('[preload] 读取记忆索引失败:', toMessage(error))
      return null
    }
  },

  saveMemoryIndex: async (json: string): Promise<boolean> => {
    try {
      if (typeof json !== 'string' || json.length === 0) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.memorySave, json)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 保存记忆索引失败:', toMessage(error))
      return false
    }
  },

  reportWeather: async (result: WeatherResult): Promise<boolean> => {
    try {
      const safeResult = validateWeatherReport(result)
      if (safeResult === null) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(
        IPC_CHANNELS.heartbeatReportWeather,
        safeResult,
      )
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 上报天气失败:', toMessage(error))
      return false
    }
  },

  proactivity: {
    sync: async (payload: ProactivitySyncPayload): Promise<boolean> => {
      try {
        const safePayload = validateProactivitySyncPayload(payload)
        const raw: unknown = await ipcRenderer.invoke(
          IPC_CHANNELS.proactivitySync,
          safePayload,
        )
        return raw === true
      } catch (error: unknown) {
        console.error('[preload] 同步主动行为状态失败:', toMessage(error))
        return false
      }
    },

    request: async (kind: ProactivityKind): Promise<ProactivityDecision> => {
      if (!isProactivityKind(kind)) {
        return { allowed: false, reason: 'invalid_request', category: null }
      }
      try {
        const raw: unknown = await ipcRenderer.invoke(
          IPC_CHANNELS.proactivityRequest,
          kind,
        )
        return normalizeProactivityDecision(raw)
      } catch (error: unknown) {
        console.error('[preload] 请求主动行为放行失败:', toMessage(error))
        return { allowed: false, reason: 'invalid_request', category: null }
      }
    },
  },

  desktop: {
    getState: async (): Promise<DesktopRuntimeState> => {
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.desktopGetState)
        return normalizeDesktopRuntimeState(raw)
      } catch (error: unknown) {
        console.error('[preload] 读取桌面设置状态失败:', toMessage(error))
        return normalizeDesktopRuntimeState(null)
      }
    },

    apply: async (settings: DesktopSettings): Promise<DesktopApplyResult> => {
      const safeSettings = readDesktopSettings(settings)
      const fallback = safeSettings ?? { ...DEFAULT_DESKTOP_SETTINGS }
      if (safeSettings === null) {
        return {
          ok: false,
          settings: fallback,
          shortcutRegistered: false,
          shortcutError: '桌面设置格式不合法',
          message: null,
        }
      }
      try {
        const raw: unknown = await ipcRenderer.invoke(
          IPC_CHANNELS.desktopApply,
          safeSettings,
        )
        return normalizeDesktopApplyResult(raw, safeSettings)
      } catch (error: unknown) {
        console.error('[preload] 应用桌面设置失败:', toMessage(error))
        return {
          ok: false,
          settings: safeSettings,
          shortcutRegistered: false,
          shortcutError: '无法与主进程通信，请稍后重试。',
          message: null,
        }
      }
    },

    onQuickInputOpen: (callback: () => void): (() => void) =>
      subscribe(quickInputOpenListeners, callback, QUICK_INPUT_OPEN_CHANNEL),

    onSilentModeToggle: (callback: () => void): (() => void) =>
      subscribe(silentModeToggleListeners, callback, SILENT_MODE_TOGGLE_CHANNEL),
  },

  onHeartbeat: (callback: (trigger: HeartbeatTrigger) => void): (() => void) =>
    subscribe(heartbeatListeners, callback, HEARTBEAT_CHANNEL),

  getMediaInfo: async (): Promise<MediaInfo> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mediaGet)
      return normalizeMediaInfo(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取系统媒体信息失败:', toMessage(error))
      return normalizeMediaInfo(null)
    }
  },

  onMediaChanged: (callback: (media: MediaInfo) => void): (() => void) =>
    subscribe(mediaListeners, callback, MEDIA_CHANGED_CHANNEL),

  controlMedia: async (action: MediaControlAction): Promise<MediaControlResult> => {
    try {
      if (!isMediaControlAction(action)) {
        return { ok: false, message: '未知的媒体操作' }
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.mediaControl, action)
      return normalizeMediaControlResult(raw)
    } catch (error: unknown) {
      return { ok: false, message: toMessage(error) }
    }
  },

  dispatchPluginEvent: async (
    event: PluginEventName,
    data: unknown,
  ): Promise<PluginDispatchResult> => {
    try {
      if (!isPluginEventName(event)) {
        return { results: [], errors: ['未知的插件事件'] }
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.pluginDispatch, { event, data })
      return normalizePluginDispatchResult(raw)
    } catch (error: unknown) {
      return { results: [], errors: [toMessage(error)] }
    }
  },

  listPlugins: async (): Promise<PluginListResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.pluginList)
      return normalizePluginListResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取插件列表失败:', toMessage(error))
      return { dir: '', plugins: [] }
    }
  },

  reloadPlugins: async (): Promise<PluginListResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.pluginReload)
      return normalizePluginListResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 重新加载插件失败:', toMessage(error))
      return { dir: '', plugins: [] }
    }
  },

  setPluginEnabled: async (
    file: string,
    enabled: boolean,
  ): Promise<PluginToggleResult> => {
    try {
      if (
        typeof file !== 'string' ||
        file.length === 0 ||
        file.length > 255 ||
        typeof enabled !== 'boolean'
      ) {
        return {
          ok: false,
          error: '插件启用参数无效',
          list: { dir: '', plugins: [] },
        }
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.pluginSetEnabled, {
        file,
        enabled,
      })
      return normalizePluginToggleResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 切换插件启用状态失败:', toMessage(error))
      return {
        ok: false,
        error: '切换插件启用状态失败',
        list: { dir: '', plugins: [] },
      }
    }
  },

  openPluginDir: async (): Promise<boolean> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.pluginOpenDir)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 打开插件目录失败:', toMessage(error))
      return false
    }
  },

  onPluginEvent: (callback: (payload: PluginEmitPayload) => void): (() => void) =>
    subscribe(pluginEventListeners, callback, PLUGIN_EVENT_CHANNEL),

  getLanStatus: async (): Promise<LanRemoteStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.lanGetStatus)
      return normalizeLanStatus(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取局域网状态失败:', toMessage(error))
      return normalizeLanStatus(null)
    }
  },

  startLanRemote: async (): Promise<LanRemoteStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.lanStart)
      return normalizeLanStatus(raw)
    } catch (error: unknown) {
      return normalizeLanStatus({
        message: `启动失败：${toMessage(error)}`,
      })
    }
  },

  stopLanRemote: async (): Promise<LanRemoteStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.lanStop)
      return normalizeLanStatus(raw)
    } catch (error: unknown) {
      return normalizeLanStatus({
        message: `关闭失败：${toMessage(error)}`,
      })
    }
  },

  broadcastLan: async (message: LanServerMessage): Promise<boolean> => {
    try {
      const safeMessage = normalizeLanServerMessage(message)
      if (safeMessage === null) {
        return false
      }
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.lanBroadcast, safeMessage)
      return raw === true
    } catch (error: unknown) {
      console.error('[preload] 广播局域网消息失败:', toMessage(error))
      return false
    }
  },

  onLanMessage: (callback: (envelope: LanMessageEnvelope) => void): (() => void) =>
    subscribe(lanMessageListeners, callback, LAN_MESSAGE_CHANNEL),

  onLanStatus: (callback: (status: LanRemoteStatus) => void): (() => void) =>
    subscribe(lanStatusListeners, callback, LAN_STATUS_CHANNEL),

  getRelayConfig: async (): Promise<RelayConfigView> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.relayGetConfig)
      return normalizeRelayConfigView(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取中继配置失败:', toMessage(error))
      return normalizeRelayConfigView(null)
    }
  },

  setRelayConfig: async (
    update: RelayConfigUpdate,
  ): Promise<RelayConfigSaveResult> => {
    const parsed = validateRelayConfigUpdate(update)
    if (!parsed.ok) {
      return { ok: false, message: parsed.message }
    }
    try {
      const raw: unknown = await ipcRenderer.invoke(
        IPC_CHANNELS.relaySetConfig,
        parsed.value,
      )
      return normalizeRelayConfigSaveResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 保存中继配置失败:', toMessage(error))
      return {
        ok: false,
        message: '保存中继配置失败，请稍后重试',
      }
    }
  },

  getRelayStatus: async (): Promise<RelayStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.relayGetStatus)
      return normalizeRelayStatus(raw)
    } catch (error: unknown) {
      console.error('[preload] 读取中继状态失败:', toMessage(error))
      return normalizeRelayStatus(null)
    }
  },

  connectRelay: async (): Promise<RelayConnectResult> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.relayConnect)
      return normalizeRelayConnectResult(raw)
    } catch (error: unknown) {
      console.error('[preload] 连接中继失败:', toMessage(error))
      return {
        ok: false,
        message: '连接中继失败，请稍后重试',
        status: normalizeRelayStatus(null),
      }
    }
  },

  disconnectRelay: async (): Promise<RelayStatus> => {
    try {
      const raw: unknown = await ipcRenderer.invoke(
        IPC_CHANNELS.relayDisconnect,
      )
      return normalizeRelayStatus(raw)
    } catch (error: unknown) {
      console.error('[preload] 断开中继失败:', toMessage(error))
      return normalizeRelayStatus(null)
    }
  },

  sendRelayMessage: async (
    request: RelaySendMessageRequest,
  ): Promise<RelaySendMessageResult> => {
    const parsed = validateRelaySendMessageRequest(request)
    if (!parsed.ok) {
      return { ok: false, message: parsed.message }
    }
    const raw: unknown = await ipcRenderer.invoke(
      IPC_CHANNELS.relaySendMessage,
      parsed.value,
    )
    return normalizeRelaySendMessageResult(raw)
  },

  onRelayStatus: (callback: (status: RelayStatus) => void): (() => void) =>
    subscribe(relayStatusListeners, callback, RELAY_STATUS_CHANNEL),

  onRelayMessage: (callback: (event: RelayInboundEvent) => void): (() => void) =>
    subscribe(relayMessageListeners, callback, RELAY_MESSAGE_CHANNEL),

  onSyncPcReceipt: (callback: (notice: SyncPcReceiptNotice) => void): (() => void) =>
    subscribe(syncPcReceiptListeners, callback, SYNC_PC_RECEIPT_CHANNEL),

  reminders: {
    onTriggered: (callback: (payload: ReminderTriggeredPayload) => void): (() => void) =>
      subscribeReminderTriggered(callback),

    onMissed: (callback: (payload: ReminderMissedPayload) => void): (() => void) =>
      subscribeReminderMissed(callback),

    startupReady: async (): Promise<boolean> => {
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.remindersStartupReady)
        return raw === true
      } catch (error: unknown) {
        console.error('[preload] 通知提醒调度器就绪失败:', toMessage(error))
        return false
      }
    },
  },

  focus: {
    start: async (minutes: number): Promise<FocusStartResult> => {
      try {
        if (typeof minutes !== 'number' || !Number.isInteger(minutes)) {
          return { ok: false, message: '专注时长必须是 1 到 180 分钟的整数。' }
        }
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.focusStart, { minutes })
        return normalizeFocusStartResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 开始专注失败:', toMessage(error))
        return { ok: false, message: '无法与主进程通信，请重试。' }
      }
    },

    cancel: async (): Promise<FocusCancelResult> => {
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.focusCancel)
        return normalizeFocusCancelResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 取消专注失败:', toMessage(error))
        return { ok: false, cancelled: false }
      }
    },

    onEnded: (callback: (payload: FocusEndedPayload) => void): (() => void) =>
      subscribe(focusEndedListeners, callback, FOCUS_ENDED_CHANNEL),
  },

  ai: {
    chat: async (payload: AiChatPayload): Promise<AiChatResult> => {
      const safePayload = normalizeAiChatPayload(payload)
      if (safePayload === null) {
        return {
          ok: false,
          error: buildAiError('unknown', { message: 'AI 请求参数不合法，请重试。' }),
        }
      }
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiChat, safePayload)
        return normalizeAiChatResult(raw)
      } catch (error: unknown) {
        console.error('[preload] AI 请求失败:', toMessage(error))
        return {
          ok: false,
          error: buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
        }
      }
    },

    abort: async (requestId: string): Promise<boolean> => {
      try {
        if (typeof requestId !== 'string' || requestId.trim().length === 0) {
          return false
        }
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiAbort, {
          requestId: requestId.trim().slice(0, 120),
        })
        return raw === true
      } catch (error: unknown) {
        console.error('[preload] 取消 AI 请求失败:', toMessage(error))
        return false
      }
    },

    onStreamChunk: (callback: (payload: AiStreamChunkPayload) => void): (() => void) =>
      subscribe(aiStreamChunkListeners, callback, AI_STREAM_CHUNK_CHANNEL),

    getKeyStatus: async (): Promise<AiKeyStatusResult> => {
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiGetKeyStatus)
        return normalizeAiKeyStatusResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 读取 API Key 状态失败:', toMessage(error))
        return { configured: false }
      }
    },

    setKey: async (apiKey: string): Promise<AiKeyOperationResult> => {
      const safeKey = normalizeAiApiKey(apiKey)
      if (safeKey === null) {
        return { ok: false, error: buildAiError('unknown', { message: 'API Key 不能为空。' }) }
      }
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiSetKey, { apiKey: safeKey })
        return normalizeAiKeyOperationResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 保存 API Key 失败:', toMessage(error))
        return {
          ok: false,
          error: buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
        }
      }
    },

    clearKey: async (): Promise<AiKeyOperationResult> => {
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiClearKey)
        return normalizeAiKeyOperationResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 清除 API Key 失败:', toMessage(error))
        return {
          ok: false,
          error: buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
        }
      }
    },

    importLegacyKey: async (apiKey: string): Promise<AiKeyOperationResult> => {
      const safeKey = normalizeAiApiKey(apiKey)
      if (safeKey === null) {
        return { ok: false, error: buildAiError('unknown', { message: 'API Key 不能为空。' }) }
      }
      try {
        const raw: unknown = await ipcRenderer.invoke(IPC_CHANNELS.aiImportLegacyKey, {
          apiKey: safeKey,
        })
        return normalizeAiKeyOperationResult(raw)
      } catch (error: unknown) {
        console.error('[preload] 导入旧 API Key 失败:', toMessage(error))
        return {
          ok: false,
          error: buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
        }
      }
    },
  },
} satisfies ButlerApi

contextBridge.exposeInMainWorld('electronAPI', api)
