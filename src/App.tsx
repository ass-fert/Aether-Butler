import { Moon, PieChart as PieChartIcon, Settings, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import ChatArea, { type Message } from '@/components/ChatArea'
import ExpenseChart from '@/components/ExpenseChart'
import Live2DCanvas from '@/components/Live2DCanvas'
import ParticleOverlay from '@/components/ParticleOverlay'
import SettingsPanel from '@/components/SettingsPanel'
import WeatherSuggestionToast from '@/components/WeatherSuggestionToast'
import { dispatchAction } from '@/core/actionRouter'
import { isAbortError, parseAIResponse, streamChat, type ChatMessage } from '@/core/aiService'
import { setSleeping, useSleeping } from '@/core/sleepState'
import { isTtsSupported, ttsService } from '@/core/ttsService'
import { useVoiceEngine } from '@/core/useVoiceEngine'
import { stopAllLipSync } from '@/core/voiceService'
import { useWeather } from '@/hooks/useWeather'
import { useAppStore } from '@/store/useAppStore'
import type { ButlerApi } from '../shared/ipc'

/** 首屏问候：模块级常量，引用稳定，不会导致 ChatArea 反复重渲染 */
const INITIAL_MESSAGES: Message[] = [
  {
    id: 'greeting-0',
    role: 'assistant',
    content:
      '主人，我已经准备好了。现在可以真正和我说话了——输入后按 Enter，我会一边想一边回答你。',
  },
]

/**
 * 自增序号：避免依赖 crypto.randomUUID 的"安全上下文"前提。
 * 前缀区分来源，方便排查日志时一眼看出这条消息是本地造的。
 */
let messageSeq = 0

function createMessageId(prefix: string): string {
  messageSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${messageSeq.toString(36)}`
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 句末标点：流式文本凑到这些字符就可以先送进 TTS，不必等整段生成完 */
const SENTENCE_ENDINGS = '。！？!?；;\n'

/** TTS 刚开始的这段时间不响应打断，降低扬声器回声被麦克风误判为「用户插嘴」的概率 */
const BARGE_IN_GRACE_MS = 450

/** 同一句 final 的重复上报去重窗口 */
const FINAL_DEDUPE_MS = 1500

function isSentenceEnding(char: string): boolean {
  return SENTENCE_ENDINGS.includes(char)
}

/** 回声比对前去掉标点与空白：识别结果不会带同样的标点 */
function normalizeForEcho(value: string): string {
  return value.replace(/[\s，。！？!?；;、,.]/g, '')
}

/**
 * 主界面（Sprint 2.2 布局 / 2.3 对话骨架 / 3.1 Live2D / 4.4 流式对话 / 5.1 意图路由）。
 *
 * 堆叠顺序（从下到上）：
 *   z-0   全窗口背景层（记忆大厅底图 + 主题色光晕）
 *   z-10  左侧 Live2D 舞台
 *   z-20  右侧毛玻璃对话面板
 *   z-30  左侧舞台顶部的无边框拖拽热区
 *
 * TODO(素材)：把水色小猫咪\UI\封面背景.png 复制为 public/assets/background.png
 * 即可看到真实底图；文件不存在时这里会自动回落到渐变占位（不会报错、不会白屏）。
 */
export default function App(): ReactElement {
  // 只订阅 layout 分块：ai / model 变化不会触发整体重渲染
  const layout = useAppStore((state) => state.layout)
  const { ratio, themeColor, backgroundImage, backgroundType, particle } = layout

  const voice = useAppStore((state) => state.voice)
  const updateVoice = useAppStore((state) => state.updateVoice)
  const voiceModel = useAppStore((state) => state.voiceModel)
  const weatherSuggestion = useAppStore((state) => state.weatherSuggestion)
  const setWeatherSuggestion = useAppStore((state) => state.setWeatherSuggestion)
  const expensePanelOpen = useAppStore((state) => state.expensePanelOpen)
  const setExpensePanelOpen = useAppStore((state) => state.setExpensePanelOpen)
  const openExpensePanel = useAppStore((state) => state.openExpensePanel)

  const [messages, setMessages] = useState<Message[]>(INITIAL_MESSAGES)
  const [isGenerating, setIsGenerating] = useState<boolean>(false)
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)

  // 休眠状态（Sprint 7.1）：来自主进程 powerMonitor 的空闲检测
  const sleeping = useSleeping()

  // 天气轮询（Sprint 10）：自动同步开启时每 30 分钟抓一次，并联动粒子与 Prompt
  useWeather()

  // 用 useCallback 固定引用：SettingsPanel 的 Esc 监听依赖 onClose，
  // 每次渲染换新函数会导致监听被反复移除/重挂
  const handleCloseSettings = useCallback((): void => {
    setSettingsOpen(false)
  }, [])

  /** 用户在天气 Toast 里确认切换：应用建议类型，并恢复天气自动跟随 */
  const handleAcceptWeatherSuggestion = useCallback((): void => {
    const state = useAppStore.getState()
    const suggestion = state.weatherSuggestion
    if (suggestion === null) {
      return
    }
    state.updateLayout({
      particle: {
        ...state.layout.particle,
        type: suggestion.type,
        isManualOverride: false,
      },
    })
    state.setWeatherSuggestion(null)
  }, [])

  const handleDismissWeatherSuggestion = useCallback((): void => {
    setWeatherSuggestion(null)
  }, [setWeatherSuggestion])

  const handleCloseExpensePanel = useCallback((): void => {
    setExpensePanelOpen(false)
  }, [setExpensePanelOpen])

  /**
   * 请求序号（防竞态的第二道锁）。
   *
   * 输入锁只能挡住「用户手点」，挡不住程序化重入（HMR、StrictMode、将来的语音唤醒）。
   * 每次发送递增序号；异步回调落地前先比对序号，过期的调用直接丢弃，
   * 绝不会把上一轮的文本写进本轮的气泡里。
   */
  const requestSeqRef = useRef(0)

  /** 当前请求的 AbortController：Barge-in / 切换请求时中断 fetch 流 */
  const abortRef = useRef<AbortController | null>(null)

  /** 已经送进 TTS 的字符数（流式文本是累计值，必须记住消费到哪） */
  const spokenOffsetRef = useRef(0)

  /** 本句 TTS 开始时间，用于打断回声宽限 */
  const ttsStartedAtRef = useRef(0)

  /** 上一条 final 文本，防 Chrome 重复上报同一条结果 */
  const lastFinalRef = useRef<{ text: string; at: number } | null>(null)

  /** 最后一次流式 partial，解析降级时用来兜底最终文本 */
  const latestPartialRef = useRef('')

  /** 最近已经送给 TTS 的文本：用于过滤扬声器回声被识别成「用户插嘴」 */
  const ttsTextRef = useRef('')

  /** 识别结果是否只是 TTS 自己声音的回声（去标点后做子串比对） */
  const isTtsEcho = (text: string): boolean => {
    const candidate = normalizeForEcho(text)
    if (candidate.length < 2) {
      return false
    }
    return normalizeForEcho(ttsTextRef.current).includes(candidate)
  }

  /**
   * 追加一条系统提示。
   * 用函数式更新而不是读闭包里的 messages —— dispatchAction 是异步的，
   * 它拿到 addMessage 时可能已经过去几秒，闭包快照早就过期了。
   */
  const addSystemMessage = (content: string): void => {
    setMessages((prev) => [...prev, { id: createMessageId('system'), role: 'system', content }])
  }

  /**
   * Live2D 互动台词：作为角色消息落进聊天列表；
   * 只在语音模式开启时顺带 TTS，不改变当前 AI 对话状态。
   */
  const handleLive2DInteraction = useCallback((dialogue: string): void => {
    const line = dialogue.trim()
    if (line.length === 0) {
      return
    }
    setMessages((prev) => [
      ...prev,
      { id: createMessageId('assistant'), role: 'assistant', content: line },
    ])
    if (useAppStore.getState().voice.enabled && isTtsSupported()) {
      ttsService.speak(line)
    }
  }, [])

  // 启动自检：没填 API Key 就直接告诉用户，别等他发完第一句话才看到红字
  const bootCheckedRef = useRef(false)
  useEffect(() => {
    if (bootCheckedRef.current) {
      return
    }
    bootCheckedRef.current = true

    const { ai } = useAppStore.getState()
    if (ai.apiKey.trim().length === 0) {
      addSystemMessage('请先在代码或设置中填入 API Key（设置面板将在 Sprint 5.3 接入）')
    }
    // addSystemMessage 只依赖 setMessages（React 保证稳定），无需进依赖数组
  }, [])

  /**
   * 休眠/唤醒订阅（Sprint 7.1）。
   *
   * 依赖数组刻意留空：两个订阅函数来自 preload 的固定白名单对象，
   * 每次挂载只注册一次、卸载时用 Sprint 1.4 返回的 Unsubscribe 摘干净。
   * 状态本身由外部 store（sleepState）承载，所以这里不需要把 setSleeping 写进依赖。
   */
  useEffect(() => {
    const bridge: ButlerApi | undefined = window.electronAPI
    if (bridge === undefined) {
      return
    }

    const offSleep = bridge.onSystemSleep(() => {
      console.info('[sleep] 收到 system-sleep')
      // 先停音频，再改状态：改状态会触发画布重渲染，顺序反了会有一帧继续出声
      stopAllLipSync()
      ttsService.stop()
      // 休眠时释放麦克风：连续语音不能在后天悄悄收音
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

  /**
   * TTS 队列播完：如果连续语音还开着，回到 listening 等下一句。
   * 如果用户中途关了语音，则收敛到 idle。
   */
  const handleTtsDrained = (): void => {
    const current = useAppStore.getState().voice
    if (!current.enabled) {
      if (current.state !== 'idle') {
        updateVoice({ state: 'idle', interim: '' })
      }
      return
    }
    if (current.state === 'speaking' || current.state === 'thinking') {
      updateVoice({ state: 'listening', interim: '' })
    }
  }

  /**
   * 流式文本够一句就送 TTS。
   * partial 是「累计全文」，所以用 spokenOffsetRef 记录已经消费到哪，
   * 只把新增部分里的完整句子入队。
   */
  const feedTts = (partial: string): void => {
    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }

    const pending = partial.slice(spokenOffsetRef.current)
    if (pending.length === 0) {
      return
    }

    let cut = -1
    for (let index = 0; index < pending.length; index += 1) {
      if (isSentenceEnding(pending[index])) {
        cut = index
      }
    }
    if (cut < 0) {
      return
    }

    const chunk = pending.slice(0, cut + 1)
    spokenOffsetRef.current += chunk.length
    if (chunk.trim().length === 0) {
      return
    }

    ttsTextRef.current = `${ttsTextRef.current}${chunk}`.slice(-1200)

    if (useAppStore.getState().voice.state !== 'speaking') {
      ttsStartedAtRef.current = Date.now()
      updateVoice({ state: 'speaking', interim: '' })
    }
    ttsService.speak(chunk)
  }

  /** 流结束时把最后没标点的尾巴也读完，并挂上「全部播完」回调 */
  const finalizeTts = (finalText: string): void => {
    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }

    const pending = finalText.slice(spokenOffsetRef.current)
    spokenOffsetRef.current = finalText.length
    ttsTextRef.current = `${ttsTextRef.current}${pending}`.slice(-1200)

    if (useAppStore.getState().voice.state !== 'speaking') {
      ttsStartedAtRef.current = Date.now()
      updateVoice({ state: 'speaking', interim: '' })
    }
    ttsService.speak(pending, handleTtsDrained)
  }

  /**
   * 发起一轮对话。
   *
   * 文本输入与语音输入共用这一条路径：Barge-in 时旧请求先 abort、序号先 +1，
   * 旧请求的 finally/catch 因序号失配不会覆盖新请求的 UI 状态。
   */
  const runConversation = (rawText: string): void => {
    const trimmed = rawText.trim()
    if (trimmed.length === 0) {
      return
    }

    const voiceEnabled = useAppStore.getState().voice.enabled
    spokenOffsetRef.current = 0
    latestPartialRef.current = ''
    lastFinalRef.current = null
    ttsTextRef.current = ''

    requestSeqRef.current += 1
    const requestId = requestSeqRef.current

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const userMessage: Message = {
      id: createMessageId('user'),
      role: 'user',
      content: trimmed,
    }
    // 占位气泡：先占住位置，流式文本往里填。空内容时 ChatArea 不渲染它
    const assistantId = createMessageId('assistant')

    // 历史对话：过滤系统提示与空内容，再转换成 API 需要的形状
    const history: ChatMessage[] = messages
      .filter((message) => message.role !== 'system' && message.content.trim().length > 0)
      .map((message) => ({ role: message.role, content: message.content }))

    setMessages((prev) => [
      ...prev,
      userMessage,
      { id: assistantId, role: 'assistant', content: '' },
    ])
    setIsGenerating(true)

    if (voiceEnabled) {
      updateVoice({ state: 'thinking', interim: '' })
    }

    void (async () => {
      try {
        const rawJson = await streamChat(
          [...history, { role: 'user', content: trimmed }],
          (partial) => {
            if (requestSeqRef.current !== requestId) {
              return
            }
            latestPartialRef.current = partial
            // 必须按 id 定位并做不可变更新：闭包里的 messages 是旧快照，
            // 直接 push 会把这段期间加入的其它消息覆盖掉
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId ? { ...message, content: partial } : message,
              ),
            )
            feedTts(partial)
          },
          controller.signal,
        )

        const parsed = parseAIResponse(rawJson)

        if (requestSeqRef.current !== requestId) {
          // 已被新的语音请求顶掉：不再碰 UI/TTS，但 AI 明确要求的副作用仍然执行
          await dispatchAction(parsed, addSystemMessage)
          return
        }

        const finalContent =
          parsed.text.trim().length > 0 ? parsed.text : latestPartialRef.current

        setMessages((prev) =>
          prev.map((message) =>
            message.id === assistantId ? { ...message, content: finalContent } : message,
          ),
        )

        console.info('[AI] 解析结果', parsed)
        finalizeTts(finalContent)

        // Sprint 5.1：把动作 / 表情 / 硬件 / 邮件 / 记账意图派发出去。
        await dispatchAction(parsed, addSystemMessage)
      } catch (error: unknown) {
        const aborted =
          isAbortError(error) || controller.signal.aborted || requestSeqRef.current !== requestId

        if (aborted) {
          // Barge-in / 切换请求是正常控制流，不要弹红色错误，也不要覆盖新请求状态
          if (requestSeqRef.current === requestId) {
            setIsGenerating(false)
            if (voiceEnabled) {
              updateVoice({ state: 'listening', interim: '' })
            }
          }
          return
        }

        const reason = toMessage(error)
        console.error('[AI] 对话失败:', reason)
        // 已经播了一半的回答不应继续念：错误后立刻停在当前句
        ttsService.stop()

        if (requestSeqRef.current === requestId) {
          setMessages((prev) =>
            prev.map((message) => {
              if (message.id !== assistantId) {
                return message
              }
              const notice = `⚠️ ${reason}`
              // 已经吐出一半内容时追加提示，避免把用户正在读的文字抹掉；
              // 一个字都没吐出来时直接占位显示，也就不必再多一条空气泡
              return {
                ...message,
                content:
                  message.content.trim().length > 0 ? `${message.content}\n\n${notice}` : notice,
              }
            }),
          )
          setIsGenerating(false)
          if (voiceEnabled) {
            updateVoice({ state: 'listening', interim: '' })
          }
        }
      } finally {
        if (requestSeqRef.current === requestId) {
          setIsGenerating(false)
          abortRef.current = null
        }
      }
    })()
  }

  /**
   * 立即打断：停 TTS、abort fetch、序号 +1，并回到 listening。
   * force=true 用于「Esc / 手动打断」，跳过回声宽限；
   * 语音触发时保留 450ms 宽限，降低 AI 自己的声音被识别成用户插嘴。
   */
  const interruptVoice = useCallback(
    (force = false): void => {
      const current = useAppStore.getState().voice
      if (current.state !== 'speaking' && current.state !== 'thinking') {
        return
      }
      if (
        !force &&
        current.state === 'speaking' &&
        Date.now() - ttsStartedAtRef.current < BARGE_IN_GRACE_MS
      ) {
        return
      }

      requestSeqRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      ttsService.stop()
      setIsGenerating(false)
      updateVoice({
        state: current.enabled ? 'listening' : 'idle',
        interim: '',
      })
    },
    [updateVoice],
  )

  /**
   * VAD 判定用户开口：直接在 speaking 状态下打断播报（Sprint 13 的 Barge-in）。
   *
   * 与 Web Speech 版本的差别：那时只有拿到文字才能判断「是不是在插嘴」，
   * 现在是离线 VAD 给的能量判定，用户说第一个字就能停下播报，延迟从
   * 「一句话说完」降到「一两帧」。回声由 getUserMedia 的 echoCancellation
   * 与 BARGE_IN_GRACE_MS 宽限共同兜底。
   */
  const handleVoiceSpeechStart = (): void => {
    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }
    if (current.state === 'speaking') {
      interruptVoice()
    }
  }

  /**
   * 一段语音被判定为 final：如果是插嘴，先打断当前 TTS/请求，再把这句话当作新消息发送。
   * 回声宽限期内收到 final 直接忽略，避免把 AI 自己的播报当成用户指令。
   */
  const handleSpeechFinal = (text: string): void => {
    const trimmed = text.trim()
    if (trimmed.length === 0) {
      return
    }

    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }

    // 先把 AI 自己的播报回声剔掉，避免 TTS 被麦克风收回去后反复自我打断
    if (isTtsEcho(trimmed)) {
      return
    }

    const now = Date.now()
    if (
      lastFinalRef.current !== null &&
      lastFinalRef.current.text === trimmed &&
      now - lastFinalRef.current.at < FINAL_DEDUPE_MS
    ) {
      return
    }
    lastFinalRef.current = { text: trimmed, at: now }

    if (current.state === 'speaking') {
      if (now - ttsStartedAtRef.current < BARGE_IN_GRACE_MS) {
        return
      }
      interruptVoice(true)
    } else if (current.state === 'thinking') {
      // AI 还在思考时用户改口：中断旧请求，按新的话重来
      interruptVoice(true)
    }

    runConversation(trimmed)
  }

  /**
   * 语音层致命错误：停掉一切、退出连续语音，并留下一条可见提示。
   *
   * 模型缺失（VoiceModelUnavailableError 在 Hook 里被转成字符串）也会走到这里：
   * 文案里已经带了「放到哪个目录 + 去哪下载」，用户照着做即可，不需要白屏报错。
   */
  const handleVoiceError = (message: string): void => {
    requestSeqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    ttsService.stop()
    setIsGenerating(false)
    lastFinalRef.current = null
    // 注意：不在这里写 voice.error / voice.enabled —— 调度层（useVoiceEngine）
    // 已经统一落库，重复写会让「谁说了算」变得含糊
    addSystemMessage(`🎙️ ${message}`)
  }

  /** 让用户在资源管理器里直接看到该把模型放哪 */
  const handleOpenVoiceModelDir = (): void => {
    const api: ButlerApi | undefined = window.electronAPI
    if (api === undefined) {
      return
    }
    void api.openVoiceModelDir()
  }

  /**
   * 开关连续语音（Sprint 14）。
   *
   * 这里只剩「转发」：引擎选择、模型体检、错误分类都在 useVoiceEngine 里。
   * App 只关心一个布尔 —— 语音开还是关。
   */
  const handleToggleVoice = (): void => {
    if (voice.enabled) {
      ttsService.stop()
      voiceEngine.stopListening()
      return
    }

    if (!isTtsSupported()) {
      updateVoice({
        enabled: false,
        state: 'idle',
        interim: '',
        error: '当前环境不支持语音合成（speechSynthesis 不可用）。',
      })
      return
    }

    void voiceEngine.startListening()
  }

  /**
   * 统一的语音引擎（Sprint 14）。
   *
   * `voiceModel.sttEngine` 决定用离线 Sherpa 还是在线 Web Speech；
   * 两个 Hook 都挂载，但同一时刻只有当前引擎拿得到麦克风（见 micLease）。
   */
  const voiceEngine = useVoiceEngine({
    bargeIn: voiceModel.bargeIn,
    onFinalTranscript: handleSpeechFinal,
    onSpeechStart: handleVoiceSpeechStart,
    onInterimTranscript: (text) => {
      updateVoice({ interim: text.slice(-80) })
    },
    onError: (error) => {
      handleVoiceError(error.message)
    },
    onStatusChange: (status) => {
      // 只更新 interim 文案，不去覆盖 speaking / thinking —— 播报与识别是并行的
      const state = useAppStore.getState().voice
      if (status === 'preparing') {
        updateVoice({ interim: state.enabled ? '正在加载语音识别…' : '' })
        return
      }
      if (status === 'transcribing') {
        updateVoice({ interim: '识别中…' })
        return
      }
      if (status === 'listening' && state.interim.length > 0) {
        updateVoice({ interim: '' })
      }
    },
  })

  /** 卸载时兜底释放：TTS 停止 + 当前流 abort（麦克风由识别 Hook 自己清理） */
  useEffect(() => {
    return () => {
      ttsService.stop()
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  /** Esc：speaking/thinking 时立即打断；与设置面板的 Esc 关闭互不冲突 */
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return
      }
      const current = useAppStore.getState().voice
      if (current.state === 'speaking' || current.state === 'thinking') {
        event.preventDefault()
        interruptVoice(true)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [interruptVoice])

  const handleSendMessage = (text: string): void => {
    // 双保险：UI 已 disabled，但函数内部再挡一次，防止键盘快捷键绕过去
    if (isGenerating) {
      return
    }

    const current = useAppStore.getState().voice
    if (current.state === 'speaking') {
      // 用户直接打字发送，视为手动接管：停掉播报，再走正常请求
      ttsService.stop()
      updateVoice({ state: 'listening', interim: '' })
    }

    runConversation(text)
  }

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-transparent">
      {/* ============ 背景层：给右侧毛玻璃提供可采样的内容 ============ */}
      <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
        {/* 兜底层：无论有没有自定义背景，都保留记忆大厅的渐变底色，
            这样视频加载失败 / 图片 403 时也不会露出一块死白 */}
        <div
          className="absolute inset-0 h-full w-full"
          style={{
            backgroundColor: 'rgba(212, 231, 252, 0.38)',
            backgroundImage: [
              `radial-gradient(circle at 20% 38%, ${themeColor}4d 0%, transparent 56%)`,
              'radial-gradient(circle at 82% 72%, rgba(142, 212, 255, 0.42) 0%, transparent 54%)',
            ].join(', '),
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            backgroundRepeat: 'no-repeat',
          }}
        />

        {/* 自定义图片背景：空字符串时不渲染 url()，避免非法 CSS */}
        {backgroundType === 'image' && backgroundImage !== '' ? (
          <div
            className="absolute inset-0 h-full w-full bg-cover bg-center bg-no-repeat"
            style={{ backgroundImage: `url("${backgroundImage}")` }}
          />
        ) : null}

        {/* 自定义视频背景：muted + playsInline 是自动播放的前提 */}
        {backgroundType === 'video' && backgroundImage !== '' ? (
          <video
            key={backgroundImage}
            src={backgroundImage}
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : null}
      </div>

      {/* ============ 左侧：Live2D 舞台 ============ */}
      <section
        style={{ width: `${ratio * 100}%` }}
        className="relative z-10 h-full shrink-0 overflow-hidden"
      >
        {/* 无边框窗口拖拽热区：只覆盖左侧舞台顶部，不遮挡右侧可交互控件 */}
        <div className="app-drag absolute inset-x-0 top-0 z-30 h-10" />

        <Live2DCanvas onInteraction={handleLive2DInteraction} />

        <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center">
          <span className="rounded-full border border-white/40 bg-white/50 px-3 py-1 text-[11px] tracking-wider text-ink-soft backdrop-blur-sm">
            {isGenerating ? 'AI 正在思考…' : 'PixiJS 画布已挂载'}
          </span>
        </div>

        {/* 左下角状态胶囊：Sprint 7.1 已接 system-sleep / system-wake */}
        <div className="absolute bottom-5 left-5 z-10 flex items-center gap-2 rounded-full border border-white/60 bg-white/60 px-3 py-1.5 backdrop-blur-sm">
          <Moon
            className={`h-3.5 w-3.5 ${sleeping ? 'text-halo-600' : 'text-ink-faint'}`}
            strokeWidth={2}
          />
          <span className="text-[11px] text-ink-soft">
            {sleeping ? '休眠中 · 渲染已暂停' : '待机中 · 空闲 5 分钟自动休眠'}
          </span>
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              sleeping ? 'animate-pulse bg-halo-500' : 'bg-emerald-500'
            }`}
          />
        </div>
      </section>

      {/* 粒子层：background 靠 z-[5] 留在模型后面，foreground 用 z-[15] 压在模型之上、
          对话面板（z-20）之下；pointer-events-none 不挡交互 */}
      <ParticleOverlay config={particle} />

      {/* ============ 右侧：毛玻璃对话面板 ============ */}
      <section className="relative z-20 flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-l-3xl border-l border-white/50 bg-white/70 shadow-2xl backdrop-blur-xl">
        <header className="flex shrink-0 items-center gap-3 border-b border-white/50 px-6 pb-4 pt-5">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl shadow-card"
            style={{ backgroundColor: themeColor }}
          >
            <Sparkles className="h-5 w-5 text-white" strokeWidth={1.8} />
          </div>

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold tracking-wide text-ink">AI 管家</p>
            <p className="mt-0.5 truncate text-[11px] text-ink-faint">
              {isGenerating ? '正在回复…' : '在线'} · 左右 {(ratio * 100).toFixed(0)} :{' '}
              {((1 - ratio) * 100).toFixed(0)}
            </p>
          </div>

          <button
            type="button"
            aria-label="财务图表"
            title="查看财务图表"
            onClick={() => {
              openExpensePanel()
            }}
            className="app-no-drag flex h-9 w-9 items-center justify-center rounded-xl border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
          >
            <PieChartIcon className="h-4 w-4" strokeWidth={2} />
          </button>

          <button
            type="button"
            aria-label="设置"
            title="打开设置"
            onClick={() => {
              setSettingsOpen(true)
            }}
            className="app-no-drag flex h-9 w-9 items-center justify-center rounded-xl border border-white/60 bg-white/50 text-ink-soft transition-colors hover:bg-white/80"
          >
            <Settings className="h-4 w-4" strokeWidth={2} />
          </button>
        </header>

        <ChatArea
          messages={messages}
          onSendMessage={handleSendMessage}
          isGenerating={isGenerating}
          voiceEnabled={voice.enabled}
          voiceState={voice.state}
          voiceInterim={voice.interim}
          voiceError={voiceEngine.error}
          voiceEngineLabel={voiceEngine.engine === 'offline' ? '离线引擎' : '在线引擎'}
          onToggleVoice={handleToggleVoice}
          // 只有离线引擎的错误才可能和「模型没放好」有关；在线引擎报错时给了这个
          // 按钮反而误导（用户会去翻模型目录，而问题在网络）
          onOpenModelDir={voiceEngine.engine === 'offline' ? handleOpenVoiceModelDir : undefined}
          onBargeIn={() => {
            interruptVoice(true)
          }}
        />
      </section>

      {/* 设置抽屉：挂在最外层，z-40 高于面板与拖拽热区 */}
      <SettingsPanel open={settingsOpen} onClose={handleCloseSettings} />

      {/* 财务图表：z-50 居中弹层；关闭后 DOM 移除，不影响 Live2D 的鼠标跟随 */}
      <ExpenseChart
        open={expensePanelOpen}
        onClose={handleCloseExpensePanel}
      />

      {/* 天气变化建议：z-50，高于设置抽屉，避免被面板盖住 */}
      <WeatherSuggestionToast
        suggestion={weatherSuggestion}
        themeColor={themeColor}
        onAccept={handleAcceptWeatherSuggestion}
        onDismiss={handleDismissWeatherSuggestion}
      />
    </div>
  )
}
