import { AlertTriangle, RefreshCw, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { normalizeReminderRecords } from '@/core/taskCards'
import type { ReminderSegment } from '@/core/taskCards'
import { Button, IconButton, Modal } from '@/components/ui'
import { useCardActions } from '@/hooks/useCardActions'
import type { ReminderRecord } from '../../../shared/ipc'
import ReminderListView from './ReminderListView'

export interface ReminderListModalProps {
  open: boolean
  onClose: () => void
  onChanged?: () => void | Promise<void>
}

/**
 * 全部提醒弹窗（Batch H）。
 *
 * 每次打开都重新读取 list_reminders，默认回到「待处理」（未删除、未通知、
 * 未到点）分段与第 1 页；可推迟 10 分钟或删除，所有错误内联展示。
 */
export default function ReminderListModal({
  open,
  onClose,
  onChanged,
}: ReminderListModalProps): ReactElement {
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const [reminders, setReminders] = useState<ReminderRecord[]>([])
  const [segment, setSegment] = useState<ReminderSegment>('pending')
  const [page, setPage] = useState<number>(1)
  const [loading, setLoading] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const requestIdRef = useRef<number>(0)
  const onChangedRef = useRef(onChanged)
  onChangedRef.current = onChanged

  const load = useCallback(async (): Promise<void> => {
    const requestId = requestIdRef.current + 1
    requestIdRef.current = requestId
    setLoading(true)
    setLoadError(null)
    const bridge = typeof window === 'undefined' ? undefined : window.electronAPI
    if (bridge === undefined) {
      setReminders([])
      setLoadError('无法与主进程通信，请稍后重试。')
      setLoading(false)
      return
    }
    try {
      const result = await bridge.dbOperation('list_reminders', undefined)
      if (requestIdRef.current !== requestId) {
        return
      }
      if (!result.ok) {
        const message = result.error !== undefined ? result.error.trim() : ''
        setReminders([])
        setLoadError(
          message.length > 0 ? message : '读取提醒失败，请稍后重试。',
        )
        return
      }
      setReminders(normalizeReminderRecords(result.data))
    } catch (caught: unknown) {
      if (requestIdRef.current !== requestId) {
        return
      }
      const detail = caught instanceof Error ? caught.message.trim() : ''
      setLoadError(
        detail.length > 0
          ? `读取提醒失败：${detail}`
          : '读取提醒失败，请稍后重试。',
      )
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [])

  const handleChanged = useCallback(async (): Promise<void> => {
    await load()
    await onChangedRef.current?.()
  }, [load])

  const {
    snoozeReminder,
    deleteReminder,
    error: actionError,
    clearError,
    isReminderBusy,
  } = useCardActions(handleChanged)

  useEffect(() => {
    if (!open) {
      return
    }
    setSegment('pending')
    setPage(1)
    setReminders([])
    setLoadError(null)
    clearError()
    void load()
  }, [open, load, clearError])

  const handleSnooze = useCallback(
    (id: string): void => {
      void snoozeReminder(id)
    },
    [snoozeReminder],
  )

  const handleDelete = useCallback(
    (id: string): void => {
      void deleteReminder(id)
    },
    [deleteReminder],
  )

  const handleSegmentChange = useCallback((next: ReminderSegment): void => {
    setSegment(next)
    setPage(1)
  }, [])

  const shownError = loadError ?? actionError
  const now = Date.now()

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="dialog"
      ariaLabelledBy={headingId}
      initialFocusRef={headingRef}
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-title font-semibold tracking-wide text-main"
            >
              全部提醒
            </h2>
            <p className="mt-0.5 text-caption leading-relaxed text-muted">
              到点由主进程发送系统通知；这里可推迟 10 分钟或删除，新建提醒仍走聊天或 AI 动作。
            </p>
          </div>
          <IconButton
            label="关闭"
            tooltip="关闭"
            variant="ghost"
            size="sm"
            icon={<X className="h-4 w-4" strokeWidth={2} />}
            onClick={onClose}
            className="shrink-0"
          />
        </div>

        {shownError !== null ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-ui-md border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-caption leading-relaxed text-danger"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <span className="min-w-0 flex-1 break-words">{shownError}</span>
            {loadError !== null ? (
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="h-3 w-3" strokeWidth={2} />}
                onClick={() => {
                  void load()
                }}
              >
                重试
              </Button>
            ) : (
              <IconButton
                label="关闭错误提示"
                tooltip="关闭错误提示"
                variant="ghost"
                size="sm"
                icon={<X className="h-3.5 w-3.5" strokeWidth={2} />}
                onClick={clearError}
              />
            )}
          </div>
        ) : null}

        <ReminderListView
          reminders={reminders}
          segment={segment}
          onSegmentChange={handleSegmentChange}
          showSegments
          page={page}
          onPageChange={setPage}
          now={now}
          loading={loading}
          isReminderBusy={isReminderBusy}
          onSnooze={handleSnooze}
          onDelete={handleDelete}
        />
      </div>
    </Modal>
  )
}
