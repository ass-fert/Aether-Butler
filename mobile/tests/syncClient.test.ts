import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SYNC_CHANGED_DEBOUNCE_MS,
  type SyncDomain,
  type SyncPullPayload,
  type SyncSnapshotPayload,
  type SyncWritePayload,
} from '../../shared/sync'
import { SyncClient } from '../src/core/syncClient'
import type {
  IncomingMessage,
  RoutedIncomingMessage,
  SendResult,
  TransportStatus,
} from '../src/transport/types'

interface PullCall {
  payload: SyncPullPayload
  eventId: string
}

interface WriteCall {
  payload: SyncWritePayload
  eventId: string
}

function emptySnapshot(
  domain: SyncDomain,
  replyTo: string,
): SyncSnapshotPayload {
  if (domain === 'task') {
    return { replyTo, domain, ok: true, generatedAt: 1, items: [] }
  }
  if (domain === 'reminder') {
    return { replyTo, domain, ok: true, generatedAt: 1, items: [] }
  }
  return {
    replyTo,
    domain,
    ok: true,
    generatedAt: 1,
    finance: { month: '2026-12', total: 0, byCategory: [], recent: [] },
  }
}

class FakeManager {
  status: TransportStatus = { kind: 'relay', state: 'connected' }
  autoCompletePulls = true
  readonly pulls: PullCall[] = []
  readonly writes: WriteCall[] = []
  private readonly messageListeners = new Set<
    (message: RoutedIncomingMessage) => void
  >()
  private readonly statusListeners = new Set<(status: TransportStatus) => void>()

  getStatus(): TransportStatus {
    return this.status
  }

  onMessage(listener: (message: RoutedIncomingMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => {
      this.messageListeners.delete(listener)
    }
  }

  onStatus(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  sendSyncPull(payload: SyncPullPayload, eventId: string): Promise<SendResult> {
    this.pulls.push({ payload, eventId })
    if (this.autoCompletePulls) {
      queueMicrotask(() => {
        this.emit({
          kind: 'sync.snapshot',
          snapshot: emptySnapshot(payload.domain, eventId),
        })
      })
    }
    return Promise.resolve({ ok: true })
  }

  sendSyncWrite(payload: SyncWritePayload, eventId: string): Promise<SendResult> {
    this.writes.push({ payload, eventId })
    return Promise.resolve({ ok: true })
  }

  emit(message: IncomingMessage): void {
    const routed: RoutedIncomingMessage = { ...message, channel: 'relay' }
    for (const listener of this.messageListeners) {
      listener(routed)
    }
  }

  setStatus(status: TransportStatus): void {
    this.status = status
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}

function makeClient(
  manager: FakeManager,
  ids: string[] = ['e1', 'e2', 'e3', 'e4', 'e5'],
): SyncClient {
  let index = 0
  return new SyncClient(manager, {
    createEventId: () => {
      const id = ids[index] ?? `e${String(index + 1)}`
      index += 1
      return id
    },
  })
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
})

describe('SyncClient 内存 outbox', () => {
  it('严格 FIFO 写入，收到回执后才发送下一条', async () => {
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()

    const first = client.enqueueWrite({
      action: 'finance.add',
      amount: 10,
      date: '2026-12-20',
    })
    const second = client.enqueueWrite({
      action: 'task.add',
      title: '第二条',
      dueAt: null,
    })
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    await settle()
    expect(manager.writes.map((call) => call.eventId)).toEqual(['e1'])
    expect(client.getState().outbox.map((item) => item.status)).toEqual([
      'sent',
      'queued',
    ])

    manager.emit({
      kind: 'sync.receipt',
      receipt: {
        replyTo: 'e1',
        action: 'finance.add',
        ok: true,
        entityId: 1,
        summary: '已记账',
        duplicate: false,
        at: 1,
      },
    })
    await settle()
    expect(manager.writes.map((call) => call.eventId)).toEqual(['e1', 'e2'])
    expect(client.getState().outbox).toHaveLength(1)
    expect(client.getState().outbox[0]?.eventId).toBe('e2')
  })

  it('断线把等待回执的队列项退回，重连后按同 eventId 补发', async () => {
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()
    expect(
      client.enqueueWrite({
        action: 'task.add',
        title: '断线重发',
        dueAt: null,
      }).ok,
    ).toBe(true)
    await settle()
    expect(manager.writes).toHaveLength(1)

    manager.setStatus({ kind: null, state: 'offline' })
    await settle()
    expect(client.getState().outbox[0]?.status).toBe('queued')

    manager.setStatus({ kind: 'relay', state: 'connected' })
    await settle()
    expect(manager.writes).toHaveLength(2)
    expect(manager.writes[0]?.eventId).toBe(manager.writes[1]?.eventId)
    expect(manager.writes[1]?.payload).toEqual(manager.writes[0]?.payload)
  })

  it('duplicate 成功移除并显示未重复写入；invalid/conflict 移除并提示重新提交；db_error 保留可重试', async () => {
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()
    client.enqueueWrite({ action: 'finance.add', amount: 1, date: '2026-12-20' })
    await settle()
    manager.emit({
      kind: 'sync.receipt',
      receipt: {
        replyTo: 'e1',
        action: 'finance.add',
        ok: true,
        entityId: 1,
        summary: '已记账',
        duplicate: true,
        at: 1,
      },
    })
    expect(client.getState().outbox).toHaveLength(0)
    expect(client.getState().lastNotice).toBe('已存在（未重复写入）')
    expect(client.getState().lastError).toBe('')

    client.enqueueWrite({ action: 'task.add', title: '冲突', dueAt: null })
    await settle()
    manager.emit({
      kind: 'sync.receipt',
      receipt: {
        replyTo: 'e2',
        action: 'task.add',
        ok: false,
        code: 'event_id_conflict',
        message: '该 eventId 已用于其他写入',
        at: 1,
      },
    })
    expect(client.getState().outbox).toHaveLength(0)
    expect(client.getState().lastError).toContain('请重新提交')

    const third = client.enqueueWrite({
      action: 'reminder.add',
      title: '提醒',
      dueAt: 1_800_000_000_000,
    })
    expect(third.ok).toBe(true)
    await settle()
    manager.emit({
      kind: 'sync.receipt',
      receipt: {
        replyTo: third.eventId ?? '',
        action: 'reminder.add',
        ok: false,
        code: 'db_error',
        message: '写入失败',
        at: 1,
      },
    })
    expect(client.getState().outbox).toHaveLength(1)
    expect(client.getState().outbox[0]?.status).toBe('failed')
    expect(client.getState().lastError).toBe('写入失败')
    const beforeRetry = manager.writes.length
    client.retryFailed()
    await settle()
    expect(manager.writes.length).toBe(beforeRetry + 1)
    expect(client.getState().outbox[0]?.status).toBe('sent')
  })

  it('客户端先校验写命令，失败不进入 outbox', () => {
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()
    const result = client.enqueueWrite({
      action: 'finance.add',
      amount: 1.234,
      date: '2026-12-20',
    })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('金额')
    expect(client.getState().outbox).toHaveLength(0)
    expect(manager.writes).toHaveLength(0)
  })

  it('内存 outbox 上限 100 条，满后拒绝新命令', () => {
    const manager = new FakeManager()
    manager.status = { kind: null, state: 'offline' }
    const client = makeClient(manager)
    client.start()
    for (let index = 0; index < 100; index += 1) {
      expect(
        client.enqueueWrite({
          action: 'task.add',
          title: `任务 ${String(index)}`,
          dueAt: null,
        }).ok,
      ).toBe(true)
    }
    expect(client.getState().outbox).toHaveLength(100)
    const overflow = client.enqueueWrite({
      action: 'task.add',
      title: '第 101 条',
      dueAt: null,
    })
    expect(overflow.ok).toBe(false)
    expect(overflow.message).toContain('队列已满')
    expect(client.getState().outbox).toHaveLength(100)
    expect(manager.writes).toHaveLength(0)
  })
})

describe('SyncClient 拉取与防抖', () => {
  it('sync.changed 同 domain 500ms 防抖，不同 domain 独立，只拉对应 domain', async () => {
    vi.useFakeTimers()
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()
    client.setDataPageActive(true)
    await settle()
    manager.pulls.length = 0

    manager.emit({ kind: 'sync.changed', changed: { domain: 'task', at: 1 } })
    await vi.advanceTimersByTimeAsync(400)
    manager.emit({ kind: 'sync.changed', changed: { domain: 'task', at: 2 } })
    manager.emit({ kind: 'sync.changed', changed: { domain: 'reminder', at: 3 } })
    await vi.advanceTimersByTimeAsync(499)
    expect(manager.pulls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(manager.pulls.map((call) => call.payload.domain)).toEqual([
      'task',
      'reminder',
    ])
  })

  it('数据页不活跃时只标 dirty，切回后立即拉取', async () => {
    vi.useFakeTimers()
    const manager = new FakeManager()
    const client = makeClient(manager)
    client.start()
    client.setDataPageActive(true)
    await settle()
    manager.pulls.length = 0
    client.setDataPageActive(false)

    manager.emit({ kind: 'sync.changed', changed: { domain: 'task', at: 1 } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(manager.pulls).toHaveLength(0)

    client.setDataPageActive(true)
    await settle()
    expect(manager.pulls.map((call) => call.payload.domain)).toEqual(['task'])
  })

  it('too_large 显示指定提示且不覆盖已有列表', async () => {
    const manager = new FakeManager()
    manager.autoCompletePulls = false
    const client = makeClient(manager)
    client.start()
    client.setDataPageActive(true)
    const taskPull = manager.pulls.find((call) => call.payload.domain === 'task')
    if (taskPull === undefined) {
      throw new Error('missing task pull')
    }
    manager.emit({
      kind: 'sync.snapshot',
      snapshot: {
        replyTo: taskPull.eventId,
        domain: 'task',
        ok: false,
        generatedAt: 1,
        code: 'too_large',
        message: '数据过多，请在 PC 端查看',
      },
    })
    expect(client.getState().lastError).toBe('数据过多，请在 PC 端查看')
    expect(client.getState().loaded.task).toBe(false)
  })

  it('默认拉取上限为任务/提醒 50、记账 20，且同一 domain 不并发重复拉取', async () => {
    vi.useFakeTimers()
    const manager = new FakeManager()
    manager.autoCompletePulls = false
    const client = makeClient(manager)
    client.start()
    client.setDataPageActive(true)
    await settle()
    const initial = manager.pulls.map((call) => ({
      domain: call.payload.domain,
      limit: call.payload.limit,
    }))
    expect(initial).toEqual([
      { domain: 'task', limit: 50 },
      { domain: 'reminder', limit: 50 },
      { domain: 'finance', limit: 20 },
    ])

    manager.emit({ kind: 'sync.changed', changed: { domain: 'task', at: 1 } })
    await vi.advanceTimersByTimeAsync(SYNC_CHANGED_DEBOUNCE_MS)
    expect(manager.pulls).toHaveLength(3)
    expect(client.getState().pendingPulls).toBe(3)
  })
})
