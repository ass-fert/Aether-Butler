import type { ReactElement } from 'react'

export interface ConnectionPanelProps {
  lanBaseUrl: string
  lanToken: string
  relayServerUrl: string
  relayDeviceToken: string
  relayPcDeviceId: string
  relayTargetMissing: boolean
  busy: boolean
  canDisconnect: boolean
  nativeShell: boolean
  showScan: boolean
  scanning: boolean
  notice: string
  onLanBaseUrlChange: (value: string) => void
  onLanTokenChange: (value: string) => void
  onRelayServerUrlChange: (value: string) => void
  onRelayDeviceTokenChange: (value: string) => void
  onRelayPcDeviceIdChange: (value: string) => void
  onConnect: () => void
  onDisconnect: () => void
  onClearLanToken: () => void
  onClearRelayToken: () => void
  onScanQr: () => void
}

export default function ConnectionPanel({
  lanBaseUrl,
  lanToken,
  relayServerUrl,
  relayDeviceToken,
  relayPcDeviceId,
  relayTargetMissing,
  busy,
  canDisconnect,
  nativeShell,
  showScan,
  scanning,
  notice,
  onLanBaseUrlChange,
  onLanTokenChange,
  onRelayServerUrlChange,
  onRelayDeviceTokenChange,
  onRelayPcDeviceIdChange,
  onConnect,
  onDisconnect,
  onClearLanToken,
  onClearRelayToken,
  onScanQr,
}: ConnectionPanelProps): ReactElement {
  return (
    <details className="connection-panel" open>
      <summary>连接与配对</summary>
      {notice.length > 0 ? (
        <p className="notice" role="status">
          {notice}
        </p>
      ) : null}
      <div className="form-section">
        <h2>局域网（LAN）</h2>
        <p className="hint">
          {nativeShell
            ? '扫描电脑 LAN 配对二维码后会自动填入地址与 6 位 Token，并触发连接。'
            : '扫码打开电脑上的局域网页面时，会自动填入当前地址与 6 位 Token，并尝试一次自动连接。'}
        </p>
        {showScan ? (
          <button
            type="button"
            className="small-button scan-button"
            disabled={scanning || busy}
            onClick={onScanQr}
          >
            {scanning ? '扫码中…' : '扫码连接 PC'}
          </button>
        ) : null}
        <label htmlFor="lan-base-url">LAN 地址</label>
        <input
          id="lan-base-url"
          type="url"
          inputMode="url"
          value={lanBaseUrl}
          placeholder="http://192.168.1.10:8080"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            onLanBaseUrlChange(event.target.value)
          }}
        />
        <label htmlFor="lan-token">6 位 LAN Token</label>
        <div className="token-row">
          <input
            id="lan-token"
            type="password"
            inputMode="numeric"
            value={lanToken}
            maxLength={6}
            placeholder="123456"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              onLanTokenChange(event.target.value)
            }}
          />
          <button
            type="button"
            className="small-button"
            disabled={lanToken.length === 0}
            onClick={onClearLanToken}
          >
            清除 Token
          </button>
        </div>
      </div>

      <div className="form-section">
        <h2>中继</h2>
        <label htmlFor="relay-server-url">中继服务器地址</label>
        <input
          id="relay-server-url"
          type="url"
          inputMode="url"
          value={relayServerUrl}
          placeholder="wss://relay.example.com"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            onRelayServerUrlChange(event.target.value)
          }}
        />
        <label htmlFor="relay-device-token">手机设备 Token</label>
        <div className="token-row">
          <input
            id="relay-device-token"
            type="password"
            value={relayDeviceToken}
            autoComplete="off"
            spellCheck={false}
            placeholder="server CLI 生成的手机 Token"
            onChange={(event) => {
              onRelayDeviceTokenChange(event.target.value)
            }}
          />
          <button
            type="button"
            className="small-button"
            disabled={relayDeviceToken.length === 0}
            onClick={onClearRelayToken}
          >
            清除 Token
          </button>
        </div>
        <label htmlFor="relay-pc-device-id">PC 设备 ID</label>
        <input
          id="relay-pc-device-id"
          type="text"
          value={relayPcDeviceId}
          autoComplete="off"
          spellCheck={false}
          placeholder="在 PC 设置 → 外部服务 → 服务器中继复制"
          onChange={(event) => {
            onRelayPcDeviceIdChange(event.target.value)
          }}
        />
        <p className={relayTargetMissing ? 'hint hint-warning' : 'hint'}>
          {relayTargetMissing
            ? '缺少 PC 设备 ID：允许注册连接，但发送按钮会禁用。请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID；多台 PC 需手动指定，自动发现留待 v1.1。'
            : '中继发送需要 PC 的 deviceId；多台 PC 请在手机端手动指定目标。'}
        </p>
      </div>

      {nativeShell ? (
        <p className="hint security-hint">
          Android 壳中的 Token 由 Android Keystore 加密保存；手机端绝不保存 AI
          API Key，AI Key 只存在电脑端。
        </p>
      ) : (
        <p className="hint security-hint">
          Web 端 Token 只存在当前浏览器的 localStorage，非强安全存储；Capacitor
          原生壳中由 Android Keystore 加密保存。手机端绝不保存 AI API Key，AI
          Key 只存在电脑端。
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="primary-button"
          disabled={busy}
          onClick={onConnect}
        >
          {busy ? '连接中…' : '测试并连接'}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={!canDisconnect}
          onClick={onDisconnect}
        >
          断开
        </button>
      </div>
    </details>
  )
}
