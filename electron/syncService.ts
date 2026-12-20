import {
  buildSyncReminderId,
  SYNC_IDEMPOTENCY_LIMIT,
  SYNC_IDEMPOTENCY_TTL_MS,
  SYNC_SNAPSHOT_PAYLOAD_MAX_BYTES,
  syncDomainForDbAction,
  validateSyncPullPayload,
  validateSyncWriteEventId,
  validateSyncWritePayload,
  type SyncDomain,
  type SyncErrorCode,
  type SyncReceiptAction,
  type SyncReceiptPayload,
  type SyncSnapshotPayload,
  type SyncWriteAction,
  type SyncWritePayload,
} from '../shared/sync'
import {
  getExpensesByCategory,
  runDbOperation,
} from './db'
import type {
  RecentExpenseRecord,
  ReminderRecord,
  TaskRecord,
} from '../shared/ipc'
import type { SyncPcReceiptNotice } from '../shared/ipc'

export interface SyncWriteOutcome {
  receipt: SyncReceiptPayload
  changedDomain: SyncDomain | null
  pcNotice: SyncPcReceiptNotice | null
}

interface CachedWrite {
  action: SyncWriteAction
  fingerprint: string
  entityId: number | string
  summary: string
  expiresAt: number
}

function currentMonth(nowMs: number): string {
  const date = new Date(nowMs)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function fingerprint(action: SyncWriteAction, payload: SyncWritePayload): string {
  return `${action}:${JSON.stringify(payload)}`
}

function receiptActionFromRaw(raw: unknown): SyncReceiptAction {
  if (typeof raw !== 'object' || raw === null) {
    return 'unknown'
  }
  const record = raw as Record<string, unknown>
  const action = record['action']
  return action === 'finance.add' ||
    action === 'task.add' ||
    action === 'reminder.add'
    ? action
    : 'unknown'
}

function failureReceipt(
  eventId: string,
  action: SyncReceiptAction,
  code: SyncErrorCode,
  message: string,
  at: number,
): SyncReceiptPayload {
  return {
    replyTo: eventId,
    action,
    ok: false,
    code,
    message,
    at,
  }
}

function failureSnapshot(
  eventId: string,
  domain: SyncDomain | 'unknown',
  code: SyncErrorCode,
  message: string,
  at: number,
): SyncSnapshotPayload {
  return {
    replyTo: eventId,
    domain,
    ok: false,
    code,
    message,
    generatedAt: at,
  }
}

function snapshotDomainHint(raw: unknown): SyncDomain | 'unknown' {
  if (typeof raw !== 'object' || raw === null) {
    return 'unknown'
  }
  const domain = (raw as Record<string, unknown>)['domain']
  return domain === 'task' || domain === 'reminder' || domain === 'finance'
    ? domain
    : 'unknown'
}

function reminderStatus(
  record: ReminderRecord,
): 'pending' | 'snoozed' | 'notified' {
  if (record.snoozedUntil !== null) {
    return 'snoozed'
  }
  return record.notifiedAt !== null ? 'notified' : 'pending'
}

function formatAmount(amount: number): string {
  return amount.toFixed(2)
}

function expenseSummary(record: RecentExpenseRecord): string {
  const label = record.desc.length > 0 ? record.desc : record.category
  return `已记账：${label} ¥${formatAmount(record.amount)}`
}

export class SyncService {
  private readonly idempotency = new Map<string, CachedWrite>()
  private readonly now: () => number

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now())
  }

  reset(): void {
    this.idempotency.clear()
  }

  syncDomainForAction(action: string): SyncDomain | null {
    return syncDomainForDbAction(action)
  }

  handlePull(eventId: string, rawPayload: unknown): SyncSnapshotPayload {
    const at = this.now()
    const parsed = validateSyncPullPayload(rawPayload)
    if (!parsed.ok) {
      return failureSnapshot(
        eventId,
        snapshotDomainHint(rawPayload),
        'invalid_input',
        parsed.message,
        at,
      )
    }
    const payload = parsed.value
    try {
      if (payload.domain === 'task') {
        const items = this.readTasks(payload.limit)
        return this.checkSize(
          {
            replyTo: eventId,
            domain: 'task',
            ok: true,
            generatedAt: at,
            items,
          },
          eventId,
          payload.domain,
          at,
        )
      }
      if (payload.domain === 'reminder') {
        const items = this.readReminders(payload.limit)
        return this.checkSize(
          {
            replyTo: eventId,
            domain: 'reminder',
            ok: true,
            generatedAt: at,
            items,
          },
          eventId,
          payload.domain,
          at,
        )
      }
      const finance = this.readFinance(payload.limit, at)
      return this.checkSize(
        {
          replyTo: eventId,
          domain: 'finance',
          ok: true,
          generatedAt: at,
          finance,
        },
        eventId,
        payload.domain,
        at,
      )
    } catch {
      return failureSnapshot(
        eventId,
        payload.domain,
        'db_error',
        '读取同步数据失败',
        at,
      )
    }
  }

  handleWrite(eventId: string, rawPayload: unknown): SyncWriteOutcome {
    const at = this.now()
    const actionHint = receiptActionFromRaw(rawPayload)
    const eventIdResult = validateSyncWriteEventId(eventId)
    if (!eventIdResult.ok) {
      return {
        receipt: failureReceipt(
          eventId,
          actionHint,
          'invalid_input',
          eventIdResult.message,
          at,
        ),
        changedDomain: null,
        pcNotice: null,
      }
    }
    const parsed = validateSyncWritePayload(rawPayload)
    if (!parsed.ok) {
      return {
        receipt: failureReceipt(
          eventId,
          actionHint,
          'invalid_input',
          parsed.message,
          at,
        ),
        changedDomain: null,
        pcNotice: null,
      }
    }
    const payload = parsed.value
    const fingerprintValue = fingerprint(payload.action, payload)
    const cached = this.readCache(eventId, at)
    if (cached !== undefined) {
      if (cached.action !== payload.action || cached.fingerprint !== fingerprintValue) {
        return {
          receipt: failureReceipt(
            eventId,
            payload.action,
            'event_id_conflict',
            '该 eventId 已用于其他写入',
            at,
          ),
          changedDomain: null,
          pcNotice: null,
        }
      }
      return {
        receipt: {
          replyTo: eventId,
          action: cached.action,
          ok: true,
          entityId: cached.entityId,
          summary: cached.summary,
          duplicate: true,
          at,
        },
        changedDomain: null,
        pcNotice: null,
      }
    }

    const stored = this.persistWrite(eventId, payload)
    if (!stored.ok) {
      return {
        receipt: failureReceipt(
          eventId,
          payload.action,
          'db_error',
          stored.message,
          at,
        ),
        changedDomain: null,
        pcNotice: null,
      }
    }

    this.writeCache(eventId, {
      action: payload.action,
      fingerprint: fingerprintValue,
      entityId: stored.entityId,
      summary: stored.summary,
      expiresAt: at + SYNC_IDEMPOTENCY_TTL_MS,
    })
    return {
      receipt: {
        replyTo: eventId,
        action: payload.action,
        ok: true,
        entityId: stored.entityId,
        summary: stored.summary,
        duplicate: false,
        at,
      },
      changedDomain: stored.domain,
      pcNotice: { summary: stored.summary, at },
    }
  }

  private readCache(eventId: string, nowMs: number): CachedWrite | undefined {
    const cached = this.idempotency.get(eventId)
    if (cached === undefined) {
      return undefined
    }
    if (cached.expiresAt <= nowMs) {
      this.idempotency.delete(eventId)
      return undefined
    }
    return cached
  }

  private writeCache(eventId: string, entry: CachedWrite): void {
    this.idempotency.set(eventId, entry)
    while (this.idempotency.size > SYNC_IDEMPOTENCY_LIMIT) {
      const oldest = this.idempotency.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.idempotency.delete(oldest)
    }
  }

  private persistWrite(
    eventId: string,
    payload: SyncWritePayload,
  ):
    | {
        ok: true
        domain: SyncDomain
        entityId: number | string
        summary: string
      }
    | { ok: false; message: string } {
    if (payload.action === 'finance.add') {
      const result = runDbOperation('add_expense', {
        amount: payload.amount,
        ...(payload.category === undefined ? {} : { category: payload.category }),
        ...(payload.desc === undefined ? {} : { desc: payload.desc }),
        ...(payload.date === undefined ? {} : { date: payload.date }),
      })
      if (!result.ok) {
        return { ok: false, message: result.error ?? '记账写入失败' }
      }
      const record = result.data as RecentExpenseRecord
      return {
        ok: true,
        domain: 'finance',
        entityId: record.id,
        summary: expenseSummary(record),
      }
    }
    if (payload.action === 'task.add') {
      const result = runDbOperation('add_task', {
        title: payload.title,
        dueAt: payload.dueAt,
        type: 'todo',
        priority: 'normal',
        source: 'relay',
      })
      if (!result.ok) {
        return { ok: false, message: result.error ?? '待办写入失败' }
      }
      const record = result.data as TaskRecord
      return {
        ok: true,
        domain: 'task',
        entityId: record.id,
        summary: `已添加待办：${record.title}`,
      }
    }
    const reminderId = buildSyncReminderId(eventId)
    const result = runDbOperation('add_reminder', {
      id: reminderId,
      title: payload.title,
      dueAt: payload.dueAt,
      source: 'relay',
    })
    if (!result.ok) {
      return { ok: false, message: result.error ?? '提醒写入失败' }
    }
    const record = result.data as ReminderRecord
    return {
      ok: true,
      domain: 'reminder',
      entityId: record.id,
      summary: `已创建提醒：${record.title}`,
    }
  }

  private readTasks(
    limit: number,
  ): Extract<SyncSnapshotPayload, { domain: 'task'; ok: true }>['items'] {
    const result = runDbOperation('list_tasks', { limit })
    if (!result.ok) {
      throw new Error(result.error ?? '读取任务失败')
    }
    const records = result.data
    if (!Array.isArray(records)) {
      throw new Error('任务数据格式无效')
    }
    return (records as TaskRecord[]).slice(0, limit).map((record) => ({
      id: record.id,
      title: record.title,
      type: record.type,
      status: record.status,
      dueAt: record.dueAt,
      startTime: record.startTime,
      priority: record.priority,
      source: record.source,
      updatedAt: record.updatedAt,
    }))
  }

  private readReminders(limit: number): Extract<
    SyncSnapshotPayload,
    { domain: 'reminder'; ok: true }
  >['items'] {
    const result = runDbOperation('list_reminders', {})
    if (!result.ok) {
      throw new Error(result.error ?? '读取提醒失败')
    }
    const records = result.data
    if (!Array.isArray(records)) {
      throw new Error('提醒数据格式无效')
    }
    return (records as ReminderRecord[]).slice(0, limit).map((record) => ({
      id: record.id,
      title: record.title,
      dueAt: record.dueAt,
      status: reminderStatus(record),
      source: record.source,
      updatedAt: record.updatedAt,
    }))
  }

  private readFinance(
    limit: number,
    nowMs: number,
  ): Extract<
    SyncSnapshotPayload,
    { domain: 'finance'; ok: true }
  >['finance'] {
    const month = currentMonth(nowMs)
    const recentResult = runDbOperation('list_recent_expenses', { limit })
    if (!recentResult.ok) {
      throw new Error(recentResult.error ?? '读取记账失败')
    }
    if (!Array.isArray(recentResult.data)) {
      throw new Error('记账数据格式无效')
    }
    const recent = (recentResult.data as RecentExpenseRecord[]).slice(0, limit)
    const byCategory = getExpensesByCategory(month)
    const total = byCategory.reduce((sum, row) => sum + row.total, 0)
    return {
      month,
      total: Math.round(total * 100) / 100,
      byCategory,
      recent,
    }
  }

  private checkSize(
    snapshot: Extract<SyncSnapshotPayload, { ok: true }>,
    eventId: string,
    domain: SyncDomain,
    at: number,
  ): SyncSnapshotPayload {
    const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
    if (bytes > SYNC_SNAPSHOT_PAYLOAD_MAX_BYTES) {
      return failureSnapshot(
        eventId,
        domain,
        'too_large',
        '数据过多，请在 PC 端查看',
        at,
      )
    }
    return snapshot
  }
}

export function createSyncService(): SyncService {
  return new SyncService()
}
