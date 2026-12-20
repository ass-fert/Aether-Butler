import { describe, expect, it } from 'vitest'
import {
  buildSyncReminderId,
  isSyncChangedPayload,
  isSyncReceiptPayload,
  isSyncSnapshotPayload,
  SYNC_CAPABILITY,
  SYNC_EVENT_TYPES,
  SYNC_WRITE_EVENT_ID_MAX_LENGTH,
  syncDomainForDbAction,
  validateSyncPullPayload,
  validateSyncWriteEventId,
  validateSyncWritePayload,
} from '../../shared/sync'

describe('Batch I-4 同步契约', () => {
  it('事件命名与 capability 固定', () => {
    expect(SYNC_CAPABILITY).toBe('sync')
    expect(SYNC_EVENT_TYPES).toEqual({
      pull: 'sync.pull',
      snapshot: 'sync.snapshot',
      write: 'sync.write',
      receipt: 'sync.receipt',
      changed: 'sync.changed',
    })
  })

  it('sync.pull 只接受 task/reminder/finance，limit 有边界', () => {
    expect(validateSyncPullPayload({ domain: 'task' })).toEqual({
      ok: true,
      value: { domain: 'task', limit: 50 },
    })
    expect(validateSyncPullPayload({ domain: 'reminder' })).toEqual({
      ok: true,
      value: { domain: 'reminder', limit: 50 },
    })
    expect(validateSyncPullPayload({ domain: 'finance' })).toEqual({
      ok: true,
      value: { domain: 'finance', limit: 20 },
    })
    expect(validateSyncPullPayload({ domain: 'task', limit: 50 }).ok).toBe(true)
    expect(validateSyncPullPayload({ domain: 'task', limit: 51 }).ok).toBe(false)
    expect(validateSyncPullPayload({ domain: 'task', limit: 0 }).ok).toBe(false)
    expect(validateSyncPullPayload({ domain: 'task', month: '2026-12' }).ok).toBe(false)
    expect(validateSyncPullPayload({ domain: 'other' }).ok).toBe(false)
  })

  it('sync.write eventId 有独立的 60 字符上限', () => {
    expect(SYNC_WRITE_EVENT_ID_MAX_LENGTH).toBe(60)
    expect(validateSyncWriteEventId('a'.repeat(60)).ok).toBe(true)
    expect(validateSyncWriteEventId('a'.repeat(61)).ok).toBe(false)
    expect(validateSyncWriteEventId('')).toEqual({
      ok: false,
      message: 'eventId 必须在 1~60 字符之间',
    })
    const uuid = '123e4567-e89b-12d3-a456-426614174000'
    expect(validateSyncWriteEventId(uuid).ok).toBe(true)
    expect(buildSyncReminderId(uuid).length).toBeLessThanOrEqual(80)
  })

  it('finance.add 校验金额、分类、说明和日期', () => {
    expect(
      validateSyncWritePayload({
        action: 'finance.add',
        amount: 12.34,
        category: ' 餐饮 ',
        desc: ' 午饭 ',
        date: '2026-02-28',
      }),
    ).toEqual({
      ok: true,
      value: {
        action: 'finance.add',
        amount: 12.34,
        category: '餐饮',
        desc: '午饭',
        date: '2026-02-28',
      },
    })
    for (const amount of [0, -1, 1.234, 1_000_000, Number.NaN]) {
      expect(
        validateSyncWritePayload({ action: 'finance.add', amount }).ok,
      ).toBe(false)
    }
    expect(
      validateSyncWritePayload({ action: 'finance.add', amount: 999_999 }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({
        action: 'finance.add',
        amount: 1,
        category: 'a'.repeat(40),
      }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({
        action: 'finance.add',
        amount: 1,
        category: 'a'.repeat(41),
      }).ok,
    ).toBe(false)
    expect(
      validateSyncWritePayload({
        action: 'finance.add',
        amount: 1,
        desc: 'a'.repeat(200),
      }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({
        action: 'finance.add',
        amount: 1,
        desc: 'a'.repeat(201),
      }).ok,
    ).toBe(false)
    for (const date of ['2026-02-29', '2026-13-01', '2026-00-10', '2026-1-01']) {
      expect(
        validateSyncWritePayload({ action: 'finance.add', amount: 1, date }).ok,
      ).toBe(false)
    }
    expect(
      validateSyncWritePayload({ action: 'finance.add', amount: 1, date: '2026-02-28' }).ok,
    ).toBe(true)
  })

  it('task.add 与 reminder.add 使用现有 DB 标题/时间校验', () => {
    expect(
      validateSyncWritePayload({ action: 'task.add', title: '  买菜  ', dueAt: null }),
    ).toEqual({
      ok: true,
      value: { action: 'task.add', title: '买菜', dueAt: null },
    })
    expect(
      validateSyncWritePayload({ action: 'task.add', title: '   ' }).ok,
    ).toBe(false)
    expect(
      validateSyncWritePayload({ action: 'task.add', title: 'a'.repeat(500) }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({
        action: 'task.add',
        title: '待办',
        dueAt: 1_800_000_000_000,
      }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({ action: 'task.add', title: '待办', dueAt: 0 }).ok,
    ).toBe(false)
    expect(
      validateSyncWritePayload({
        action: 'reminder.add',
        title: 'a'.repeat(120),
        dueAt: 1_800_000_000_000,
      }).ok,
    ).toBe(true)
    expect(
      validateSyncWritePayload({
        action: 'reminder.add',
        title: 'a'.repeat(121),
        dueAt: 1_800_000_000_000,
      }).ok,
    ).toBe(false)
    expect(
      validateSyncWritePayload({ action: 'reminder.add', title: '提醒', dueAt: 0 }).ok,
    ).toBe(false)
  })

  it('snapshot / receipt / changed 类型守卫拒绝错误形状', () => {
    const snapshot = {
      replyTo: 'e1',
      domain: 'task',
      ok: true,
      generatedAt: 1,
      items: [],
    }
    expect(isSyncSnapshotPayload(snapshot)).toBe(true)
    expect(isSyncSnapshotPayload({ ...snapshot, ok: false, code: 'too_large', message: 'x' })).toBe(true)
    expect(isSyncSnapshotPayload({ ...snapshot, items: [{ id: '1' }] })).toBe(false)
    expect(
      isSyncReceiptPayload({
        replyTo: 'e1',
        action: 'finance.add',
        ok: true,
        entityId: 1,
        summary: '已记账',
        duplicate: false,
        at: 1,
      }),
    ).toBe(true)
    expect(
      isSyncReceiptPayload({
        replyTo: 'e1',
        action: 'finance.add',
        ok: false,
        code: 'invalid_input',
        message: 'bad',
        at: 1,
      }),
    ).toBe(true)
    expect(isSyncReceiptPayload({ ok: true })).toBe(false)
    expect(isSyncChangedPayload({ domain: 'task', at: 1 })).toBe(true)
    expect(isSyncChangedPayload({ domain: 'task', at: 1, id: 2 })).toBe(false)
  })

  it('PC 本地 dbOperation 的 domain 映射覆盖 I-4 写入动作', () => {
    expect(syncDomainForDbAction('add_expense')).toBe('finance')
    expect(syncDomainForDbAction('delete_expense')).toBe('finance')
    for (const action of [
      'add_task',
      'complete_task',
      'reopen_task',
      'delete_task',
      'update_task',
    ]) {
      expect(syncDomainForDbAction(action)).toBe('task')
    }
    for (const action of ['add_reminder', 'delete_reminder', 'snooze_reminder']) {
      expect(syncDomainForDbAction(action)).toBe('reminder')
    }
    expect(syncDomainForDbAction('list_tasks')).toBeNull()
    expect(syncDomainForDbAction('mark_reminder_notified')).toBeNull()
  })
})
