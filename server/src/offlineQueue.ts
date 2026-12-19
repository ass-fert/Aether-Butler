import type { Envelope, QueuedEnvelope } from './types.js'

export interface OfflineQueueOptions {
  ttlMs: number
  maxPerDevice: number
  now?: () => number
}

export interface EnqueueResult {
  dropped: number
  size: number
}

export class OfflineQueue {
  private readonly ttlMs: number
  private readonly maxPerDevice: number
  private readonly now: () => number
  private readonly queues = new Map<string, QueuedEnvelope[]>()

  constructor(options: OfflineQueueOptions) {
    this.ttlMs = options.ttlMs
    this.maxPerDevice = options.maxPerDevice
    this.now = options.now ?? (() => Date.now())
  }

  private pruneList(queue: QueuedEnvelope[], now: number): QueuedEnvelope[] {
    return queue.filter((item) => item.expireAt > now)
  }

  enqueue(deviceId: string, envelope: Envelope): EnqueueResult {
    const now = this.now()
    const existing = this.pruneList(this.queues.get(deviceId) ?? [], now)
    existing.push({ envelope, expireAt: now + this.ttlMs })
    let dropped = 0
    if (existing.length > this.maxPerDevice) {
      dropped = existing.length - this.maxPerDevice
      existing.splice(0, dropped)
    }
    this.queues.set(deviceId, existing)
    return { dropped, size: existing.length }
  }

  prune(deviceId: string): number {
    const now = this.now()
    const queue = this.queues.get(deviceId)
    if (queue === undefined) {
      return 0
    }
    const before = queue.length
    const pruned = this.pruneList(queue, now)
    if (pruned.length === 0) {
      this.queues.delete(deviceId)
    } else {
      this.queues.set(deviceId, pruned)
    }
    return before - pruned.length
  }

  pruneAll(): number {
    let removed = 0
    for (const deviceId of [...this.queues.keys()]) {
      removed += this.prune(deviceId)
    }
    return removed
  }

  dequeue(deviceId: string): Envelope | undefined {
    const queue = this.queues.get(deviceId)
    if (queue === undefined) {
      return undefined
    }
    const now = this.now()
    while (queue.length > 0) {
      const item = queue.shift()
      if (item === undefined) {
        break
      }
      if (item.expireAt > now) {
        if (queue.length === 0) {
          this.queues.delete(deviceId)
        }
        return item.envelope
      }
    }
    this.queues.delete(deviceId)
    return undefined
  }

  /**
   * Sends queued envelopes in FIFO order. Items are removed only after the
   * callback returns true; a failed send leaves the current item for retry.
   */
  drain(
    deviceId: string,
    send: (envelope: Envelope) => boolean,
  ): number {
    const queue = this.queues.get(deviceId)
    if (queue === undefined) {
      return 0
    }
    const now = this.now()
    let sent = 0
    while (queue.length > 0) {
      const item = queue[0]
      if (item === undefined || item.expireAt <= now) {
        queue.shift()
        continue
      }
      let delivered = false
      try {
        delivered = send(item.envelope)
      } catch {
        delivered = false
      }
      if (!delivered) {
        break
      }
      queue.shift()
      sent += 1
    }
    if (queue.length === 0) {
      this.queues.delete(deviceId)
    }
    return sent
  }

  clearDevice(deviceId: string): void {
    this.queues.delete(deviceId)
  }

  clear(): void {
    this.queues.clear()
  }

  size(deviceId: string): number {
    return this.queues.get(deviceId)?.length ?? 0
  }

  total(): number {
    let total = 0
    for (const queue of this.queues.values()) {
      total += queue.length
    }
    return total
  }
}
