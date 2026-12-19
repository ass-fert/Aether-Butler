import { useCallback, useEffect, useRef, useState } from 'react'
import type { Message, MessageError } from '@/components/ChatArea'
import { dispatchAction } from '@/core/actionRouter'
import { resolveEmptyReplyFallback } from '@/core/characterFallback'
import {
  isAbortError,
  isAiRequestError,
  parseAIResponse,
  streamChat,
  type AIActionType,
  type AIResponse,
  type ChatMessage,
} from '@/core/aiService'
import {
  aggregatePluginResults,
  dispatchPluginEvent,
} from '@/core/eventBus'
import { buildFinancePromptLine } from '@/core/financeService'
import { isTtsSupported, ttsService } from '@/core/ttsService'
import { wrapUntrustedData, type UntrustedSource } from '@/core/untrustedData'
import { useVoiceEngine } from '@/core/useVoiceEngine'
import { useAppStore } from '@/store/useAppStore'

/**
 * 对话流水线（Sprint 1.0 重构）。
 *
 * 把 App.tsx 里庞大的「发消息 → RAG → 流式解析 → TTS → 动作/插件 → 记忆」
 * 全部收进一个 Hook，App 只消费 messages / isGenerating / 事件回调。
 *
 * 行为与重构前逐行对齐：
 * - 文本与语音共用 submitUserInput；
 * - 每次请求递增序号 + AbortController，旧请求不会覆盖新 UI；
 * - TTS 按句流式入队，结束时补最后一句；
 * - onUserInput / onAIResponse 插件钩子、RAG 检索、记忆写入、LAN 广播保持原样。
 */

const INITIAL_MESSAGES: Message[] = [
  {
    id: 'greeting-0',
    role: 'assistant',
    content:
      '主人，我已经准备好了。现在可以真正和我说话了——输入后按 Enter，我会一边想一边回答你。',
  },
]

let messageSeq = 0

function createMessageId(prefix: string): string {
  messageSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${messageSeq.toString(36)}`
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 把任意请求异常收窄成给 UI 的安全错误信息（不暴露原始堆栈/响应体） */
function toMessageError(error: unknown): MessageError {
  if (isAiRequestError(error)) {
    return error.status === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, status: error.status }
  }
  return { code: 'unknown', message: 'AI 请求失败，请稍后重试。' }
}

async function loadMemoryContext(query: string): Promise<string | null> {
  try {
    const memory = await import('@/core/memoryService')
    return await memory.buildMemoryContext(query)
  } catch (error: unknown) {
    console.warn('[memory] 构建记忆上下文失败:', toMessage(error))
    return null
  }
}

async function loadFinanceContext(): Promise<string | null> {
  try {
    return await buildFinancePromptLine()
  } catch (error: unknown) {
    console.warn('[finance] 构建财务上下文失败:', toMessage(error))
    return null
  }
}

function rememberConversation(userText: string, assistantText: string): void {
  const user = userText.trim()
  const assistant = assistantText.trim()
  if (user.length < 2 || assistant.length < 2) {
    return
  }
  void import('@/core/memoryService')
    .then(({ rememberText }) => {
      rememberText(
        `用户：${user.slice(0, 300)}\n管家：${assistant.slice(0, 300)}`,
        'conversation',
      )
    })
    .catch((error: unknown) => {
      console.warn('[memory] 写入对话记忆失败:', toMessage(error))
    })
}

const SENTENCE_ENDINGS = '。！？!?；;\n'

const PLUGIN_ACTION_TYPES: readonly AIActionType[] = [
  'control_mqtt',
  'send_email',
  'add_expense',
  'show_expenses',
  'create_saving_goal',
  'deposit_saving',
  'none',
]

function isPluginActionType(value: string): value is AIActionType {
  return PLUGIN_ACTION_TYPES.some((type) => type === value)
}

const BARGE_IN_GRACE_MS = 450
const FINAL_DEDUPE_MS = 1500

function isSentenceEnding(char: string): boolean {
  return SENTENCE_ENDINGS.includes(char)
}

function normalizeForEcho(value: string): string {
  return value.replace(/[\s，。！？!?；;、,.]/g, '')
}

/** 主动问候需要无条件出声；Live2D 互动只在语音模式开启时出声 */
export type AssistantSpeakMode = 'always' | 'voice-enabled'

export interface ChatPipelineOptions {
  /** 可选：覆盖首屏消息，默认使用内置问候（测试 / 嵌入场景） */
  initialMessages?: readonly Message[]
}

export interface ChatPipeline {
  messages: Message[]
  isGenerating: boolean
  addSystemMessage: (content: string) => void
  appendAssistantMessage: (text: string, speakMode?: AssistantSpeakMode) => void
  handleLive2DInteraction: (dialogue: string) => void
  submitUserInput: (
    rawText: string,
    source: 'text' | 'voice',
    provenance?: UntrustedSource,
  ) => Promise<void>
  runConversation: (rawText: string, provenance?: UntrustedSource) => void
  handleSendMessage: (text: string, provenance?: UntrustedSource) => void
  handleToggleVoice: () => void
  handleOpenVoiceModelDir: () => void
  handleBargeIn: () => void
  /** 停止当前生成（保留半截文本并标记“已停止”，不产生错误卡片） */
  stopGeneration: () => void
}

export function useChatPipeline(options: ChatPipelineOptions = {}): ChatPipeline {
  const voice = useAppStore((state) => state.voice)
  const updateVoice = useAppStore((state) => state.updateVoice)
  const voiceModel = useAppStore((state) => state.voiceModel)

  const [messages, setMessages] = useState<Message[]>(() => [
    ...(options.initialMessages ?? INITIAL_MESSAGES),
  ])
  const [isGenerating, setIsGenerating] = useState<boolean>(false)

  const requestSeqRef = useRef(0)
  const dispatchInputGuardRef = useRef<boolean>(false)
  const abortRef = useRef<AbortController | null>(null)
  const activeAssistantRef = useRef<{ requestId: number; messageId: string } | null>(null)
  const spokenOffsetRef = useRef(0)
  const ttsStartedAtRef = useRef(0)
  const lastFinalRef = useRef<{ text: string; at: number } | null>(null)
  const latestPartialRef = useRef('')
  const ttsTextRef = useRef('')

  const isTtsEcho = (text: string): boolean => {
    const candidate = normalizeForEcho(text)
    if (candidate.length < 2) {
      return false
    }
    return normalizeForEcho(ttsTextRef.current).includes(candidate)
  }

  const addSystemMessage = useCallback((content: string): void => {
    setMessages((prev) => [...prev, { id: createMessageId('system'), role: 'system', content }])
  }, [])

  const appendAssistantMessage = useCallback(
    (text: string, speakMode: AssistantSpeakMode = 'voice-enabled'): void => {
      const line = text.trim()
      if (line.length === 0) {
        return
      }
      setMessages((prev) => [
        ...prev,
        { id: createMessageId('assistant'), role: 'assistant', content: line },
      ])
      const current = useAppStore.getState().voice
      if (
        isTtsSupported() &&
        (speakMode === 'always' || current.enabled)
      ) {
        ttsService.speak(line)
      }
    },
    [],
  )

  const handleLive2DInteraction = useCallback(
    (dialogue: string): void => {
      appendAssistantMessage(dialogue, 'voice-enabled')
    },
    [appendAssistantMessage],
  )

  const handleAIResponsePlugins = useCallback(
    async (response: AIResponse, text: string, userText: string): Promise<void> => {
      const result = aggregatePluginResults(
        await dispatchPluginEvent('onAIResponse', {
          text,
          motion: response.motion ?? null,
          expression: response.expression ?? null,
          action: response.action ?? { type: 'none' },
          userText,
        }),
      )

      for (const message of result.messages.slice(0, 5)) {
        addSystemMessage(`🔌 ${message}`)
      }
      for (const action of result.actions.slice(0, 5)) {
        if (!isPluginActionType(action.type)) {
          addSystemMessage(`⚠️ 插件返回了未知动作：${action.type}`)
          continue
        }
        await dispatchAction(
          { text: '', action: { type: action.type, payload: action.payload ?? {} } },
          addSystemMessage,
          { source: 'plugin' },
        )
      }
      if (result.errors.length > 0) {
        console.warn('[plugin] onAIResponse 错误:', result.errors)
      }
    },
    [addSystemMessage],
  )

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

  const runConversation = (rawText: string, provenance?: UntrustedSource): void => {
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
      ...(provenance === undefined ? {} : { untrustedSource: provenance }),
    }
    const assistantId = createMessageId('assistant')
    activeAssistantRef.current = { requestId, messageId: assistantId }

    const history: ChatMessage[] = messages
      .filter((message) => message.role !== 'system' && message.content.trim().length > 0)
      .map((message) => ({
        role: message.role,
        content:
          message.role === 'user' && message.untrustedSource !== undefined
            ? wrapUntrustedData(message.untrustedSource, message.content)
            : message.content,
      }))

    const currentUserContent =
      provenance === undefined ? trimmed : wrapUntrustedData(provenance, trimmed)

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
        const [memoryContext, financeContext] = await Promise.all([
          loadMemoryContext(trimmed),
          loadFinanceContext(),
        ])
        if (requestSeqRef.current !== requestId) {
          return
        }

        const rawJson = await streamChat(
          [...history, { role: 'user', content: currentUserContent }],
          (partial) => {
            if (requestSeqRef.current !== requestId) {
              return
            }
            latestPartialRef.current = partial
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId ? { ...message, content: partial } : message,
              ),
            )
            feedTts(partial)
          },
          controller.signal,
          {
            memoryContext,
            extraSystemLines: financeContext !== null ? [financeContext] : [],
          },
        )

        const state = useAppStore.getState()
        const activeCharacter = state.characters[state.currentCharacterId]
        const parsed = parseAIResponse(rawJson, {
          emptyReplyFallback: resolveEmptyReplyFallback(activeCharacter),
        })

        if (requestSeqRef.current !== requestId) {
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

        finalizeTts(finalContent)

        void window.electronAPI.broadcastLan({
          type: 'ai_reply',
          text: finalContent,
          at: Date.now(),
        })

        rememberConversation(trimmed, finalContent)

        await dispatchAction(parsed, addSystemMessage)
        void handleAIResponsePlugins(parsed, finalContent, trimmed)
      } catch (error: unknown) {
        const aborted =
          isAbortError(error) ||
          (isAiRequestError(error) && error.code === 'aborted') ||
          controller.signal.aborted ||
          requestSeqRef.current !== requestId

        if (aborted) {
          if (requestSeqRef.current === requestId) {
            setIsGenerating(false)
            if (voiceEnabled) {
              updateVoice({ state: 'listening', interim: '' })
            }
          }
          return
        }

        const displayError = toMessageError(error)
        console.error(
          '[AI] 对话失败:',
          displayError.code,
          displayError.status === undefined ? '-' : String(displayError.status),
        )
        ttsService.stop()

        if (requestSeqRef.current === requestId) {
          setMessages((prev) =>
            prev.map((message) =>
              message.id === assistantId ? { ...message, error: displayError } : message,
            ),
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
          if (activeAssistantRef.current?.requestId === requestId) {
            activeAssistantRef.current = null
          }
        }
      }
    })()
  }

  const submitUserInput = async (
    rawText: string,
    source: 'text' | 'voice',
    provenance?: UntrustedSource,
  ): Promise<void> => {
    const trimmed = rawText.trim()
    if (trimmed.length === 0 || dispatchInputGuardRef.current) {
      return
    }

    dispatchInputGuardRef.current = true
    try {
      const result = aggregatePluginResults(
        await dispatchPluginEvent('onUserInput', { text: trimmed, source }),
      )
      for (const message of result.messages.slice(0, 5)) {
        addSystemMessage(`🔌 ${message}`)
      }
      if (result.block) {
        addSystemMessage('⛔ 这条消息被本地插件拦截，未发送')
        return
      }
      const pluginText =
        result.text !== null && result.text.trim().length > 0 ? result.text : null
      const effectiveText = pluginText ?? trimmed
      // 插件改写了用户输入时，来源优先标记为 plugin；否则保留调用方传入的来源
      const effectiveProvenance: UntrustedSource | undefined =
        pluginText !== null && pluginText.trim() !== trimmed ? 'plugin' : provenance
      runConversation(effectiveText, effectiveProvenance)
      if (result.errors.length > 0) {
        console.warn('[plugin] onUserInput 错误:', result.errors)
      }
    } finally {
      dispatchInputGuardRef.current = false
    }
  }

  /** 标记当前助手消息为“已停止”：仅在已有半截文本时显示标记，不生成错误卡片 */
  const markActiveAssistantStopped = useCallback((): void => {
    const active = activeAssistantRef.current
    if (active === null) {
      return
    }
    activeAssistantRef.current = null
    setMessages((prev) =>
      prev.map((message) =>
        message.id === active.messageId && message.content.trim().length > 0
          ? { ...message, stopped: true }
          : message,
      ),
    )
  }, [])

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
      markActiveAssistantStopped()
      updateVoice({
        state: current.enabled ? 'listening' : 'idle',
        interim: '',
      })
    },
    [markActiveAssistantStopped, updateVoice],
  )

  /** 文本生成的手动停止入口：不依赖语音状态，用户点击“停止”时调用 */
  const stopGeneration = useCallback((): void => {
    if (abortRef.current === null && activeAssistantRef.current === null) {
      return
    }
    requestSeqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    ttsService.stop()
    setIsGenerating(false)
    markActiveAssistantStopped()
    const current = useAppStore.getState().voice
    if (current.state !== 'idle' || current.enabled) {
      updateVoice({
        state: current.enabled ? 'listening' : 'idle',
        interim: '',
      })
    }
  }, [markActiveAssistantStopped, updateVoice])

  const handleVoiceSpeechStart = (): void => {
    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }
    if (current.state === 'speaking') {
      interruptVoice()
    }
  }

  const handleSpeechFinal = (text: string): void => {
    const trimmed = text.trim()
    if (trimmed.length === 0) {
      return
    }

    const current = useAppStore.getState().voice
    if (!current.enabled) {
      return
    }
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
      interruptVoice(true)
    }

    void submitUserInput(trimmed, 'voice')
  }

  const handleVoiceError = (message: string): void => {
    requestSeqRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    ttsService.stop()
    setIsGenerating(false)
    lastFinalRef.current = null
    addSystemMessage(`🎙️ ${message}`)
  }

  const handleOpenVoiceModelDir = (): void => {
    const api = window.electronAPI
    if (api === undefined) {
      return
    }
    void api.openVoiceModelDir()
  }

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

  const handleSendMessage = (text: string, provenance?: UntrustedSource): void => {
    if (isGenerating) {
      return
    }

    const current = useAppStore.getState().voice
    if (current.state === 'speaking') {
      ttsService.stop()
      updateVoice({ state: 'listening', interim: '' })
    }

    void submitUserInput(text, 'text', provenance)
  }

  const handleBargeIn = useCallback((): void => {
    interruptVoice(true)
  }, [interruptVoice])

  useEffect(() => {
    return () => {
      ttsService.stop()
      abortRef.current?.abort()
      abortRef.current = null
      activeAssistantRef.current = null
    }
  }, [])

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

  return {
    messages,
    isGenerating,
    addSystemMessage,
    appendAssistantMessage,
    handleLive2DInteraction,
    submitUserInput,
    runConversation,
    handleSendMessage,
    handleToggleVoice,
    handleOpenVoiceModelDir,
    handleBargeIn,
    stopGeneration,
  }
}
