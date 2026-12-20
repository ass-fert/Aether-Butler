import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import ChatPanel from './components/ChatPanel'
import ConnectionPanel from './components/ConnectionPanel'
import ControlPanel from './components/ControlPanel'
import NativePanel from './components/NativePanel'
import StatusBanner from './components/StatusBanner'
import SyncDataPanel from './components/SyncDataPanel'
import { appendIncomingMessage, appendUserMessage } from './core/chatMessages'
import type { ChatItem } from './core/chatMessages'
import { createId } from './core/ids'
import { SyncClient } from './core/syncClient'
import { hasLanConfig, hasRelayConfig } from './core/config'
import { parseLanPairingQr } from './core/pairing'
import {
  normalizeRelayConnectionConfig,
} from './protocol/relay'
import {
  normalizeLanBaseUrl,
  validateLanToken,
} from './protocol/lan'
import { createWebRuntime } from './native/runtime'
import type { MobileRuntime } from './native/runtime'
import {
  composeMobileConfig,
  defaultMobileSettings,
  loadStoredSettings,
  saveStoredSettings,
} from './storage/settingsStore'
import type { StoredMobileSettings } from './storage/settingsStore'
import { ConnectionManager } from './transport/connectionManager'
import type {
  MobileMediaAction,
  TransportStatus,
} from './transport/types'
import { isChatIncomingMessage } from './transport/types'

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : '操作失败，请稍后重试'
}

export interface AppProps {
  runtime?: MobileRuntime
}

export default function App({ runtime: runtimeProp }: AppProps = {}): ReactElement {
  const fallbackRuntime = useMemo(() => createWebRuntime(), [])
  const runtime = runtimeProp ?? fallbackRuntime
  const manager = useMemo(
    () =>
      new ConnectionManager({
        getConfig: () =>
          composeMobileConfig(
            loadStoredSettings(runtime.storage),
            runtime.tokenStore,
          ),
        ...(runtime.createWebSocket === undefined
          ? {}
          : { createWebSocket: runtime.createWebSocket }),
      }),
    [runtime],
  )
  const syncClient = useMemo(() => new SyncClient(manager), [manager])

  const [settings, setSettings] = useState<StoredMobileSettings>(
    defaultMobileSettings,
  )
  const [view, setView] = useState<'remote' | 'data'>('remote')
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
  const [scanBusy, setScanBusy] = useState(false)
  const [notice, setNotice] = useState(runtime.startupNotice ?? '')
  const [now, setNow] = useState(() => Date.now())
  const [savedRelayTargetMissing, setSavedRelayTargetMissing] = useState(false)
  const notificationIdRef = useRef(1)
  const notificationWarnedRef = useRef(false)

  useEffect(() => {
    const unsubscribeStatus = manager.onStatus((next) => {
      setStatus(next)
    })
    const unsubscribeMessage = manager.onMessage((message) => {
      if (!isChatIncomingMessage(message)) {
        return
      }
      setMessages((previous) => appendIncomingMessage(previous, message))
      if (
        runtime.nativeShell &&
        document.visibilityState !== 'visible' &&
        (message.kind === 'assistant' || message.kind === 'receipt')
      ) {
        const id = notificationIdRef.current
        notificationIdRef.current =
          id >= 2_000_000_000 ? 1 : id + 1
        const body =
          message.kind === 'receipt' ? `回执：${message.summary}` : message.text
        void runtime.bridge
          .showNotification({
            id,
            title: 'AI 管家',
            body: body.slice(0, 500),
          })
          .then((result) => {
            if (
              !result.ok &&
              result.code === 'permission_denied' &&
              !notificationWarnedRef.current
            ) {
              notificationWarnedRef.current = true
              setNotice(
                '通知权限未开启，消息仍会显示在应用内；可在“原生能力”中授权或去系统设置。',
              )
            }
          })
          .catch(() => undefined)
      }
    })
    syncClient.start()

    let stored = loadStoredSettings(runtime.storage)
    let storedLanToken = runtime.tokenStore.get('lan') ?? ''
    const storedRelayToken = runtime.tokenStore.get('relay') ?? ''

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
          runtime.tokenStore.set('lan', normalizedToken.value)
          saveStoredSettings(runtime.storage, stored)
          if (runtime.tokenStore.flush !== undefined) {
            void runtime.tokenStore.flush().catch(() => {
              setNotice('无法保存 LAN 配对 Token，请检查系统存储')
            })
          }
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

    const config = composeMobileConfig(stored, runtime.tokenStore)
    if (hasLanConfig(config) || hasRelayConfig(config)) {
      // 页面加载时只尝试一次；失败后由用户手动“测试并连接”。
      void manager.connect().catch((error: unknown) => {
        setNotice(errorMessage(error))
      })
    }

    return () => {
      unsubscribeStatus()
      unsubscribeMessage()
      syncClient.dispose()
      manager.dispose()
    }
  }, [manager, runtime, syncClient])

  useEffect(() => {
    syncClient.setDataPageActive(view === 'data')
  }, [syncClient, view])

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
  const canScan = runtime.nativeShell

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
      runtime.tokenStore.set('lan', nextLanToken)
      runtime.tokenStore.set('relay', nextRelayToken)
      saveStoredSettings(runtime.storage, next)
      await runtime.tokenStore.flush?.()
    } catch {
      setNotice('无法保存连接配置，请检查应用存储权限')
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
    runtime.tokenStore.clear('lan')
    setLanToken('')
    setNotice('已清除 LAN Token')
    void runtime.tokenStore.flush?.().catch(() => {
      setNotice('无法清除系统安全存储中的 LAN Token')
    })
    void manager.disconnect().catch(() => undefined)
  }

  const handleClearRelayToken = (): void => {
    runtime.tokenStore.clear('relay')
    setRelayDeviceToken('')
    setNotice('已清除中继 Token')
    void runtime.tokenStore.flush?.().catch(() => {
      setNotice('无法清除系统安全存储中的中继 Token')
    })
    void manager.disconnect().catch(() => undefined)
  }

  const handleScanQr = async (): Promise<void> => {
    if (!runtime.nativeShell || scanBusy) {
      return
    }
    setScanBusy(true)
    setNotice('')
    try {
      const scanned = await runtime.bridge.scanQr()
      if (!scanned.ok) {
        setNotice(
          scanned.code === 'cancelled' ? '已取消扫码' : scanned.message,
        )
        return
      }
      const pairing = parseLanPairingQr(scanned.text)
      if (!pairing.ok) {
        setNotice(pairing.message)
        return
      }
      const next: StoredMobileSettings = {
        ...settings,
        lanBaseUrl: pairing.value.baseUrl,
      }
      try {
        runtime.tokenStore.set('lan', pairing.value.token)
        saveStoredSettings(runtime.storage, next)
        await runtime.tokenStore.flush?.()
      } catch {
        setNotice('无法保存 LAN 配对信息，请检查系统存储')
        return
      }
      setSettings(next)
      setLanToken(pairing.value.token)
      await manager.connect()
    } catch (error: unknown) {
      setNotice(errorMessage(error))
    } finally {
      setScanBusy(false)
    }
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
        nativeShell={runtime.nativeShell}
        showScan={canScan}
        scanning={scanBusy}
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
        onScanQr={() => {
          void handleScanQr()
        }}
      />
      <div className="view-tabs" role="tablist" aria-label="手机端视图">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'remote'}
          className={view === 'remote' ? 'view-tab view-tab-active' : 'view-tab'}
          onClick={() => {
            setView('remote')
          }}
        >
          遥控
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'data'}
          className={view === 'data' ? 'view-tab view-tab-active' : 'view-tab'}
          onClick={() => {
            setView('data')
          }}
        >
          数据
        </button>
      </div>
      {view === 'data' ? (
        <SyncDataPanel
          client={syncClient}
          relayConfigured={relayConfigured}
          status={status}
        />
      ) : (
        <>
          {runtime.nativeShell ? <NativePanel bridge={runtime.bridge} /> : null}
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
        </>
      )}
      <p className="footer-note">
        手机端不保存 AI API Key；LAN 页在 HTTP 下不能安装 PWA，HTTPS 静态页请使用 wss
        中继。多台 PC 请手动填写对应设备 ID。
      </p>
    </div>
  )
}
