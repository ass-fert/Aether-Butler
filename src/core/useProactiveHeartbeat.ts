import { useEffect, useRef } from 'react'
import type { HeartbeatTrigger } from '../../shared/ipc'
import { parseAIResponse, streamChat } from '@/core/aiService'
import { resolveEmptyReplyFallback } from '@/core/characterFallback'
import { useAppStore } from '@/store/useAppStore'

/**
 * 主动问候的渲染进程侧（Sprint 8.3）。
 *
 * 主进程只传「为什么触发」，这里负责：
 * 1. 冷却与开关的最终裁决（主进程已有一层，这层防止状态不同步）；
 * 2. 组装极简的主动问候 System Prompt；
 * 3. 发起一次没有用户输入的 streamChat，把结果交给 App 落聊天列表 + TTS。
 *
 * 硬约束：回复不超过 50 字。Prompt 里写死，代码里再按 Unicode 字符截断一次，
 * 避免模型不听话时把一大段话塞进聊天。
 */

/** 主动问候冷却：2 小时。与主进程 heartbeat.ts 的 COOLDOWN_MS 保持一致 */
export const PROACTIVE_COOLDOWN_MS = 2 * 60 * 60 * 1000

/** 主动问候最大字数（按 Unicode 码点计） */
export const MAX_PROACTIVE_CHARS = 50

const HEARTBEAT_RULES = [
  '这是一次由系统发起的主动问候：用户没有输入任何内容。',
  '请用一句简短、自然、关怀的话主动搭话，不超过 50 个字。',
  '最多只问一个问题，不要罗列事项，不要使用 Markdown，也不要提及“系统”“心跳”“定时器”等实现细节。',
  '只输出协议要求的 json；text 字段就是你要对主人说的话，保持口语化。',
].join('\n')

function describeTrigger(trigger: HeartbeatTrigger): string {
  switch (trigger.type) {
    case 'idle_too_long':
      return trigger.detail.trim().length > 0
        ? trigger.detail
        : '主人已经很久没有操作电脑了'
    case 'scheduled_time':
      return trigger.detail.trim().length > 0 ? trigger.detail : '到了每天固定的问候时间'
    case 'weather_changed':
      return trigger.detail.trim().length > 0 ? trigger.detail : '外面天气突然变差了'
  }
}

function buildHeartbeatPrompt(trigger: HeartbeatTrigger): string {
  return `${HEARTBEAT_RULES}\n本次触发原因：${describeTrigger(trigger)}。请围绕这个原因说一句关怀的话。`
}

function toLimitedText(raw: string): string {
  return Array.from(raw.trim()).slice(0, MAX_PROACTIVE_CHARS).join('')
}

export interface ProactiveHeartbeatOptions {
  /** 当前是否正在生成/播报：忙时直接忽略，避免打断用户正在进行的对话 */
  isBusy: () => boolean
  /** 把问候交给 App：落聊天列表 + 按需 TTS */
  onMessage: (text: string, trigger: HeartbeatTrigger) => void
}

export function useProactiveHeartbeat(options: ProactiveHeartbeatOptions): void {
  const optionsRef = useRef<ProactiveHeartbeatOptions>(options)
  optionsRef.current = options

  /** 防止上一条主动问候还没结束时又起一条 */
  const runningRef = useRef<boolean>(false)

  useEffect(() => {
    const bridge = window.electronAPI
    if (bridge === undefined) {
      return
    }

    let activeController: AbortController | null = null

    const off = bridge.onHeartbeat((trigger: HeartbeatTrigger) => {
      const state = useAppStore.getState()

      if (!state.proactive.enabled) {
        return
      }
      if (state.silentMode) {
        console.info('[heartbeat] 静默模式，跳过主动问候')
        return
      }
      if (runningRef.current || optionsRef.current.isBusy()) {
        console.info('[heartbeat] 正在生成/播报中，忽略本次主动问候')
        return
      }
      if (state.aiKeyStatus !== 'configured') {
        console.info('[heartbeat] 尚未配置 API Key，跳过主动问候')
        return
      }

      const now = Date.now()
      if (now - state.lastProactiveGreetingAt < PROACTIVE_COOLDOWN_MS) {
        console.info('[heartbeat] 距上次主动问候不足 2 小时，已忽略')
        return
      }

      // 先占冷却再发请求：即使网络失败也不在短时间内反复打扰。
      // 只更新主动问候时间，绝不伪造“用户刚刚交互”。
      state.markProactiveGreeting(now)
      runningRef.current = true

      void (async () => {
        try {
          const controller = new AbortController()
          activeController = controller
          const raw = await streamChat(
            [{ role: 'user', content: '（系统触发的主动问候，请直接按系统指令回复）' }],
            () => {
              // 主动问候不逐字上屏：等完整结果出来一次插入，避免打断用户阅读
            },
            controller.signal,
            { extraSystemLines: [buildHeartbeatPrompt(trigger)] },
          )

          const latest = useAppStore.getState()
          const activeCharacter = latest.characters[latest.currentCharacterId]
          const parsed = parseAIResponse(raw, {
            emptyReplyFallback: resolveEmptyReplyFallback(activeCharacter),
          })
          const text = toLimitedText(parsed.text)
          if (text.length === 0) {
            console.warn('[heartbeat] AI 返回了空问候，已忽略')
            return
          }
          optionsRef.current.onMessage(text, trigger)
          console.info('[heartbeat] 主动问候已生成:', trigger.type)
        } catch (error: unknown) {
          console.warn(
            '[heartbeat] 主动问候失败:',
            error instanceof Error ? error.message : String(error),
          )
        } finally {
          activeController = null
          runningRef.current = false
        }
      })()
    })

    return () => {
      off()
      activeController?.abort()
      activeController = null
    }
  }, [])
}
