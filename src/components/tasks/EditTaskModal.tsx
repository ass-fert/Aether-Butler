import { X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import {
  TASK_PRIORITY_LABELS,
  parseLocalDateTimeInput,
  toLocalDateTimeInput,
} from '@/core/taskCards'
import type { TaskCardModel } from '@/core/taskCards'
import { Button, IconButton, Input, Modal, Select } from '@/components/ui'
import { useCardActions } from '@/hooks/useCardActions'
import type { TaskPriority } from '../../../shared/ipc'

export interface EditTaskModalProps {
  open: boolean
  task: TaskCardModel | null
  onClose: () => void
  onChanged?: () => void | Promise<void>
}

const PRIORITY_OPTIONS: readonly TaskPriority[] = ['low', 'normal', 'high']

function isTaskPriority(value: string): value is TaskPriority {
  return value === 'low' || value === 'normal' || value === 'high'
}

type InvalidField = 'title' | 'startTime' | 'dueAt' | 'priority' | null

/**
 * 编辑待办弹窗（Batch H）。
 *
 * 只允许修改标题 / 开始时间 / 截止时间 / 优先级；类型、状态、来源不可编辑，
 * 日程也不在这里编辑。提交时四个值一起交给 update_task（幂等）。
 */
export default function EditTaskModal({
  open,
  task,
  onClose,
  onChanged,
}: EditTaskModalProps): ReactElement {
  const baseId = useId()
  const headingId = `${baseId}-heading`
  const titleId = `${baseId}-title`
  const startTimeId = `${baseId}-start-time`
  const dueAtId = `${baseId}-due-at`
  const priorityId = `${baseId}-priority`
  const titleRef = useRef<HTMLInputElement | null>(null)
  const initializedRef = useRef<string | null>(null)

  const { updateTask, busy, error, clearError } = useCardActions(onChanged)

  const [title, setTitle] = useState<string>('')
  const [startTime, setStartTime] = useState<string>('')
  const [dueInput, setDueInput] = useState<string>('')
  const [priority, setPriority] = useState<string>('normal')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [invalidField, setInvalidField] = useState<InvalidField>(null)

  useEffect(() => {
    if (!open) {
      initializedRef.current = null
      return
    }
    const key = task === null ? 'none' : `task:${String(task.id)}`
    if (initializedRef.current === key) {
      return
    }
    initializedRef.current = key
    setTitle(task?.title ?? '')
    setStartTime(task?.startTime ?? '')
    setDueInput(toLocalDateTimeInput(task?.dueAt ?? null))
    setPriority(task?.priority ?? 'normal')
    setValidationError(null)
    setInvalidField(null)
    clearError()
  }, [open, task, clearError])

  const submit = async (): Promise<void> => {
    if (busy) {
      return
    }
    if (task === null) {
      setValidationError('未选择要编辑的待办，请关闭后重试。')
      setInvalidField(null)
      return
    }
    const trimmedTitle = title.trim()
    if (trimmedTitle.length === 0) {
      setValidationError('标题不能为空。')
      setInvalidField('title')
      return
    }
    const trimmedStartTime = startTime.trim()
    if (trimmedStartTime.length === 0) {
      setValidationError('开始时间不能为空。')
      setInvalidField('startTime')
      return
    }
    if (!isTaskPriority(priority)) {
      setValidationError('优先级必须是低、中、高之一。')
      setInvalidField('priority')
      return
    }
    const trimmedDue = dueInput.trim()
    let dueAt: number | null = null
    if (trimmedDue.length > 0) {
      const parsed = parseLocalDateTimeInput(trimmedDue)
      if (parsed === null) {
        setValidationError('截止时间格式不正确，请重新选择。')
        setInvalidField('dueAt')
        return
      }
      dueAt = parsed
    }
    setValidationError(null)
    setInvalidField(null)
    const ok = await updateTask({
      id: task.id,
      title: trimmedTitle,
      priority,
      dueAt,
      startTime: trimmedStartTime,
    })
    if (ok) {
      onClose()
    }
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  const shownError = validationError ?? error

  return (
    <Modal
      open={open}
      onClose={onClose}
      role="dialog"
      ariaLabelledBy={headingId}
      initialFocusRef={titleRef}
    >
      <form className="space-y-4" noValidate onSubmit={handleSubmit}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={headingId} className="text-title font-semibold tracking-wide text-main">
              编辑待办
            </h2>
            <p className="mt-0.5 text-caption leading-relaxed text-muted">
              只修改标题、开始时间、截止时间与优先级；类型、状态与来源保持不变。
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
            className="rounded-ui-md border border-rose-200/80 bg-rose-50/80 px-3 py-2 text-caption leading-relaxed text-danger"
          >
            {shownError}
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor={titleId} className="block text-caption font-medium tracking-wider text-muted">
            标题
          </label>
          <Input
            id={titleId}
            ref={titleRef}
            value={title}
            placeholder="待办标题"
            autoComplete="off"
            invalid={invalidField === 'title'}
            disabled={busy}
            onChange={(event) => {
              setTitle(event.target.value)
              if (invalidField === 'title') {
                setInvalidField(null)
                setValidationError(null)
              }
            }}
          />
          <p className="text-caption leading-relaxed text-muted">标题不能为空。</p>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={startTimeId}
            className="block text-caption font-medium tracking-wider text-muted"
          >
            开始时间
          </label>
          <Input
            id={startTimeId}
            value={startTime}
            placeholder="例如 09:30 或 2026-12-20 09:30"
            autoComplete="off"
            invalid={invalidField === 'startTime'}
            disabled={busy}
            onChange={(event) => {
              setStartTime(event.target.value)
              if (invalidField === 'startTime') {
                setInvalidField(null)
                setValidationError(null)
              }
            }}
          />
          <p className="text-caption leading-relaxed text-muted">
            支持 HH:mm 或 YYYY-MM-DD HH:mm，保存时保持原格式。
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={dueAtId} className="block text-caption font-medium tracking-wider text-muted">
            截止时间
          </label>
          <Input
            id={dueAtId}
            type="datetime-local"
            value={dueInput}
            invalid={invalidField === 'dueAt'}
            disabled={busy}
            onChange={(event) => {
              setDueInput(event.target.value)
              if (invalidField === 'dueAt') {
                setInvalidField(null)
                setValidationError(null)
              }
            }}
          />
          <p className="text-caption leading-relaxed text-muted">留空表示没有截止时间。</p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={priorityId} className="block text-caption font-medium tracking-wider text-muted">
            优先级
          </label>
          <Select
            id={priorityId}
            value={priority}
            invalid={invalidField === 'priority'}
            disabled={busy}
            onChange={(event) => {
              setPriority(event.target.value)
              if (invalidField === 'priority') {
                setInvalidField(null)
                setValidationError(null)
              }
            }}
          >
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {TASK_PRIORITY_LABELS[option]}
              </option>
            ))}
          </Select>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={task === null}>
            保存
          </Button>
        </div>
      </form>
    </Modal>
  )
}
