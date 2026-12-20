import { app as electronApp, BrowserWindow, ipcMain } from 'electron'
import express from 'express'
import { createServer } from 'node:http'
import type { Server as HttpServer } from 'node:http'
import { randomInt, timingSafeEqual } from 'node:crypto'
import * as os from 'node:os'
import { WebSocketServer, WebSocket } from 'ws'
import type { WebSocket as WsClient } from 'ws'
import { toDataURL } from 'qrcode'
import log from 'electron-log/main'
import {
  IPC_CHANNELS,
  LAN_MESSAGE_CHANNEL,
  LAN_STATUS_CHANNEL,
  type LanClientMessage,
  type LanMessageEnvelope,
  type LanRemoteStatus,
  type LanServerMessage,
  type MediaControlAction,
} from '../shared/ipc'
import { controlMedia } from './mediaSession'
import { LAN_LEGACY_MOBILE_HTML } from './lanLegacyPage'
import { resolveLanMobileAssets } from './lanMobileAssets'

/**
 * 局域网手机伴侣（Sprint 8.5 任务三）。
 *
 * 设计：
 * - Express 托管 mobile/dist 独立手机端（未构建时回退旧内联页），ws 挂同一端口的 /ws 路径；
 * - 6 位随机 Token 每次启动重新生成，URL 里携带；握手阶段用 timingSafeEqual 校验，
 *   错误直接返回 HTTP 403 并断开，不进入 WebSocket 协议；
 * - 默认 8080，冲突时自动尝试 8081…8089；
 * - 手机聊天通过 lan:message 交给渲染进程，动作交给 Live2D，媒体指令由主进程直接执行；
 * - AI 回复由渲染进程 lan:broadcast 推回所有手机端；
 * - 退出/关闭开关时关闭 WS 客户端、WS 服务器与 HTTP 服务器。
 *
 * 安全：页面本身不含敏感数据，但 Token 是唯一门槛；只在可信局域网开启，
 * 不要把二维码截图发到公网。
 */

const DEFAULT_PORT = 8080
const MAX_PORT_ATTEMPTS = 10
const MAX_CHAT_LENGTH = 2_000
const MAX_MOTION_LENGTH = 80
const MAX_PAYLOAD_BYTES = 64 * 1024
const WS_PATH = '/ws'

let httpServer: HttpServer | null = null
let wss: WebSocketServer | null = null
let token: string | null = null
let port: number | null = null
let lanIp: string | null = null
let publicUrl: string | null = null
let qrDataUrl: string | null = null
let running = false
let statusMessage = '未启动'
let clients = new Set<WsClient>()
let starting: Promise<LanRemoteStatus> | null = null
let stopping: Promise<LanRemoteStatus> | null = null
let ipcRegistered = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isMediaAction(value: unknown): value is MediaControlAction {
  return (
    value === 'play' ||
    value === 'pause' ||
    value === 'toggle' ||
    value === 'next' ||
    value === 'previous'
  )
}

function createToken(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0')
}

function tokenMatches(candidate: string | null): boolean {
  if (candidate === null || token === null) {
    return false
  }
  const expected = Buffer.from(token, 'utf8')
  const actual = Buffer.from(candidate, 'utf8')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function findLanIp(): string | null {
  const candidates: string[] = []
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) {
        candidates.push(address.address)
      }
    }
  }
  const privateIp = candidates.find(
    (ip) =>
      ip.startsWith('192.168.') ||
      ip.startsWith('10.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(ip),
  )
  return privateIp ?? candidates[0] ?? null
}

function buildStatus(message?: string): LanRemoteStatus {
  return {
    running,
    port,
    token,
    lanIp,
    url: publicUrl,
    qrDataUrl,
    clients: clients.size,
    message: message ?? statusMessage,
  }
}

function broadcastStatus(): void {
  const status = buildStatus()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      try {
        win.webContents.send(LAN_STATUS_CHANNEL, status)
      } catch {
        // 窗口正在销毁时忽略
      }
    }
  }
}

function sendToClient(client: WsClient, message: LanServerMessage): boolean {
  if (client.readyState !== WebSocket.OPEN) {
    return false
  }
  try {
    client.send(JSON.stringify(message))
    return true
  } catch (error: unknown) {
    log.warn('[lan] 发送给手机失败:', toMessage(error))
    return false
  }
}

function broadcastToClients(message: LanServerMessage): number {
  let count = 0
  for (const client of clients) {
    if (sendToClient(client, message)) {
      count += 1
    }
  }
  return count
}

function forwardToRenderer(message: LanClientMessage): void {
  const envelope: LanMessageEnvelope = { message, receivedAt: Date.now() }
  const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
  if (windows.length === 0) {
    throw new Error('电脑端窗口未打开')
  }
  for (const win of windows) {
    win.webContents.send(LAN_MESSAGE_CHANNEL, envelope)
  }
}

function parseClientMessage(raw: string): LanClientMessage | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }

  if (parsed['type'] === 'chat') {
    const text = parsed['text']
    if (typeof text !== 'string') {
      return null
    }
    const trimmed = text.trim().slice(0, MAX_CHAT_LENGTH)
    return trimmed.length > 0 ? { type: 'chat', text: trimmed } : null
  }

  if (parsed['type'] === 'media') {
    const action = parsed['action']
    return isMediaAction(action) ? { type: 'media', action } : null
  }

  if (parsed['type'] === 'motion') {
    const action = parsed['action']
    if (typeof action !== 'string') {
      return null
    }
    const trimmed = action.trim().slice(0, MAX_MOTION_LENGTH)
    return trimmed.length > 0 ? { type: 'motion', action: trimmed } : null
  }

  return null
}

function handleClientMessage(client: WsClient, raw: string): void {
  const message = parseClientMessage(raw)
  if (message === null) {
    sendToClient(client, { type: 'error', message: '消息格式不正确' })
    return
  }

  if (message.type === 'media') {
    void controlMedia(message.action).then((result) => {
      if (!result.ok) {
        sendToClient(client, { type: 'error', message: result.message })
      }
    })
    return
  }

  try {
    forwardToRenderer(message)
  } catch (error: unknown) {
    sendToClient(client, { type: 'error', message: toMessage(error) })
  }
}

function setupClient(client: WsClient): void {
  clients.add(client)
  sendToClient(client, { type: 'info', message: '已连接到 AI 管家', at: Date.now() })
  broadcastStatus()

  client.on('message', (data) => {
    try {
      handleClientMessage(client, data.toString())
    } catch (error: unknown) {
      log.warn('[lan] 处理手机消息异常:', toMessage(error))
      sendToClient(client, { type: 'error', message: '服务器处理消息失败' })
    }
  })

  const detach = (): void => {
    if (clients.delete(client)) {
      broadcastStatus()
    }
  }
  client.on('close', detach)
  client.on('error', detach)
}

function listen(server: HttpServer, targetPort: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(targetPort, '0.0.0.0')
  })
}

async function closeServer(server: HttpServer): Promise<void> {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const done = (): void => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve()
    }
    // 兜底：极老的 Node 或 keep-alive 连接可能让 close 迟迟不回调
    timer = setTimeout(done, 1_500)
    try {
      server.close(() => {
        done()
      })
    } catch {
      done()
    }
  })
}

async function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const done = (): void => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve()
    }
    timer = setTimeout(done, 1_500)
    try {
      server.close(() => {
        done()
      })
    } catch {
      done()
    }
  })
}

export function getLanStatus(): LanRemoteStatus {
  return buildStatus()
}

export interface LanRemoteRuntimeState {
  running: boolean
  port: number | null
  httpServerActive: boolean
  webSocketServerActive: boolean
  clientCount: number
}

/** 只读、脱敏的局域网运行时状态；绝不包含 token、URL、IP 或二维码。 */
export function getLanRemoteState(): LanRemoteRuntimeState {
  return {
    running,
    port,
    httpServerActive: httpServer !== null,
    webSocketServerActive: wss !== null,
    clientCount: clients.size,
  }
}

/** 仅供主进程日志脱敏读取；Token 不得进入任何日志输出 */
export function getLanTokenForRedaction(): string | null {
  return token
}

export function startLanRemote(): Promise<LanRemoteStatus> {
  if (stopping !== null) {
    return stopping.then(() => startLanRemote())
  }
  if (running && httpServer !== null) {
    return Promise.resolve(buildStatus())
  }
  if (starting !== null) {
    return starting
  }

  starting = (async (): Promise<LanRemoteStatus> => {
    token = createToken()
    lanIp = findLanIp()
    qrDataUrl = null
    publicUrl = null
    statusMessage = '正在启动…'

    const app = express()
    app.disable('x-powered-by')
    const mobileAssets = resolveLanMobileAssets(electronApp.getAppPath())
    if (mobileAssets !== null) {
      app.get(['/', '/index.html'], (_request, response) => {
        response.setHeader('Cache-Control', 'no-store')
        response.sendFile(mobileAssets.indexFile)
      })
      app.use(
        express.static(mobileAssets.distDir, {
          index: false,
          etag: true,
        }),
      )
    } else {
      app.get('/', (_request, response) => {
        response.type('html').send(LAN_LEGACY_MOBILE_HTML)
      })
    }
    app.get('/health', (_request, response) => {
      response.json({ ok: true })
    })
    app.use((_request, response) => {
      response.status(404).type('text').send('Not found')
    })

    for (let offset = 0; offset < MAX_PORT_ATTEMPTS; offset += 1) {
      const targetPort = DEFAULT_PORT + offset
      const server = createServer(app)
      const wsServer = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES })

      server.on('upgrade', (request, socket, head) => {
        let requestUrl: URL
        try {
          requestUrl = new URL(request.url ?? '', 'http://localhost')
        } catch {
          socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
          return
        }
        if (requestUrl.pathname !== WS_PATH || !tokenMatches(requestUrl.searchParams.get('token'))) {
          log.warn('[lan] 拒绝 WebSocket 握手：Token 不正确')
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        wsServer.handleUpgrade(request, socket, head, (client) => {
          wsServer.emit('connection', client, request)
        })
      })

      wsServer.on('connection', (client: WsClient) => {
        setupClient(client)
      })

      try {
        await listen(server, targetPort)
      } catch (error: unknown) {
        try {
          wsServer.close()
        } catch {
          // 未监听成功时 close 可能抛错
        }
        try {
          server.close()
        } catch {
          // 同上
        }
        const code = isRecord(error) && 'code' in error ? error.code : undefined
        if (code === 'EADDRINUSE') {
          log.warn(`[lan] 端口 ${String(targetPort)} 被占用，尝试下一个`)
          continue
        }
        statusMessage = `启动失败：${toMessage(error)}`
        token = null
        log.error('[lan] 启动失败:', toMessage(error))
        return buildStatus()
      }

      httpServer = server
      wss = wsServer
      port = targetPort
      running = true
      statusMessage = `运行中（端口 ${String(targetPort)}）`

      if (lanIp !== null) {
        publicUrl = `http://${lanIp}:${String(targetPort)}/?token=${token}`
        try {
          qrDataUrl = await toDataURL(publicUrl, {
            width: 280,
            margin: 1,
            color: { dark: '#1B2A41', light: '#FFFFFF' },
          })
        } catch (error: unknown) {
          log.warn('[lan] 生成二维码失败:', toMessage(error))
          qrDataUrl = null
        }
        console.info(`[lan] 局域网遥控已启动（端口 ${String(targetPort)}）`)
      } else {
        statusMessage = `运行中（端口 ${String(targetPort)}），未找到局域网 IPv4`
        console.info(`[lan] 局域网遥控已启动，但未找到局域网 IP（端口 ${String(targetPort)}）`)
      }

      broadcastStatus()
      return buildStatus()
    }

    token = null
    port = null
    running = false
    statusMessage = '启动失败：8080~8089 端口均被占用'
    log.error('[lan]', statusMessage)
    broadcastStatus()
    return buildStatus()
  })().finally(() => {
    starting = null
  })

  return starting
}

export function stopLanRemote(): Promise<LanRemoteStatus> {
  if (starting !== null) {
    return starting.then(() => stopLanRemote())
  }
  if (stopping !== null) {
    return stopping
  }
  if (!running && httpServer === null && wss === null) {
    return Promise.resolve(buildStatus('未启动'))
  }

  stopping = (async (): Promise<LanRemoteStatus> => {
    const server = httpServer
    const wsServer = wss
    httpServer = null
    wss = null

    for (const client of clients) {
      try {
        client.close(1001, 'server stopping')
        client.terminate()
      } catch {
        // 已断开
      }
    }
    clients.clear()

    if (wsServer !== null) {
      await closeWebSocketServer(wsServer)
    }
    if (server !== null) {
      await closeServer(server)
    }

    running = false
    port = null
    token = null
    lanIp = null
    publicUrl = null
    qrDataUrl = null
    statusMessage = '已关闭'
    broadcastStatus()
    log.info('[lan] 局域网遥控已关闭')
    return buildStatus()
  })().finally(() => {
    stopping = null
  })

  return stopping
}

/** 应用退出：优先走统一停止路径等待 HTTP/WS close，再做一次残留兜底。 */
export async function disposeLanRemote(): Promise<void> {
  try {
    await stopLanRemote()
  } catch (error: unknown) {
    log.warn('[lan] 退出时关闭局域网服务失败:', toMessage(error))
  }

  for (const client of clients) {
    try {
      client.terminate()
    } catch {
      // 已断开
    }
  }
  clients.clear()
  if (wss !== null) {
    try {
      wss.close()
    } catch {
      // ignore
    }
    wss = null
  }
  if (httpServer !== null) {
    try {
      httpServer.closeAllConnections?.()
      httpServer.close()
    } catch {
      // ignore
    }
    httpServer = null
  }
  running = false
  port = null
  token = null
  lanIp = null
  publicUrl = null
  qrDataUrl = null
  statusMessage = '已关闭'
}

export function broadcastLanMessage(message: LanServerMessage): boolean {
  if (!running) {
    return false
  }
  return broadcastToClients(message) > 0
}

export function registerLanIpc(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.lanGetStatus, (): LanRemoteStatus => getLanStatus())
  ipcMain.handle(IPC_CHANNELS.lanStart, (): Promise<LanRemoteStatus> => startLanRemote())
  ipcMain.handle(IPC_CHANNELS.lanStop, (): Promise<LanRemoteStatus> => stopLanRemote())
  ipcMain.handle(IPC_CHANNELS.lanBroadcast, (_event, raw: unknown): boolean => {
    if (!isRecord(raw)) {
      return false
    }
    if (raw['type'] === 'ai_reply' && typeof raw['text'] === 'string') {
      return broadcastLanMessage({
        type: 'ai_reply',
        text: raw['text'].slice(0, 20_000),
        at: Date.now(),
      })
    }
    if (raw['type'] === 'info' && typeof raw['message'] === 'string') {
      return broadcastLanMessage({
        type: 'info',
        message: raw['message'].slice(0, 500),
        at: Date.now(),
      })
    }
    return false
  })
}
