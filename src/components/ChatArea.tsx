import {
  ArrowDown,
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  Info,
  Loader2,
  Mic,
  MicOff,
  Send,
  Square,
  XCircle,
} from 'lucide-react'
import { motion } from 'framer-motion'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import { useAppStore } from '@/store/useAppStore'
import type { VoiceState } from '@/store/useAppStore'
import type { UntrustedSource } from '@/core/untrustedData'
import type { LocalCommandReceipt } from '@/core/localCommandExecutor'
import {
  chooseChatAutoScrollBehavior,
  isNearChatBottom,
  shouldAutoFollowChat,
  shouldShowNewContentButton,
  type ChatScrollBehavior,
} from '@/core/chatScroll'
import {
  computeComposerHeight,
  shouldSubmitComposerOnEnter,
} from '@/core/composerInput'
import {
  computeMessageFoldMaxHeight,
  isMessageFoldOverflowing,
  resolveMessageFoldControl,
  shouldMeasureMessageFold,
} from '@/core/messageFold'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import type { AiErrorCode } from '../../shared/ipc'

/**
 * 单条消息。
 * role 增加 'system'（Sprint 5.1）：用于展示「已发送硬件指令」这类系统反馈，
 * 它既不是用户说的话，也不是 AI 说的话，塞进 assistant 气泡会误导阅读。
 *
 * Batch A 新增：
 * - error：分类后的 AI 请求错误，渲染为可操作的错误卡片（重试 / 打开设置 / 复制详情）；
 * - stopped：用户主动停止生成时保留半截文本并显示“已停止”。
 */
export interface MessageError {
  code: AiErrorCode
  message: string
  status?: number
}

export interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  error?: MessageError
  stopped?: boolean
  /** 该条用户消息的来源；仅内存元数据，不持久化、不展示，进入 Prompt 时会被包裹 */
  untrustedSource?: UntrustedSource
  /** 本地命令回执卡片（Batch B）；仅内存快照，不持久化 */
  receipt?: LocalCommandReceipt
}

export interface ChatAreaProps {
  messages: Message[]
  onSendMessage: (text: string, provenance?: UntrustedSource) => void
  /** AI 正在回复：禁用输入与发送，并显示打字指示器（Sprint 4.4） */
  isGenerating?: boolean
  /** 连续语音是否开启 */
  voiceEnabled: boolean
  /** 语音状态机当前状态 */
  voiceState: VoiceState
  /** 识别中的临时文字 */
  voiceInterim: string
  /** 权限/设备错误 */
  voiceError: string | null
  /** 当前识别引擎的短标签（离线 / 在线），用于状态条 */
  voiceEngineLabel?: string
  /** 当前正在流式更新的 assistant message id；只读、仅渲染用 */
  streamingMessageId?: string | null
  /** 输入区 footer 实际高度，供全局 Toast 锚定在输入区上方 */
  onComposerFooterHeightChange?: (height: number) => void
  onToggleVoice: () => void
  /** 打开离线语音模型目录（缺模型时给用户的出路） */
  onOpenModelDir?: () => void
  /** 手动打断（Esc / 按钮） */
  onBargeIn: () => void
  /** 停止当前文本生成（保留半截文本，标记“已停止”） */
  onStopGeneration: () => void
  /** 打开设置（错误卡片“打开设置”） */
  onOpenSettings: () => void
  /** 本地命令回执卡片的“撤销”按钮 */
  onUndoReceipt: (receiptId: string) => void
  /** 提醒回执的推迟/关闭等动作按钮 */
  onReceiptAction: (receiptId: string, actionId: string) => void
}

export interface ChatAreaHandle {
  /** 用给定文本替换草稿并聚焦输入框；生成中则等生成结束后自动聚焦。 */
  replaceDraftAndFocus: (text: string) => void
}

const DISABLED_BUTTON_COLOR = 'rgba(126, 144, 166, 0.45)'

/** 各语音状态的 UI 文案 */
const VOICE_STATE_LABEL: Record<VoiceState, string> = {
  idle: '语音已关闭',
  listening: '正在聆听…',
  thinking: '正在思考…',
  speaking: '正在播报…（说话或 Esc 打断）',
}

const ERROR_CODE_LABELS: Record<AiErrorCode, string> = {
  network: '网络错误',
  unauthorized: '鉴权失败',
  forbidden: '无权限',
  rate_limited: '请求受限',
  timeout: '请求超时',
  parse: '响应解析失败',
  unknown: '未知错误',
  aborted: '已停止',
}

const ERROR_BUTTON_CLASS =
  'rounded-md border border-rose-200 bg-white/80 px-2 py-1 text-[10px] font-medium text-rose-600 transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-50'

function formatErrorDetail(error: MessageError): string {
  const lines = ['AI 请求失败', `错误码：${error.code}`]
  if (error.status !== undefined) {
    lines.push(`HTTP 状态：${error.status}`)
  }
  lines.push(`说明：${error.message}`)
  return lines.join('\n')
}

function findPreviousUserMessage(
  messages: Message[],
  index: number,
): { text: string; provenance?: UntrustedSource } | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = messages[cursor]
    if (candidate.role === 'user' && candidate.content.trim().length > 0) {
      return {
        text: candidate.content,
        ...(candidate.untrustedSource === undefined
          ? {}
          : { provenance: candidate.untrustedSource }),
      }
    }
  }
  return null
}

function ReceiptCard({
  receipt,
  onUndo,
  onAction,
}: {
  receipt: LocalCommandReceipt
  onUndo: (receiptId: string) => void
  onAction: (receiptId: string, actionId: string) => void
}): ReactElement {
  const Icon = receipt.tone === 'success' ? CheckCircle2 : receipt.tone === 'error' ? XCircle : Info
  const toneClass =
    receipt.tone === 'success'
      ? 'border-emerald-200/80 bg-emerald-50/90 text-emerald-800'
      : receipt.tone === 'error'
        ? 'border-rose-200/80 bg-rose-50/90 text-rose-700'
        : 'border-white/70 bg-white/80 text-ink'

  return (
    <div className={`w-full rounded-2xl border px-3.5 py-2.5 text-xs shadow-card ${toneClass}`}>
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="break-words font-medium leading-snug">{receipt.summary}</p>
          {receipt.detailLines !== undefined && receipt.detailLines.length > 0 ? (
            <div className="space-y-0.5 text-[11px] leading-relaxed text-ink-soft">
              {receipt.detailLines.map((line, lineIndex) => (
                <p key={`${receipt.id}-detail-${String(lineIndex)}`} className="break-words">
                  {line}
                </p>
              ))}
            </div>
          ) : null}
          {receipt.statusText !== undefined ? (
            <p className="text-[10px] font-medium text-ink-soft">{receipt.statusText}</p>
          ) : null}
          {receipt.actions !== undefined && receipt.actions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {receipt.actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => {
                    onAction(receipt.id, action.id)
                  }}
                  className="rounded-md border border-white/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
          {receipt.undoable ? (
            <div className="pt-0.5">
              {receipt.undone ? (
                <span className="inline-flex items-center rounded-md border border-white/70 bg-white/70 px-2 py-1 text-[10px] text-ink-faint">
                  已撤销
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onUndo(receipt.id)
                  }}
                  className="rounded-md border border-white/70 bg-white/85 px-2 py-1 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                >
                  撤销
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function AssistantBubble({
  content,
  streaming,
  viewportHeight,
}: {
  content: string
  streaming: boolean
  viewportHeight: number
}): ReactElement {
  const [expanded, setExpanded] = useState<boolean>(false)
  const [overflowing, setOverflowing] = useState<boolean>(false)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const measuredRef = useRef<{ text: string; viewportHeight: number } | null>(null)
  const cap = computeMessageFoldMaxHeight(viewportHeight)

  useEffect(() => {
    if (
      !shouldMeasureMessageFold({
        text: content,
        viewportHeight,
        measuredText: measuredRef.current?.text ?? null,
        measuredViewportHeight: measuredRef.current?.viewportHeight ?? null,
        streaming,
        expanded,
      })
    ) {
      return
    }

    const frame = window.requestAnimationFrame(() => {
      const element = contentRef.current
      if (element === null) {
        return
      }
      setOverflowing(
        isMessageFoldOverflowing(element.scrollHeight, element.clientHeight),
      )
      measuredRef.current = { text: content, viewportHeight }
    })
    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [content, expanded, streaming, viewportHeight])

  const control = resolveMessageFoldControl(overflowing, expanded)

  return (
    <div className="rounded-2xl rounded-tl-md border border-white/60 bg-white/85 px-4 py-2.5 text-sm leading-relaxed text-ink shadow-card">
      <div className="relative">
        <div
          ref={contentRef}
          className="whitespace-pre-wrap break-words"
          style={
            expanded
              ? undefined
              : { maxHeight: cap, overflow: 'hidden' }
          }
        >
          {content}
        </div>
        {overflowing && !expanded ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-white via-white/70 to-transparent"
          />
        ) : null}
      </div>
      {control !== 'none' ? (
        <div className="relative z-10 mt-2 flex justify-end">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded((value) => !value)
            }}
            className="rounded-md border border-white/70 bg-white/85 px-2 py-0.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
          >
            {control === 'expand' ? '展开全文' : '收起'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

interface MessageRowProps {
  message: Message
  themeColor: string
  streaming: boolean
  viewportHeight: number
  isGenerating: boolean
  reducedMotion: boolean
  copied: boolean
  retryText?: string
  retryProvenance?: UntrustedSource
  onSendMessage: (text: string, provenance?: UntrustedSource) => void
  onOpenSettings: () => void
  onUndoReceipt: (receiptId: string) => void
  onReceiptAction: (receiptId: string, actionId: string) => void
  onCopyError: (message: Message) => void
}

const MessageRow = memo(function MessageRow({
  message,
  themeColor,
  streaming,
  viewportHeight,
  isGenerating,
  reducedMotion,
  copied,
  retryText,
  retryProvenance,
  onSendMessage,
  onOpenSettings,
  onUndoReceipt,
  onReceiptAction,
  onCopyError,
}: MessageRowProps): ReactElement | null {
  if (message.role === 'system') {
    if (message.receipt !== undefined) {
      return (
        <motion.div
          initial={reducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
          className="flex justify-start"
        >
          <div className="max-w-[86%]">
            <ReceiptCard
              receipt={message.receipt}
              onUndo={onUndoReceipt}
              onAction={onReceiptAction}
            />
          </div>
        </motion.div>
      )
    }
    return (
      <motion.div
        initial={reducedMotion ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
        className="flex justify-center"
      >
        <span className="max-w-[86%] rounded-full border border-white/60 bg-white/70 px-3 py-1 text-center text-[11px] leading-relaxed text-ink-soft shadow-card">
          {message.content}
        </span>
      </motion.div>
    )
  }

  const isUser = message.role === 'user'
  // 空的 assistant 气泡不渲染；但带错误卡片的空消息必须渲染
  if (!isUser && message.content.length === 0 && message.error === undefined) {
    return null
  }

  const showBubble = isUser || message.content.length > 0

  return (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' }}
      className={`flex items-start gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      {isUser ? null : (
        <div
          className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
          style={{ backgroundColor: `${themeColor}26` }}
        >
          <span className="text-[11px] font-semibold" style={{ color: themeColor }}>
            AI
          </span>
        </div>
      )}

      <div
        className={`flex min-w-0 max-w-[78%] flex-col gap-1 ${
          isUser ? 'items-end' : 'items-start'
        }`}
      >
        {showBubble ? (
          isUser ? (
            <div
              className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-md px-4 py-2.5 text-sm leading-relaxed text-white shadow-card"
              style={{ backgroundColor: themeColor }}
            >
              {message.content}
            </div>
          ) : (
            <AssistantBubble
              content={message.content}
              streaming={streaming}
              viewportHeight={viewportHeight}
            />
          )
        ) : null}

        {message.stopped === true ? (
          <span className="rounded-full border border-white/60 bg-white/70 px-2 py-0.5 text-[10px] text-ink-faint">
            已停止
          </span>
        ) : null}

        {message.error !== undefined ? (
          <div
            role="alert"
            className="w-full rounded-2xl border border-rose-200/80 bg-rose-50/90 px-3.5 py-2.5 text-xs text-rose-700 shadow-card"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="break-words font-medium leading-snug">
                  {message.error.message}
                </p>
                <p className="text-[10px] leading-snug text-rose-500">
                  {message.error.status !== undefined ? `HTTP ${message.error.status} · ` : ''}
                  {ERROR_CODE_LABELS[message.error.code]}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {retryText !== undefined ? (
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => {
                        onSendMessage(retryText, retryProvenance)
                      }}
                      className={ERROR_BUTTON_CLASS}
                    >
                      重试
                    </button>
                  ) : null}
                  <button type="button" onClick={onOpenSettings} className={ERROR_BUTTON_CLASS}>
                    打开设置
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCopyError(message)
                    }}
                    className={ERROR_BUTTON_CLASS}
                  >
                    {copied ? '已复制' : '复制详情'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </motion.div>
  )
})

/**
 * 对话区（Sprint 2.3 骨架 / 4.4 流式状态 / 5.1 系统消息 / Batch A 错误卡片）。
 *
 * 这仍然是一个「完全受控的哑组件」：不发请求、不存对话历史、不自己造消息。
 * 消息从 props 进来，发送意图从 onSendMessage 出去，生成状态由 isGenerating 决定。
 */
const ChatArea = forwardRef<ChatAreaHandle, ChatAreaProps>(function ChatArea({
  messages,
  onSendMessage,
  isGenerating = false,
  voiceEnabled,
  voiceState,
  voiceInterim,
  voiceError,
  voiceEngineLabel,
  streamingMessageId = null,
  onComposerFooterHeightChange,
  onToggleVoice,
  onOpenModelDir,
  onBargeIn,
  onStopGeneration,
  onOpenSettings,
  onUndoReceipt,
  onReceiptAction,
}: ChatAreaProps, ref): ReactElement {
  // 主题色只订阅 layout 分块，避免 ai / model 变化导致对话区重渲染
  const themeColor = useAppStore((state) => state.layout.themeColor)
  const reducedMotion = useReducedMotion()

  const [text, setText] = useState<string>('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [viewportHeight, setViewportHeight] = useState<number>(() => window.innerHeight)
  const [atBottom, setAtBottom] = useState<boolean>(true)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const footerRef = useRef<HTMLElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const listContentRef = useRef<HTMLDivElement | null>(null)
  const pendingFocusRef = useRef<boolean>(false)
  const copyTimerRef = useRef<number | null>(null)
  /** 本轮输入是否发生过粘贴：用于给剪贴板内容加不可信来源标记 */
  const clipboardPasteRef = useRef<boolean>(false)

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const atBottomRef = useRef<boolean>(true)
  const seenMessagesRef = useRef(messages)
  const isGeneratingRef = useRef(isGenerating)
  isGeneratingRef.current = isGenerating
  const programmaticScrollRef = useRef<boolean>(false)
  const scrollEndTimerRef = useRef<number | null>(null)
  const didInitialScrollRef = useRef<boolean>(false)

  useEffect(() => {
    const handleResize = (): void => {
      setViewportHeight(window.innerHeight)
    }
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const propCallbacksRef = useRef({
    onSendMessage,
    onOpenSettings,
    onUndoReceipt,
    onReceiptAction,
  })
  propCallbacksRef.current = {
    onSendMessage,
    onOpenSettings,
    onUndoReceipt,
    onReceiptAction,
  }

  // 这些回调传给 memoized 的 MessageRow；用 ref 固定引用，避免父组件重渲染时
  // 把所有消息行一起重渲染。
  const stableSendMessage = useCallback(
    (value: string, provenance?: UntrustedSource): void => {
      propCallbacksRef.current.onSendMessage(value, provenance)
    },
    [],
  )
  const stableOpenSettings = useCallback((): void => {
    propCallbacksRef.current.onOpenSettings()
  }, [])
  const stableUndoReceipt = useCallback((receiptId: string): void => {
    propCallbacksRef.current.onUndoReceipt(receiptId)
  }, [])
  const stableReceiptAction = useCallback(
    (receiptId: string, actionId: string): void => {
      propCallbacksRef.current.onReceiptAction(receiptId, actionId)
    },
    [],
  )

  const commitAtBottom = useCallback((next: boolean): void => {
    atBottomRef.current = next
    setAtBottom((previous) => (previous === next ? previous : next))
  }, [])

  const clearScrollEndTimer = useCallback((): void => {
    if (scrollEndTimerRef.current !== null) {
      window.clearTimeout(scrollEndTimerRef.current)
      scrollEndTimerRef.current = null
    }
  }, [])

  const finishProgrammaticScroll = useCallback((): void => {
    if (!programmaticScrollRef.current) {
      return
    }
    programmaticScrollRef.current = false
    clearScrollEndTimer()
    const el = scrollRef.current
    if (el === null) {
      return
    }
    const near = isNearChatBottom(el.scrollHeight, el.scrollTop, el.clientHeight)
    commitAtBottom(near)
    if (near) {
      seenMessagesRef.current = messagesRef.current
    }
  }, [clearScrollEndTimer, commitAtBottom])

  const interruptProgrammaticScroll = useCallback((): void => {
    if (!programmaticScrollRef.current) {
      return
    }
    programmaticScrollRef.current = false
    clearScrollEndTimer()
  }, [clearScrollEndTimer])

  const scrollToBottom = useCallback(
    (behavior: ChatScrollBehavior): void => {
      const el = scrollRef.current
      if (el === null) {
        return
      }
      if (behavior === 'smooth') {
        // 系统要求减少动态效果时，所有程序化滚动都立即到位。
        if (reducedMotion) {
          el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
          programmaticScrollRef.current = false
          clearScrollEndTimer()
          commitAtBottom(true)
          seenMessagesRef.current = messagesRef.current
          return
        }
        programmaticScrollRef.current = true
        clearScrollEndTimer()
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
        // Chromium 支持 scrollend；超时兜底只用于少数未触发 scrollend 的平滑滚动。
        // 目标距离可能很长，兜底不能太短，否则会提前把中间 scroll 当成用户滚动。
        scrollEndTimerRef.current = window.setTimeout(() => {
          scrollEndTimerRef.current = null
          finishProgrammaticScroll()
        }, 1500)
        return
      }
      programmaticScrollRef.current = false
      clearScrollEndTimer()
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
      commitAtBottom(true)
      seenMessagesRef.current = messagesRef.current
    },
    [reducedMotion, clearScrollEndTimer, commitAtBottom, finishProgrammaticScroll],
  )

  useEffect(() => {
    const el = scrollRef.current
    if (el === null) {
      return
    }
    const handleScroll = (): void => {
      if (programmaticScrollRef.current) {
        return
      }
      const near = isNearChatBottom(el.scrollHeight, el.scrollTop, el.clientHeight)
      if (near || atBottomRef.current) {
        seenMessagesRef.current = messagesRef.current
      }
      commitAtBottom(near)
    }
    const handleScrollEnd = (): void => {
      if (programmaticScrollRef.current) {
        finishProgrammaticScroll()
      }
    }
    const handleWheel = (): void => {
      interruptProgrammaticScroll()
    }
    const handleKeyDown = (): void => {
      interruptProgrammaticScroll()
    }
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target === el) {
        interruptProgrammaticScroll()
      }
    }

    el.addEventListener('scroll', handleScroll, { passive: true })
    el.addEventListener('scrollend', handleScrollEnd)
    el.addEventListener('wheel', handleWheel, { passive: true })
    el.addEventListener('keydown', handleKeyDown)
    el.addEventListener('pointerdown', handlePointerDown)
    return () => {
      el.removeEventListener('scroll', handleScroll)
      el.removeEventListener('scrollend', handleScrollEnd)
      el.removeEventListener('wheel', handleWheel)
      el.removeEventListener('keydown', handleKeyDown)
      el.removeEventListener('pointerdown', handlePointerDown)
      clearScrollEndTimer()
    }
  }, [
    clearScrollEndTimer,
    commitAtBottom,
    finishProgrammaticScroll,
    interruptProgrammaticScroll,
  ])

  useLayoutEffect(() => {
    if (messages.length === 0) {
      seenMessagesRef.current = messages
      commitAtBottom(true)
      scrollToBottom('auto')
      return
    }
    if (!shouldAutoFollowChat(atBottomRef.current)) {
      return
    }
    const behavior: ChatScrollBehavior = didInitialScrollRef.current
      ? chooseChatAutoScrollBehavior(isGenerating)
      : 'auto'
    scrollToBottom(behavior)
    didInitialScrollRef.current = true
  }, [messages, isGenerating, commitAtBottom, scrollToBottom])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const content = listContentRef.current
    if (content === null) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (programmaticScrollRef.current || isGeneratingRef.current) {
        return
      }
      const el = scrollRef.current
      if (el === null) {
        return
      }
      const near = isNearChatBottom(el.scrollHeight, el.scrollTop, el.clientHeight)
      if (near) {
        commitAtBottom(true)
      } else if (atBottomRef.current) {
        commitAtBottom(false)
      }
    })
    observer.observe(content)
    return () => {
      observer.disconnect()
    }
  }, [commitAtBottom])

  const jumpToLatest = useCallback((): void => {
    seenMessagesRef.current = messagesRef.current
    commitAtBottom(true)
    scrollToBottom(chooseChatAutoScrollBehavior(isGeneratingRef.current))
  }, [commitAtBottom, scrollToBottom])

  const replaceDraftAndFocus = useCallback(
    (next: string): void => {
      setText(next)
      clipboardPasteRef.current = false
      pendingFocusRef.current = true
      if (!isGenerating) {
        pendingFocusRef.current = false
        window.requestAnimationFrame(() => {
          const input = textareaRef.current
          if (input === null) {
            return
          }
          input.focus()
          input.setSelectionRange(next.length, next.length)
        })
      }
    },
    [isGenerating],
  )

  useImperativeHandle(
    ref,
    () => ({ replaceDraftAndFocus }),
    [replaceDraftAndFocus],
  )

  // 生成期间输入框是 disabled；生成结束后处理快捷输入条留下的聚焦请求。
  useEffect(() => {
    if (isGenerating || !pendingFocusRef.current) {
      return
    }
    pendingFocusRef.current = false
    const timer = window.setTimeout(() => {
      const input = textareaRef.current
      if (input === null) {
        return
      }
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }, 0)
    return () => {
      window.clearTimeout(timer)
    }
  }, [isGenerating])

  const resizeComposer = useCallback((): void => {
    const input = textareaRef.current
    if (input === null) {
      return
    }
    input.style.height = 'auto'
    input.style.maxHeight = 'none'
    const computed = window.getComputedStyle(input)
    const fontSize = Number.parseFloat(computed.fontSize)
    const computedLineHeight = Number.parseFloat(computed.lineHeight)
    const lineHeight = Number.isFinite(computedLineHeight)
      ? computedLineHeight
      : Number.isFinite(fontSize)
        ? fontSize * 1.5
        : 20
    const result = computeComposerHeight(
      {
        lineHeight,
        paddingTop: Number.parseFloat(computed.paddingTop) || 0,
        paddingBottom: Number.parseFloat(computed.paddingBottom) || 0,
        borderTop: Number.parseFloat(computed.borderTopWidth) || 0,
        borderBottom: Number.parseFloat(computed.borderBottomWidth) || 0,
      },
      input.scrollHeight,
    )
    input.style.height = `${String(result.height)}px`
    input.style.maxHeight = `${String(result.maxHeight)}px`
    input.style.overflowY = result.shouldScroll ? 'auto' : 'hidden'
  }, [])

  const reportComposerFooterHeight = useCallback((): void => {
    if (onComposerFooterHeightChange === undefined) {
      return
    }
    const footer = footerRef.current
    if (footer === null) {
      return
    }
    onComposerFooterHeightChange(footer.offsetHeight)
  }, [onComposerFooterHeightChange])

  useLayoutEffect(() => {
    resizeComposer()
    reportComposerFooterHeight()
  }, [text, resizeComposer, reportComposerFooterHeight])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const input = textareaRef.current
    if (input === null) {
      return
    }
    let lastWidth = input.getBoundingClientRect().width
    const observer = new ResizeObserver(() => {
      const width = input.getBoundingClientRect().width
      if (Math.abs(width - lastWidth) < 0.5) {
        return
      }
      lastWidth = width
      resizeComposer()
      reportComposerFooterHeight()
    })
    observer.observe(input)
    return () => {
      observer.disconnect()
    }
  }, [reportComposerFooterHeight, resizeComposer])

  useEffect(() => {
    if (onComposerFooterHeightChange === undefined) {
      return
    }
    const footer = footerRef.current
    if (footer === null) {
      return
    }
    reportComposerFooterHeight()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(reportComposerFooterHeight)
    observer.observe(footer)
    return () => {
      observer.disconnect()
    }
  }, [onComposerFooterHeightChange, reportComposerFooterHeight])

  const trimmedText = text.trim()
  const canSend = !isGenerating && trimmedText.length > 0

  const submit = (): void => {
    if (!canSend) {
      return
    }
    const provenance: UntrustedSource | undefined = clipboardPasteRef.current
      ? 'clipboard'
      : undefined
    clipboardPasteRef.current = false
    onSendMessage(trimmedText, provenance)
    setText('')
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (
      !shouldSubmitComposerOnEnter({
        key: event.key,
        shiftKey: event.shiftKey,
        isComposing: event.nativeEvent.isComposing,
      })
    ) {
      return
    }
    event.preventDefault()
    submit()
  }

  const handleCopyError = useCallback((message: Message): void => {
    if (message.error === undefined) {
      return
    }
    if (typeof navigator.clipboard?.writeText !== 'function') {
      return
    }
    const detail = formatErrorDetail(message.error)
    void navigator.clipboard
      .writeText(detail)
      .then(() => {
        setCopiedId(message.id)
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current)
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId(null)
          copyTimerRef.current = null
        }, 2000)
      })
      .catch(() => {
        // 剪贴板不可用时静默忽略，不打断对话
      })
  }, [])

  const hasUnseenMessages = messages !== seenMessagesRef.current
  const showNewContent = shouldShowNewContentButton(atBottom, hasUnseenMessages)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 消息列表 */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-label="对话消息"
          tabIndex={0}
          className="h-full overflow-y-auto px-6 py-5"
        >
          <div ref={listContentRef} className="flex min-h-full flex-col space-y-4">
            {messages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
                <p className="text-sm text-ink-soft">还没有对话</p>
                <p className="text-xs text-ink-faint">在下方输入内容开始第一句吧</p>
              </div>
            ) : (
              <>

                  {messages.map((message, index) => {
                    const retryTarget =
                      message.error === undefined
                        ? null
                        : findPreviousUserMessage(messages, index)
                    const streaming =
                      message.role === 'assistant' &&
                      message.id === streamingMessageId
                    return (
                      <MessageRow
                        key={message.id}
                        message={message}
                        themeColor={themeColor}
                        streaming={streaming}
                        viewportHeight={viewportHeight}
                        isGenerating={isGenerating}
                        reducedMotion={reducedMotion}
                        copied={copiedId === message.id}
                        retryText={retryTarget?.text}
                        retryProvenance={retryTarget?.provenance}
                        onSendMessage={stableSendMessage}
                        onOpenSettings={stableOpenSettings}
                        onUndoReceipt={stableUndoReceipt}
                        onReceiptAction={stableReceiptAction}
                        onCopyError={handleCopyError}
                      />
                    )
                  })}

                  {/* 打字指示器：只在生成中显示，和上面的空气泡互斥 */}
                  {isGenerating ? (
                    <div className="flex items-start gap-2.5">
                      <div
                        className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                        style={{ backgroundColor: `${themeColor}26` }}
                      >
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: themeColor }}
                        >
                          AI
                        </span>
                      </div>
                      <div className="flex items-center gap-1 rounded-2xl rounded-tl-md border border-white/60 bg-white/85 px-4 py-3 shadow-card">
                        {[0, 1, 2].map((index) => (
                          <span
                            key={index}
                            className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-faint"
                            style={{ animationDelay: `${index * 120}ms` }}
                          />
                        ))}
                      </div>
                    </div>
                  ) : null}
                </>
            )}
          </div>
        </div>

        {showNewContent ? (
          <button
            type="button"
            aria-label="有新内容，回到底部"
            onClick={jumpToLatest}
            className="app-no-drag absolute bottom-4 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/70 bg-white/90 px-3 py-1.5 text-[11px] font-medium text-ink shadow-card backdrop-blur-md transition-colors hover:bg-white"
          >
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-rose-500" />
            有新内容
            <ArrowDown className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        ) : null}
      </div>

      {/* 输入区 */}
      <footer
        ref={footerRef}
        className="shrink-0 border-t border-white/50 bg-white/40 px-5 py-4"
      >
        {voiceEnabled ? (
          <div className="mb-2 flex min-h-5 items-center gap-2 text-[11px] text-ink-soft">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                voiceState === 'listening'
                  ? 'animate-pulse bg-emerald-500'
                  : voiceState === 'speaking'
                    ? 'animate-pulse bg-halo-500'
                    : voiceState === 'thinking'
                      ? 'animate-pulse bg-amber-400'
                      : 'bg-ink-faint'
              }`}
            />
            <span className="shrink-0 font-medium">{VOICE_STATE_LABEL[voiceState]}</span>

            {voiceEngineLabel !== undefined ? (
              <span className="shrink-0 rounded border border-white/70 bg-white/60 px-1 py-px text-[9px] text-ink-faint">
                {voiceEngineLabel}
              </span>
            ) : null}

            {voiceState === 'speaking' ? (
              <>
                <span aria-hidden className="flex h-3 items-end gap-0.5 text-halo-500">
                  {[0, 1, 2, 3].map((index) => (
                    <span
                      key={index}
                      className="w-0.5 animate-pulse rounded-full bg-current"
                      style={{ height: `${5 + index * 2}px`, animationDelay: `${index * 120}ms` }}
                    />
                  ))}
                </span>
                <button
                  type="button"
                  onClick={onBargeIn}
                  className="rounded-md border border-white/70 bg-white/80 px-2 py-0.5 text-[10px] font-medium text-ink-soft transition-colors hover:bg-white"
                >
                  打断
                </button>
              </>
            ) : null}

            {voiceInterim.length > 0 ? (
              <span className="min-w-0 truncate text-ink-faint">“{voiceInterim}”</span>
            ) : null}
          </div>
        ) : null}

        {voiceError !== null ? (
          <div className="mb-2 rounded-lg bg-rose-50/90 px-3 py-2 text-[11px] leading-relaxed text-rose-600">
            {/* 模型缺失的提示是多行的（路径 + 下载地址），用 pre-line 保留换行 */}
            <p className="whitespace-pre-line">⚠️ {voiceError}</p>
            {onOpenModelDir !== undefined ? (
              <button
                type="button"
                onClick={onOpenModelDir}
                className="mt-1.5 rounded-md border border-rose-200 bg-white/80 px-2 py-0.5 text-[10px] font-medium text-rose-600 transition-colors hover:bg-white"
              >
                打开语音模型文件夹
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="flex items-end gap-2.5">
          <textarea
            ref={textareaRef}
            value={text}
            rows={1}
            disabled={isGenerating}
            onChange={(event) => {
              setText(event.target.value)
            }}
            onPaste={() => {
              clipboardPasteRef.current = true
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              isGenerating
                ? 'AI 正在回复中…'
                : voiceEnabled && voiceState === 'listening'
                  ? '正在聆听…也可以直接打字（Enter 发送 / Shift+Enter 换行）'
                  : '说点什么…（Enter 发送 / Shift+Enter 换行）'
            }
            aria-label="对话输入框"
            className="min-w-0 flex-1 resize-none rounded-2xl border border-white/70 bg-white/70 px-4 py-3 text-sm leading-relaxed text-ink placeholder:text-ink-faint focus:outline-none focus:ring-2 focus:ring-white/80 disabled:cursor-not-allowed disabled:opacity-60"
          />

          <button
            type="button"
            aria-label={voiceEnabled ? '关闭连续语音' : '开启连续语音'}
            aria-pressed={voiceEnabled}
            title={voiceEnabled ? '关闭连续语音' : '开启连续语音（需要麦克风权限）'}
            onClick={onToggleVoice}
            className={`app-no-drag flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-colors ${
              voiceEnabled
                ? 'border-transparent text-white shadow-md'
                : 'border-white/70 bg-white/70 text-ink-soft hover:bg-white/95'
            }`}
            style={voiceEnabled ? { backgroundColor: themeColor } : undefined}
          >
            {voiceEnabled ? (
              voiceState === 'thinking' ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
              ) : voiceState === 'speaking' ? (
                <AudioLines className="h-4 w-4" strokeWidth={2} />
              ) : (
                <Mic
                  className={`h-4 w-4 ${voiceState === 'listening' ? 'animate-pulse' : ''}`}
                  strokeWidth={2}
                />
              )
            ) : (
              <MicOff className="h-4 w-4" strokeWidth={2} />
            )}
          </button>

          {isGenerating ? (
            <button
              type="button"
              aria-label="停止生成"
              title="停止生成"
              onClick={onStopGeneration}
              className="app-no-drag flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-500 text-white shadow-md transition-colors hover:bg-rose-600"
            >
              <Square className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
            </button>
          ) : (
            <button
              type="button"
              aria-label="发送"
              disabled={!canSend}
              onClick={submit}
              className="app-no-drag flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-white shadow-md transition-colors disabled:cursor-not-allowed"
              style={{ backgroundColor: canSend ? themeColor : DISABLED_BUTTON_COLOR }}
            >
              <Send className="h-4 w-4" strokeWidth={2} />
            </button>
          )}
        </div>
      </footer>
    </div>
  )
})

export default ChatArea
