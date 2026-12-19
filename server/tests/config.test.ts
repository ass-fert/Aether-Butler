import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { ConfigError, loadConfig, resolveTokenStorePath } from '../src/config.js'

test('loadConfig applies the documented defaults', () => {
  const config = loadConfig({})
  assert.equal(config.port, 8787)
  assert.equal(config.host, '0.0.0.0')
  assert.equal(config.adminToken, undefined)
  assert.equal(config.queueTtlMs, 300_000)
  assert.equal(config.queueMaxPerDevice, 100)
  assert.equal(config.maxFrameBytes, 65_536)
  assert.equal(config.rateLimitPerSec, 10)
  assert.equal(config.maxConnections, 1000)
  assert.equal(config.maxDevices, 500)
  assert.equal(config.pingIntervalMs, 30_000)
  assert.equal(config.pingMaxMissed, 2)
  assert.equal(config.logFile, undefined)
  assert.ok(config.tokenStorePath.endsWith(path.join('server', 'data', 'tokens.json')))
})

test('loadConfig reads overrides and resolves relative paths', () => {
  const config = loadConfig({
    PORT: '0',
    HOST: '127.0.0.1',
    ADMIN_TOKEN: '  admin-secret  ',
    TOKEN_STORE_PATH: 'custom/tokens.json',
    QUEUE_TTL_MS: '12000',
    QUEUE_MAX_PER_DEVICE: '7',
    MAX_FRAME_BYTES: '2048',
    RATE_LIMIT_PER_SEC: '3',
    MAX_CONNECTIONS: '20',
    MAX_DEVICES: '10',
    WS_PING_INTERVAL_MS: '100',
    WS_PING_MAX_MISSED: '4',
    LOG_FILE: 'logs/relay.log',
  })
  assert.equal(config.port, 0)
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.adminToken, 'admin-secret')
  assert.equal(
    config.tokenStorePath,
    path.resolve(process.cwd(), 'custom/tokens.json'),
  )
  assert.equal(config.queueTtlMs, 12000)
  assert.equal(config.queueMaxPerDevice, 7)
  assert.equal(config.maxFrameBytes, 2048)
  assert.equal(config.rateLimitPerSec, 3)
  assert.equal(config.maxConnections, 20)
  assert.equal(config.maxDevices, 10)
  assert.equal(config.pingIntervalMs, 100)
  assert.equal(config.pingMaxMissed, 4)
  assert.equal(config.logFile, path.resolve(process.cwd(), 'logs/relay.log'))
  assert.equal(
    resolveTokenStorePath({ TOKEN_STORE_PATH: 'another.json' }),
    path.resolve(process.cwd(), 'another.json'),
  )
})

test('loadConfig rejects invalid numeric values', () => {
  assert.throws(() => loadConfig({ PORT: '70000' }), ConfigError)
  assert.throws(() => loadConfig({ PORT: 'not-a-number' }), ConfigError)
  assert.throws(() => loadConfig({ MAX_CONNECTIONS: '0' }), ConfigError)
  assert.throws(() => loadConfig({ RATE_LIMIT_PER_SEC: '-1' }), ConfigError)
  assert.throws(() => loadConfig({ MAX_FRAME_BYTES: '1.5' }), ConfigError)
})
