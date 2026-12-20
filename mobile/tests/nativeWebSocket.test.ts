import { describe, expect, it, vi } from 'vitest'
import { createNativeWebSocketFactory } from '../src/native/nativeWebSocket'
import type {
  NativeSocketEvent,
  NativeSocketPlugin,
} from '../src/native/nativeWebSocket'

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function createSocketPlugin() {
  const listeners = new Set<(event: NativeSocketEvent) => void>()
  const plugin = {
    wsConnect: vi.fn(async (_options: { id: string; url: string }) => undefined),
    wsSend: vi.fn(async (_options: { id: string; data: string }) => undefined),
    wsClose: vi.fn(async (_options: { id: string }) => undefined),
    addListener: vi.fn(async (_eventName, listener) => {
      listeners.add(listener)
      return {
        remove: async () => {
          listeners.delete(listener)
        },
      }
    }),
  }
  return {
    plugin: plugin as unknown as NativeSocketPlugin,
    raw: plugin,
    emit: (event: NativeSocketEvent): void => {
      for (const listener of listeners) {
        listener(event)
      }
    },
    listenerCount: (): number => listeners.size,
  }
}

describe('NativeWebSocketAdapter（复用 WebSocketFactory seam）', () => {
  it('连接、open/message/close 事件、发送与关闭', async () => {
    const harness = createSocketPlugin()
    const factory = createNativeWebSocketFactory(harness.plugin)
    const socket = factory('ws://192.168.1.10:8080/ws?token=123456')
    expect(socket.readyState).toBe(0)
    await flushMicrotasks()
    expect(harness.raw.wsConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        url: 'ws://192.168.1.10:8080/ws?token=123456',
      }),
    )
    const id = harness.raw.wsConnect.mock.calls[0]?.[0] as unknown as { id: string }

    const opened = vi.fn()
    const received = vi.fn()
    const closed = vi.fn()
    socket.onopen = opened
    socket.onmessage = received
    socket.onclose = closed

    harness.emit({ id: id.id, type: 'open' })
    await flushMicrotasks()
    expect(opened).toHaveBeenCalledTimes(1)
    expect(socket.readyState).toBe(1)

    harness.emit({ id: id.id, type: 'message', data: '{"type":"info"}' })
    await flushMicrotasks()
    expect(received).toHaveBeenCalledWith('{"type":"info"}')

    socket.send('{"type":"chat"}')
    expect(harness.raw.wsSend).toHaveBeenCalledWith({
      id: id.id,
      data: '{"type":"chat"}',
    })

    harness.emit({ id: id.id, type: 'close', code: 4003, reason: 'revoked' })
    await flushMicrotasks()
    expect(closed).toHaveBeenCalledWith(4003, 'revoked')
    expect(socket.readyState).toBe(3)
    expect(harness.listenerCount()).toBe(0)
  })

  it('连接失败产生 error + close(1006)；close 会清理监听且避免迟到事件', async () => {
    const harness = createSocketPlugin()
    harness.raw.wsConnect.mockRejectedValueOnce(new Error('network'))
    const factory = createNativeWebSocketFactory(harness.plugin)
    const socket = factory('wss://relay.example.test/ws?token=secret')
    const errors = vi.fn()
    const closed = vi.fn()
    const lateMessage = vi.fn()
    socket.onerror = errors
    socket.onclose = closed
    socket.onmessage = lateMessage
    await flushMicrotasks()
    expect(errors).toHaveBeenCalledTimes(1)
    expect(closed).toHaveBeenCalledWith(1006, '')
    expect(socket.readyState).toBe(3)
    expect(harness.listenerCount()).toBe(0)

    harness.raw.wsClose.mockClear()
    const second = createSocketPlugin()
    const secondFactory = createNativeWebSocketFactory(second.plugin)
    const closing = secondFactory('ws://192.168.1.10:8080/ws?token=123456')
    closing.close()
    await flushMicrotasks()
    expect(second.raw.wsConnect).not.toHaveBeenCalled()
    expect(second.raw.wsClose).toHaveBeenCalledTimes(1)
  })
})
