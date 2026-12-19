import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import type { RelayConfig } from '../src/types.js'
import {
  handshakeStatus,
  startTestRelay,
  TestClient,
  type TestRelay,
} from './helpers.js'

interface Health {
  ok: boolean
  service: string
  version: string
  uptimeSec: number
  onlineDevices: number
  queuedMessages: number
  connections: number
  timestamp: number
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

async function setup(
  t: TestContext,
  deviceNames: string[],
  overrides: Partial<RelayConfig> = {},
): Promise<TestRelay> {
  const relay = await startTestRelay(deviceNames, overrides)
  t.after(async () => {
    await relay.close()
  })
  return relay
}

async function health(relay: TestRelay): Promise<Health> {
  const response = await fetch(`${relay.baseUrl}/health`)
  assert.equal(response.status, 200)
  return (await response.json()) as Health
}

async function eventually(
  check: () => Promise<boolean>,
  message: string,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) {
      return
    }
    await delay(25)
  }
  throw new Error(message)
}

function readTokenRecords(relay: TestRelay): Array<Record<string, any>> {
  return JSON.parse(
    readFileSync(path.join(relay.dir, 'tokens.json'), 'utf8'),
  ) as Array<Record<string, any>>
}

test('authenticates device/admin tokens and health reports the package version', async (t) => {
  const relay = await setup(t, ['Device A'])
  const packageJson = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ) as { version: string }

  assert.equal(await handshakeStatus(relay.baseUrl, 'not-a-token'), 401)
  assert.equal(await handshakeStatus(relay.baseUrl), 401)

  const initial = await health(relay)
  assert.equal(initial.ok, true)
  assert.equal(initial.service, 'ai-butler-relay')
  assert.equal(initial.version, packageJson.version)
  assert.equal(initial.version, '1.1.0')
  assert.equal(initial.onlineDevices, 0)
  assert.equal(initial.queuedMessages, 0)
  assert.equal(typeof initial.uptimeSec, 'number')
  assert.equal(typeof initial.timestamp, 'number')

  const deviceToken = relay.tokens['Device A']?.token
  assert.ok(deviceToken)
  const device = await TestClient.connect(relay.baseUrl, deviceToken)
  await device.register(['chat'])
  assert.equal((await health(relay)).onlineDevices, 1)

  const adminToken = relay.config.adminToken
  assert.ok(adminToken)
  const admin = await TestClient.connect(relay.baseUrl, adminToken)
  admin.send({
    action: 'presence.list',
    requestId: 'admin-presence',
  })
  const presence = await admin.waitFor(
    (message) =>
      message.action === 'presence.list' &&
      message.requestId === 'admin-presence',
  )
  assert.equal(presence.ok, true)
  assert.equal(presence.data.devices.length, 1)
  assert.equal(presence.data.devices[0].deviceId, relay.tokens['Device A']?.record.id)

  device.close()
  await device.waitForClose()
  await eventually(
    async () => (await health(relay)).onlineDevices === 0,
    'online count did not drop after disconnect',
  )
})

test('routes unicast and broadcast, queues offline unicast, and lists presence', async (t) => {
  const relay = await setup(t, ['Device A', 'Device B', 'Device C', 'Device D'])
  const a = relay.tokens['Device A']!
  const b = relay.tokens['Device B']!
  const c = relay.tokens['Device C']!
  const d = relay.tokens['Device D']!

  const clientA = await TestClient.connect(relay.baseUrl, a.token)
  const clientB = await TestClient.connect(relay.baseUrl, b.token)
  const clientC = await TestClient.connect(relay.baseUrl, c.token)
  await clientA.register(['chat'])
  await clientB.register(['chat'])
  await clientC.register(['chat'])

  clientA.send({
    action: 'message.route',
    requestId: 'r-unicast',
    to: b.record.id,
    eventId: 'evt-unicast',
    type: 'chat.message',
    capability: 'chat',
    payload: { text: 'hello B' },
    requiresAck: false,
  })
  const [bUnicast, aUnicast] = await Promise.all([
    clientB.waitFor((message) => message.eventId === 'evt-unicast'),
    clientA.waitFor(
      (message) =>
        message.action === 'message.route' &&
        message.requestId === 'r-unicast',
    ),
  ])
  assert.equal(aUnicast.ok, true)
  assert.deepEqual(aUnicast.data, {
    eventId: 'evt-unicast',
    delivery: 'online',
    recipients: 1,
  })
  assert.deepEqual(Object.keys(bUnicast).sort(), [
    'capability',
    'deviceId',
    'eventId',
    'payload',
    'requiresAck',
    'sequence',
    'timestamp',
    'to',
    'type',
  ])
  assert.equal(bUnicast.deviceId, a.record.id)
  assert.equal(bUnicast.to, b.record.id)
  assert.equal(bUnicast.type, 'chat.message')
  assert.equal(bUnicast.capability, 'chat')
  assert.deepEqual(bUnicast.payload, { text: 'hello B' })
  assert.equal(typeof bUnicast.timestamp, 'number')
  assert.equal(bUnicast.sequence, 1)
  assert.equal(bUnicast.requiresAck, false)

  clientA.send({
    action: 'message.route',
    requestId: 'r-broadcast',
    to: 'broadcast',
    eventId: 'evt-broadcast',
    type: 'chat.message',
    capability: null,
    payload: { text: 'hello all' },
    requiresAck: true,
  })
  const [bBroadcast, cBroadcast, aBroadcast] = await Promise.all([
    clientB.waitFor((message) => message.eventId === 'evt-broadcast'),
    clientC.waitFor((message) => message.eventId === 'evt-broadcast'),
    clientA.waitFor(
      (message) =>
        message.action === 'message.route' &&
        message.requestId === 'r-broadcast',
    ),
  ])
  assert.equal(aBroadcast.ok, true)
  assert.equal(aBroadcast.data.delivery, 'broadcast')
  assert.equal(aBroadcast.data.recipients, 2)
  assert.equal(bBroadcast.to, 'broadcast')
  assert.equal(cBroadcast.to, 'broadcast')
  assert.equal(bBroadcast.sequence, 2)
  assert.equal(bBroadcast.capability, null)
  assert.equal(bBroadcast.requiresAck, true)
  await delay(50)
  assert.equal(
    clientA.received.some((message) => message.eventId === 'evt-broadcast'),
    false,
  )
  assert.equal((await health(relay)).queuedMessages, 0)

  clientA.send({
    action: 'message.route',
    requestId: 'r-offline',
    to: d.record.id,
    eventId: 'evt-offline',
    type: 'sync.ping',
    payload: { text: 'for D' },
    requiresAck: false,
  })
  const aOffline = await clientA.waitFor(
    (message) =>
      message.action === 'message.route' &&
      message.requestId === 'r-offline',
  )
  assert.equal(aOffline.ok, true)
  assert.equal(aOffline.data.delivery, 'queued')
  assert.equal(aOffline.data.recipients, 0)
  assert.equal((await health(relay)).queuedMessages, 1)

  const clientD = await TestClient.connect(relay.baseUrl, d.token)
  await clientD.register()
  const dQueued = await clientD.waitFor(
    (message) => message.eventId === 'evt-offline',
  )
  assert.equal(dQueued.deviceId, a.record.id)
  assert.equal(dQueued.to, d.record.id)
  assert.equal(dQueued.sequence, 3)
  assert.equal(dQueued.requiresAck, false)
  assert.equal(
    clientD.received.some((message) => message.eventId === 'evt-broadcast'),
    false,
  )
  await eventually(
    async () => (await health(relay)).queuedMessages === 0,
    'offline queue was not drained',
  )

  clientA.send({ action: 'presence.list', requestId: 'r-presence' })
  const presence = await clientA.waitFor(
    (message) =>
      message.action === 'presence.list' && message.requestId === 'r-presence',
  )
  assert.equal(presence.ok, true)
  assert.equal(presence.data.devices.length, 4)
  const first = presence.data.devices[0] as Record<string, unknown>
  assert.deepEqual(Object.keys(first).sort(), [
    'capabilities',
    'deviceId',
    'deviceName',
    'lastSeenAt',
  ])
  assert.equal(JSON.stringify(presence.data).includes('tokenHash'), false)
  assert.equal(JSON.stringify(presence.data).includes(a.token), false)
})

test('rate limits every application frame and resets the bucket on replacement', async (t) => {
  const relay = await setup(t, ['Device A'], { rateLimitPerSec: 3 })
  const token = relay.tokens['Device A']!.token
  const client = await TestClient.connect(relay.baseUrl, token)

  for (let index = 0; index < 4; index += 1) {
    client.send({ action: 'ping', requestId: `p${index}` })
  }
  for (let index = 0; index < 3; index += 1) {
    const pong = await client.waitFor(
      (message) =>
        message.action === 'pong' && message.requestId === `p${index}`,
    )
    assert.equal(pong.ok === undefined || pong.ok === true, true)
  }
  const limited = await client.waitFor(
    (message) =>
      message.action === 'error' &&
      message.ok === false &&
      message.error?.code === 'RATE_LIMITED',
  )
  assert.equal(limited.action, 'error')
  assert.equal(client.ws.readyState, WebSocket.OPEN)

  const replacement = await TestClient.connect(relay.baseUrl, token)
  const oldClose = await client.waitForClose()
  assert.equal(oldClose.code, 4001)
  replacement.send({ action: 'ping', requestId: 'after-replacement' })
  const pong = await replacement.waitFor(
    (message) =>
      message.action === 'pong' &&
      message.requestId === 'after-replacement',
  )
  assert.equal(pong.action, 'pong')
})

test('rate limit counts invalid JSON frames', async (t) => {
  const relay = await setup(t, ['Device A'], { rateLimitPerSec: 2 })
  const client = await TestClient.connect(
    relay.baseUrl,
    relay.tokens['Device A']!.token,
  )

  client.sendRaw('not json')
  client.sendRaw('still not json')
  client.sendRaw('third invalid frame')

  await client.waitFor(
    (message) =>
      message.action === 'error' &&
      message.error?.code === 'INVALID_JSON',
  )
  await client.waitFor(
    (message) =>
      message.action === 'error' &&
      message.error?.code === 'INVALID_JSON',
  )
  const limited = await client.waitFor(
    (message) =>
      message.action === 'error' &&
      message.error?.code === 'RATE_LIMITED',
  )
  assert.equal(limited.action, 'error')
  assert.equal(client.ws.readyState, WebSocket.OPEN)
})

test('closes frames above MAX_FRAME_BYTES with code 1009', async (t) => {
  const relay = await setup(t, ['Device A'])
  const client = await TestClient.connect(
    relay.baseUrl,
    relay.tokens['Device A']!.token,
  )
  client.sendRaw(
    JSON.stringify({ action: 'ping', nonce: 'x'.repeat(70_000) }),
  )
  const closeInfo = await client.waitForClose(3000)
  assert.equal(closeInfo.code, 1009)
  await delay(50)
  assert.equal(
    relay.logs.some(
      (entry) => entry.fields.errorCode === 'FRAME_TOO_LARGE',
    ),
    true,
  )
})

test('revokes online and offline devices, audits admin revoke, and hides token details', async (t) => {
  const relay = await setup(t, ['Device A', 'Device B'])
  const a = relay.tokens['Device A']!
  const b = relay.tokens['Device B']!
  const adminToken = relay.config.adminToken!
  const admin = await TestClient.connect(relay.baseUrl, adminToken)
  const clientA = await TestClient.connect(relay.baseUrl, a.token)
  await clientA.register()

  clientA.send({
    action: 'device.revoke',
    requestId: 'r-device-revoke',
    deviceId: b.record.id,
  })
  const forbidden = await clientA.waitFor(
    (message) =>
      message.action === 'error' &&
      message.requestId === 'r-device-revoke',
  )
  assert.equal(forbidden.error.code, 'FORBIDDEN')

  const secretPayload = 'private-payload-should-not-be-logged'
  clientA.send({
    action: 'message.route',
    requestId: 'r-queue-b',
    to: b.record.id,
    eventId: 'evt-queue-b',
    type: 'sync.data',
    payload: { secret: secretPayload },
  })
  const queued = await clientA.waitFor(
    (message) =>
      message.action === 'message.route' &&
      message.requestId === 'r-queue-b',
  )
  assert.equal(queued.data.delivery, 'queued')

  admin.send({
    action: 'device.revoke',
    requestId: 'revoke-a',
    deviceId: a.record.id,
  })
  const firstRevoke = await admin.waitFor(
    (message) =>
      message.action === 'device.revoke' &&
      message.requestId === 'revoke-a',
  )
  assert.equal(firstRevoke.ok, true)
  assert.equal(firstRevoke.data.changed, true)
  assert.equal(firstRevoke.data.deviceId, a.record.id)
  const revokedAt = firstRevoke.data.revokedAt
  assert.equal(typeof revokedAt, 'number')
  const closeInfo = await clientA.waitForClose()
  assert.equal(closeInfo.code, 4003)
  assert.equal(await handshakeStatus(relay.baseUrl, a.token), 401)

  admin.send({
    action: 'device.revoke',
    requestId: 'revoke-a-again',
    deviceId: a.record.id,
  })
  const secondRevoke = await admin.waitFor(
    (message) =>
      message.action === 'device.revoke' &&
      message.requestId === 'revoke-a-again',
  )
  assert.equal(secondRevoke.data.changed, false)
  assert.equal(secondRevoke.data.revokedAt, revokedAt)

  assert.equal((await health(relay)).queuedMessages, 1)
  admin.send({
    action: 'device.revoke',
    requestId: 'revoke-b',
    deviceId: b.record.id,
  })
  const revokeB = await admin.waitFor(
    (message) =>
      message.action === 'device.revoke' &&
      message.requestId === 'revoke-b',
  )
  assert.equal(revokeB.data.changed, true)
  await eventually(
    async () => (await health(relay)).queuedMessages === 0,
    'revoked device queue was not cleared',
  )
  assert.equal(await handshakeStatus(relay.baseUrl, b.token), 401)

  admin.send({
    action: 'device.revoke',
    requestId: 'revoke-missing',
    deviceId: 'missing-device',
  })
  const missing = await admin.waitFor(
    (message) =>
      message.action === 'error' &&
      message.requestId === 'revoke-missing',
  )
  assert.equal(missing.error.code, 'DEVICE_NOT_FOUND')

  const audits = relay.logs.filter(
    (entry) => entry.fields.event === 'admin.revoke',
  )
  assert.equal(audits.length, 4)
  for (const audit of audits) {
    assert.equal(audit.fields.action, 'device.revoke')
    assert.equal(typeof audit.fields.deviceId, 'string')
  }

  const allLogs = JSON.stringify(relay.logs)
  assert.equal(allLogs.includes(secretPayload), false)
  assert.equal(allLogs.includes(a.token), false)
  assert.equal(allLogs.includes(b.token), false)
  assert.equal(allLogs.includes(adminToken), false)

  const records = readTokenRecords(relay)
  assert.equal(
    records.find((record) => record.id === a.record.id)?.revokedAt,
    revokedAt,
  )
  assert.equal(
    typeof records.find((record) => record.id === b.record.id)?.revokedAt,
    'number',
  )
  assert.equal(
    JSON.stringify(records).includes(a.token),
    false,
  )
})

test('unknown and revoked targets use the same TARGET_NOT_FOUND error', async (t) => {
  const relay = await setup(t, ['Device A', 'Device B'])
  const a = relay.tokens['Device A']!
  const b = relay.tokens['Device B']!
  const admin = await TestClient.connect(
    relay.baseUrl,
    relay.config.adminToken!,
  )
  const clientA = await TestClient.connect(relay.baseUrl, a.token)
  await clientA.register()

  admin.send({
    action: 'device.revoke',
    requestId: 'revoke-b',
    deviceId: b.record.id,
  })
  await admin.waitFor(
    (message) =>
      message.action === 'device.revoke' &&
      message.requestId === 'revoke-b',
  )

  clientA.send({
    action: 'message.route',
    requestId: 'to-revoked',
    to: b.record.id,
    eventId: 'evt-revoked',
    type: 'chat.message',
    payload: {},
  })
  const revokedError = await clientA.waitFor(
    (message) =>
      message.action === 'error' &&
      message.requestId === 'to-revoked',
  )
  assert.equal(revokedError.error.code, 'TARGET_NOT_FOUND')

  clientA.send({
    action: 'message.route',
    requestId: 'to-unknown',
    to: 'unknown-device',
    eventId: 'evt-unknown',
    type: 'chat.message',
    payload: {},
  })
  const unknownError = await clientA.waitFor(
    (message) =>
      message.action === 'error' &&
      message.requestId === 'to-unknown',
  )
  assert.equal(unknownError.error.code, 'TARGET_NOT_FOUND')
})

test('handshake limits reject over capacity and allow a same-device replacement', async (t) => {
  const relay = await setup(t, ['Device A', 'Device B'], {
    maxDevices: 1,
    maxConnections: 2,
  })
  const a = relay.tokens['Device A']!
  const b = relay.tokens['Device B']!
  const first = await TestClient.connect(relay.baseUrl, a.token)
  assert.equal(await handshakeStatus(relay.baseUrl, b.token), 503)

  const replacement = await TestClient.connect(relay.baseUrl, a.token)
  assert.equal((await first.waitForClose()).code, 4001)
  void replacement

  const adminToken = relay.config.adminToken!
  const admin = await TestClient.connect(relay.baseUrl, adminToken)
  void admin
  assert.equal(await handshakeStatus(relay.baseUrl, adminToken), 503)
})

test('protocol heartbeat closes a socket that stops ponging', async (t) => {
  const relay = await setup(t, ['Device A'], {
    pingIntervalMs: 50,
    pingMaxMissed: 2,
  })
  const client = await TestClient.connect(
    relay.baseUrl,
    relay.tokens['Device A']!.token,
    { autoPong: false },
  )
  const closeInfo = await client.waitForClose(3000)
  assert.equal(closeInfo.code, 4008)
  assert.equal(
    relay.logs.some((entry) => entry.fields.event === 'ws.heartbeat_timeout'),
    true,
  )
})

test('persists lastSeenAt on register and disconnect', async (t) => {
  const relay = await setup(t, ['Device A'])
  const token = relay.tokens['Device A']!
  const client = await TestClient.connect(relay.baseUrl, token.token)
  await client.register()
  const registered = readTokenRecords(relay).find(
    (record) => record.id === token.record.id,
  )
  assert.equal(typeof registered?.lastSeenAt, 'number')
  const registeredAt = registered?.lastSeenAt as number

  await delay(10)
  client.close()
  await client.waitForClose()
  await delay(50)
  const disconnected = readTokenRecords(relay).find(
    (record) => record.id === token.record.id,
  )
  assert.equal(typeof disconnected?.lastSeenAt, 'number')
  assert.ok((disconnected?.lastSeenAt as number) >= registeredAt)
})

test('ADMIN_TOKEN is optional and admin actions are disabled when unset', async (t) => {
  const relay = await setup(t, ['Device A'], { adminToken: undefined })
  const client = await TestClient.connect(
    relay.baseUrl,
    relay.tokens['Device A']!.token,
  )
  await client.register()
  client.send({
    action: 'device.revoke',
    requestId: 'disabled-revoke',
    deviceId: relay.tokens['Device A']!.record.id,
  })
  const error = await client.waitFor(
    (message) =>
      message.action === 'error' &&
      message.requestId === 'disabled-revoke',
  )
  assert.equal(error.error.code, 'FORBIDDEN')
  assert.equal(await handshakeStatus(relay.baseUrl, 'admin-test-token'), 401)
  assert.equal(
    relay.logs.some((entry) => entry.fields.event === 'admin.disabled'),
    true,
  )
})
