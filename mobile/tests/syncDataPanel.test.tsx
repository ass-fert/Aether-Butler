// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import SyncDataPanel from '../src/components/SyncDataPanel'
import { SyncClient } from '../src/core/syncClient'
import type {
  SyncDomain,
  SyncPullPayload,
  SyncSnapshotPayload,
  SyncWritePayload,
} from '../../shared/sync'
import type {
  IncomingMessage,
  RoutedIncomingMessage,
  SendResult,
  TransportStatus,
} from '../src/transport/types'

class FakeManager {
  status: TransportStatus = { kind: 'relay', state: 'connected' }
  readonly pulls: SyncPullPayload[] = []
  readonly writes: { payload: SyncWritePayload; eventId: string }[] = []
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
    this.pulls.push(payload)
    queueMicrotask(() => {
      this.emit({
        kind: 'sync.snapshot',
        snapshot: sampleSnapshot(payload.domain, eventId),
      })
    })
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
}

function sampleSnapshot(
  domain: SyncDomain,
  replyTo: string,
): SyncSnapshotPayload {
  if (domain === 'task') {
    return {
      replyTo,
      domain,
      ok: true,
      generatedAt: 1,
      items: [
        {
          id: 1,
          title: '整理房间',
          type: 'todo',
          status: 'pending',
          dueAt: 1_800_000_000_000,
          startTime: '09:00',
          priority: 'normal',
          source: 'relay',
          updatedAt: 1,
        },
      ],
    }
  }
  if (domain === 'reminder') {
    return {
      replyTo,
      domain,
      ok: true,
      generatedAt: 1,
      items: [
        {
          id: 'rem-1',
          title: '吃药',
          dueAt: 1_800_000_000_000,
          status: 'snoozed',
          source: 'ai',
          updatedAt: 1,
        },
      ],
    }
  }
  return {
    replyTo,
    domain,
    ok: true,
    generatedAt: 1,
    finance: {
      month: '2026-12',
      total: 35,
      byCategory: [{ category: '餐饮', total: 35 }],
      recent: [
        {
          id: 1,
          amount: 35,
          category: '餐饮',
          desc: '午饭',
          date: '2026-12-20',
          createdAt: 1,
        },
      ],
    },
  }
}

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

async function renderLoaded(): Promise<{
  manager: FakeManager
  client: SyncClient
}> {
  const manager = new FakeManager()
  let sequence = 0
  const client = new SyncClient(manager, {
    createEventId: () => `e${String(++sequence)}`,
  })
  client.start()
  client.setDataPageActive(true)
  await settle()
  render(
    <SyncDataPanel
      client={client}
      relayConfigured
      status={{ kind: 'relay', state: 'connected' }}
    />,
  )
  return { manager, client }
}

describe('手机数据页', () => {
  it('LAN 通道只显示需切换中继，不展示表单', async () => {
    const manager = new FakeManager()
    const client = new SyncClient(manager)
    client.start()
    render(
      <SyncDataPanel
        client={client}
        relayConfigured
        status={{ kind: 'lan', state: 'connected' }}
      />,
    )
    expect(screen.getByText('需切换中继')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '添加待办' })).toBeNull()
  })

  it('展示任务/提醒/记账字段，并显示 PC 本地月汇总', async () => {
    await renderLoaded()
    expect(await screen.findByText('整理房间')).toBeTruthy()
    expect(screen.getByText('吃药')).toBeTruthy()
    expect(screen.getByText('午饭')).toBeTruthy()
    expect(screen.getByText('本月合计：¥35.00')).toBeTruthy()
    expect(screen.getByText(/截止 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/)).toBeTruthy()
    expect(screen.getAllByText('来源：中继').length).toBeGreaterThan(0)
    expect(screen.getByText('已推迟')).toBeTruthy()
  })

  it('非法金额在手机端先校验，不发送写命令', async () => {
    const { manager } = await renderLoaded()
    const amount = screen.getByLabelText('金额')
    fireEvent.change(amount, { target: { value: '1.234' } })
    fireEvent.click(screen.getByRole('button', { name: '记一笔' }))
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('金额')
    })
    expect(manager.writes).toHaveLength(0)
  })

  it('合法写命令进入 outbox 并交给中继发送', async () => {
    const { manager } = await renderLoaded()
    fireEvent.change(screen.getByLabelText('金额'), { target: { value: '35' } })
    fireEvent.change(screen.getByLabelText('分类'), { target: { value: '餐饮' } })
    fireEvent.change(screen.getByLabelText('说明'), { target: { value: '午饭' } })
    fireEvent.click(screen.getByRole('button', { name: '记一笔' }))
    await waitFor(() => {
      expect(manager.writes).toHaveLength(1)
    })
    expect(manager.writes[0]?.payload).toMatchObject({
      action: 'finance.add',
      amount: 35,
      category: '餐饮',
      desc: '午饭',
    })
    expect(screen.getByText(/已加入同步队列/)).toBeTruthy()
  })
})
