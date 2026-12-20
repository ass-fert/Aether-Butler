import { describe, expect, it } from 'vitest'
import { LanTransport } from '../src/transport/lanTransport'
import type {
  IncomingMessage,
  TransportStatus,
} from '../src/transport/types'
import type { WebSocketLike } from '../src/transport/webSocket'

class FakeWebSocket implements WebSocketLike {
  readyState = 0
  readonly sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((data: string) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((code: number, reason: string) => void) | null = null

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
  }

  triggerOpen(): void {
    this.readyState = 1
    this.onopen?.()
  }

  triggerMessage(payload: unknown): void {
    this.onmessage?.(JSON.stringify(payload))
  }

  triggerClose(code = 1006): void {
    this.readyState = 3
    this.onclose?.(code, '')
  }
}

describe('LanTransport', () => {
  it('连接 /ws?token，发送 Batch B 帧，映射 ai_reply/info/error，关闭后离线', async () => {
    const socket = new FakeWebSocket()
    const urls: string[] = []
    const transport = new LanTransport(
      { baseUrl: 'http://192.168.1.10:8080', token: '123456' },
      (url) => {
        urls.push(url)
        return socket
      },
    )
    const messages: IncomingMessage[] = []
    const statuses: TransportStatus[] = []
    transport.onMessage((message) => {
      messages.push(message)
    })
    transport.onStatus((status) => {
      statuses.push(status)
    })
    const connected = transport.connect()
    socket.triggerOpen()
    await expect(connected).resolves.toBeUndefined()
    expect(urls[0]).toBe('ws://192.168.1.10:8080/ws?token=123456')
    expect(transport.kind).toBe('lan')
    expect(statuses.at(-1)?.state).toBe('connected')

    await expect(transport.sendChat(' 你好 ', 'evt-1')).resolves.toEqual({ ok: true })
    await expect(transport.sendMedia('toggle', 'evt-2')).resolves.toEqual({ ok: true })
    await expect(transport.sendMotion('Happy', 'evt-3')).resolves.toEqual({ ok: true })
    await expect(
      transport.sendSyncPull({ domain: 'task', limit: 50 }, 'evt-sync-1'),
    ).resolves.toEqual({ ok: false, message: '数据同步仅支持中继' })
    await expect(
      transport.sendSyncWrite(
        { action: 'task.add', title: '同步', dueAt: null },
        'evt-sync-2',
      ),
    ).resolves.toEqual({ ok: false, message: '数据同步仅支持中继' })
    expect(socket.sent.map((raw) => JSON.parse(raw))).toEqual([
      { type: 'chat', text: '你好' },
      { type: 'media', action: 'toggle' },
      { type: 'motion', action: 'Happy' },
    ])

    socket.triggerMessage({ type: 'ai_reply', text: 'AI 回复', at: 1 })
    socket.triggerMessage({ type: 'info', message: '已连接', at: 2 })
    socket.triggerMessage({ type: 'error', message: '格式错误' })
    expect(messages).toEqual([
      { kind: 'assistant', text: 'AI 回复' },
      { kind: 'status', text: '已连接' },
      { kind: 'error', text: '格式错误' },
    ])

    socket.triggerClose(1006)
    expect(statuses.at(-1)).toMatchObject({ kind: 'lan', state: 'offline' })
    expect(await transport.sendChat('断线后', 'evt-4')).toMatchObject({ ok: false })
    await transport.disconnect()
  })

  it('Token/地址非法时拒绝连接；连接过程中断开拒绝待完成的 Promise', async () => {
    const transport = new LanTransport(
      { baseUrl: 'http://192.168.1.10:8080', token: '12345' },
      () => {
        throw new Error('not reached')
      },
    )
    await expect(transport.connect()).rejects.toThrow('6 位数字')

    const socket = new FakeWebSocket()
    const pending = new LanTransport(
      { baseUrl: 'http://192.168.1.10:8080', token: '123456' },
      () => socket,
    )
    const connecting = pending.connect()
    await pending.disconnect()
    await expect(connecting).rejects.toThrow('连接已取消')
  })
})
