import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  sha256Hex,
  TokenStore,
  TokenStoreError,
} from '../src/tokenStore.js'

function makeDirectory(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-butler-relay-token-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('createToken stores only a 256-bit hash and the 32-byte token is shown once', (t) => {
  const dir = makeDirectory(t)
  const file = path.join(dir, 'tokens.json')
  const store = new TokenStore(file)
  const created = store.createToken('Alice Desktop')

  assert.equal(Buffer.from(created.token, 'base64url').length, 32)
  assert.equal(created.token.length, 43)
  assert.equal(created.record.tokenHash, sha256Hex(created.token))
  assert.equal(created.record.deviceName, 'Alice Desktop')
  assert.equal(store.size, 1)
  assert.equal(store.authenticate(created.token)?.id, created.record.id)
  assert.equal(store.authenticate('not-the-token'), null)

  const raw = readFileSync(file, 'utf8')
  const parsed = JSON.parse(raw) as Array<Record<string, unknown>>
  assert.ok(Array.isArray(parsed))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]?.tokenHash, created.record.tokenHash)
  assert.equal(raw.includes(created.token), false)
  assert.equal(existsSync(file), true)
  assert.equal(readdirSync(dir).some((name) => name.endsWith('.tmp')), false)
})

test('token store reloads, authenticates, and persists revocation', (t) => {
  const dir = makeDirectory(t)
  const file = path.join(dir, 'tokens.json')
  const store = new TokenStore(file)
  const created = store.createToken('Bob Phone', 1000)
  const reloaded = new TokenStore(file)
  assert.equal(reloaded.authenticate(created.token)?.deviceName, 'Bob Phone')

  const revoked = reloaded.revoke(created.record.id, 2000)
  assert.equal(revoked.changed, true)
  assert.equal(revoked.record?.revokedAt, 2000)
  assert.equal(reloaded.authenticate(created.token), null)
  assert.equal(reloaded.getById(created.record.id)?.revokedAt, 2000)

  const again = reloaded.revoke(created.record.id, 3000)
  assert.equal(again.changed, false)
  assert.equal(again.record?.revokedAt, 2000)
  assert.equal(
    (new TokenStore(file)).authenticate(created.token),
    null,
  )
})

test('revoking an unknown id is a no-op and touch persists lastSeenAt', (t) => {
  const dir = makeDirectory(t)
  const file = path.join(dir, 'tokens.json')
  const store = new TokenStore(file)
  const created = store.createToken('Carol Tablet')

  assert.deepEqual(store.revoke('missing'), { record: null, changed: false })
  store.touch(created.record.id, 5000)
  store.save()
  const reloaded = new TokenStore(file)
  assert.equal(reloaded.getById(created.record.id)?.lastSeenAt, 5000)
  assert.equal(reloaded.authenticate(created.token)?.id, created.record.id)
})

test('a corrupt token store fails with a readable error and is not rebuilt', (t) => {
  const dir = makeDirectory(t)
  const file = path.join(dir, 'tokens.json')
  writeFileSync(file, '{ definitely not json', 'utf8')

  assert.throws(
    () => new TokenStore(file),
    (error: unknown) =>
      error instanceof TokenStoreError &&
      error.message.includes(file) &&
      error.message.includes('cannot read token store'),
  )
  assert.equal(readFileSync(file, 'utf8'), '{ definitely not json')

  writeFileSync(file, '{"tokens":[]}', 'utf8')
  assert.throws(
    () => new TokenStore(file),
    (error: unknown) =>
      error instanceof TokenStoreError &&
      error.message.includes('must contain a JSON array'),
  )
  assert.equal(readFileSync(file, 'utf8'), '{"tokens":[]}')
})

test('a missing token file is an empty store and is created only on write', (t) => {
  const dir = makeDirectory(t)
  const file = path.join(dir, 'missing', 'tokens.json')
  const store = new TokenStore(file)
  assert.equal(store.size, 0)
  assert.equal(existsSync(file), false)
  store.createToken('Dave Laptop')
  assert.equal(existsSync(file), true)
})
