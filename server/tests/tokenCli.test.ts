import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { runTokenCli } from '../src/tokenCli.js'
import { TokenStore } from '../src/tokenStore.js'

function makeEnvironment(t: { after: (fn: () => void) => void }): {
  dir: string
  env: NodeJS.ProcessEnv
} {
  const dir = mkdtempSync(path.join(tmpdir(), 'ai-butler-relay-cli-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir,
    env: { TOKEN_STORE_PATH: path.join(dir, 'tokens.json') },
  }
}

function capture(): {
  stream: { write(chunk: string): boolean }
  text: () => string
} {
  let output = ''
  return {
    stream: {
      write: (chunk: string) => {
        output += chunk
        return true
      },
    },
    text: () => output,
  }
}

test('token CLI create prints the token once and list exposes no secrets', (t) => {
  const { dir, env } = makeEnvironment(t)
  const stdout = capture()
  const stderr = capture()

  const createCode = runTokenCli(
    ['create', '--name', 'Phone'],
    env,
    stdout.stream,
    stderr.stream,
  )
  assert.equal(createCode, 0)
  const created = JSON.parse(stdout.text()) as {
    id: string
    deviceName: string
    token: string
  }
  assert.equal(created.deviceName, 'Phone')
  assert.equal(created.token.length, 43)
  assert.equal(Buffer.from(created.token, 'base64url').length, 32)
  assert.equal(stdout.text().split(created.token).length - 1, 1)
  assert.equal(stderr.text().includes(created.token), false)

  const fileText = readFileSync(path.join(dir, 'tokens.json'), 'utf8')
  assert.equal(fileText.includes(created.token), false)
  assert.equal(
    (new TokenStore(path.join(dir, 'tokens.json'))).authenticate(created.token)
      ?.id,
    created.id,
  )

  const listOut = capture()
  const listCode = runTokenCli(['list'], env, listOut.stream, capture().stream)
  assert.equal(listCode, 0)
  const listText = listOut.text()
  const rows = JSON.parse(listText) as Array<Record<string, unknown>>
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), [
    'createdAt',
    'deviceName',
    'id',
  ])
  assert.equal(listText.includes('tokenHash'), false)
  assert.equal(listText.includes(created.token), false)
})

test('token CLI revoke is idempotent and list includes revokedAt only as metadata', (t) => {
  const { env } = makeEnvironment(t)
  const createOut = capture()
  runTokenCli(
    ['create', '--name', 'Tablet'],
    env,
    createOut.stream,
    capture().stream,
  )
  const created = JSON.parse(createOut.text()) as { id: string; token: string }

  const firstOut = capture()
  assert.equal(
    runTokenCli(
      ['revoke', '--id', created.id],
      env,
      firstOut.stream,
      capture().stream,
    ),
    0,
  )
  const first = JSON.parse(firstOut.text()) as {
    changed: boolean
    revokedAt: number
  }
  assert.equal(first.changed, true)
  assert.equal(typeof first.revokedAt, 'number')

  const secondOut = capture()
  assert.equal(
    runTokenCli(
      ['revoke', '--id', created.id],
      env,
      secondOut.stream,
      capture().stream,
    ),
    0,
  )
  const second = JSON.parse(secondOut.text()) as {
    changed: boolean
    revokedAt: number
  }
  assert.equal(second.changed, false)
  assert.equal(second.revokedAt, first.revokedAt)

  const listOut = capture()
  runTokenCli(['list'], env, listOut.stream, capture().stream)
  const rows = JSON.parse(listOut.text()) as Array<Record<string, unknown>>
  assert.equal(rows[0]?.revokedAt, first.revokedAt)
  assert.equal(listOut.text().includes('tokenHash'), false)
  assert.equal(listOut.text().includes(created.token), false)
})

test('token CLI returns a readable error for missing files and missing arguments', (t) => {
  const { dir, env } = makeEnvironment(t)
  const corruptFile = path.join(dir, 'bad-tokens.json')
  writeFileSync(corruptFile, '{bad', 'utf8')

  const err = capture()
  const code = runTokenCli(
    ['list'],
    { TOKEN_STORE_PATH: corruptFile },
    capture().stream,
    err.stream,
  )
  assert.equal(code, 1)
  assert.ok(err.text().includes('cannot read token store'))
  assert.equal(readFileSync(corruptFile, 'utf8'), '{bad')

  const missing = capture()
  assert.equal(
    runTokenCli(['create'], env, capture().stream, missing.stream),
    1,
  )
  assert.ok(missing.text().includes('requires --name'))
})
