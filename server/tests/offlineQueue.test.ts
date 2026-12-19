import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OfflineQueue } from '../src/offlineQueue.js'
import type { Envelope } from '../src/types.js'

function envelope(eventId: string, sequence: number): Envelope {
  return {
    eventId,
    deviceId: 'sender',
    to: 'target',
    type: 'chat.message',
    capability: null,
    payload: { text: eventId },
    timestamp: 1,
    sequence,
    requiresAck: false,
  }
}

test('offline queue is FIFO, caps each device and evicts the oldest', () => {
  let now = 1000
  const queue = new OfflineQueue({
    ttlMs: 10_000,
    maxPerDevice: 2,
    now: () => now,
  })
  assert.deepEqual(queue.enqueue('device-b', envelope('e1', 1)), {
    dropped: 0,
    size: 1,
  })
  queue.enqueue('device-b', envelope('e2', 2))
  const capped = queue.enqueue('device-b', envelope('e3', 3))
  assert.deepEqual(capped, { dropped: 1, size: 2 })
  assert.equal(queue.total(), 2)
  assert.equal(queue.size('device-b'), 2)
  assert.equal(queue.dequeue('device-b')?.eventId, 'e2')
  assert.equal(queue.dequeue('device-b')?.eventId, 'e3')
  assert.equal(queue.dequeue('device-b'), undefined)
  assert.equal(queue.total(), 0)
})

test('offline queue drops entries at TTL and prunes all devices', () => {
  let now = 0
  const queue = new OfflineQueue({
    ttlMs: 1000,
    maxPerDevice: 10,
    now: () => now,
  })
  queue.enqueue('a', envelope('a1', 1))
  queue.enqueue('b', envelope('b1', 2))
  now = 999
  assert.equal(queue.total(), 2)
  now = 1000
  assert.equal(queue.pruneAll(), 2)
  assert.equal(queue.total(), 0)
  assert.equal(queue.dequeue('a'), undefined)

  now = 2000
  queue.enqueue('c', envelope('c1', 3))
  now = 3001
  assert.equal(queue.prune('c'), 1)
  assert.equal(queue.size('c'), 0)
})

test('drain sends FIFO and keeps the current item when send fails', () => {
  let now = 0
  const queue = new OfflineQueue({
    ttlMs: 10_000,
    maxPerDevice: 10,
    now: () => now,
  })
  queue.enqueue('target', envelope('e1', 1))
  queue.enqueue('target', envelope('e2', 2))

  const attempted: string[] = []
  const sent = queue.drain('target', (item) => {
    attempted.push(item.eventId)
    return item.eventId === 'e1'
  })
  assert.equal(sent, 1)
  assert.deepEqual(attempted, ['e1', 'e2'])
  assert.equal(queue.size('target'), 1)
  assert.equal(queue.dequeue('target')?.eventId, 'e2')

  queue.enqueue('target', envelope('e3', 3))
  assert.equal(queue.drain('target', () => false), 0)
  assert.equal(queue.size('target'), 1)
  queue.clearDevice('target')
  assert.equal(queue.size('target'), 0)
})

test('drain skips expired entries and clear drops everything', () => {
  let now = 0
  const queue = new OfflineQueue({
    ttlMs: 1000,
    maxPerDevice: 10,
    now: () => now,
  })
  queue.enqueue('target', envelope('expired', 1))
  now = 1000
  queue.enqueue('target', envelope('fresh', 2))
  const sentIds: string[] = []
  const sent = queue.drain('target', (item) => {
    sentIds.push(item.eventId)
    return true
  })
  assert.equal(sent, 1)
  assert.deepEqual(sentIds, ['fresh'])

  queue.enqueue('another', envelope('a1', 3))
  queue.clear()
  assert.equal(queue.total(), 0)
})
