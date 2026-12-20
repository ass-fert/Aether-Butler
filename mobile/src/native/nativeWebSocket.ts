import { registerPlugin } from '@capacitor/core'
import { createId } from '../core/ids'
import type { WebSocketFactory, WebSocketLike } from '../transport/webSocket'

export interface NativeSocketEvent {
  id: string
  type: 'open' | 'message' | 'error' | 'close'
  data?: string
  code?: number
  reason?: string
}

export interface NativeSocketListenerHandle {
  remove: () => Promise<void>
}

export interface NativeSocketPlugin {
  wsConnect(options: { id: string; url: string }): Promise<void>
  wsSend(options: { id: string; data: string }): Promise<void>
  wsClose(options: { id: string }): Promise<void>
  addListener(
    eventName: 'wsEvent',
    listener: (event: NativeSocketEvent) => void,
  ): Promise<NativeSocketListenerHandle>
}

const ButlerWebSocket = registerPlugin<NativeSocketPlugin>('ButlerWebSocket')

class NativeWebSocketAdapter implements WebSocketLike {
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((data: string) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((code: number, reason: string) => void) | null = null

  private readonly id = createId()
  private listener: NativeSocketListenerHandle | null = null
  private closed = false

  constructor(
    private readonly plugin: NativeSocketPlugin,
    url: string,
  ) {
    void this.start(url)
  }

  send(data: string): void {
    if (this.readyState !== 1 || this.closed) {
      return
    }
    void this.plugin.wsSend({ id: this.id, data }).catch(() => {
      this.handleEvent({ id: this.id, type: 'error' })
    })
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.readyState = 3
    void this.plugin.wsClose({ id: this.id }).catch(() => undefined)
    this.cleanup()
  }

  private async start(url: string): Promise<void> {
    try {
      this.listener = await this.plugin.addListener('wsEvent', (event) => {
        if (event.id === this.id) {
          this.handleEvent(event)
        }
      })
      if (this.closed) {
        this.cleanup()
        return
      }
      await this.plugin.wsConnect({ id: this.id, url })
    } catch {
      this.handleEvent({ id: this.id, type: 'error' })
      this.handleEvent({ id: this.id, type: 'close', code: 1006 })
    }
  }

  private handleEvent(event: NativeSocketEvent): void {
    if (this.closed) {
      return
    }
    queueMicrotask(() => {
      if (this.closed) {
        return
      }
      switch (event.type) {
        case 'open':
          this.readyState = 1
          this.onopen?.()
          break
        case 'message':
          if (typeof event.data === 'string') {
            this.onmessage?.(event.data)
          }
          break
        case 'error':
          this.onerror?.()
          break
        case 'close':
          this.closed = true
          this.readyState = 3
          this.cleanup()
          this.onclose?.(event.code ?? 1006, event.reason ?? '')
          break
      }
    })
  }

  private cleanup(): void {
    const listener = this.listener
    this.listener = null
    if (listener !== null) {
      void listener.remove().catch(() => undefined)
    }
  }
}

/**
 * 复用 I-3 transport 的 WebSocketFactory seam：原生壳用 OkHttp WebSocket，
 * Web/PWA 仍使用 createBrowserWebSocket。
 */
export function createNativeWebSocketFactory(
  plugin: NativeSocketPlugin = ButlerWebSocket,
): WebSocketFactory {
  return (url: string): WebSocketLike =>
    new NativeWebSocketAdapter(plugin, url)
}

export { ButlerWebSocket }
