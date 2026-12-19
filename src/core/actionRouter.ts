import { useAppStore } from '@/store/useAppStore'
import { dispatchPluginEvent } from '@/core/eventBus'
import { triggerConfetti } from '@/core/celebration'
import { getMonthlyExpenseSummary } from '@/core/financeService'
import { formatMoney, roundMoney } from '@/core/money'
import { requestProactivity } from '@/core/proactivityClient'
import { ttsService } from '@/core/ttsService'
import type { AIAction, AIResponse } from './aiService'
import { routeAiTaskAction } from './aiTaskActionRouter'
import type { LocalCommandEnvironment, LocalCommandExecutionResult } from './localCommandExecutor'
import type { MailResult, MailSendPayload, MqttResult } from '../../shared/ipc'

/**
 * 意图分发器（Sprint 5.1）。
 *
 * 职责边界很窄：把 `parseAIResponse` 产出的结构化结果，翻译成
 * 「Live2D 动作 / 表情」「MQTT 指令」「邮件」「记账」这几类副作用。
 * 它不做网络请求拼接、不做 JSON 解析、不持有 UI 状态 —— 只消费契约。
 *
 * 所有副作用都不允许抛错到调用方：AI 说了句话但硬件离线，不该让整个对话崩掉。
 * 失败一律降级成一条可读的提示，通过 addMessage 落进聊天列表。
 */

/** 动作映射缺失时的兜底组名。必须大写，理由见 Live2DCanvas 里的同名常量注释 */
const MOTION_FALLBACK = 'Idle'

export type ActionDispatchSource = 'ai' | 'plugin'

export interface DispatchActionOptions {
  /** 动作来源：AI 回复（默认）或插件返回；会随 onActionTriggered 事件与日志记录 */
  source?: ActionDispatchSource
  /**
   * AI / 插件任务动作的回执 sink。
   * 聊天流水线注入后会与本地命令共用同一回执展示与撤销注册表；缺省退回 addMessage。
   */
  onReceipt?: (result: LocalCommandExecutionResult) => void
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** AI 任务/提醒动作只需要 DB 与时钟；不重复本地命令的 TTS/Live2D 副作用 */
function createTaskActionEnvironment(): LocalCommandEnvironment {
  return {
    dbOperation: async (action, payload) => {
      const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
      if (bridge === undefined) {
        return { ok: false, error: '无法与主进程通信，请重试。' }
      }
      return bridge.dbOperation(action, payload)
    },
    now: () => Date.now(),
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** 简单邮箱校验：允许逗号/分号分隔多个地址；不追求完整 RFC，只挡住「我的邮箱」这类占位文本 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseRecipient(value: unknown): string | null {
  if (!isNonEmptyString(value)) {
    return null
  }
  const trimmed = value.trim()
  const parts = trimmed
    .split(/[,;，；]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

  if (parts.length === 0 || !parts.every((part) => EMAIL_PATTERN.test(part))) {
    return null
  }
  return trimmed
}

/** AI 常把金额写成字符串；统一收敛成 >0 的两位小数，非法返回 null */
function parsePositiveAmount(value: unknown): number | null {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null
  }
  const rounded = roundMoney(numeric)
  return rounded > 0 ? rounded : null
}

/**
 * 查映射表：先精确匹配，再大小写不敏感匹配。
 * AI 可能把 `Happy` 写成 `happy`，用户手填的映射表却是 `Happy`，
 * 这种差异不该导致动作丢失。
 */
function lookupMapped(map: Record<string, string>, key: string): string | null {
  const direct = map[key]
  if (isNonEmptyString(direct)) {
    return direct
  }

  const lowered = key.toLowerCase()
  for (const [mapKey, value] of Object.entries(map)) {
    if (mapKey.toLowerCase() === lowered && isNonEmptyString(value)) {
      return value
    }
  }
  return null
}

/** 播放动作；映射不到就用 Idle 兜底，保证模型至少动一下而不是僵住 */
async function applyMotion(motion: string | undefined): Promise<void> {
  if (!isNonEmptyString(motion)) {
    return
  }

  const { model } = useAppStore.getState()

  // 3D 模式：走统一的 AnimationMixer 入口；映射表是 Live2D 专用，这里直接用语义名
  if (model.renderMode === '3d') {
    const control = window.play3DMotion
    if (control === undefined) {
      console.warn('[actionRouter] 3D 动画器尚未就绪，跳过动作:', motion)
      return
    }
    try {
      const started = await control(motion)
      if (!started) {
        console.warn('[actionRouter] 3D 动作播放失败，已保持待机:', motion)
      }
    } catch (error: unknown) {
      console.error('[actionRouter] 播放 3D 动作异常:', toMessage(error))
    }
    return
  }

  const resolved = lookupMapped(model.motionMap, motion) ?? MOTION_FALLBACK

  const control = window.playLive2D
  if (control === undefined) {
    console.warn('[actionRouter] Live2D 尚未就绪，跳过动作:', motion)
    return
  }

  try {
    const started = await control.motion(resolved)
    if (started) {
      return
    }

    // 映射到了，但模型里没有这个组（例如默认表里的 happy_01 只是个占位名）。
    // 再退一步播 Idle，让模型至少动一下，而不是让用户觉得"AI 动作坏了"。
    if (resolved !== MOTION_FALLBACK) {
      const fellBack = await control.motion(MOTION_FALLBACK)
      if (fellBack) {
        console.warn(`[actionRouter] 动作组 ${resolved} 不存在，已用 ${MOTION_FALLBACK} 代替`)
        return
      }
    }
    console.warn(`[actionRouter] 动作播放失败：${motion} → ${resolved}（该组可能没注册）`)
  } catch (error: unknown) {
    console.error('[actionRouter] 播放动作异常:', toMessage(error))
  }
}

/**
 * 本地命令的轻量视觉反馈（Batch B）。
 * 成功时走现有 Happy 动作/表情；Live2D/3D 缺失或映射缺失时由 applyMotion 内部回退 Idle，
 * 不触发 LLM、插件事件或动作白名单分发。
 */
export async function applyLocalCommandReaction(ok: boolean): Promise<void> {
  if (!ok) {
    return
  }
  try {
    await applyMotion('Happy')
    await applyExpression('happy')
  } catch (error: unknown) {
    console.warn('[actionRouter] 本地命令反馈动作失败:', toMessage(error))
  }
}

/** 播放表情；映射不到就安静跳过（随机换表情比不换更像 bug） */
async function applyExpression(expression: string | undefined): Promise<void> {
  if (!isNonEmptyString(expression)) {
    return
  }

  const { model } = useAppStore.getState()
  // 3D 表情/BlendShape 尚未接入，静默跳过，避免误报「Live2D 尚未就绪」
  if (model.renderMode === '3d') {
    return
  }
  const resolved = lookupMapped(model.expressionMap, expression)
  if (resolved === null) {
    console.warn('[actionRouter] 表情映射缺失，跳过:', expression)
    return
  }

  const control = window.playLive2D
  if (control === undefined) {
    console.warn('[actionRouter] Live2D 尚未就绪，跳过表情:', expression)
    return
  }

  try {
    const ok = await control.expression(resolved)
    if (!ok) {
      console.warn(`[actionRouter] 表情设置失败：${expression} → ${resolved}`)
    }
  } catch (error: unknown) {
    console.error('[actionRouter] 设置表情异常:', toMessage(error))
  }
}

async function handleMqtt(
  action: AIAction,
  addMessage: (message: string) => void,
): Promise<void> {
  const payload = action.payload ?? {}
  const topic = payload['topic']
  const body = payload['msg'] ?? payload['message'] ?? payload['payload']

  if (!isNonEmptyString(topic) || !isNonEmptyString(body)) {
    addMessage('⚠️ 硬件指令格式不对：缺少 topic 或 msg')
    return
  }

  try {
    const result: MqttResult = await window.electronAPI.mqttPublish(topic, body)
    if (result.success) {
      addMessage(`📡 已发送硬件指令：${topic} → ${body}`)
    } else {
      addMessage(`⚠️ 硬件指令发送失败：${result.msg}`)
    }
  } catch (error: unknown) {
    addMessage(`⚠️ 硬件指令发送异常：${toMessage(error)}`)
  }
}

async function handleEmail(
  action: AIAction,
  fallbackBody: string,
  addMessage: (message: string) => void,
): Promise<void> {
  const payload = action.payload ?? {}
  const subject = payload['subject']
  const rawHtml = payload['html'] ?? payload['body']
  const html = isNonEmptyString(rawHtml) ? rawHtml : fallbackBody
  const rawTo = payload['to']
  const to = parseRecipient(rawTo)

  if (!isNonEmptyString(subject)) {
    addMessage('⚠️ 邮件指令格式不对：缺少 subject')
    return
  }

  // 凭据（host/port/user/pass）完全由主进程持有，这里只传内容与可选的收件人。
  // 关键兜底：
  // - AI 说「发到我的邮箱」时常常省略 to，或写成「我的邮箱」这种占位文本；
  //   这类值一律不传，让主进程使用 smtp-config.json 里的默认收件人；
  // - 绝不能传 to: '' / undefined，否则 nodemailer 会抛 "No recipients defined"。
  const mailPayload: MailSendPayload = {
    subject,
    html,
  }
  if (to !== null) {
    mailPayload.to = to
  } else if (isNonEmptyString(rawTo)) {
    console.warn('[actionRouter] 忽略无效收件人，改用默认邮箱:', rawTo)
  }

  try {
    const result: MailResult = await window.electronAPI.sendMail(mailPayload)
    if (result.success) {
      addMessage(`✉️ ${result.msg}`)
    } else {
      addMessage(`⚠️ 邮件发送失败：${result.msg}`)
    }
  } catch (error: unknown) {
    addMessage(`⚠️ 邮件发送异常：${toMessage(error)}`)
  }
}

/**
 * 记账：把 AI 解析出的金额/分类/描述写进本地 SQLite（Sprint 6.3 接通）。
 *
 * 金额可能与描述并存于 payload，这里做一次宽松取值：
 * AI 常把说明放在 desc / description / note 里的任意一个。
 */
async function handleExpense(
  action: AIAction,
  addMessage: (message: string) => void,
): Promise<void> {
  const payload = action.payload ?? {}
  const amount = payload['amount']
  const rawDesc = payload['desc'] ?? payload['description'] ?? payload['note']
  const category = payload['category']
  const categoryText =
    typeof category === 'string' && category.trim().length > 0 ? category.trim() : '其他'

  const numericAmount =
    typeof amount === 'number'
      ? amount
      : typeof amount === 'string' && amount.trim().length > 0
        ? Number(amount)
        : Number.NaN

  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    addMessage('⚠️ 记账失败：AI 没有给出有效金额')
    return
  }

  try {
    const result = await window.electronAPI.dbOperation('add_expense', {
      amount: numericAmount,
      desc: typeof rawDesc === 'string' ? rawDesc : '',
      category: categoryText,
    })

    if (!result.ok) {
      addMessage(`⚠️ 记账失败：${result.error ?? '未知错误'}`)
      return
    }

    // data 是主进程返回的落库记录；用类型守卫取值，不做 any 断言
    const record: unknown = result.data
    const savedAmount =
      typeof record === 'object' && record !== null && 'amount' in record
        ? (record as { amount?: unknown }).amount
        : numericAmount
    const savedDesc =
      typeof record === 'object' && record !== null && 'desc' in record
        ? (record as { desc?: unknown }).desc
        : rawDesc

    const amountText = typeof savedAmount === 'number' ? savedAmount : numericAmount
    const descText = typeof savedDesc === 'string' && savedDesc.trim().length > 0 ? savedDesc : '一笔支出'
    addMessage(`📝 已记账：${descText} ${amountText}元`)

    // 记账写入成功后的共用副作用：记忆 + 超支提示（本地命令路径复用同一函数）
    await applyExpenseSideEffects(
      { amount: amountText, desc: descText, category: categoryText },
      addMessage,
    )
  } catch (error: unknown) {
    addMessage(`⚠️ 记账失败：${toMessage(error)}`)
  }
}

export interface ExpenseSideEffectRecord {
  amount: number
  desc: string
  category: string
}

/**
 * 记账写入成功后的共用副作用：长期记忆 + 超支提示。
 * AI 动作路由与本地命令回执路径共用；不调用 LLM，也不触发插件动作事件。
 */
export async function applyExpenseSideEffects(
  record: ExpenseSideEffectRecord,
  addMessage: (message: string) => void,
): Promise<void> {
  const amountText = Number.isFinite(record.amount) ? record.amount : 0
  const descText = record.desc.trim().length > 0 ? record.desc.trim() : '一笔支出'
  const categoryText = record.category.trim().length > 0 ? record.category.trim() : '其他'

  // 记账也写入长期记忆（Sprint 8.3）：以后用户问「我最近买了什么」时可以检索到。
  // 动态 import 保证 memoryService 不进 actionRouter 所在的同步 chunk。
  void import('@/core/memoryService')
    .then(({ rememberText }) => {
      rememberText(
        `记账：${descText} ${String(amountText)} 元（${categoryText}）`,
        'expense',
      )
    })
    .catch((error: unknown) => {
      console.warn('[actionRouter] 写入记账记忆失败:', toMessage(error))
    })

  await warnIfBudgetExceeded(categoryText, addMessage)
}

/**
 * 记账后检查总预算 / 分类预算。
 * 超支不是硬失败：已经落库的账不能回滚，但要用动作 + TTS + 聊天提示让用户看见。
 */
async function warnIfBudgetExceeded(
  category: string,
  addMessage: (message: string) => void,
): Promise<void> {
  try {
    const { budgets } = useAppStore.getState()
    const monthlyLimit = budgets.monthlyTotal
    const categoryLimit = budgets.categoryLimits[category] ?? 0
    if (monthlyLimit <= 0 && categoryLimit <= 0) {
      return
    }

    const summary = await getMonthlyExpenseSummary()
    const totalOver = monthlyLimit > 0 && summary.total > monthlyLimit
    const categorySpent = summary.byCategory[category] ?? 0
    const categoryOver = categoryLimit > 0 && categorySpent > categoryLimit
    if (!totalOver && !categoryOver) {
      return
    }

    const parts: string[] = []
    if (totalOver) {
      parts.push(
        `本月已花 ${formatMoney(summary.total)}，超过总预算 ${formatMoney(monthlyLimit)}`,
      )
    }
    if (categoryOver) {
      parts.push(
        `「${category}」已花 ${formatMoney(categorySpent)}，超过分类预算 ${formatMoney(categoryLimit)}`,
      )
    }
    const warning = `${parts.join('；')}。要不要一起看看哪些开销可以先缓一缓？`
    const decision = await requestProactivity('overspend')
    if (!decision.allowed) {
      console.info('[proactivity] overspend warning suppressed:', decision.reason)
      return
    }
    addMessage(`⚠️ ${warning}`)
    ttsService.speak(warning)

    const motion = totalOver ? 'Surprised' : 'Sad'
    await applyMotion(motion)
    await applyExpression(motion)
  } catch (error: unknown) {
    console.warn('[actionRouter] 预算检查失败:', toMessage(error))
  }
}

async function handleCreateSavingGoal(
  action: AIAction,
  addMessage: (message: string) => void,
): Promise<void> {
  const payload = action.payload ?? {}
  const rawTitle = payload['title'] ?? payload['name']
  const title = isNonEmptyString(rawTitle) ? rawTitle.trim().slice(0, 40) : ''
  const targetAmount = parsePositiveAmount(payload['targetAmount'] ?? payload['target'])

  if (title.length === 0 || targetAmount === null) {
    addMessage('⚠️ 攒钱目标格式不对：需要标题和大于 0 的目标金额')
    return
  }

  const goal = useAppStore.getState().addSavingGoal({ title, targetAmount })
  if (goal === null) {
    addMessage('⚠️ 攒钱目标创建失败：请检查标题、金额或目标数量上限')
    return
  }

  addMessage(`🎯 已设定攒钱目标：${goal.title}，目标 ${formatMoney(goal.targetAmount)}`)
  useAppStore.getState().openExpensePanel()
}

async function handleDepositSaving(
  action: AIAction,
  addMessage: (message: string) => void,
): Promise<void> {
  const payload = action.payload ?? {}
  const rawKeyword = payload['titleKeyword'] ?? payload['title']
  const keyword = isNonEmptyString(rawKeyword) ? rawKeyword.trim() : ''
  const amount = parsePositiveAmount(payload['amount'])

  if (amount === null) {
    addMessage('⚠️ 存钱失败：金额必须大于 0')
    return
  }

  const store = useAppStore.getState()
  const goals = store.savingGoals
  if (goals.length === 0) {
    addMessage('⚠️ 还没有攒钱目标，先说一个想攒钱的东西吧')
    return
  }

  const lowered = keyword.toLowerCase()
  const target =
    keyword.length === 0 && goals.length === 1
      ? goals[0]
      : goals.find((goal) => goal.title.toLowerCase().includes(lowered))
  if (target === undefined) {
    addMessage(`⚠️ 没找到标题包含「${keyword}」的攒钱目标`)
    return
  }

  const result = store.depositToGoal(target.id, amount)
  addMessage(result.ok ? `💰 ${result.message}` : `⚠️ ${result.message}`)
  if (!result.ok || !result.completed || result.deposited <= 0) {
    return
  }

  // 目标达成：Happy + 撒花 + 语音庆祝
  triggerConfetti()
  await applyMotion('Happy')
  await applyExpression('Happy')
  ttsService.speak(`目标达成！恭喜主人，${target.title}已经攒够了。`)
}

/**
 * 把 AI 回复派发到各个子系统。
 *
 * @param response parseAIResponse 的结果
 * @param addMessage 往聊天列表追加一条提示（由 App 注入，保证用的是最新 setState）
 */
export async function dispatchAction(
  response: AIResponse,
  addMessage: (msg: string) => void,
  options: DispatchActionOptions = {},
): Promise<void> {
  const source: ActionDispatchSource = options.source ?? 'ai'
  // 1. 视觉：动作与表情互不阻塞，任何一个失败都不影响另一个
  await applyMotion(response.motion)
  await applyExpression(response.expression)

  // 2. 业务意图
  const actionType = response.action?.type ?? 'none'
  const action = response.action ?? { type: 'none' }

  // Sprint 8.5：动作触发前广播给用户插件（fire-and-forget，返回值不再递归执行）
  if (actionType !== 'none') {
    void dispatchPluginEvent('onActionTriggered', {
      type: actionType,
      payload: action.payload ?? {},
      text: response.text,
      source,
    })
    if (source === 'plugin') {
      // 记录来源即可：不记录 payload 与用户内容，避免日志泄漏
      console.info('[action] 插件来源动作（已通过白名单）:', actionType)
    }
  }

  switch (actionType) {
    case 'control_mqtt':
      await handleMqtt(action, addMessage)
      break
    case 'send_email':
      await handleEmail(action, response.text, addMessage)
      break
    case 'add_expense':
      await handleExpense(action, addMessage)
      break
    case 'show_expenses':
      // 打开 + 递增刷新令牌：即使面板已经打开，也会重新拉取最新账目
      useAppStore.getState().openExpensePanel()
      break
    case 'create_saving_goal':
      await handleCreateSavingGoal(action, addMessage)
      break
    case 'deposit_saving':
      await handleDepositSaving(action, addMessage)
      break
    case 'add_task':
    case 'complete_task':
    case 'create_reminder':
    case 'query_today_todo':
    case 'query_today_expense': {
      const result = await routeAiTaskAction(action, createTaskActionEnvironment(), source)
      if (result !== null) {
        if (options.onReceipt !== undefined) {
          options.onReceipt(result)
        } else {
          addMessage(result.receipt.summary)
        }
      }
      break
    }
    case 'none':
      break
    default: {
      // 穷举保护：将来给 AIActionType 加新枚举而忘了在这里处理，编译期就会报错
      const exhaustive: never = actionType
      console.warn('[actionRouter] 未处理的 action 类型:', exhaustive)
      break
    }
  }
}
