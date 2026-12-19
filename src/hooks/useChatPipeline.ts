import { useCallback, useEffect, useRef, useState } from 'react'
import type { Message, MessageError } from '@/components/ChatArea'
import {
  applyExpenseSideEffects as applySharedExpenseSideEffects,
  applyLocalCommandReaction,
  dispatchAction,
} from '@/core/actionRouter'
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
import {
  createCommandFailureResult,
  executeLocalCommand,
  type CommandUndoResult,
  type LocalCommandEnvironment,
  type LocalCommandExecutionResult,
  type LocalCommandReceipt,
  type ReceiptActionOutcome,
} from '@/core/localCommandExecutor'
import {
  buildRelayChatReplyRequest,
  buildRelayReceiptRequest,
  isRelayReplyRoute,
  type RemoteReplyRoute,
} from '@/core/relayReply'
import {
  parseLocalCommand,
  type LocalCommand,
  type LocalCommandSource,
} from '@/core/localCommandRouter'
import {
  buildFocusEndedFeedback,
  clearFocusSession,
  setFocusSession,
} from '@/core/focusState'
import { dispatchQuickInput } from '@/core/quickInputRoute'
import { dismissOverlay, pushOverlay } from '@/core/overlayQueue'
import { isTtsSupported, ttsService } from '@/core/ttsService'
import { wrapUntrustedData, type UntrustedSource } from '@/core/untrustedData'
import { useVoiceEngine } from '@/core/useVoiceEngine'
import { useAppStore } from '@/store/useAppStore'
import type {
  FocusCancelResult,
  FocusEndedPayload,
  FocusStartResult,
  IpcResult,
  ReminderMissedPayload,
  ReminderTriggeredPayload,
} from '../../shared/ipc'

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

function formatReminderTime(ms: number): string {
  const date = new Date(ms)
  const pad2 = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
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
  'add_task',
  'complete_task',
  'create_reminder',
  'query_today_todo',
  'query_today_expense',
  'none',
]

function isPluginActionType(value: string): value is AIActionType {
  return PLUGIN_ACTION_TYPES.some((type) => type === value)
}

const BARGE_IN_GRACE_MS = 450
const FINAL_DEDUPE_MS = 1500

function undoErrorOverlayId(receiptId: string): string {
  return `undo-error:${receiptId}`
}

function receiptActionErrorOverlayId(receiptId: string, actionId: string): string {
  return `receipt-action-error:${receiptId}:${actionId}`
}

function isSentenceEnding(char: string): boolean {
  return SENTENCE_ENDINGS.includes(char)
}

function normalizeForEcho(value: string): string {
  return value.replace(/[\s，。！？!?；;、,.]/g, '')
}

/** 本地命令来源：插件改写优先标 plugin；否则透传 lan/clipboard，普通输入用 text/voice */
function toLocalCommandSource(
  provenance: UntrustedSource | undefined,
  transportSource: 'text' | 'voice',
): LocalCommandSource {
  if (
    provenance === 'plugin' ||
    provenance === 'lan' ||
    provenance === 'relay' ||
    provenance === 'clipboard'
  ) {
    return provenance
  }
  return transportSource
}

/** 主动问候需要无条件出声；Live2D 互动只在语音模式开启时出声；never 仅展示不播报 */
export type AssistantSpeakMode = 'always' | 'voice-enabled' | 'never'

export interface ChatPipelineOptions {
  /** 可选：覆盖首屏消息，默认使用内置问候（测试 / 嵌入场景） */
  initialMessages?: readonly Message[]
}

export interface ChatPipeline {
  messages: Message[]
  isGenerating: boolean
  /** 当前流式写入的 assistant id；仅渲染用，不进入消息持久字段 */
  streamingMessageId: string | null
  addSystemMessage: (content: string) => void
  appendAssistantMessage: (text: string, speakMode?: AssistantSpeakMode) => void
  handleLive2DInteraction: (dialogue: string) => void
  submitUserInput: (
    rawText: string,
    source: 'text' | 'voice',
    provenance?: UntrustedSource,
    replyRoute?: RemoteReplyRoute,
  ) => Promise<void>
  /** 快捷输入条命中本地命令时执行；未命中返回 false，不进入 LLM */
  submitQuickLocalCommand: (text: string) => Promise<boolean>
  runConversation: (
    rawText: string,
    provenance?: UntrustedSource,
    replyRoute?: RemoteReplyRoute,
  ) => void
  handleSendMessage: (text: string, provenance?: UntrustedSource) => void
  handleToggleVoice: () => void
  handleOpenVoiceModelDir: () => void
  handleBargeIn: () => void
  /** 停止当前生成（保留半截文本并标记“已停止”，不产生错误卡片） */
  stopGeneration: () => void
  /** 取消当前专注（今日面板按钮） */
  cancelFocus: () => Promise<void>
  /** 撤销一条本地命令回执；成功只更新回执状态，失败用左下角浮层提示并可重试 */
  undoReceipt: (receiptId: string) => Promise<void>
  /** 提醒回执的推迟/关闭等按钮动作 */
  handleReceiptAction: (receiptId: string, actionId: string) => Promise<void>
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
  const undoRegistryRef = useRef(new Map<string, () => Promise<CommandUndoResult>>())
  const receiptActionRegistryRef = useRef(
    new Map<string, () => Promise<ReceiptActionOutcome>>(),
  )
  const retryUndoRef = useRef<(receiptId: string) => void>(() => undefined)
  const retryReceiptActionRef = useRef<
    (receiptId: string, actionId: string) => void
  >(() => undefined)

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

  const undoReceipt = useCallback(
    async (receiptId: string): Promise<void> => {
      const undo = undoRegistryRef.current.get(receiptId)
      if (undo === undefined) {
        return
      }
      let result: CommandUndoResult
      try {
        result = await undo()
      } catch {
        result = { ok: false, message: '撤销失败，请稍后重试。' }
      }
      if (!result.ok) {
        const failureId = undoErrorOverlayId(receiptId)
        pushOverlay({
          id: failureId,
          kind: 'command',
          title: '撤销失败',
          detail: result.message ?? '撤销失败，请稍后重试。',
          tone: 'error',
          dismissible: true,
          actions: [
            {
              id: 'retry',
              label: '重试',
              tone: 'primary',
              onSelect: () => {
                dismissOverlay(failureId)
                retryUndoRef.current(receiptId)
              },
            },
          ],
        })
        return
      }
      undoRegistryRef.current.delete(receiptId)
      setMessages((prev) =>
        prev.map((message) => {
          if (message.receipt === undefined || message.receipt.id !== receiptId) {
            return message
          }
          return { ...message, receipt: { ...message.receipt, undone: true } }
        }),
      )
      dismissOverlay(undoErrorOverlayId(receiptId))
      useAppStore.getState().bumpTodayRefresh()
    },
    [],
  )

  const handleReceiptAction = useCallback(
    async (receiptId: string, actionId: string): Promise<void> => {
      const handler = receiptActionRegistryRef.current.get(`${receiptId}:${actionId}`)
      if (handler === undefined) {
        return
      }
      let outcome: ReceiptActionOutcome
      try {
        outcome = await handler()
      } catch {
        outcome = { ok: false, message: '操作失败，请稍后重试。' }
      }
      if (!outcome.ok) {
        const failureId = receiptActionErrorOverlayId(receiptId, actionId)
        pushOverlay({
          id: failureId,
          kind: 'command',
          title: '操作失败',
          detail: outcome.message ?? '操作失败，请稍后重试。',
          tone: 'error',
          dismissible: true,
          actions: [
            {
              id: 'retry',
              label: '重试',
              tone: 'primary',
              onSelect: () => {
                dismissOverlay(failureId)
                retryReceiptActionRef.current(receiptId, actionId)
              },
            },
          ],
        })
        return
      }
      dismissOverlay(receiptActionErrorOverlayId(receiptId, actionId))
      if (outcome.receipt !== undefined) {
        const nextReceipt = outcome.receipt
        setMessages((prev) =>
          prev.map((message) =>
            message.receipt?.id === receiptId
              ? { ...message, receipt: nextReceipt, content: nextReceipt.summary }
              : message,
          ),
        )
        for (const key of Array.from(receiptActionRegistryRef.current.keys())) {
          if (key.startsWith(`${receiptId}:`)) {
            receiptActionRegistryRef.current.delete(key)
          }
        }
      }
      // 回执动作可能改库（完成待办、延后提醒、取消专注等）；今日面板按需刷新。
      useAppStore.getState().bumpTodayRefresh()
    },
    [],
  )

  useEffect(() => {
    retryUndoRef.current = (receiptId: string): void => {
      void undoReceipt(receiptId)
    }
  }, [undoReceipt])

  useEffect(() => {
    retryReceiptActionRef.current = (
      receiptId: string,
      actionId: string,
    ): void => {
      void handleReceiptAction(receiptId, actionId)
    }
  }, [handleReceiptAction])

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
      const state = useAppStore.getState()
      const current = state.voice
      if (
        isTtsSupported() &&
        !state.silentMode &&
        speakMode !== 'never' &&
        (speakMode === 'always' || current.enabled)
      ) {
        ttsService.speak(line)
      }
    },
    [],
  )

  /**
   * 本地命令与 AI/插件动作共用的回执展示 / 撤销注册入口。
   * - receipt 只以可序列化快照进入 messages；
   * - undo 闭包只存在内存注册表；
   * - 是否追加角色确认句由调用方决定（AI 动作不追加）。
   */
  const presentCommandResult = useCallback(
    (
      result: LocalCommandExecutionResult,
      options: { appendConfirmation?: boolean } = {},
    ): void => {
      const receiptMessage: Message = {
        id: createMessageId('receipt'),
        role: 'system',
        content: result.receipt.summary,
        receipt: result.receipt,
      }
      setMessages((prev) => [...prev, receiptMessage])
      if (result.undo !== undefined) {
        undoRegistryRef.current.set(result.receipt.id, result.undo)
      }
      if (options.appendConfirmation === true && result.confirmation !== undefined) {
        appendAssistantMessage(result.confirmation, 'never')
      }
      // 本地命令或 AI 任务动作可能写库；通知今日面板按需刷新。
      useAppStore.getState().bumpTodayRefresh()
    },
    [appendAssistantMessage],
  )

  const appendSystemReceipt = useCallback((receipt: LocalCommandReceipt): void => {
    const receiptMessage: Message = {
      id: createMessageId('receipt'),
      role: 'system',
      content: receipt.summary,
      receipt,
    }
    setMessages((prev) => [...prev, receiptMessage])
  }, [])

  const handleLive2DInteraction = useCallback(
    (dialogue: string): void => {
      useAppStore.getState().markActiveInteraction()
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
          {
            source: 'plugin',
            onReceipt: (result) => {
              presentCommandResult(result)
            },
          },
        )
      }
      if (result.errors.length > 0) {
        console.warn('[plugin] onAIResponse 错误:', result.errors)
      }
    },
    [addSystemMessage, presentCommandResult],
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

  /** 事件摘要的固定 TTS：遵守静默闸门，非静默时播报（语音开关关闭时也播报事件摘要） */
  const speakNonSilentSummary = (text: string): void => {
    const state = useAppStore.getState()
    if (state.silentMode || !isTtsSupported()) {
      return
    }
    if (state.voice.enabled) {
      ttsTextRef.current = `${ttsTextRef.current}${text}`.slice(-1200)
      if (state.voice.state !== 'speaking') {
        ttsStartedAtRef.current = Date.now()
        updateVoice({ state: 'speaking', interim: '' })
      }
      ttsService.speak(text, handleTtsDrained)
    } else {
      ttsService.speak(text)
    }
  }

  const handleReminderTriggeredEvent = (payload: ReminderTriggeredPayload): void => {
    const receipt: LocalCommandReceipt = {
      id: createMessageId('reminder'),
      kind: 'reminder_triggered',
      summary: `提醒：${payload.title}`,
      detailLines: [`原定时间：${formatReminderTime(payload.dueAt)}`],
      tone: 'info',
      undoable: false,
      undone: false,
      actions: [
        { id: 'snooze_10m', label: '推迟 10 分钟' },
        { id: 'dismiss', label: '关闭' },
      ],
    }
    receiptActionRegistryRef.current.set(
      `${receipt.id}:snooze_10m`,
      async (): Promise<ReceiptActionOutcome> => {
        const bridge = window.electronAPI
        if (bridge === undefined) {
          return { ok: false, message: '无法与主进程通信，请稍后重试。' }
        }
        const result = await bridge.dbOperation('snooze_reminder', {
          id: payload.id,
          snoozedUntil: Date.now() + 10 * 60_000,
        })
        if (!result.ok) {
          return { ok: false, message: `推迟失败：${result.error ?? '请稍后重试。'}` }
        }
        return {
          ok: true,
          message: '已推迟 10 分钟',
          receipt: { ...receipt, actions: [], statusText: '已推迟 10 分钟' },
        }
      },
    )
    receiptActionRegistryRef.current.set(
      `${receipt.id}:dismiss`,
      async (): Promise<ReceiptActionOutcome> => {
        const bridge = window.electronAPI
        if (bridge === undefined) {
          return { ok: false, message: '无法与主进程通信，请稍后重试。' }
        }
        const result = await bridge.dbOperation('delete_reminder', { id: payload.id })
        if (!result.ok) {
          return { ok: false, message: `关闭失败：${result.error ?? '请稍后重试。'}` }
        }
        return {
          ok: true,
          message: '已关闭',
          receipt: { ...receipt, actions: [], statusText: '已关闭' },
        }
      },
    )
    appendSystemReceipt(receipt)
    useAppStore.getState().bumpTodayRefresh()
    speakNonSilentSummary(receipt.summary)
  }

  const handleReminderMissedEvent = (payload: ReminderMissedPayload): void => {
    if (payload.items.length === 0) {
      return
    }
    const detailLines = payload.items
      .slice(0, 5)
      .map((item) => `${item.title}（${formatReminderTime(item.dueAt)}）`)
    if (payload.items.length > 5) {
      detailLines.push(`……还有 ${String(payload.items.length - 5)} 条`)
    }
    const receipt: LocalCommandReceipt = {
      id: createMessageId('reminder-missed'),
      kind: 'reminder_missed',
      summary: `有 ${String(payload.items.length)} 条错过的提醒`,
      detailLines,
      tone: 'info',
      undoable: false,
      undone: false,
      actions: [
        { id: 'snooze_10m', label: '全部推迟 10 分钟' },
        { id: 'dismiss', label: '全部关闭' },
      ],
    }
    const runAll = async (mode: 'snooze' | 'dismiss'): Promise<ReceiptActionOutcome> => {
      const bridge = window.electronAPI
      if (bridge === undefined) {
        return { ok: false, message: '无法与主进程通信，请稍后重试。' }
      }
      const snoozedUntil = Date.now() + 10 * 60_000
      let failed = 0
      for (const item of payload.items) {
        try {
          const result =
            mode === 'snooze'
              ? await bridge.dbOperation('snooze_reminder', { id: item.id, snoozedUntil })
              : await bridge.dbOperation('delete_reminder', { id: item.id })
          if (!result.ok) {
            failed += 1
          }
        } catch {
          failed += 1
        }
      }
      if (failed > 0) {
        return { ok: false, message: `有 ${String(failed)} 条处理失败，请稍后重试。` }
      }
      const statusText = mode === 'snooze' ? '已全部推迟 10 分钟' : '已全部关闭'
      return {
        ok: true,
        message: statusText,
        receipt: { ...receipt, actions: [], statusText },
      }
    }
    receiptActionRegistryRef.current.set(`${receipt.id}:snooze_10m`, () => runAll('snooze'))
    receiptActionRegistryRef.current.set(`${receipt.id}:dismiss`, () => runAll('dismiss'))
    appendSystemReceipt(receipt)
    useAppStore.getState().bumpTodayRefresh()
    speakNonSilentSummary(receipt.summary)
  }

  // 提醒事件订阅：preload 会缓存尚无订阅者时到达的事件，避免启动首屏丢失 missed
  useEffect(() => {
    const api = window.electronAPI?.reminders
    if (api === undefined) {
      return
    }
    const offTriggered = api.onTriggered((payload) => {
      handleReminderTriggeredEvent(payload)
    })
    const offMissed = api.onMissed((payload) => {
      handleReminderMissedEvent(payload)
    })
    return () => {
      offTriggered()
      offMissed()
    }
  }, [])

  // 专注结束：主进程已经发过系统通知；渲染层补回执与非静默 TTS。
  useEffect(() => {
    const api = window.electronAPI?.focus
    if (api === undefined) {
      return
    }
    return api.onEnded((payload: FocusEndedPayload) => {
      clearFocusSession()
      const feedback = buildFocusEndedFeedback(
        createMessageId('focus-ended'),
        payload.minutes,
      )
      appendSystemReceipt(feedback.receipt)
      speakNonSilentSummary(feedback.ttsText)
      useAppStore.getState().bumpTodayRefresh()
    })
  }, [])

  const feedTts = (partial: string): void => {
    const state = useAppStore.getState()
    const current = state.voice
    if (!current.enabled || state.silentMode) {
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
    const state = useAppStore.getState()
    const current = state.voice
    if (!current.enabled) {
      return
    }
    if (state.silentMode) {
      if (current.state !== 'listening') {
        updateVoice({ state: 'listening', interim: '' })
      }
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

  const runConversation = (
    rawText: string,
    provenance?: UntrustedSource,
    replyRoute?: RemoteReplyRoute,
  ): void => {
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
          await dispatchAction(parsed, addSystemMessage, {
            onReceipt: (result) => {
              presentCommandResult(result)
            },
          })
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

        if (isRelayReplyRoute(replyRoute)) {
          const relayRequest = buildRelayChatReplyRequest(replyRoute, finalContent)
          void window.electronAPI
            .sendRelayMessage(relayRequest)
            .catch(() => undefined)
        } else {
          void window.electronAPI.broadcastLan({
            type: 'ai_reply',
            text: finalContent,
            at: Date.now(),
          })
        }

        rememberConversation(trimmed, finalContent)

        await dispatchAction(parsed, addSystemMessage, {
          onReceipt: (result) => {
            presentCommandResult(result)
          },
        })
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

  /** 语音命中的本地命令回执摘要播报：写入回声基准，避免 STT 把播报当成新输入 */
  const speakLocalSummary = (text: string): void => {
    const state = useAppStore.getState()
    if (!state.voice.enabled || state.silentMode) {
      return
    }
    ttsTextRef.current = `${ttsTextRef.current}${text}`.slice(-1200)
    if (state.voice.state !== 'speaking') {
      ttsStartedAtRef.current = Date.now()
      updateVoice({ state: 'speaking', interim: '' })
    }
    ttsService.speak(text, handleTtsDrained)
  }

  const buildLocalCommandEnvironment = (): LocalCommandEnvironment => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    return {
      dbOperation: async (action, payload): Promise<IpcResult> => {
        if (bridge === undefined) {
          return { ok: false, error: '无法与主进程通信，请重试。' }
        }
        return bridge.dbOperation(action, payload)
      },
      focusStart: async (minutes): Promise<FocusStartResult> => {
        if (bridge === undefined) {
          return { ok: false, message: '无法与主进程通信，请重试。' }
        }
        const result = await bridge.focus.start(minutes)
        if (result.ok) {
          setFocusSession({
            startedAt: result.startedAt,
            endsAt: result.endsAt,
            minutes: result.minutes,
          })
        }
        return result
      },
      focusCancel: async (): Promise<FocusCancelResult> => {
        if (bridge === undefined) {
          return { ok: false, cancelled: false }
        }
        const result = await bridge.focus.cancel()
        if (result.ok && result.cancelled) {
          clearFocusSession()
        }
        return result
      },
      now: () => Date.now(),
      setSilentMode: (silent) => {
        useAppStore.getState().setSilentMode(silent)
      },
      isSilentMode: () => useAppStore.getState().silentMode,
      speak: (text) => {
        speakLocalSummary(text)
      },
      react: (_kind, ok) => {
        void applyLocalCommandReaction(ok)
      },
      applyExpenseSideEffects: async (record) => {
        await applySharedExpenseSideEffects(record, addSystemMessage)
      },
    }
  }

  const handleLocalCommand = async (
    command: LocalCommand,
    rawText: string,
    provenance: UntrustedSource | undefined,
    transportSource: 'text' | 'voice',
    replyRoute?: RemoteReplyRoute,
  ): Promise<void> => {
    const untrustedSource: UntrustedSource | undefined =
      provenance === 'plugin' ||
      provenance === 'lan' ||
      provenance === 'relay' ||
      provenance === 'clipboard'
        ? provenance
        : undefined
    const userMessage: Message = {
      id: createMessageId('user'),
      role: 'user',
      content: rawText,
      ...(untrustedSource === undefined ? {} : { untrustedSource }),
    }
    setMessages((prev) => [...prev, userMessage])

    let result: LocalCommandExecutionResult
    try {
      result = await executeLocalCommand(command, buildLocalCommandEnvironment(), {
        voiceInput: transportSource === 'voice',
      })
    } catch {
      result = createCommandFailureResult('本地命令执行失败，请稍后重试。')
    }
    const receiptSummary =
      result.receipt.summary.trim().length > 0
        ? result.receipt.summary
        : result.ok
          ? '命令已执行。'
          : '本地命令执行失败，请稍后重试。'
    // 手机文本命中本地命令时，把回执摘要回传给手机端（复用现有 LAN ai_reply 通道）
    if (provenance === 'lan') {
      const bridge = window.electronAPI
      if (bridge !== undefined) {
        void bridge
          .broadcastLan({ type: 'ai_reply', text: receiptSummary, at: Date.now() })
          .catch(() => false)
      }
    }
    if (isRelayReplyRoute(replyRoute)) {
      const bridge = window.electronAPI
      if (bridge !== undefined) {
        const relayRequest = buildRelayReceiptRequest(
          replyRoute,
          receiptSummary,
          result.ok,
        )
        void bridge.sendRelayMessage(relayRequest).catch(() => undefined)
      }
    }
    presentCommandResult(result, { appendConfirmation: true })
  }

  const submitQuickLocalCommand = async (text: string): Promise<boolean> => {
    const state = useAppStore.getState()
    const activeCharacter = state.characters[state.currentCharacterId]
    const result = await dispatchQuickInput(
      text,
      {
        now: new Date(),
        characterName: activeCharacter?.name,
        source: 'text',
      },
      {
        executeLocal: async (command): Promise<void> => {
          state.markActiveInteraction()
          await handleLocalCommand(command, command.rawText, undefined, 'text')
        },
      },
    )
    return result === 'local'
  }

  const submitUserInput = async (
    rawText: string,
    source: 'text' | 'voice',
    provenance?: UntrustedSource,
    replyRoute?: RemoteReplyRoute,
  ): Promise<void> => {
    const trimmed = rawText.trim()
    if (trimmed.length === 0 || dispatchInputGuardRef.current) {
      return
    }

    // 文本、语音、LAN、快捷输入最终都经过这里；记录真实用户交互。
    useAppStore.getState().markActiveInteraction()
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
      if (result.errors.length > 0) {
        console.warn('[plugin] onUserInput 错误:', result.errors)
      }
      const state = useAppStore.getState()
      const activeCharacter = state.characters[state.currentCharacterId]
      const localCommand = parseLocalCommand(effectiveText, {
        now: new Date(),
        characterName: activeCharacter?.name,
        source: toLocalCommandSource(effectiveProvenance, source),
      })
      if (localCommand !== null) {
        await handleLocalCommand(
          localCommand,
          localCommand.rawText,
          effectiveProvenance,
          source,
          replyRoute,
        )
        return
      }
      runConversation(effectiveText, effectiveProvenance, replyRoute)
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

  const cancelFocus = useCallback(async (): Promise<void> => {
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    if (bridge === undefined) {
      return
    }
    useAppStore.getState().markActiveInteraction()
    try {
      const result = await bridge.focus.cancel()
      if (!result.ok) {
        addSystemMessage('取消专注失败，请稍后重试。')
        return
      }
      if (result.cancelled) {
        clearFocusSession()
        addSystemMessage('⏱️ 已取消专注')
      }
    } catch (error: unknown) {
      addSystemMessage(
        `取消专注失败：${error instanceof Error ? error.message : '请稍后重试。'}`,
      )
    }
  }, [addSystemMessage])

  const handleBargeIn = useCallback((): void => {
    interruptVoice(true)
  }, [interruptVoice])

  useEffect(() => {
    return () => {
      ttsService.stop()
      abortRef.current?.abort()
      abortRef.current = null
      activeAssistantRef.current = null
      undoRegistryRef.current.clear()
      receiptActionRegistryRef.current.clear()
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
    streamingMessageId:
      isGenerating ? (activeAssistantRef.current?.messageId ?? null) : null,
    addSystemMessage,
    appendAssistantMessage,
    handleLive2DInteraction,
    submitUserInput,
    submitQuickLocalCommand,
    runConversation,
    handleSendMessage,
    handleToggleVoice,
    handleOpenVoiceModelDir,
    handleBargeIn,
    stopGeneration,
    cancelFocus,
    undoReceipt,
    handleReceiptAction,
  }
}
