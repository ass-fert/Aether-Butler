import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createLogger } from '../src/logger.js'
import type { LogFields } from '../src/types.js'

test('logger emits JSONL with a timestamp and mirrors to LOG_FILE', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-butler-relay-log-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const logFile = path.join(dir, 'relay.log')
  let stdout = ''
  const logger = createLogger({
    logFile,
    stdout: {
      write: (chunk: string) => {
        stdout += chunk
        return true
      },
    },
    clock: () => new Date('2026-01-02T03:04:05.000Z'),
  })

  logger.info({
    event: 'admin.revoke',
    deviceId: 'device-1',
    action: 'device.revoke',
  })

  const expected = {
    ts: '2026-01-02T03:04:05.000Z',
    level: 'info',
    event: 'admin.revoke',
    deviceId: 'device-1',
    action: 'device.revoke',
  }
  assert.deepEqual(JSON.parse(stdout.trim()), expected)
  assert.deepEqual(JSON.parse(readFileSync(logFile, 'utf8').trim()), expected)

  const allowedKeys = new Set<keyof LogFields>([
    'event',
    'deviceId',
    'action',
    'type',
    'errorCode',
    'count',
    'onlineDevices',
    'queuedMessages',
    'reason',
  ])
  const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>
  for (const key of Object.keys(parsed)) {
    if (key !== 'ts' && key !== 'level') {
      assert.equal(allowedKeys.has(key as keyof LogFields), true)
    }
  }
})
