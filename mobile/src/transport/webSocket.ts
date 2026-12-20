export const WEB_SOCKET_OPEN = 1

/**
 * 浏览器 WebSocket 的最小适配层，便于传输层单测注入假 socket。
 * 回调不暴露 DOM Event，避免事件对象形状和生命周期泄漏到协议层。
 */
export interface WebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((data: string) => void) | null
  onerror: (() => void) | null
  onclose: ((code: number, reason: string) => void) | null
}

export type WebSocketFactory = (url: string) => WebSocketLike

export function createBrowserWebSocket(url: string): WebSocketLike {
  const socket = new WebSocket(url)
  const adapter: WebSocketLike = {
    get readyState() {
      return socket.readyState
    },
    send: (data) => {
      socket.send(data)
    },
    close: () => {
      socket.close()
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  }
  socket.onopen = () => {
    adapter.onopen?.()
  }
  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      adapter.onmessage?.(event.data)
    }
  }
  socket.onerror = () => {
    adapter.onerror?.()
  }
  socket.onclose = (event) => {
    adapter.onclose?.(event.code, event.reason)
  }
  return adapter
}
