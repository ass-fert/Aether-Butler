import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import ChatPanel from './components/ChatPanel'
import ConnectionPanel from './components/ConnectionPanel'
import ControlPanel from './components/ControlPanel'
import StatusBanner from './components/StatusBanner'
import { appendIncomingMessage, appendUserMessage } from './core/chatMessages'
import type { ChatItem } from './core/chatMessages'
import { createId } from './core/ids'
import { hasLanConfig, hasRelayConfig } from './core/config'
import {
  normalizeRelayConnectionConfig,
} from './protocol/relay'
import {
  normalizeLanBaseUrl,
  validateLanToken,
} from './protocol/lan'
import { getBrowserStorage } from './storage/browserStorage'
import { LocalStorageTokenStore } from './storage/localStorageTokenStore'
import {
  composeMobileConfig,
  defaultMobileSettings,
  loadStoredSettings,
  saveStoredSettings,
} from './storage/settingsStore'
import type {
  StoredMobileSettings,
} from './storage/settingsStore'
import type { StorageLike, TokenStore } from './storage/tokenStore'
import { ConnectionManager } from './transport/connectionManager'
import type {
  MobileMediaAction,
  TransportStatus,
} from './transport/types'

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : '操作失败，请稍后重试'
}

export default function App(): ReactElement {
  const [storage] = useState<StorageLike>(() => getBrowserStorage())
  const [tokenStore] = useState<TokenStore>(
    () => new LocalStorageTokenStore(storage),
  )
  const manager = useMemo(
    () =>
      new ConnectionManager({
        getConfig: () =>
          composeMobileConfig(loadStoredSettings(storage), tokenStore),
      }),
    [storage, tokenStore],
  )

  const [settings, setSettings] = useState<StoredMobileSettings>(
    defaultMobileSettings,
  )
  const [lanToken, setLanToken] = useState('')
  const [relayDeviceToken, setRelayDeviceToken] = useState('')
  const [status, setStatus] = useState<TransportStatus>(() =>
    manager.getStatus(),
  )
  const [messages, setMessages] = useState<ChatItem[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [controlBusy, setControlBusy] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [savedRelayTargetMissing, setSavedRelayTargetMissing] = useState(false)

  useEffect(() => {
    const unsubscribeStatus = manager.onStatus((next) => {
      setStatus(next)
    })
    const unsubscribeMessage = manager.onMessage((message) => {
      setMessages((previous) => appendIncomingMessage(previous, message))
    })

    let stored = loadStoredSettings(storage)
    let storedLanToken = tokenStore.get('lan') ?? ''
    const storedRelayToken = tokenStore.get('relay') ?? ''

    const search = window.location.search
    const tokenParam = new URLSearchParams(search).get('token')
    if (tokenParam !== null) {
      // 先清理地址栏里的 Token，再谈校验/持久化；不写日志。
      try {
        window.history.replaceState(
          null,
          '',
          `${window.location.pathname}${window.location.hash}`,
        )
      } catch {
        // History API may be unavailable in an embedded shell.
      }
      const normalizedToken = validateLanToken(tokenParam)
      const normalizedBase = normalizeLanBaseUrl(window.location.origin)
      if (normalizedToken.ok && normalizedBase.ok) {
        stored = { ...stored, lanBaseUrl: normalizedBase.value }
        storedLanToken = normalizedToken.value
        try {
          tokenStore.set('lan', normalizedToken.value)
          saveStoredSettings(storage, stored)
        } catch {
          setNotice('无法保存 LAN 配对信息，请检查浏览器存储权限')
        }
      } else {
        setNotice('LAN 配对 Token 无效，请重新扫码')
      }
    }

    setSettings(stored)
    setLanToken(storedLanToken)
    setRelayDeviceToken(storedRelayToken)
    setStatus(manager.getStatus())
    setSavedRelayTargetMissing(
      stored.relayServerUrl.trim().length > 0 &&
        storedRelayToken.trim().length > 0 &&
        stored.relayPcDeviceId.trim().length === 0,
    )

    const config = composeMobileConfig(stored, tokenStore)
    if (hasLanConfig(config) || hasRelayConfig(config)) {
      // 页面加载时只尝试一次；失败后由用户手动“测试并连接”。
      void manager.connect().catch((error: unknown) => {
        setNotice(errorMessage(error))
      })
    }

    return () => {
      unsubscribeStatus()
      unsubscribeMessage()
      manager.dispose()
    }
  }, [manager, storage, tokenStore])

  useEffect(() => {
    if (status.nextRetryAt === undefined) {
      return
    }
    setNow(Date.now())
    const timer = window.setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => {
      window.clearInterval(timer)
    }
  }, [status.nextRetryAt])

  const relayConfigured =
    settings.relayServerUrl.trim().length > 0 &&
    relayDeviceToken.trim().length > 0
  const relayTargetMissingHint =
    relayConfigured && settings.relayPcDeviceId.trim().length === 0
  const activeRelayTargetMissing =
    savedRelayTargetMissing && status.kind === 'relay'
  const canSend =
    status.state === 'connected' && !activeRelayTargetMissing
  const panelBusy =
    busy || status.state === 'connecting' || status.state === 'reconnecting'
  const canDisconnect = status.state !== 'offline'

  const updateSettings = (patch: Partial<StoredMobileSettings>): void => {
    setSettings((previous) => ({ ...previous, ...patch }))
  }

  const handleConnect = async (): Promise<void> => {
    if (panelBusy) {
      return
    }
    const lanBase = settings.lanBaseUrl.trim()
    const lanTokenValue = lanToken.trim()
    const relayServer = settings.relayServerUrl.trim()
    const relayToken = relayDeviceToken.trim()
    const relayPc = settings.relayPcDeviceId.trim()
    const lanAny = lanBase.length > 0 || lanTokenValue.length > 0
    const relayAny =
      relayServer.length > 0 || relayToken.length > 0 || relayPc.length > 0
    if (!lanAny && !relayAny) {
      setNotice('请至少配置 LAN 或中继连接')
      return
    }

    const next: StoredMobileSettings = {
      lanBaseUrl: '',
      relayServerUrl: '',
      relayPcDeviceId: '',
    }
    let nextLanToken = ''
    let nextRelayToken = ''
    if (lanAny) {
      const normalizedBase = normalizeLanBaseUrl(lanBase)
      if (!normalizedBase.ok) {
        setNotice(normalizedBase.message)
        return
      }
      const normalizedToken = validateLanToken(lanTokenValue)
      if (!normalizedToken.ok) {
        setNotice(normalizedToken.message)
        return
      }
      next.lanBaseUrl = normalizedBase.value
      nextLanToken = normalizedToken.value
    }
    if (relayAny) {
      const normalizedRelay = normalizeRelayConnectionConfig({
        serverUrl: relayServer,
        deviceToken: relayToken,
        pcDeviceId: relayPc,
      })
      if (!normalizedRelay.ok) {
        setNotice(normalizedRelay.message)
        return
      }
      next.relayServerUrl = normalizedRelay.value.serverUrl
      next.relayPcDeviceId = normalizedRelay.value.pcDeviceId
      nextRelayToken = normalizedRelay.value.deviceToken
    }

    try {
      tokenStore.set('lan', nextLanToken)
      tokenStore.set('relay', nextRelayToken)
      saveStoredSettings(storage, next)
    } catch {
      setNotice('无法保存连接配置，请检查浏览器存储权限')
      return
    }
    setSettings(next)
    setLanToken(nextLanToken)
    setRelayDeviceToken(nextRelayToken)
    setSavedRelayTargetMissing(
      relayAny && next.relayPcDeviceId.length === 0,
    )
    setBusy(true)
    setNotice('')
    try {
      await manager.connect()
      const connected = manager.getStatus()
      if (
        relayAny &&
        next.relayPcDeviceId.length === 0 &&
        connected.kind === 'relay' &&
        connected.state === 'connected'
      ) {
        setNotice(
          '已连接中继，但缺少 PC 设备 ID，无法发送。请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID。',
        )
      }
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleDisconnect = async (): Promise<void> => {
    setBusy(true)
    try {
      await manager.disconnect()
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const handleClearLanToken = (): void => {
    tokenStore.clear('lan')
    setLanToken('')
    setNotice('已清除 LAN Token')
    void manager.disconnect().catch(() => undefined)
  }

  const handleClearRelayToken = (): void => {
    tokenStore.clear('relay')
    setRelayDeviceToken('')
    setNotice('已清除中继 Token')
    void manager.disconnect().catch(() => undefined)
  }

  const handleSend = async (): Promise<void> => {
    const text = input.trim()
    if (text.length === 0 || sending) {
      return
    }
    if (!canSend || status.kind === null) {
      setNotice(
        activeRelayTargetMissing
          ? '缺少 PC 设备 ID，无法发送。请在 PC 设置 → 外部服务 → 服务器中继复制设备 ID。'
          : '尚未连接，请先测试并连接',
      )
      return
    }
    const channel = status.kind
    const eventId = createId()
    setSending(true)
    setNotice('')
    try {
      const result = await manager.sendChat(text, eventId)
      if (!result.ok) {
        setNotice(result.message ?? '发送失败')
        return
      }
      setMessages((previous) =>
        appendUserMessage(previous, { eventId, channel, text }),
      )
      setInput('')
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setSending(false)
    }
  }

  const handleMedia = async (action: MobileMediaAction): Promise<void> => {
    if (!canSend || controlBusy) {
      setNotice('尚未连接或正在发送，请稍候')
      return
    }
    setControlBusy(true)
    try {
      const result = await manager.sendMedia(action, createId())
      if (!result.ok) {
        setNotice(result.message ?? '媒体指令发送失败')
      }
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setControlBusy(false)
    }
  }

  const handleMotion = async (action: string): Promise<void> => {
    if (!canSend || controlBusy) {
      setNotice('尚未连接或正在发送，请稍候')
      return
    }
    setControlBusy(true)
    try {
      const result = await manager.sendMotion(action, createId())
      if (!result.ok) {
        setNotice(result.message ?? '动作指令发送失败')
      }
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setControlBusy(false)
    }
  }

  return (
    <div className="mobile-app">
      <header className="app-header">
        <div>
          <h1>AI 管家</h1>
          <p>手机遥控 · 局域网 / 跨网中继</p>
        </div>
      </header>
      <StatusBanner
        status={status}
        now={now}
        relayTargetMissing={savedRelayTargetMissing}
      />
      <ConnectionPanel
        lanBaseUrl={settings.lanBaseUrl}
        lanToken={lanToken}
        relayServerUrl={settings.relayServerUrl}
        relayDeviceToken={relayDeviceToken}
        relayPcDeviceId={settings.relayPcDeviceId}
        relayTargetMissing={relayTargetMissingHint}
        busy={panelBusy}
        canDisconnect={canDisconnect}
        notice={notice}
        onLanBaseUrlChange={(value) => {
          updateSettings({ lanBaseUrl: value })
        }}
        onLanTokenChange={setLanToken}
        onRelayServerUrlChange={(value) => {
          updateSettings({ relayServerUrl: value })
        }}
        onRelayDeviceTokenChange={setRelayDeviceToken}
        onRelayPcDeviceIdChange={(value) => {
          updateSettings({ relayPcDeviceId: value })
        }}
        onConnect={() => {
          void handleConnect()
        }}
        onDisconnect={() => {
          void handleDisconnect()
        }}
        onClearLanToken={handleClearLanToken}
        onClearRelayToken={handleClearRelayToken}
      />
      <ChatPanel
        items={messages}
        input={input}
        sending={sending}
        canSend={canSend}
        onInputChange={setInput}
        onSend={() => {
          void handleSend()
        }}
      />
      <ControlPanel
        canSend={canSend}
        busy={controlBusy}
        onMedia={(action) => {
          void handleMedia(action)
        }}
        onMotion={(action) => {
          void handleMotion(action)
        }}
      />
      <p className="footer-note">
        手机端不保存 AI API Key；LAN 页在 HTTP 下不能安装 PWA，HTTPS 静态页请使用 wss
        中继。多台 PC 请手动填写对应设备 ID。
      </p>
    </div>
  )
}
