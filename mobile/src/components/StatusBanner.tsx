import type { ReactElement } from 'react'
import type { TransportStatus } from '../transport/types'
import {
  describeTransportDetail,
  describeTransportStatus,
} from '../core/statusText'

export interface StatusBannerProps {
  status: TransportStatus
  now: number
  relayTargetMissing: boolean
}

function dotClass(status: TransportStatus): string {
  if (status.state === 'connected') {
    return 'status-dot status-dot-online'
  }
  if (status.state === 'error') {
    return 'status-dot status-dot-error'
  }
  if (status.state === 'connecting' || status.state === 'reconnecting') {
    return 'status-dot status-dot-pending'
  }
  return 'status-dot'
}

export default function StatusBanner({
  status,
  now,
  relayTargetMissing,
}: StatusBannerProps): ReactElement {
  const detail = describeTransportDetail(status)
  const missingTarget =
    relayTargetMissing && status.kind === 'relay' && status.state === 'connected'
  return (
    <section className="status-banner" aria-live="polite">
      <div className="status-line">
        <span className={dotClass(status)} />
        <strong>{describeTransportStatus(status, now)}</strong>
      </div>
      {detail.length > 0 ? <p className="status-detail">{detail}</p> : null}
      {missingTarget ? (
        <p className="status-warning">
          缺少 PC 设备 ID：已连接但无法发送。请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID。
        </p>
      ) : null}
    </section>
  )
}
