import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react'
import {
  validateSyncWritePayload,
  type SyncFinanceSnapshot,
  type SyncReminderItem,
  type SyncTaskItem,
  type SyncWriteAction,
  type SyncWritePayload,
} from '../../../shared/sync'
import type { RecordSource } from '../../../shared/ipc'
import type { TransportStatus } from '../transport/types'
import type {
  SyncClient,
  SyncClientState,
  SyncOutboxItem,
} from '../core/syncClient'

export interface SyncDataPanelProps {
  client: SyncClient
  relayConfigured: boolean
  status: TransportStatus
}

const ACTION_LABELS: Record<SyncWriteAction, string> = {
  'finance.add': '记一笔',
  'task.add': '添加待办',
  'reminder.add': '创建提醒',
}

const SOURCE_LABELS: Record<RecordSource, string> = {
  text: '文本',
  voice: '语音',
  lan: '局域网',
  relay: '中继',
  clipboard: '剪贴板',
  plugin: '插件',
  ai: 'AI',
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function todayLocalDate(): string {
  const now = new Date()
  return `${String(now.getFullYear())}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function formatDateTime(value: number): string {
  const date = new Date(value)
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function formatMoney(value: number): string {
  return `¥${value.toFixed(2)}`
}

function sourceLabel(source: RecordSource | null): string {
  return source === null ? '未知' : SOURCE_LABELS[source]
}

function taskStatusLabel(status: SyncTaskItem['status']): string {
  return status === 'completed' ? '已完成' : '待办'
}

function reminderStatusLabel(status: SyncReminderItem['status']): string {
  if (status === 'snoozed') {
    return '已推迟'
  }
  return status === 'notified' ? '已通知' : '待提醒'
}

function outboxStatusLabel(status: SyncOutboxItem['status']): string {
  if (status === 'sent') {
    return '等待回执'
  }
  return status === 'failed' ? '写入失败' : '待发送'
}

function parseDateTimeLocal(
  value: string,
): { ok: true; value: number | null } | { ok: false } {
  if (value.trim().length === 0) {
    return { ok: true, value: null }
  }
  const timestamp = new Date(value).getTime()
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return { ok: false }
  }
  return { ok: true, value: timestamp }
}

function useClientState(client: SyncClient): SyncClientState {
  const [state, setState] = useState(() => client.getState())
  useEffect(() => {
    setState(client.getState())
    return client.subscribe(setState)
  }, [client])
  return state
}

function findScrollAnchor(): { key: string; top: number } | null {
  const nodes = document.querySelectorAll<HTMLElement>('[data-sync-anchor]')
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.bottom > 0 && rect.top < window.innerHeight) {
      const key = node.getAttribute('data-sync-anchor')
      if (key !== null) {
        return { key, top: rect.top }
      }
    }
  }
  return null
}

function sourceLine(source: RecordSource | null): string {
  return `来源：${sourceLabel(source)}`
}

export default function SyncDataPanel({
  client,
  relayConfigured,
  status,
}: SyncDataPanelProps): ReactElement {
  const state = useClientState(client)
  const scrollAnchorRef = useRef<{ key: string | null; top: number | null; y: number }>({
    key: null,
    top: null,
    y: 0,
  })
  const [formError, setFormError] = useState('')
  const [formNotice, setFormNotice] = useState('')
  const [financeAmount, setFinanceAmount] = useState('')
  const [financeCategory, setFinanceCategory] = useState('')
  const [financeDesc, setFinanceDesc] = useState('')
  const [financeDate, setFinanceDate] = useState(todayLocalDate)
  const [taskTitle, setTaskTitle] = useState('')
  const [taskDue, setTaskDue] = useState('')
  const [reminderTitle, setReminderTitle] = useState('')
  const [reminderDue, setReminderDue] = useState('')

  useEffect(() => {
    const updateAnchor = (): void => {
      const anchor = findScrollAnchor()
      scrollAnchorRef.current = {
        key: anchor?.key ?? null,
        top: anchor?.top ?? null,
        y: window.scrollY,
      }
    }
    updateAnchor()
    window.addEventListener('scroll', updateAnchor, { passive: true })
    return () => {
      window.removeEventListener('scroll', updateAnchor)
    }
  }, [])

  useLayoutEffect(() => {
    const saved = scrollAnchorRef.current
    if (saved.key !== null && saved.top !== null) {
      const nodes = document.querySelectorAll<HTMLElement>('[data-sync-anchor]')
      const target = Array.from(nodes).find(
        (node) => node.getAttribute('data-sync-anchor') === saved.key,
      )
      if (target !== undefined) {
        const currentTop = target.getBoundingClientRect().top
        if (typeof window.scrollBy === 'function') {
          window.scrollBy(0, saved.top - currentTop)
        }
        return
      }
    }
    if (saved.y > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo(0, saved.y)
    }
  }, [state.tasks, state.reminders, state.finance])

  const submitWrite = (payload: SyncWritePayload): boolean => {
    const result = client.enqueueWrite(payload)
    if (!result.ok) {
      setFormError(result.message ?? '提交失败')
      setFormNotice('')
      return false
    }
    setFormError('')
    setFormNotice('已加入同步队列，等待 PC 回执')
    return true
  }

  const handleFinanceSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (financeDate.trim().length === 0) {
      setFormError('请选择记账日期')
      setFormNotice('')
      return
    }
    const payload: unknown = {
      action: 'finance.add',
      amount: Number(financeAmount),
      ...(financeCategory.trim().length === 0
        ? {}
        : { category: financeCategory }),
      ...(financeDesc.trim().length === 0 ? {} : { desc: financeDesc }),
      date: financeDate,
    }
    const parsed = validateSyncWritePayload(payload)
    if (!parsed.ok) {
      setFormError(parsed.message)
      setFormNotice('')
      return
    }
    if (submitWrite(parsed.value)) {
      setFinanceAmount('')
      setFinanceDesc('')
    }
  }

  const handleTaskSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const due = parseDateTimeLocal(taskDue)
    if (!due.ok) {
      setFormError('截止时间格式无效')
      setFormNotice('')
      return
    }
    const parsed = validateSyncWritePayload({
      action: 'task.add',
      title: taskTitle,
      dueAt: due.value,
    })
    if (!parsed.ok) {
      setFormError(parsed.message)
      setFormNotice('')
      return
    }
    if (submitWrite(parsed.value)) {
      setTaskTitle('')
      setTaskDue('')
    }
  }

  const handleReminderSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const due = parseDateTimeLocal(reminderDue)
    if (!due.ok || due.value === null) {
      setFormError('请选择有效的提醒时间')
      setFormNotice('')
      return
    }
    const parsed = validateSyncWritePayload({
      action: 'reminder.add',
      title: reminderTitle,
      dueAt: due.value,
    })
    if (!parsed.ok) {
      setFormError(parsed.message)
      setFormNotice('')
      return
    }
    if (submitWrite(parsed.value)) {
      setReminderTitle('')
      setReminderDue('')
    }
  }

  if (status.kind === 'lan') {
    return (
      <section className="panel sync-panel">
        <h2>数据同步</h2>
        <p className="sync-lan-block">需切换中继</p>
        <p className="hint">数据同步仅支持中继连接；请在连接面板关闭 LAN 后使用中继。</p>
      </section>
    )
  }

  if (!relayConfigured) {
    return (
      <section className="panel sync-panel">
        <h2>数据同步</h2>
        <p className="sync-lan-block">需要先配置中继连接</p>
      </section>
    )
  }

  const failed = state.outbox.find((item) => item.status === 'failed')
  const loadedAny =
    state.loaded.task || state.loaded.reminder || state.loaded.finance

  return (
    <section className="panel sync-panel">
      <div className="sync-header">
        <div>
          <h2>数据同步</h2>
          <p className="hint">
            {state.relayConnected
              ? '中继已连接。任务/提醒最多 50 条，记账最近默认 20 条。'
              : '中继未连接。写入会留在内存队列，重连后按顺序补发。'}
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={!state.relayConnected}
          onClick={() => {
            client.refreshAll()
          }}
        >
          刷新数据
        </button>
      </div>

      {!loadedAny ? (
        <p className="hint">
          {state.relayConnected
            ? '尚未拉取数据。点击“刷新数据”获取 PC 上的任务、提醒和记账。'
            : '连接中继后可拉取 PC 上的任务、提醒和记账。'}
        </p>
      ) : null}

      {state.lastNotice.length > 0 ? (
        <p className="sync-notice">{state.lastNotice}</p>
      ) : null}
      {state.lastError.length > 0 ? (
        <p className="sync-error" role="alert">
          {state.lastError}
        </p>
      ) : null}
      {formError.length > 0 ? (
        <p className="sync-error" role="alert">
          {formError}
        </p>
      ) : null}
      {formNotice.length > 0 && formError.length === 0 ? (
        <p className="sync-notice">{formNotice}</p>
      ) : null}

      {state.outbox.length > 0 ? (
        <div className="sync-outbox">
          <div className="sync-outbox-title">
            <strong>同步队列</strong>
            <span>{state.outbox.length} / 100</span>
          </div>
          {state.outbox.slice(0, 3).map((item) => (
            <div className="sync-outbox-item" key={item.eventId}>
              <span>
                {ACTION_LABELS[item.action]} · {outboxStatusLabel(item.status)}
              </span>
              {item.error !== undefined ? (
                <span className="sync-outbox-error">{item.error}</span>
              ) : null}
            </div>
          ))}
          {state.outbox.length > 3 ? (
            <p className="hint">另有 {state.outbox.length - 3} 条等待处理。</p>
          ) : null}
          {failed !== undefined ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                client.retryFailed()
              }}
            >
              重试失败项
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="sync-section">
        <h3>任务</h3>
        {state.tasks.length === 0 ? (
          <p className="hint">暂无任务。</p>
        ) : (
          <div className="sync-list">
            {state.tasks.map((task) => (
              <article
                className="sync-card"
                key={`task-${String(task.id)}`}
                data-sync-anchor={`task-${String(task.id)}`}
              >
                <div className="sync-card-head">
                  <strong>{task.title}</strong>
                  <span className={`sync-badge sync-badge-${task.status}`}>
                    {taskStatusLabel(task.status)}
                  </span>
                </div>
                <p className="sync-meta">
                  {task.type === 'event' ? '日程' : '待办'} ·
                  {task.dueAt === null
                    ? ' 截止 —'
                    : ` 截止 ${formatDateTime(task.dueAt)}`}
                </p>
                <p className="sync-meta">{sourceLine(task.source)}</p>
              </article>
            ))}
          </div>
        )}
      </div>

      <div className="sync-section">
        <h3>提醒</h3>
        {state.reminders.length === 0 ? (
          <p className="hint">暂无提醒。</p>
        ) : (
          <div className="sync-list">
            {state.reminders.map((reminder) => (
              <article
                className="sync-card"
                key={`reminder-${reminder.id}`}
                data-sync-anchor={`reminder-${reminder.id}`}
              >
                <div className="sync-card-head">
                  <strong>{reminder.title}</strong>
                  <span className={`sync-badge sync-badge-${reminder.status}`}>
                    {reminderStatusLabel(reminder.status)}
                  </span>
                </div>
                <p className="sync-meta">时间：{formatDateTime(reminder.dueAt)}</p>
                <p className="sync-meta">{sourceLine(reminder.source)}</p>
              </article>
            ))}
          </div>
        )}
      </div>

      <FinanceSummary finance={state.finance} />

      <div className="sync-forms">
        <form className="sync-form" noValidate onSubmit={handleFinanceSubmit}>
          <h3>记一笔</h3>
          <label>
            金额
            <input
              type="number"
              inputMode="decimal"
              min="0.01"
              max="999999"
              step="0.01"
              value={financeAmount}
              onChange={(event) => {
                setFinanceAmount(event.target.value)
              }}
              required
            />
          </label>
          <label>
            分类
            <input
              type="text"
              maxLength={40}
              value={financeCategory}
              onChange={(event) => {
                setFinanceCategory(event.target.value)
              }}
            />
          </label>
          <label>
            说明
            <input
              type="text"
              maxLength={200}
              value={financeDesc}
              onChange={(event) => {
                setFinanceDesc(event.target.value)
              }}
            />
          </label>
          <label>
            日期
            <input
              type="date"
              value={financeDate}
              onChange={(event) => {
                setFinanceDate(event.target.value)
              }}
              required
            />
          </label>
          <button type="submit">记一笔</button>
        </form>

        <form className="sync-form" noValidate onSubmit={handleTaskSubmit}>
          <h3>添加待办</h3>
          <label>
            标题
            <input
              type="text"
              value={taskTitle}
              onChange={(event) => {
                setTaskTitle(event.target.value)
              }}
              required
            />
          </label>
          <label>
            截止时间（可选）
            <input
              type="datetime-local"
              value={taskDue}
              onChange={(event) => {
                setTaskDue(event.target.value)
              }}
            />
          </label>
          <button type="submit">添加待办</button>
        </form>

        <form className="sync-form" noValidate onSubmit={handleReminderSubmit}>
          <h3>创建提醒</h3>
          <label>
            标题
            <input
              type="text"
              maxLength={120}
              value={reminderTitle}
              onChange={(event) => {
                setReminderTitle(event.target.value)
              }}
              required
            />
          </label>
          <label>
            提醒时间
            <input
              type="datetime-local"
              value={reminderDue}
              onChange={(event) => {
                setReminderDue(event.target.value)
              }}
              required
            />
          </label>
          <button type="submit">创建提醒</button>
        </form>
      </div>
    </section>
  )
}

function FinanceSummary({
  finance,
}: {
  finance: SyncFinanceSnapshot | null
}): ReactElement {
  if (finance === null) {
    return (
      <div className="sync-section">
        <h3>记账</h3>
        <p className="hint">暂无记账数据。</p>
      </div>
    )
  }
  return (
    <div className="sync-section">
      <h3>记账 · {finance.month}</h3>
      <p className="sync-total">本月合计：{formatMoney(finance.total)}</p>
      {finance.byCategory.length > 0 ? (
        <div className="sync-categories">
          {finance.byCategory.map((row) => (
            <span key={row.category}>
              {row.category} {formatMoney(row.total)}
            </span>
          ))}
        </div>
      ) : (
        <p className="hint">本月暂无分类支出。</p>
      )}
      {finance.recent.length === 0 ? (
        <p className="hint">暂无最近记账。</p>
      ) : (
        <div className="sync-list">
          {finance.recent.map((record) => (
            <article
              className="sync-card"
              key={`finance-${String(record.id)}`}
              data-sync-anchor={`finance-${String(record.id)}`}
            >
              <div className="sync-card-head">
                <strong>{record.desc.length > 0 ? record.desc : record.category}</strong>
                <span>{formatMoney(record.amount)}</span>
              </div>
              <p className="sync-meta">
                {record.date} · {record.category}
              </p>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
