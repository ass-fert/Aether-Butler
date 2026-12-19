import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import express from 'express'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type {
  ClientFrame,
  ControlSuccessData,
  ErrorCode,
  LogFields,
  Principal,
  RelayConfig,
  RelayLogger,
  SuccessAction,
} from './types.js'
import { RelayError } from './types.js'
import { createLogger } from './logger.js'
import { TokenStore, timingSafeEqualString } from './tokenStore.js'
import { OfflineQueue } from './offlineQueue.js'
import { parseClientFrame, RelayRouter } from './router.js'

const SERVICE_NAME = 'ai-butler-relay'

function readPackageVersion(): string {
  try {
    const packageJson = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: unknown }
    return typeof packageJson.version === 'string'
      ? packageJson.version
      : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const RELAY_VERSION = readPackageVersion()

export interface StartRelayOptions {
  logger?: RelayLogger
}

export interface RunningRelayServer {
  host: string
  port: number
  close(): Promise<void>
}

class TokenBucket {
  private tokens: number
  private lastRefill: number

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    now: number,
  ) {
    this.tokens = capacity
    this.lastRefill = now
  }

  consume(now: number): boolean {
    const elapsedSeconds = Math.max(0, now - this.lastRefill) / 1000
    this.tokens = Math.min(
      this.capacity,
      this.tokens + elapsedSeconds * this.refillPerSecond,
    )
    this.lastRefill = now
    if (this.tokens < 1) {
      return false
    }
    this.tokens -= 1
    return true
  }
}

interface RelayConnection {
  ws: WebSocket
  principal: Principal
  active: boolean
  registered: boolean
  bucket: TokenBucket
  missedPings: number
  pingTimer: NodeJS.Timeout | null
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
  error: string,
): void {
  const body = `${JSON.stringify({ error })}\n`
  const response =
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
    'Connection: close\r\n' +
    'Content-Type: application/json; charset=utf-8\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    '\r\n' +
    body
  try {
    socket.write(response)
  } catch {
    // The peer may already be gone.
  }
  socket.destroy()
}

function rawDataToString(data: RawData): string {
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8')
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8')
  }
  return Buffer.from(data).toString('utf8')
}

export async function startRelayServer(
  config: RelayConfig,
  options: StartRelayOptions = {},
): Promise<RunningRelayServer> {
  const logger = options.logger ?? createLogger({ logFile: config.logFile })
  const tokenStore = new TokenStore(config.tokenStorePath)
  const queue = new OfflineQueue({
    ttlMs: config.queueTtlMs,
    maxPerDevice: config.queueMaxPerDevice,
  })
  const router = new RelayRouter(tokenStore, queue)
  const connections = new Set<RelayConnection>()
  const deviceConnections = new Map<string, RelayConnection>()
  const startedAt = Date.now()
  let shuttingDown = false
  let closing: Promise<void> | null = null
  let pruneTimer: NodeJS.Timeout | null = null

  const app = express()
  app.disable('x-powered-by')
  app.get('/health', (_request, response) => {
    queue.pruneAll()
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      ok: true,
      service: SERVICE_NAME,
      version: RELAY_VERSION,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
      onlineDevices: router.onlineCount(),
      queuedMessages: queue.total(),
      connections: connections.size,
      timestamp: Date.now(),
    })
  })

  const httpServer: HttpServer = createServer(app)
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: config.maxFrameBytes,
  })

  wss.on('error', () => {
    logger.error({ event: 'ws.server_error', errorCode: 'INTERNAL_ERROR' })
  })

  const sendFrame = (
    connection: RelayConnection,
    frame: object,
  ): boolean => {
    if (!connection.active || connection.ws.readyState !== WebSocket.OPEN) {
      return false
    }
    try {
      connection.ws.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  const sendEnvelope = (
    connection: RelayConnection,
    envelope: object,
  ): boolean => sendFrame(connection, envelope)

  const sendSuccess = (
    connection: RelayConnection,
    action: SuccessAction,
    requestId: string | undefined,
    data: ControlSuccessData,
  ): void => {
    sendFrame(connection, {
      action,
      ...(requestId !== undefined ? { requestId } : {}),
      ok: true,
      data,
    })
  }

  const sendError = (
    connection: RelayConnection,
    requestId: string | undefined,
    code: ErrorCode,
    message: string,
    action?: string,
  ): void => {
    const deviceId =
      connection.principal.kind === 'device'
        ? connection.principal.deviceId
        : undefined
    const fields: LogFields = {
      event: 'request.error',
      errorCode: code,
      ...(deviceId !== undefined ? { deviceId } : {}),
      ...(action !== undefined ? { action } : {}),
    }
    logger.warn(fields)
    sendFrame(connection, {
      action: 'error',
      ...(requestId !== undefined ? { requestId } : {}),
      ok: false,
      error: { code, message },
    })
  }

  const stopHeartbeat = (connection: RelayConnection): void => {
    if (connection.pingTimer !== null) {
      clearInterval(connection.pingTimer)
      connection.pingTimer = null
    }
  }

  const startHeartbeat = (connection: RelayConnection): void => {
    stopHeartbeat(connection)
    connection.pingTimer = setInterval(() => {
      if (!connection.active || connection.ws.readyState !== WebSocket.OPEN) {
        stopHeartbeat(connection)
        return
      }
      if (connection.missedPings >= config.pingMaxMissed) {
        stopHeartbeat(connection)
        connection.active = false
        logger.warn({
          event: 'ws.heartbeat_timeout',
          ...(connection.principal.kind === 'device'
            ? { deviceId: connection.principal.deviceId }
            : {}),
          reason: 'no_pong',
        })
        try {
          connection.ws.close(4008, 'heartbeat timeout')
        } catch {
          connection.ws.terminate()
        }
        const fallback = setTimeout(() => {
          if (connection.ws.readyState !== WebSocket.CLOSED) {
            connection.ws.terminate()
          }
        }, 1000)
        fallback.unref()
        return
      }
      connection.missedPings += 1
      try {
        connection.ws.ping()
      } catch {
        connection.ws.terminate()
      }
    }, config.pingIntervalMs)
  }

  const cleanupConnection = (
    connection: RelayConnection,
    closeCode: number,
  ): void => {
    connection.active = false
    stopHeartbeat(connection)
    connections.delete(connection)

    if (connection.principal.kind === 'device') {
      const deviceId = connection.principal.deviceId
      if (deviceConnections.get(deviceId) === connection) {
        deviceConnections.delete(deviceId)
      }
      router.unregister(deviceId, connection.ws)
      tokenStore.touch(deviceId, Date.now())
      try {
        tokenStore.save()
      } catch {
        logger.error({
          event: 'token_store.save_failed',
          deviceId,
          errorCode: 'INTERNAL_ERROR',
        })
      }
      logger.info({
        event: 'ws.disconnected',
        deviceId,
        reason: `close_${closeCode}`,
      })
    } else {
      logger.info({
        event: 'ws.disconnected',
        reason: `close_${closeCode}`,
      })
    }
  }

  const handleMessage = (connection: RelayConnection, raw: RawData): void => {
    if (!connection.active || shuttingDown) {
      return
    }

    const now = Date.now()
    if (connection.principal.kind === 'device') {
      router.touch(connection.principal.deviceId, now)
    }

    if (!connection.bucket.consume(now)) {
      sendError(connection, undefined, 'RATE_LIMITED', 'Too many messages')
      return
    }

    let frame: ClientFrame
    try {
      frame = parseClientFrame(rawDataToString(raw))
    } catch (error) {
      if (error instanceof RelayError) {
        sendError(connection, undefined, error.code, error.message)
      } else {
        sendError(
          connection,
          undefined,
          'INTERNAL_ERROR',
          'Internal server error',
        )
      }
      return
    }

    if (frame.action === 'ping') {
      sendFrame(connection, {
        action: 'pong',
        ...(frame.requestId !== undefined ? { requestId: frame.requestId } : {}),
        ...(frame.nonce !== undefined ? { nonce: frame.nonce } : {}),
        serverTime: Date.now(),
      })
      return
    }

    if (frame.action === 'device.register') {
      if (connection.principal.kind !== 'device') {
        sendError(
          connection,
          frame.requestId,
          'FORBIDDEN',
          'Only a device token can register',
          frame.action,
        )
        return
      }
      if (deviceConnections.get(connection.principal.deviceId) !== connection) {
        return
      }
      const deviceId = connection.principal.deviceId
      router.register(deviceId, connection.ws, frame.capabilities)
      connection.registered = true
      tokenStore.touch(deviceId, Date.now())
      try {
        tokenStore.save()
      } catch {
        logger.error({
          event: 'token_store.save_failed',
          deviceId,
          errorCode: 'INTERNAL_ERROR',
        })
      }
      sendSuccess(connection, 'device.register', frame.requestId, {
        deviceId,
        deviceName: connection.principal.deviceName,
        capabilities: frame.capabilities,
      })
      const queuedDelivered = router.drainQueue(deviceId, (envelope) =>
        sendEnvelope(connection, envelope),
      )
      logger.info({
        event: 'device.registered',
        deviceId,
        action: 'device.register',
        count: queuedDelivered,
        onlineDevices: router.onlineCount(),
      })
      return
    }

    if (frame.action === 'device.revoke') {
      if (connection.principal.kind !== 'admin') {
        sendError(
          connection,
          frame.requestId,
          'FORBIDDEN',
          'Admin token required',
          frame.action,
        )
        return
      }

      // Separate audit line: target device id, timestamp, and action only.
      logger.info({
        event: 'admin.revoke',
        deviceId: frame.deviceId,
        action: 'device.revoke',
      })

      let result
      try {
        result = tokenStore.revoke(frame.deviceId, Date.now())
      } catch {
        sendError(
          connection,
          frame.requestId,
          'INTERNAL_ERROR',
          'Internal server error',
          frame.action,
        )
        return
      }
      if (result.record === null) {
        sendError(
          connection,
          frame.requestId,
          'DEVICE_NOT_FOUND',
          'Device not found',
          frame.action,
        )
        return
      }

      const target = deviceConnections.get(frame.deviceId)
      if (target !== undefined) {
        target.active = false
        stopHeartbeat(target)
        connections.delete(target)
        deviceConnections.delete(frame.deviceId)
        router.removeOnline(frame.deviceId)
        queue.clearDevice(frame.deviceId)
        try {
          target.ws.close(4003, 'revoked')
        } catch {
          target.ws.terminate()
        }
      } else {
        router.removeOnline(frame.deviceId)
        queue.clearDevice(frame.deviceId)
      }

      sendSuccess(connection, 'device.revoke', frame.requestId, {
        deviceId: frame.deviceId,
        revokedAt: result.record.revokedAt ?? Date.now(),
        changed: result.changed,
      })
      return
    }

    if (frame.action === 'presence.list') {
      if (
        connection.principal.kind === 'device' &&
        !connection.registered
      ) {
        sendError(
          connection,
          frame.requestId,
          'NOT_REGISTERED',
          'Register the device before requesting presence',
          frame.action,
        )
        return
      }
      const devices = router.presence()
      sendSuccess(connection, 'presence.list', frame.requestId, { devices })
      logger.info({
        event: 'presence.listed',
        ...(connection.principal.kind === 'device'
          ? { deviceId: connection.principal.deviceId }
          : {}),
        action: 'presence.list',
        count: devices.length,
      })
      return
    }

    if (frame.action === 'message.route') {
      if (connection.principal.kind !== 'device') {
        sendError(
          connection,
          frame.requestId,
          'FORBIDDEN',
          'Only a device token can route messages',
          frame.action,
        )
        return
      }
      if (!connection.registered) {
        sendError(
          connection,
          frame.requestId,
          'NOT_REGISTERED',
          'Register the device before routing',
          frame.action,
        )
        return
      }

      try {
        const result = router.route(connection.principal.deviceId, frame)
        sendSuccess(connection, 'message.route', frame.requestId, {
          eventId: frame.eventId,
          delivery: result.delivery,
          recipients: result.recipients,
        })
        logger.info({
          event: 'message.routed',
          deviceId: connection.principal.deviceId,
          action: 'message.route',
          type: frame.type,
          count: result.recipients,
        })
      } catch (error) {
        if (error instanceof RelayError) {
          sendError(
            connection,
            frame.requestId,
            error.code,
            error.message,
            frame.action,
          )
        } else {
          sendError(
            connection,
            frame.requestId,
            'INTERNAL_ERROR',
            'Internal server error',
            frame.action,
          )
        }
      }
    }
  }

  const handleSocketError = (
    connection: RelayConnection,
    error: Error,
  ): void => {
    const code = /max payload/i.test(error.message)
      ? 'FRAME_TOO_LARGE'
      : 'INTERNAL_ERROR'
    logger.warn({
      event: 'ws.error',
      ...(connection.principal.kind === 'device'
        ? { deviceId: connection.principal.deviceId }
        : {}),
      errorCode: code,
    })
  }

  const attachConnection = (
    ws: WebSocket,
    principal: Principal,
  ): void => {
    const connection: RelayConnection = {
      ws,
      principal,
      active: true,
      registered: false,
      bucket: new TokenBucket(
        config.rateLimitPerSec,
        config.rateLimitPerSec,
        Date.now(),
      ),
      missedPings: 0,
      pingTimer: null,
    }

    if (principal.kind === 'device') {
      const deviceId = principal.deviceId
      const previous = deviceConnections.get(deviceId)
      if (previous !== undefined) {
        previous.active = false
        stopHeartbeat(previous)
        connections.delete(previous)
        router.unregister(deviceId, previous.ws)
      }
      connections.add(connection)
      deviceConnections.set(deviceId, connection)
      if (previous !== undefined) {
        try {
          previous.ws.close(4001, 'superseded')
        } catch {
          previous.ws.terminate()
        }
      }
      logger.info({ event: 'ws.connected', deviceId })
    } else {
      connections.add(connection)
      logger.info({ event: 'ws.connected', reason: 'admin' })
    }

    ws.on('message', (data: RawData) => handleMessage(connection, data))
    ws.on('close', (code: number) => cleanupConnection(connection, code))
    ws.on('error', (error: Error) => handleSocketError(connection, error))
    ws.on('pong', () => {
      connection.missedPings = 0
    })
    startHeartbeat(connection)
  }

  httpServer.on('upgrade', (request, socket, head) => {
    if (shuttingDown) {
      logger.warn({ event: 'ws.rejected', reason: 'shutting_down' })
      rejectUpgrade(socket, 503, 'Service Unavailable', 'server_busy')
      return
    }

    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://localhost')
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request', 'bad_request')
      return
    }
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found', 'not_found')
      return
    }

    const token = url.searchParams.get('token')
    if (token === null || token.length === 0) {
      logger.warn({
        event: 'ws.auth_failed',
        errorCode: 'UNAUTHORIZED',
        reason: 'missing_token',
      })
      rejectUpgrade(socket, 401, 'Unauthorized', 'unauthorized')
      return
    }

    let principal: Principal
    if (
      config.adminToken !== undefined &&
      timingSafeEqualString(token, config.adminToken)
    ) {
      principal = { kind: 'admin' }
    } else {
      const record = tokenStore.authenticate(token)
      if (record === null) {
        logger.warn({
          event: 'ws.auth_failed',
          errorCode: 'UNAUTHORIZED',
          reason: 'invalid_token',
        })
        rejectUpgrade(socket, 401, 'Unauthorized', 'unauthorized')
        return
      }
      principal = {
        kind: 'device',
        deviceId: record.id,
        deviceName: record.deviceName,
      }
    }

    const existing =
      principal.kind === 'device'
        ? deviceConnections.get(principal.deviceId)
        : undefined
    const connectionsAfter = connections.size - (existing ? 1 : 0) + 1
    if (connectionsAfter > config.maxConnections) {
      logger.warn({
        event: 'ws.rejected',
        ...(principal.kind === 'device'
          ? { deviceId: principal.deviceId }
          : {}),
        reason: 'max_connections',
      })
      rejectUpgrade(socket, 503, 'Service Unavailable', 'server_busy')
      return
    }
    if (
      principal.kind === 'device' &&
      existing === undefined &&
      deviceConnections.size + 1 > config.maxDevices
    ) {
      logger.warn({
        event: 'ws.rejected',
        deviceId: principal.deviceId,
        reason: 'max_devices',
      })
      rejectUpgrade(socket, 503, 'Service Unavailable', 'server_busy')
      return
    }

    try {
      wss.handleUpgrade(request, socket, head, (ws) => {
        attachConnection(ws, principal)
      })
    } catch {
      logger.error({ event: 'ws.upgrade_failed', errorCode: 'INTERNAL_ERROR' })
      try {
        socket.destroy()
      } catch {
        // Already destroyed.
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      httpServer.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      httpServer.off('error', onError)
      resolve()
    }
    httpServer.once('error', onError)
    httpServer.once('listening', onListening)
    httpServer.listen(config.port, config.host)
  })

  const address = httpServer.address()
  const port =
    typeof address === 'object' && address !== null ? address.port : config.port

  pruneTimer = setInterval(() => {
    queue.pruneAll()
  }, Math.max(100, Math.min(30_000, Math.floor(config.queueTtlMs / 2))))
  pruneTimer.unref()

  logger.info({ event: 'server.listening' })
  if (config.adminToken === undefined) {
    logger.warn({ event: 'admin.disabled', reason: 'ADMIN_TOKEN not configured' })
  }

  const close = (): Promise<void> => {
    if (closing !== null) {
      return closing
    }
    closing = (async () => {
      shuttingDown = true
      if (pruneTimer !== null) {
        clearInterval(pruneTimer)
        pruneTimer = null
      }

      const httpClosed = new Promise<void>((resolve) => {
        httpServer.close(() => resolve())
      })
      httpServer.closeIdleConnections?.()

      const activeConnections = [...connections]
      const closedPromises = activeConnections.map(
        (connection) =>
          new Promise<void>((resolve) => {
            if (connection.ws.readyState === WebSocket.CLOSED) {
              resolve()
              return
            }
            connection.ws.once('close', () => resolve())
          }),
      )

      for (const connection of activeConnections) {
        connection.active = false
        stopHeartbeat(connection)
        if (connection.principal.kind === 'device') {
          tokenStore.touch(connection.principal.deviceId, Date.now())
        }
        try {
          connection.ws.close(1001, 'server shutting down')
        } catch {
          connection.ws.terminate()
        }
      }

      try {
        tokenStore.save()
      } catch {
        logger.error({
          event: 'token_store.save_failed',
          errorCode: 'INTERNAL_ERROR',
        })
      }
      queue.clear()

      await Promise.race([Promise.all(closedPromises), delay(1500)])
      for (const connection of activeConnections) {
        if (connection.ws.readyState !== WebSocket.CLOSED) {
          connection.ws.terminate()
        }
      }

      await Promise.race([
        new Promise<void>((resolve) => {
          wss.close(() => resolve())
        }),
        delay(1000),
      ])
      httpServer.closeAllConnections?.()
      await Promise.race([httpClosed, delay(1000)])

      try {
        tokenStore.save()
      } catch {
        logger.error({
          event: 'token_store.save_failed',
          errorCode: 'INTERNAL_ERROR',
        })
      }
      logger.info({ event: 'server.closed' })
    })()
    return closing
  }

  return { host: config.host, port, close }
}
