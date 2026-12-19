import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import type { LogFields, RelayConfig, RelayLogger } from '../src/types.js'
import { TokenStore, type CreatedToken } from '../src/tokenStore.js'
import {
  startRelayServer,
  type RunningRelayServer,
} from '../src/wsServer.js'

export interface CapturedLog {
  level: 'info' | 'warn' | 'error'
  fields: LogFields
}

export function createCaptureLogger(): {
  logger: RelayLogger
  entries: CapturedLog[]
} {
  const entries: CapturedLog[] = []
  return {
    entries,
    logger: {
      info: (fields) => entries.push({ level: 'info', fields }),
      warn: (fields) => entries.push({ level: 'warn', fields }),
      error: (fields) => entries.push({ level: 'error', fields }),
    },
  }
}

export type AnyMessage = Record<string, any>

interface Waiter {
  predicate: (message: AnyMessage) => boolean
  resolve: (message: AnyMessage) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface ClientConnectOptions {
  autoPong?: boolean
}

function buildWsUrl(baseUrl: string, token?: string): string {
  const wsBase = baseUrl.replace(/^http(s)?:/, (_match, secure: string | undefined) =>
    secure ? 'wss:' : 'ws:',
  )
  if (token === undefined) {
    return `${wsBase}/ws`
  }
  return `${wsBase}/ws?token=${encodeURIComponent(token)}`
}

export function handshakeStatus(
  baseUrl: string,
  token?: string,
): Promise<number> {
  const url = buildWsUrl(baseUrl, token)
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 2000 })
    let settled = false
    ws.on('error', (error) => {
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    ws.on('open', () => {
      if (!settled) {
        settled = true
        ws.close()
        reject(new Error('expected the handshake to be rejected'))
      }
    })
    ws.on('unexpected-response', (_request, response) => {
      if (settled) {
        return
      }
      settled = true
      const statusCode = response.statusCode ?? 0
      response.resume()
      ws.terminate()
      resolve(statusCode)
    })
  })
}

export class TestClient {
  readonly ws: WebSocket
  readonly received: AnyMessage[] = []
  private readonly pending: AnyMessage[] = []
  private readonly waiters: Waiter[] = []
  private closeInfo: { code: number; reason: string } | null = null
  private readonly closeWaiters: Array<(info: { code: number; reason: string }) => void> = []

  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.on('error', () => {
      // Tests assert closes explicitly; avoid unhandled client errors.
    })
    ws.on('message', (data) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(String(data))
      } catch {
        return
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return
      }
      const message = parsed as AnyMessage
      this.received.push(message)
      const waiterIndex = this.waiters.findIndex((waiter) =>
        waiter.predicate(message),
      )
      if (waiterIndex >= 0) {
        const waiter = this.waiters.splice(waiterIndex, 1)[0]
        if (waiter !== undefined) {
          clearTimeout(waiter.timer)
          waiter.resolve(message)
        }
      } else {
        this.pending.push(message)
      }
    })
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() }
      for (const waiter of this.closeWaiters.splice(0)) {
        waiter(this.closeInfo)
      }
    })
  }

  static connect(
    baseUrl: string,
    token?: string,
    options: ClientConnectOptions = {},
  ): Promise<TestClient> {
    const url = buildWsUrl(baseUrl, token)
    const ws = new WebSocket(url, {
      handshakeTimeout: 2000,
      ...(options.autoPong !== undefined ? { autoPong: options.autoPong } : {}),
    })
    return new Promise((resolve, reject) => {
      let settled = false
      ws.on('error', (error) => {
        if (!settled) {
          settled = true
          reject(error)
        }
      })
      ws.on('open', () => {
        if (settled) {
          return
        }
        settled = true
        resolve(new TestClient(ws))
      })
      ws.on('unexpected-response', (_request, response) => {
        if (settled) {
          return
        }
        settled = true
        const statusCode = response.statusCode ?? 0
        response.resume()
        ws.terminate()
        reject(new Error(`unexpected handshake status ${statusCode}`))
      })
    })
  }

  send(frame: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(frame))
  }

  sendRaw(data: string): void {
    this.ws.send(data)
  }

  async register(capabilities: string[] = []): Promise<AnyMessage> {
    this.send({
      action: 'device.register',
      requestId: 'register',
      capabilities,
    })
    return this.waitFor(
      (message) =>
        message.action === 'device.register' &&
        message.requestId === 'register' &&
        message.ok === true,
    )
  }

  waitFor(
    predicate: (message: AnyMessage) => boolean,
    timeoutMs = 2000,
  ): Promise<AnyMessage> {
    const pendingIndex = this.pending.findIndex(predicate)
    if (pendingIndex >= 0) {
      const message = this.pending.splice(pendingIndex, 1)[0]
      if (message !== undefined) {
        return Promise.resolve(message)
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) {
          this.waiters.splice(index, 1)
        }
        reject(new Error('timed out waiting for a relay message'))
      }, timeoutMs)
      const waiter: Waiter = { predicate, resolve, reject, timer }
      this.waiters.push(waiter)
    })
  }

  waitForClose(
    timeoutMs = 2000,
  ): Promise<{ code: number; reason: string }> {
    if (this.closeInfo !== null) {
      return Promise.resolve(this.closeInfo)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('timed out waiting for the socket to close'))
      }, timeoutMs)
      this.closeWaiters.push((info) => {
        clearTimeout(timer)
        resolve(info)
      })
    })
  }

  close(): void {
    this.ws.close()
  }

  terminate(): void {
    this.ws.terminate()
  }
}

export interface TestRelay {
  baseUrl: string
  config: RelayConfig
  logger: ReturnType<typeof createCaptureLogger>['logger']
  logs: CapturedLog[]
  dir: string
  tokens: Record<string, CreatedToken>
  close(): Promise<void>
}

export async function startTestRelay(
  deviceNames: string[],
  overrides: Partial<RelayConfig> = {},
): Promise<TestRelay> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-butler-relay-test-'))
  const tokenStorePath = path.join(dir, 'tokens.json')
  const store = new TokenStore(tokenStorePath)
  const tokens: Record<string, CreatedToken> = {}
  for (const deviceName of deviceNames) {
    tokens[deviceName] = store.createToken(deviceName)
  }

  const config: RelayConfig = {
    host: '127.0.0.1',
    adminToken: 'admin-test-token',
    queueTtlMs: 300_000,
    queueMaxPerDevice: 100,
    maxFrameBytes: 65_536,
    rateLimitPerSec: 10,
    maxConnections: 1000,
    maxDevices: 500,
    pingIntervalMs: 30_000,
    pingMaxMissed: 2,
    ...overrides,
    tokenStorePath,
    port: 0,
  }

  const capture = createCaptureLogger()
  let server: RunningRelayServer
  try {
    server = await startRelayServer(config, { logger: capture.logger })
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }

  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    config,
    logger: capture.logger,
    logs: capture.entries,
    dir,
    tokens,
    close: async () => {
      await server.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
