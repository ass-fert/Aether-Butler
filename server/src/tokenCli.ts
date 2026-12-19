import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { resolveTokenStorePath } from './config.js'
import { TokenStore, TokenStoreError } from './tokenStore.js'
import type { TokenRecord } from './types.js'

export interface TokenCliOutput {
  write(chunk: string): unknown
}

export interface PublicTokenView {
  id: string
  deviceName: string
  createdAt: number
  revokedAt?: number
  lastSeenAt?: number
}

export function toPublicTokenView(record: TokenRecord): PublicTokenView {
  return {
    id: record.id,
    deviceName: record.deviceName,
    createdAt: record.createdAt,
    ...(record.revokedAt !== undefined ? { revokedAt: record.revokedAt } : {}),
    ...(record.lastSeenAt !== undefined
      ? { lastSeenAt: record.lastSeenAt }
      : {}),
  }
}

function usage(): string {
  return [
    'Usage:',
    '  tokenCli create --name <deviceName>',
    '  tokenCli list',
    '  tokenCli revoke --id <deviceId>',
  ].join('\n')
}

function errorMessage(error: unknown): string {
  if (error instanceof TokenStoreError || error instanceof Error) {
    return error.message
  }
  return String(error)
}

export function runTokenCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  stdout: TokenCliOutput = process.stdout,
  stderr: TokenCliOutput = process.stderr,
): number {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        id: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    })

    const command = parsed.positionals[0]
    if (parsed.values.help || command === undefined) {
      stdout.write(`${usage()}\n`)
      return parsed.values.help || command === undefined ? 0 : 1
    }

    const store = new TokenStore(resolveTokenStorePath(env))
    if (command === 'create') {
      const name = parsed.values.name
      if (typeof name !== 'string' || name.trim().length === 0) {
        stderr.write('tokenCli: create requires --name <deviceName>\n')
        return 1
      }
      const created = store.createToken(name)
      stdout.write(
        `${JSON.stringify(
          {
            id: created.record.id,
            deviceName: created.record.deviceName,
            createdAt: created.record.createdAt,
            token: created.token,
          },
          null,
          2,
        )}\n`,
      )
      stderr.write(
        'tokenCli: the token is shown once; store it securely. Restart the relay if it is already running.\n',
      )
      return 0
    }

    if (command === 'list') {
      stdout.write(
        `${JSON.stringify(store.list().map(toPublicTokenView), null, 2)}\n`,
      )
      return 0
    }

    if (command === 'revoke') {
      const deviceId = parsed.values.id
      if (typeof deviceId !== 'string' || deviceId.length === 0) {
        stderr.write('tokenCli: revoke requires --id <deviceId>\n')
        return 1
      }
      const result = store.revoke(deviceId)
      if (result.record === null) {
        stderr.write(`tokenCli: device not found: ${deviceId}\n`)
        return 1
      }
      stdout.write(
        `${JSON.stringify(
          {
            ...toPublicTokenView(result.record),
            changed: result.changed,
          },
          null,
          2,
        )}\n`,
      )
      stderr.write(
        'tokenCli: restart the relay if it is running; use admin WS device.revoke for live revocation.\n',
      )
      return 0
    }

    stderr.write(`tokenCli: unknown command "${command}"\n${usage()}\n`)
    return 1
  } catch (error) {
    stderr.write(`tokenCli: ${errorMessage(error)}\n`)
    return 1
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (entry === undefined) {
    return false
  }
  return (
    pathToFileURL(path.resolve(entry)).href === import.meta.url ||
    /[\\/]tokenCli\.(?:ts|js)$/.test(entry)
  )
}

if (isMainModule()) {
  const code = runTokenCli(process.argv.slice(2))
  process.exitCode = code
}
