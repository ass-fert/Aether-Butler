import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { TokenRecord } from './types.js'

export class TokenStoreError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenStoreError'
  }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/**
 * Constant-time comparison for secret text. Both sides are hashed first so the
 * comparison never depends on the input length.
 */
export function timingSafeEqualString(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left, 'utf8').digest()
  const rightDigest = createHash('sha256').update(right, 'utf8').digest()
  return timingSafeEqual(leftDigest, rightDigest)
}

export interface CreatedToken {
  record: TokenRecord
  token: string
}

export interface RevokeResult {
  record: TokenRecord | null
  changed: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateTokenRecord(value: unknown, index: number): TokenRecord {
  if (!isRecord(value)) {
    throw new TokenStoreError(`token store record ${index} must be an object`)
  }

  const id = value.id
  const tokenHash = value.tokenHash
  const deviceName = value.deviceName
  const createdAt = value.createdAt
  const revokedAt = value.revokedAt
  const lastSeenAt = value.lastSeenAt

  if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
    throw new TokenStoreError(`token store record ${index} has an invalid id`)
  }
  if (typeof tokenHash !== 'string' || !/^[0-9a-f]{64}$/i.test(tokenHash)) {
    throw new TokenStoreError(
      `token store record ${index} has an invalid tokenHash`,
    )
  }
  if (
    typeof deviceName !== 'string' ||
    deviceName.trim().length === 0 ||
    deviceName.length > 80
  ) {
    throw new TokenStoreError(
      `token store record ${index} has an invalid deviceName`,
    )
  }
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
    throw new TokenStoreError(
      `token store record ${index} has an invalid createdAt`,
    )
  }
  if (
    revokedAt !== undefined &&
    (typeof revokedAt !== 'number' || !Number.isFinite(revokedAt))
  ) {
    throw new TokenStoreError(
      `token store record ${index} has an invalid revokedAt`,
    )
  }
  if (
    lastSeenAt !== undefined &&
    (typeof lastSeenAt !== 'number' || !Number.isFinite(lastSeenAt))
  ) {
    throw new TokenStoreError(
      `token store record ${index} has an invalid lastSeenAt`,
    )
  }

  return {
    id,
    tokenHash: tokenHash.toLowerCase(),
    deviceName,
    createdAt,
    ...(revokedAt !== undefined ? { revokedAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
  }
}

export class TokenStore {
  private readonly filePath: string
  private records: TokenRecord[] = []
  private readonly byId = new Map<string, TokenRecord>()
  private readonly byHash = new Map<string, TokenRecord>()

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath)
    this.load()
  }

  private load(): void {
    if (!existsSync(this.filePath)) {
      this.records = []
      this.byId.clear()
      this.byHash.clear()
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'invalid JSON'
      throw new TokenStoreError(
        `cannot read token store ${this.filePath}: ${reason}`,
      )
    }

    if (!Array.isArray(parsed)) {
      throw new TokenStoreError(
        `token store ${this.filePath} must contain a JSON array`,
      )
    }

    const records: TokenRecord[] = []
    const byId = new Map<string, TokenRecord>()
    const byHash = new Map<string, TokenRecord>()
    const seenHashes = new Set<string>()
    parsed.forEach((value, index) => {
      const record = validateTokenRecord(value, index)
      if (byId.has(record.id)) {
        throw new TokenStoreError(
          `token store ${this.filePath} contains duplicate id "${record.id}"`,
        )
      }
      if (seenHashes.has(record.tokenHash)) {
        throw new TokenStoreError(
          `token store ${this.filePath} contains duplicate tokenHash at record ${index}`,
        )
      }
      seenHashes.add(record.tokenHash)
      byId.set(record.id, record)
      if (record.revokedAt === undefined) {
        byHash.set(record.tokenHash, record)
      }
      records.push(record)
    })

    this.records = records
    this.byId.clear()
    this.byHash.clear()
    for (const record of records) {
      this.byId.set(record.id, record)
      if (record.revokedAt === undefined) {
        this.byHash.set(record.tokenHash, record)
      }
    }
  }

  private persist(): void {
    const directory = path.dirname(this.filePath)
    const temporaryPath = path.join(
      directory,
      `.${path.basename(this.filePath)}.${process.pid}.${randomUUID()}.tmp`,
    )
    try {
      mkdirSync(directory, { recursive: true })
      writeFileSync(
        temporaryPath,
        `${JSON.stringify(this.records, null, 2)}\n`,
        { encoding: 'utf8', mode: 0o600 },
      )
      renameSync(temporaryPath, this.filePath)
    } catch (error) {
      try {
        rmSync(temporaryPath, { force: true })
      } catch {
        // Best-effort cleanup; the original file is untouched.
      }
      const reason = error instanceof Error ? error.message : 'unknown error'
      throw new TokenStoreError(
        `cannot write token store ${this.filePath}: ${reason}`,
      )
    }
  }

  save(): void {
    this.persist()
  }

  createToken(deviceName: string, now: number = Date.now()): CreatedToken {
    const name = deviceName.trim()
    if (name.length === 0 || name.length > 80) {
      throw new TokenStoreError('deviceName must be 1-80 characters')
    }

    const token = randomBytes(32).toString('base64url')
    const record: TokenRecord = {
      id: randomUUID(),
      tokenHash: sha256Hex(token),
      deviceName: name,
      createdAt: now,
    }

    this.records.push(record)
    this.byId.set(record.id, record)
    this.byHash.set(record.tokenHash, record)
    try {
      this.persist()
    } catch (error) {
      this.records.pop()
      this.byId.delete(record.id)
      this.byHash.delete(record.tokenHash)
      throw error
    }
    return { record, token }
  }

  /**
   * Looks up the token by its hash dictionary, then compares the stored hash
   * against the computed hash in constant time.
   */
  authenticate(token: string): TokenRecord | null {
    if (token.length === 0) {
      return null
    }
    const hash = sha256Hex(token)
    const record = this.byHash.get(hash)
    if (record === undefined) {
      return null
    }
    if (record.revokedAt !== undefined) {
      return null
    }
    if (!timingSafeEqualString(record.tokenHash, hash)) {
      return null
    }
    return record
  }

  revoke(deviceId: string, now: number = Date.now()): RevokeResult {
    const record = this.byId.get(deviceId)
    if (record === undefined) {
      return { record: null, changed: false }
    }
    if (record.revokedAt !== undefined) {
      return { record, changed: false }
    }

    const previousRevokedAt = record.revokedAt
    record.revokedAt = now
    this.byHash.delete(record.tokenHash)
    try {
      this.persist()
    } catch (error) {
      record.revokedAt = previousRevokedAt
      if (record.revokedAt === undefined) {
        this.byHash.set(record.tokenHash, record)
      }
      throw error
    }
    return { record, changed: true }
  }

  touch(deviceId: string, now: number = Date.now()): TokenRecord | null {
    const record = this.byId.get(deviceId)
    if (record === undefined) {
      return null
    }
    record.lastSeenAt = now
    return record
  }

  getById(deviceId: string): TokenRecord | null {
    return this.byId.get(deviceId) ?? null
  }

  isActive(deviceId: string): boolean {
    const record = this.byId.get(deviceId)
    return record !== undefined && record.revokedAt === undefined
  }

  list(): TokenRecord[] {
    return this.records.map((record) => ({ ...record }))
  }

  get size(): number {
    return this.records.length
  }
}
