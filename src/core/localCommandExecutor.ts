import type {
  DbAction,
  FocusCancelResult,
  FocusStartResult,
  IpcResult,
  RecordSource,
  TaskPriority,
  TaskType,
} from '../../shared/ipc'
import { formatMoney } from './money'
import type { LocalCommand, LocalCommandKind } from './localCommandRouter'

/**
 * 本地命令执行器（Batch B）。
 *
 * 只负责“把已解析的 LocalCommand 变成副作用 + 可撤销回执”：
 * - DB / focus / store 依赖全部通过 LocalCommandEnvironment 注入，便于单测；
 * - 不调用 LLM、不触发 onAIResponse/onActionTriggered；
 * - 撤销回调只由调用方保存在内存注册表；返回的 receipt 是可序列化快照；
 * - 所有撤销操作必须幂等（重复删除、重复取消、重复设置状态都返回成功）。
 */

export interface ExpenseSideEffectRecord {
  amount: number
  desc: string
  category: string
}

export interface LocalCommandEnvironment {
  dbOperation: (action: DbAction, payload: unknown) => Promise<IpcResult>
  now: () => number
  focusStart?: (minutes: number) => Promise<FocusStartResult>
  focusCancel?: () => Promise<FocusCancelResult>
  setSilentMode?: (silent: boolean) => void
  isSilentMode?: () => boolean
  /** 可选：TTS（只用于语音输入且未静默时；由环境实现回声基准/静音门禁） */
  speak?: (text: string) => void
  /** 可选：Live2D/3D 反馈（实现方负责缺失回退 Idle） */
  react?: (kind: LocalCommandKind, ok: boolean) => void
  /** 可选：记账后的超支提示 + 记账记忆（与 AI 记账路径共用实现） */
  applyExpenseSideEffects?: (record: ExpenseSideEffectRecord) => void | Promise<void>
}

export type LocalCommandReceiptKind =
  | LocalCommandKind
  | 'confirmation'
  | 'failure'
  | 'focus_ended'
  | 'reminder_triggered'
  | 'reminder_missed'

export interface CommandReceiptAction {
  id: string
  label: string
}

export interface LocalCommandReceipt {
  id: string
  kind: LocalCommandReceiptKind
  summary: string
  detailLines?: string[]
  tone: 'success' | 'info' | 'error'
  undoable: boolean
  undone: boolean
  /** 提醒事件等非撤销动作按钮；可序列化，只保存 handler 的 id */
  actions?: CommandReceiptAction[]
  /** 提醒被推迟/关闭后的结果状态 */
  statusText?: string
}

/** 回执按钮 handler 返回值；成功后可原地替换回执快照 */
export interface ReceiptActionOutcome {
  ok: boolean
  message?: string
  receipt?: LocalCommandReceipt
}

export interface CommandUndoResult {
  ok: boolean
  message?: string
}

/** 供 AI 动作适配器使用的无副作用回执构造器 */
export function createCommandFailureResult(summary: string): LocalCommandExecutionResult {
  return {
    ok: false,
    receipt: {
      id: createReceiptId(),
      kind: 'failure',
      summary,
      tone: 'error',
      undoable: false,
      undone: false,
    },
  }
}

export function createCommandConfirmationResult(summary: string): LocalCommandExecutionResult {
  return {
    ok: false,
    receipt: {
      id: createReceiptId(),
      kind: 'confirmation',
      summary,
      tone: 'info',
      undoable: false,
      undone: false,
    },
  }
}

export interface LocalCommandExecutionResult {
  ok: boolean
  receipt: LocalCommandReceipt
  /** 撤销回调；写入类/专注/静默提供，幂等 */
  undo?: () => Promise<CommandUndoResult>
  /** 角色化极短确认句；查询/失败/确认回执不提供 */
  confirmation?: string
}

export interface ExecuteLocalCommandOptions {
  /** 原始输入通道是否为语音（用于 TTS 播报回执摘要；与 source 的 plugin 标记无关） */
  voiceInput?: boolean
  /** AI / 插件动作的落库来源覆盖（本地命令由 command.source 透传） */
  dbSource?: RecordSource
}

interface ReceiptDraft {
  ok: boolean
  kind: LocalCommandReceiptKind
  summary: string
  detailLines?: string[]
  tone: LocalCommandReceipt['tone']
  undoable: boolean
  undo?: () => Promise<CommandUndoResult>
}

interface SimpleTask {
  id: number
  title: string
  status: string
}

interface SimpleExpense {
  amount: number
  desc: string
}

let receiptSequence = 0
let reminderSequence = 0

function createReceiptId(): string {
  receiptSequence += 1
  return `receipt-${Date.now().toString(36)}-${receiptSequence.toString(36)}`
}

function createReminderId(): string {
  reminderSequence += 1
  return `reminder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${reminderSequence.toString(36)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDateTime(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function formatClock(ms: number): string {
  const date = new Date(ms)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function dbErrorDetail(result: IpcResult): string {
  if (typeof result.error === 'string' && result.error.trim().length > 0) {
    return result.error.trim().slice(0, 120)
  }
  return '请稍后重试。'
}

function extractRecordId(data: unknown): number | null {
  if (!isRecord(data)) {
    return null
  }
  const id = data['id']
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
}

function extractTasks(data: unknown): SimpleTask[] | null {
  if (!Array.isArray(data)) {
    return null
  }
  const tasks: SimpleTask[] = []
  for (const item of data) {
    if (!isRecord(item)) {
      continue
    }
    const id = item['id']
    const title = item['title']
    const status = item['status']
    if (
      typeof id !== 'number' ||
      !Number.isInteger(id) ||
      id <= 0 ||
      typeof title !== 'string' ||
      typeof status !== 'string'
    ) {
      continue
    }
    tasks.push({ id, title, status })
  }
  return tasks
}

function extractExpenses(data: unknown): SimpleExpense[] | null {
  if (!Array.isArray(data)) {
    return null
  }
  const expenses: SimpleExpense[] = []
  for (const item of data) {
    if (!isRecord(item)) {
      continue
    }
    const amount = item['amount']
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      continue
    }
    const desc = item['desc']
    expenses.push({ amount, desc: typeof desc === 'string' ? desc : '' })
  }
  return expenses
}

function buildConfirmation(command: LocalCommand): string | undefined {
  const name = command.characterName?.trim() ?? ''
  switch (command.kind) {
    case 'add_expense':
      return name.length > 0 ? `${name}记好了。` : '记好了。'
    case 'add_todo':
    case 'create_reminder':
      return name.length > 0 ? `${name}记下了。` : '记下了。'
    case 'complete_todo':
      return name.length > 0 ? `${name}完成了。` : '完成了。'
    case 'start_focus':
      return name.length > 0 ? `${name}开始了。` : '开始了。'
    case 'set_silent':
      return '好的，先安静一会儿。'
    case 'clear_silent':
      return '好的，我回来了。'
    default:
      return undefined
  }
}

function failure(summary: string, options: { info?: boolean } = {}): ReceiptDraft {
  return {
    ok: false,
    kind: 'failure',
    summary,
    tone: options.info === true ? 'info' : 'error',
    undoable: false,
  }
}

function confirmationDraft(command: LocalCommand): ReceiptDraft {
  let summary = '命令信息不完整，请补充后再试。'
  switch (command.kind) {
    case 'add_expense':
      summary = '需要补充金额，例如「记一笔 35 午饭」。'
      break
    case 'add_todo':
      summary = '需要补充待办内容，例如「记个待办 买牛奶」。'
      break
    case 'complete_todo':
      summary = '需要补充要完成的待办标题，例如「完成任务 买牛奶」。'
      break
    case 'create_reminder':
      if (command.title.length === 0 && command.dueAt === null) {
        summary = '需要补充提醒时间和内容，例如「10 分钟后提醒我喝水」。'
      } else if (command.dueAt === null) {
        summary = '请补充更明确的时间，例如「明天 9 点」。'
      } else {
        summary = '请补充要提醒或安排的事情。'
      }
      break
    case 'start_focus':
      summary = '专注时长需为 1 到 180 分钟的整数。'
      break
    default:
      break
  }
  return { ok: false, kind: 'confirmation', summary, tone: 'info', undoable: false }
}

function finalize(
  command: LocalCommand,
  env: LocalCommandEnvironment,
  options: ExecuteLocalCommandOptions,
  draft: ReceiptDraft,
): LocalCommandExecutionResult {
  const receipt: LocalCommandReceipt = {
    id: createReceiptId(),
    kind: draft.kind,
    summary: draft.summary,
    ...(draft.detailLines === undefined || draft.detailLines.length === 0
      ? {}
      : { detailLines: draft.detailLines }),
    tone: draft.tone,
    undoable: draft.undoable,
    undone: false,
  }
  const result: LocalCommandExecutionResult = { ok: draft.ok, receipt }
  if (draft.undo !== undefined) {
    result.undo = draft.undo
  }
  if (draft.ok) {
    const confirmation = buildConfirmation(command)
    if (confirmation !== undefined) {
      result.confirmation = confirmation
    }
  }

  if (env.react !== undefined && command.requiresConfirmation !== true) {
    try {
      env.react(command.kind, draft.ok)
    } catch {
      // 动画失败不影响执行结果
    }
  }

  if (options.voiceInput === true && env.speak !== undefined) {
    let silent = true
    try {
      silent = env.isSilentMode?.() ?? false
    } catch {
      silent = true
    }
    if (!silent) {
      try {
        env.speak(receipt.summary)
      } catch {
        // TTS 失败不影响回执
      }
    }
  }

  return result
}

async function handleAddExpense(
  command: Extract<LocalCommand, { kind: 'add_expense' }>,
  env: LocalCommandEnvironment,
): Promise<ReceiptDraft> {
  if (command.amount === null) {
    return confirmationDraft(command)
  }
  const amount = command.amount
  const desc = command.desc
  let result: IpcResult
  try {
    result = await env.dbOperation('add_expense', {
      amount,
      desc,
      category: command.category,
    })
  } catch {
    return failure('记账失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`记账失败：${dbErrorDetail(result)}`)
  }
  const id = extractRecordId(result.data)
  if (id === null) {
    return failure('记账返回记录异常，请刷新财务图表核对后重试。')
  }

  if (env.applyExpenseSideEffects !== undefined) {
    try {
      await env.applyExpenseSideEffects({ amount, desc, category: command.category })
    } catch {
      // 超支/记忆副作用失败不影响已落库的记账
    }
  }

  return {
    ok: true,
    kind: 'add_expense',
    summary: `已记账：${desc.length > 0 ? desc : '一笔支出'} ${formatMoney(amount)}`,
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      try {
        const deleted = await env.dbOperation('delete_expense', { id })
        if (!deleted.ok) {
          return { ok: false, message: `撤销失败：${dbErrorDetail(deleted)}` }
        }
        return { ok: true, message: '已撤销记账' }
      } catch {
        return { ok: false, message: '撤销记账失败，请稍后重试。' }
      }
    },
  }
}

async function handleAddTodo(
  command: Extract<LocalCommand, { kind: 'add_todo' }>,
  env: LocalCommandEnvironment,
  dbSource: RecordSource | undefined,
): Promise<ReceiptDraft> {
  if (command.title.length === 0) {
    return confirmationDraft(command)
  }
  let result: IpcResult
  try {
    const payload: {
      title: string
      type?: TaskType
      dueAt?: number | null
      priority?: TaskPriority
      source?: RecordSource
    } = { title: command.title }
    if (command.taskType !== undefined) {
      payload.type = command.taskType
    }
    if (command.dueAt !== undefined) {
      payload.dueAt = command.dueAt
    }
    if (command.priority !== undefined) {
      payload.priority = command.priority
    }
    if (dbSource !== undefined) {
      payload.source = dbSource
    }
    result = await env.dbOperation('add_task', payload)
  } catch {
    return failure('添加待办失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`添加待办失败：${dbErrorDetail(result)}`)
  }
  const id = extractRecordId(result.data)
  if (id === null) {
    return failure('待办返回记录异常，请稍后重试。')
  }
  return {
    ok: true,
    kind: 'add_todo',
    summary: `已添加待办：${command.title}`,
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      try {
        const deleted = await env.dbOperation('delete_task', { id })
        if (!deleted.ok) {
          return { ok: false, message: `撤销失败：${dbErrorDetail(deleted)}` }
        }
        return { ok: true, message: '已撤销待办' }
      } catch {
        return { ok: false, message: '撤销待办失败，请稍后重试。' }
      }
    },
  }
}

async function handleCompleteTodo(
  command: Extract<LocalCommand, { kind: 'complete_todo' }>,
  env: LocalCommandEnvironment,
): Promise<ReceiptDraft> {
  if (command.title.length === 0) {
    return confirmationDraft(command)
  }
  let listResult: IpcResult
  try {
    listResult = await env.dbOperation('get_today_tasks', undefined)
  } catch {
    return failure('读取待办失败，请稍后重试。')
  }
  if (!listResult.ok) {
    return failure(`读取待办失败：${dbErrorDetail(listResult)}`)
  }
  const tasks = extractTasks(listResult.data)
  if (tasks === null) {
    return failure('读取待办返回数据异常，请稍后重试。')
  }
  const matches = tasks.filter(
    (task) => task.status === 'pending' && task.title === command.title,
  )
  if (matches.length === 0) {
    return failure(`没有找到待办「${command.title}」。`, { info: true })
  }
  if (matches.length > 1) {
    return failure(`找到 ${String(matches.length)} 条同名待办「${command.title}」，未执行完成，请先整理为唯一标题。`, {
      info: true,
    })
  }
  const target = matches[0]
  if (target === undefined) {
    return failure(`没有找到待办「${command.title}」。`, { info: true })
  }

  let completeResult: IpcResult
  try {
    completeResult = await env.dbOperation('complete_task', { id: target.id })
  } catch {
    return failure('完成待办失败，请稍后重试。')
  }
  if (!completeResult.ok) {
    return failure(`完成待办失败：${dbErrorDetail(completeResult)}`)
  }
  return {
    ok: true,
    kind: 'complete_todo',
    summary: `已完成待办：${command.title}`,
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      try {
        const reopened = await env.dbOperation('reopen_task', { id: target.id })
        if (!reopened.ok) {
          return { ok: false, message: `撤销失败：${dbErrorDetail(reopened)}` }
        }
        return { ok: true, message: '已恢复待办为未完成' }
      } catch {
        return { ok: false, message: '撤销完成失败，请稍后重试。' }
      }
    },
  }
}

async function handleQueryTodayExpense(
  env: LocalCommandEnvironment,
): Promise<ReceiptDraft> {
  let result: IpcResult
  try {
    result = await env.dbOperation('get_today_expenses', undefined)
  } catch {
    return failure('读取今日支出失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`读取今日支出失败：${dbErrorDetail(result)}`)
  }
  const expenses = extractExpenses(result.data)
  if (expenses === null) {
    return failure('读取今日支出返回数据异常，请稍后重试。')
  }
  if (expenses.length === 0) {
    return {
      ok: true,
      kind: 'query_today_expense',
      summary: '今天还没有记账。',
      tone: 'info',
      undoable: false,
    }
  }
  const total = expenses.reduce((sum, expense) => sum + expense.amount, 0)
  return {
    ok: true,
    kind: 'query_today_expense',
    summary: `今天支出合计 ${formatMoney(total)}，共 ${String(expenses.length)} 笔`,
    detailLines: expenses
      .slice(-5)
      .reverse()
      .map(
        (expense) =>
          `${expense.desc.length > 0 ? expense.desc : '一笔支出'} ${formatMoney(expense.amount)}`,
      ),
    tone: 'info',
    undoable: false,
  }
}

async function handleQueryTodayTodo(
  env: LocalCommandEnvironment,
): Promise<ReceiptDraft> {
  let result: IpcResult
  try {
    result = await env.dbOperation('get_today_tasks', undefined)
  } catch {
    return failure('读取待办失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`读取待办失败：${dbErrorDetail(result)}`)
  }
  const tasks = extractTasks(result.data)
  if (tasks === null) {
    return failure('读取待办返回数据异常，请稍后重试。')
  }
  const pending = tasks.filter((task) => task.status === 'pending')
  if (pending.length === 0) {
    return {
      ok: true,
      kind: 'query_today_todo',
      summary: '没有待办。',
      tone: 'info',
      undoable: false,
    }
  }
  const detailLines = pending.slice(0, 5).map((task) => task.title)
  if (pending.length > 5) {
    detailLines.push(`……还有 ${String(pending.length - 5)} 条待办`)
  }
  return {
    ok: true,
    kind: 'query_today_todo',
    summary: `还有 ${String(pending.length)} 条待办`,
    detailLines,
    tone: 'info',
    undoable: false,
  }
}

async function handleReminder(
  command: Extract<LocalCommand, { kind: 'create_reminder' }>,
  env: LocalCommandEnvironment,
  dbSource: RecordSource | undefined,
): Promise<ReceiptDraft> {
  if (command.dueAt === null || command.title.length === 0) {
    return confirmationDraft(command)
  }
  const dueAt = command.dueAt
  if (dueAt <= env.now()) {
    return {
      ok: false,
      kind: 'confirmation',
      summary: '时间已过或格式无法识别，请重新说明。',
      tone: 'info',
      undoable: false,
    }
  }
  const reminderId = createReminderId()
  let result: IpcResult
  try {
    result = await env.dbOperation('add_reminder', {
      id: reminderId,
      title: command.title,
      dueAt,
      ...(dbSource === undefined ? {} : { source: dbSource }),
    })
  } catch {
    return failure('设置提醒失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`设置提醒失败：${dbErrorDetail(result)}`)
  }
  return {
    ok: true,
    kind: 'create_reminder',
    summary: `已设置提醒：${command.title}（${formatDateTime(dueAt)}）`,
    detailLines: ['到点后会发送系统通知。'],
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      try {
        const deleted = await env.dbOperation('delete_reminder', { id: reminderId })
        if (!deleted.ok) {
          return { ok: false, message: `撤销失败：${dbErrorDetail(deleted)}` }
        }
        return { ok: true, message: '已撤销提醒' }
      } catch {
        return { ok: false, message: '撤销提醒失败，请稍后重试。' }
      }
    },
  }
}

async function handleStartFocus(
  command: Extract<LocalCommand, { kind: 'start_focus' }>,
  env: LocalCommandEnvironment,
): Promise<ReceiptDraft> {
  if (command.minutes === null) {
    return confirmationDraft(command)
  }
  const focusStart = env.focusStart
  if (focusStart === undefined) {
    return failure('当前环境不支持专注计时。')
  }
  let result: FocusStartResult
  try {
    result = await focusStart(command.minutes)
  } catch {
    return failure('开始专注失败，请稍后重试。')
  }
  if (!result.ok) {
    return failure(`开始专注失败：${result.message}`)
  }
  return {
    ok: true,
    kind: 'start_focus',
    summary: `已开始专注 ${String(result.minutes)} 分钟，预计 ${formatClock(result.endsAt)} 结束`,
    detailLines: [
      `开始时间：${formatDateTime(result.startedAt)}`,
      `结束时间：${formatDateTime(result.endsAt)}`,
    ],
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      const focusCancel = env.focusCancel
      if (focusCancel === undefined) {
        return { ok: false, message: '当前环境不支持取消专注。' }
      }
      try {
        const cancelled = await focusCancel()
        if (!cancelled.ok) {
          return { ok: false, message: '取消专注失败，请稍后重试。' }
        }
        return {
          ok: true,
          message: cancelled.cancelled ? '已取消专注' : '专注已结束或不存在',
        }
      } catch {
        return { ok: false, message: '取消专注失败，请稍后重试。' }
      }
    },
  }
}

function handleSetSilent(env: LocalCommandEnvironment, silent: boolean): ReceiptDraft {
  const setSilentMode = env.setSilentMode
  if (setSilentMode === undefined) {
    return failure('当前环境不支持静默模式。')
  }
  try {
    setSilentMode(silent)
  } catch {
    return failure(silent ? '进入静默模式失败，请稍后重试。' : '解除静默模式失败，请稍后重试。')
  }
  return {
    ok: true,
    kind: silent ? 'set_silent' : 'clear_silent',
    summary: silent
      ? '已进入静默模式：主动问候与语音播报已暂停。'
      : '已解除静默模式，恢复播报与主动问候。',
    tone: 'success',
    undoable: true,
    undo: async (): Promise<CommandUndoResult> => {
      try {
        setSilentMode(!silent)
        return { ok: true, message: silent ? '已解除静默' : '已重新进入静默' }
      } catch {
        return { ok: false, message: '撤销静默状态失败，请稍后重试。' }
      }
    },
  }
}

export async function executeLocalCommand(
  command: LocalCommand,
  env: LocalCommandEnvironment,
  options: ExecuteLocalCommandOptions = {},
): Promise<LocalCommandExecutionResult> {
  if (command.requiresConfirmation === true) {
    return finalize(command, env, options, confirmationDraft(command))
  }

  try {
    let draft: ReceiptDraft
    const dbSource: RecordSource | undefined = options.dbSource ?? command.source
    switch (command.kind) {
      case 'add_expense':
        draft = await handleAddExpense(command, env)
        break
      case 'add_todo':
        draft = await handleAddTodo(command, env, dbSource)
        break
      case 'complete_todo':
        draft = await handleCompleteTodo(command, env)
        break
      case 'query_today_expense':
        draft = await handleQueryTodayExpense(env)
        break
      case 'query_today_todo':
        draft = await handleQueryTodayTodo(env)
        break
      case 'create_reminder':
        draft = await handleReminder(command, env, dbSource)
        break
      case 'start_focus':
        draft = await handleStartFocus(command, env)
        break
      case 'set_silent':
        draft = handleSetSilent(env, true)
        break
      case 'clear_silent':
        draft = handleSetSilent(env, false)
        break
      default: {
        const exhaustive: never = command
        return finalize(
          command,
          env,
          options,
          failure(`未知的本地命令：${String(exhaustive)}`),
        )
      }
    }
    return finalize(command, env, options, draft)
  } catch {
    return finalize(command, env, options, failure('本地命令执行失败，请稍后重试。'))
  }
}
