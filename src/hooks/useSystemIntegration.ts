import { useCallback, useEffect, useRef, useState } from 'react'
import type { MutableRefObject } from 'react'
import { subscribePluginEvents } from '@/core/eventBus'
import type { HandGestureEvent } from '@/core/gestureTypes'
import { isSleeping, setSleeping, useSleeping } from '@/core/sleepState'
import { setPreferredVoice, ttsService } from '@/core/ttsService'
import { applyUpdateEvent } from '@/core/updateStatus'
import { useProactiveHeartbeat } from '@/core/useProactiveHeartbeat'
import { stopAllLipSync } from '@/core/voiceService'
import { importLegacyAiKeyIfAny, refreshAiKeyStatus } from '@/core/aiKeyService'
import { migrateLegacyLocalReminders } from '@/core/localReminderMigration'
import { pushOverlay } from '@/core/overlayQueue'
import { requestProactivity } from '@/core/proactivityClient'
import type { UntrustedSource } from '@/core/untrustedData'
import { useWeather } from '@/hooks/useWeather'
import { useAppStore } from '@/store/useAppStore'
import type { BackgroundType } from '@/store/useAppStore'
import type { ButlerApi, HeartbeatTrigger, LanMessageEnvelope } from '../../shared/ipc'
import type { AssistantSpeakMode } from './useChatPipeline'
import type { RemoteReplyRoute } from '@/core/relayReply'

/**
 * 系统集成层（Sprint 1.0 重构）。
 *
 * 负责所有「App 之外的系统」：
 * - 休眠/唤醒、自动更新、主动问候、插件自定义事件、局域网遥控、TTS 音色；
 * - 天气轮询、启动自检；
 * - 窗口焦点/背景视频节流；
 * - 摄像头开关与失败 Toast、手势识别提示。
 *
 * 麦克风的启停仍由 useVoiceEngine（对话 Hook）持有，本 Hook 只负责休眠时
 * 强制关语音，保证麦克风不会在锁屏后继续收音。
 */

export interface SystemIntegrationOptions {
  isGenerating: boolean
  addSystemMessage: (content: string) => void
  appendAssistantMessage: (text: string, speakMode?: AssistantSpeakMode) => void
  submitUserInput: (
    text: string,
    source: 'text' | 'voice',
    provenance?: UntrustedSource,
    replyRoute?: RemoteReplyRoute,
  ) => Promise<void>
  backgroundType: BackgroundType
  backgroundImage: string
}

export interface SystemIntegration {
  sleeping: boolean
  backgroundVideoRef: MutableRefObject<HTMLVideoElement | null>
  cameraNotice: string | null
  gestureNotice: HandGestureEvent | null
  handleToggleCameraTrack: () => void
  handleCameraTrackError: (message: string) => void
  handleGestureDetected: (event: HandGestureEvent) => void
}

export function useSystemIntegration(
  options: SystemIntegrationOptions,
): SystemIntegration {
  const {
    isGenerating,
    addSystemMessage,
    appendAssistantMessage,
    submitUserInput,
    backgroundType,
    backgroundImage,
  } = options

  const updateModel = useAppStore((state) => state.updateModel)
  const currentCharacterVoiceId = useAppStore(
    (state) => state.characters[state.currentCharacterId]?.voiceId ?? '',
  )

  const sleeping = useSleeping()
  useWeather()

  const [cameraNotice, setCameraNotice] = useState<string | null>(null)
  const [gestureNotice, setGestureNotice] = useState<HandGestureEvent | null>(null)
  const cameraNoticeTimerRef = useRef<number | null>(null)
  const gestureNoticeTimerRef = useRef<number | null>(null)
  const backgroundVideoRef = useRef<HTMLVideoElement | null>(null)

  const isGeneratingRef = useRef<boolean>(isGenerating)
  isGeneratingRef.current = isGenerating

  const submitUserInputRef = useRef(submitUserInput)
  submitUserInputRef.current = submitUserInput
  const legacyReminderMigrationStartedRef = useRef(false)

  const handleProactiveMessage = useCallback(
    (text: string, trigger: HeartbeatTrigger): void => {
      if (useAppStore.getState().silentMode) {
        console.info('[heartbeat] 静默模式，丢弃迟到的主动问候:', trigger.type)
        return
      }
      appendAssistantMessage(text, 'always')
      console.info('[heartbeat] 主动问候已加入聊天:', trigger.type)
      void window.electronAPI.broadcastLan({
        type: 'ai_reply',
        text,
        at: Date.now(),
      })
    },
    [appendAssistantMessage],
  )

  useProactiveHeartbeat({
    isBusy: () =>
      isGeneratingRef.current || useAppStore.getState().voice.state === 'speaking',
    onMessage: handleProactiveMessage,
  })

  /**
   * 背景视频节流：系统休眠 > 窗口失焦 > 正常播放。
   * 视频元素是条件渲染的，背景变化时必须重跑 effect 等新 <video> 挂载。
   */
  useEffect(() => {
    const video = backgroundVideoRef.current
    if (video === null) {
      return
    }

    const syncPlayback = (): void => {
      if (isSleeping() || !document.hasFocus()) {
        video.pause()
        return
      }
      void video.play().catch(() => {
        // 自动播放被拒绝 / 视频尚未就绪：静默降级
      })
    }

    syncPlayback()
    window.addEventListener('blur', syncPlayback)
    window.addEventListener('focus', syncPlayback)

    return () => {
      window.removeEventListener('blur', syncPlayback)
      window.removeEventListener('focus', syncPlayback)
      video.pause()
    }
  }, [backgroundType, backgroundImage, sleeping])

  // 启动自检：先尝试导入旧版暂存 Key，再读取主进程 Key 状态
  const bootCheckedRef = useRef(false)
  useEffect(() => {
    if (bootCheckedRef.current) {
      return
    }
    bootCheckedRef.current = true

    void (async () => {
      const legacyOutcome = await importLegacyAiKeyIfAny()
      await refreshAiKeyStatus()
      if (legacyOutcome === 'failed') {
        addSystemMessage(
          '⚠️ 检测到旧版 API Key，但导入主进程安全存储失败；Key 已暂存在本机，可在「设置 → AI 引擎」重试导入，或重启应用后自动重试。',
        )
        return
      }
      if (useAppStore.getState().aiKeyStatus !== 'configured') {
        addSystemMessage('请先在「设置 → AI 引擎」中配置 API Key；请求将由主进程安全存储读取并发起。')
      }
    })()
  }, [addSystemMessage])

  // 静默模式（Batch B）：同步 TTS 闸门；进入静默立即停播并释放 speaking/thinking 状态
  useEffect(() => {
    const apply = (): void => {
      const state = useAppStore.getState()
      ttsService.setMuted(state.silentMode)
      if (!state.silentMode) {
        return
      }
      const voice = state.voice
      if (voice.state === 'speaking' || voice.state === 'thinking') {
        state.updateVoice({
          state: voice.enabled ? 'listening' : 'idle',
          interim: '',
        })
      }
    }
    apply()
    return useAppStore.subscribe((state, previous) => {
      if (state.silentMode !== previous.silentMode) {
        apply()
      }
    })
  }, [])

  // 旧 localReminders → DB 一次性迁移；结束后才让主进程提醒调度器开始首次检查
  useEffect(() => {
    if (legacyReminderMigrationStartedRef.current) {
      return
    }
    legacyReminderMigrationStartedRef.current = true
    const bridge = window.electronAPI
    if (bridge === undefined) {
      return
    }
    const run = async (): Promise<void> => {
      try {
        const legacyReminders = useAppStore.getState().localReminders
        if (legacyReminders.length > 0) {
          const status = await bridge.dbStatus()
          if (!status.ok) {
            addSystemMessage(
              `⚠️ 数据库不可用，${String(legacyReminders.length)} 条本地提醒已保留，将在下次启动重试迁移。`,
            )
          } else {
            const result = await migrateLegacyLocalReminders(
              legacyReminders,
              (reminder) => {
                const payload = {
                  id: reminder.id,
                  title: reminder.title,
                  dueAt: reminder.dueAt,
                  createdAt: reminder.createdAt,
                  ...(reminder.source === undefined ? {} : { source: reminder.source }),
                }
                return bridge.dbOperation('add_reminder', payload)
              },
            )
            if (result.migratedIds.length > 0) {
              useAppStore.getState().removeLocalReminders(result.migratedIds)
            }
            if (result.failedReminders.length > 0) {
              addSystemMessage(
                `⚠️ 有 ${String(result.failedReminders.length)} 条本地提醒迁移失败，已保留，将在下次启动重试。`,
              )
            }
          }
        }
      } catch (error: unknown) {
        console.warn(
          '[reminder] 旧本地提醒迁移异常:',
          error instanceof Error ? error.name : 'unknown',
        )
        const remaining = useAppStore.getState().localReminders.length
        if (remaining > 0) {
          addSystemMessage(
            `⚠️ 旧提醒迁移异常，${String(remaining)} 条已保留，将在下次启动重试。`,
          )
        }
      } finally {
        void bridge.reminders.startupReady()
      }
    }
    void run()
  }, [addSystemMessage])

  // 休眠/唤醒：先停音频，再改状态；休眠时释放麦克风
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    const offSleep = bridge.onSystemSleep(() => {
      console.info('[sleep] 收到 system-sleep')
      stopAllLipSync()
      ttsService.stop()
      useAppStore.getState().updateVoice({
        enabled: false,
        state: 'idle',
        interim: '',
        error: null,
      })
      setSleeping(true)
    })

    const offWake = bridge.onSystemWake(() => {
      console.info('[sleep] 收到 system-wake')
      setSleeping(false)
    })

    return () => {
      offSleep()
      offWake()
    }
  }, [])

  // 自动更新状态：全局订阅，抽屉关闭时也要保持最新
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }
    const offUpdate = bridge.onUpdateStatus(applyUpdateEvent)
    return () => {
      offUpdate()
    }
  }, [])

  // 主动行为配置、静默信号与用户交互时间同步到主进程 Governor
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    const sync = (): void => {
      const state = useAppStore.getState()
      void bridge.proactivity
        .sync({
          proactive: state.proactive,
          silentMode: state.silentMode,
          lastActiveInteractionTime: state.lastActiveInteractionTime,
          lastProactiveGreetingAt: state.lastProactiveGreetingAt,
        })
        .catch((error: unknown) => {
          console.warn(
            '[proactivity] 同步状态失败:',
            error instanceof Error ? error.message : String(error),
          )
        })
    }

    sync()
    return useAppStore.subscribe((state, previous) => {
      if (
        state.proactive !== previous.proactive ||
        state.silentMode !== previous.silentMode ||
        state.lastActiveInteractionTime !== previous.lastActiveInteractionTime ||
        state.lastProactiveGreetingAt !== previous.lastProactiveGreetingAt
      ) {
        sync()
      }
    })
  }, [])

  // 桌面集成设置同步（托盘/关闭到托盘/开机自启/快捷输入快捷键）
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    const apply = (): void => {
      const state = useAppStore.getState()
      void bridge.desktop.apply(state.desktop).catch((error: unknown) => {
        console.warn(
          '[desktop] 应用设置失败:',
          error instanceof Error ? error.message : String(error),
        )
      })
    }

    apply()
    return useAppStore.subscribe((state, previous) => {
      if (state.desktop !== previous.desktop) {
        apply()
      }
    })
  }, [])

  // 托盘“静默切换”：走 Batch B 现有 silentMode，不另建一套状态
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }
    return bridge.desktop.onSilentModeToggle(() => {
      const state = useAppStore.getState()
      state.markActiveInteraction()
      const next = !state.silentMode
      state.setSilentMode(next)
      pushOverlay({
        id: 'silent-mode',
        kind: 'silent',
        title: next ? '已进入静默模式' : '已恢复发声',
        tone: 'info',
        dismissible: true,
      })
    })
  }, [])

  // 用户真实交互：DOM 输入节流上报；后台定时器和主动问候不会触发这里
  useEffect(() => {
    let lastReportedAt = useAppStore.getState().lastActiveInteractionTime
    const report = (): void => {
      const now = Date.now()
      if (now - lastReportedAt < 5_000) {
        return
      }
      lastReportedAt = now
      useAppStore.getState().markActiveInteraction(now)
    }
    const options: AddEventListenerOptions = { capture: true, passive: true }
    window.addEventListener('pointerdown', report, options)
    window.addEventListener('keydown', report, options)
    window.addEventListener('wheel', report, options)
    return () => {
      window.removeEventListener('pointerdown', report, options)
      window.removeEventListener('keydown', report, options)
      window.removeEventListener('wheel', report, options)
    }
  }, [])

  // 插件自定义事件
  useEffect(() => {
    return subscribePluginEvents((payload) => {
      console.info('[plugin] 自定义事件:', payload.event, payload.data)
      const data: unknown = payload.data
      if (
        typeof data === 'object' &&
        data !== null &&
        'message' in data &&
        typeof data.message === 'string' &&
        data.message.trim().length > 0
      ) {
        const message = data.message.slice(0, 300)
        void requestProactivity('plugin_message').then((decision) => {
          if (!decision.allowed) {
            console.info(
              '[proactivity] plugin message suppressed:',
              decision.reason ?? 'unknown',
            )
            return
          }
          addSystemMessage(`🔌 ${message}`)
        })
      }
    })
  }, [addSystemMessage])

  // 角色切换 → TTS 音色
  useEffect(() => {
    setPreferredVoice(currentCharacterVoiceId.length > 0 ? currentCharacterVoiceId : null)
  }, [currentCharacterVoiceId])

  // 局域网手机遥控：文字走完整对话流水线，动作直接驱动 Live2D
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    return bridge.onLanMessage((envelope: LanMessageEnvelope) => {
      if (envelope.message.type === 'chat') {
        void submitUserInputRef.current(envelope.message.text, 'text', 'lan', {
          source: 'lan',
        })
        return
      }
      if (envelope.message.type === 'motion') {
        const control = window.playLive2D
        if (control === undefined) {
          console.warn('[lan] Live2D 尚未就绪，忽略动作:', envelope.message.action)
          return
        }
        void control
          .motion(envelope.message.action)
          .then((started) => {
            if (!started) {
              return control.motion('Idle').then(() => undefined)
            }
            return undefined
          })
          .catch((error: unknown) => {
            console.warn(
              '[lan] 手机动作播放失败:',
              error instanceof Error ? error.message : String(error),
            )
          })
      }
    })
  }, [])

  // 中继手机遥控：chat 走完整对话流水线，motion 驱动 Live2D；
  // finance/reminder 等 passthrough 在 I-2 只记一条 debug，不进入 UI/DB/TTS。
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    return bridge.onRelayMessage((event) => {
      if (event.kind === 'chat') {
        void submitUserInputRef.current(event.text, 'text', 'relay', {
          source: 'relay',
          deviceId: event.deviceId,
          eventId: event.eventId,
        })
        return
      }
      if (event.kind === 'motion') {
        const control = window.playLive2D
        if (control === undefined) {
          console.warn('[relay] Live2D 尚未就绪，忽略动作')
          return
        }
        void control
          .motion(event.action)
          .then((started) => {
            if (!started) {
              return control.motion('Idle').then(() => undefined)
            }
            return undefined
          })
          .catch((error: unknown) => {
            console.warn(
              '[relay] 手机动作播放失败:',
              error instanceof Error ? error.name : 'unknown',
            )
          })
        return
      }
      // passthrough：每个 envelope 只写一条 debug，绝不包含 payload。
      console.debug('[relay] passthrough ignored', {
        eventId: event.eventId,
        type: event.type,
        capability: event.capability,
      })
    })
  }, [])

  // 手机中继同步写入成功：只追加系统回执并刷新今日面板，不进入 AI 对话。
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    return bridge.onSyncPcReceipt((notice) => {
      addSystemMessage(`📱 手机同步：${notice.summary}`)
      useAppStore.getState().bumpTodayRefresh()
    })
  }, [addSystemMessage])

  const showCameraNotice = useCallback((message: string): void => {
    setCameraNotice(message)
    if (cameraNoticeTimerRef.current !== null) {
      window.clearTimeout(cameraNoticeTimerRef.current)
    }
    cameraNoticeTimerRef.current = window.setTimeout(() => {
      setCameraNotice(null)
      cameraNoticeTimerRef.current = null
    }, 6000)
  }, [])

  const handleToggleCameraTrack = useCallback((): void => {
    const current = useAppStore.getState().model.cameraTrack
    updateModel({ cameraTrack: !current })
  }, [updateModel])

  const handleCameraTrackError = useCallback(
    (message: string): void => {
      addSystemMessage(`📷 ${message}`)
      showCameraNotice(message)
    },
    [addSystemMessage, showCameraNotice],
  )

  const handleGestureDetected = useCallback((event: HandGestureEvent): void => {
    setGestureNotice(event)
    if (gestureNoticeTimerRef.current !== null) {
      window.clearTimeout(gestureNoticeTimerRef.current)
    }
    gestureNoticeTimerRef.current = window.setTimeout(() => {
      setGestureNotice(null)
      gestureNoticeTimerRef.current = null
    }, 2400)
  }, [])

  useEffect(() => {
    return () => {
      if (cameraNoticeTimerRef.current !== null) {
        window.clearTimeout(cameraNoticeTimerRef.current)
        cameraNoticeTimerRef.current = null
      }
      if (gestureNoticeTimerRef.current !== null) {
        window.clearTimeout(gestureNoticeTimerRef.current)
        gestureNoticeTimerRef.current = null
      }
    }
  }, [])

  return {
    sleeping,
    backgroundVideoRef,
    cameraNotice,
    gestureNotice,
    handleToggleCameraTrack,
    handleCameraTrackError,
    handleGestureDetected,
  }
}
