import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RelayConfig } from './types.js'

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export function resolveTokenStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.TOKEN_STORE_PATH?.trim()
  if (configured) {
    return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured)
  }
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'data',
    'tokens.json',
  )
}

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]
  if (raw === undefined || raw.trim() === '') {
    return fallback
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(
      `${name} must be an integer between ${min} and ${max}; got "${raw}"`,
    )
  }
  return value
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const port = readInteger(env, 'PORT', 8787, 0, 65535)
  const host = env.HOST?.trim() || '0.0.0.0'
  const adminToken = env.ADMIN_TOKEN?.trim() || undefined
  const logFileValue = env.LOG_FILE?.trim()

  return {
    port,
    host,
    adminToken,
    tokenStorePath: resolveTokenStorePath(env),
    queueTtlMs: readInteger(env, 'QUEUE_TTL_MS', 300_000, 1, Number.MAX_SAFE_INTEGER),
    queueMaxPerDevice: readInteger(
      env,
      'QUEUE_MAX_PER_DEVICE',
      100,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    maxFrameBytes: readInteger(
      env,
      'MAX_FRAME_BYTES',
      65_536,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    rateLimitPerSec: readInteger(
      env,
      'RATE_LIMIT_PER_SEC',
      10,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    maxConnections: readInteger(
      env,
      'MAX_CONNECTIONS',
      1000,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    maxDevices: readInteger(env, 'MAX_DEVICES', 500, 1, Number.MAX_SAFE_INTEGER),
    pingIntervalMs: readInteger(
      env,
      'WS_PING_INTERVAL_MS',
      30_000,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    pingMaxMissed: readInteger(
      env,
      'WS_PING_MAX_MISSED',
      2,
      1,
      Number.MAX_SAFE_INTEGER,
    ),
    logFile: logFileValue
      ? path.isAbsolute(logFileValue)
        ? logFileValue
        : path.resolve(process.cwd(), logFileValue)
      : undefined,
  }
}
