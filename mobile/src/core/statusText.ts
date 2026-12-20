import type { TransportStatus } from '../transport/types'

const MAX_RETRIES = 10

function channelLabel(kind: TransportStatus['kind']): string {
  if (kind === 'lan') {
    return 'LAN'
  }
  if (kind === 'relay') {
    return '中继'
  }
  return '未连接'
}

export function describeTransportStatus(
  status: TransportStatus,
  now: number,
): string {
  if (status.state === 'connected') {
    return `已连接 · ${channelLabel(status.kind)}`
  }
  if (status.state === 'connecting') {
    return status.kind === null
      ? '连接中…'
      : `连接中 · ${channelLabel(status.kind)}`
  }
  if (status.state === 'reconnecting') {
    if (status.retryCount !== undefined && status.retryCount > 0) {
      const count = Math.min(status.retryCount, MAX_RETRIES)
      if (status.nextRetryAt !== undefined) {
        const seconds = Math.max(
          0,
          Math.ceil((status.nextRetryAt - now) / 1000),
        )
        return `重连中（第 ${String(count)}/${String(MAX_RETRIES)} 次，${String(seconds)}s 后）`
      }
      return `重连中（第 ${String(count)}/${String(MAX_RETRIES)} 次）`
    }
    return '重连中…'
  }
  if (status.state === 'error') {
    return '连接错误'
  }
  return status.message !== undefined && status.message.length > 0
    ? `离线：${status.message}`
    : '离线'
}

export function describeTransportDetail(status: TransportStatus): string {
  if (status.state === 'connected') {
    return status.kind === 'lan'
      ? '通过电脑端局域网遥控连接'
      : '通过中继服务器连接'
  }
  if (status.message !== undefined) {
    return status.message
  }
  return ''
}
