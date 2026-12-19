import type {
  RecordSource,
  ReminderRecord,
  TaskPriority,
  TaskRecord,
  TaskType,
} from '../../shared/ipc'

/**
 * 待办 / 日程 / 提醒卡片的纯逻辑。
 *
 * 不写库、不调用 IPC、不依赖 React；所有时间判断都以显式传入的 now 为基准，
 * 便于在单测里固定本地时间。
 */

export type TaskSegment = 'pending' | 'completed' | 'all'
export type ReminderSegment = 'pending' | 'notified' | 'all'

export type TaskCardModel = Pick<
  TaskRecord,
  | 'id'
  | 'title'
  | 'startTime'
  | 'type'
  | 'status'
  | 'priority'
  | 'dueAt'
  | 'source'
>

export type ReminderStatusKind = 'snoozed' | 'notified' | 'due' | 'pending'

export interface ReminderCardModel {
  id: string
  title: string
  dueAt: number
  statusKind: ReminderStatusKind
  statusLabel: string
  repeatLabel: string
  snoozedUntil: number | null
  source: RecordSource | null
}

export type EventGroupKey = 'earlier' | 'today' | 'tomorrow' | 'thisWeek' | 'later'

export interface ScheduleEventGroup {
  key: EventGroupKey
  label: string
  items: TaskCardModel[]
}

export interface PaginatedResult<T> {
  items: T[]
  page: number
  pageCount: number
  total: number
}

export type TaskDeferOption = 'tenMinutes' | 'oneHour' | 'tomorrowNine'

export const TASK_DEFER_OPTIONS: ReadonlyArray<{
  id: TaskDeferOption
  label: string
}> = [
  { id: 'tenMinutes', label: '10 分钟' },
  { id: 'oneHour', label: '1 小时' },
  { id: 'tomorrowNine', label: '明天 9:00' },
]

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  high: '高',
  normal: '中',
  low: '低',
}

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  todo: '待办',
  event: '日程',
}

export const RECORD_SOURCE_LABELS: Record<string, string> = {
  text: '文本',
  voice: '语音',
  lan: '局域网',
  relay: '中继',
  clipboard: '剪贴板',
  plugin: '插件',
  ai: 'AI',
}

export const EVENT_GROUP_LABELS: Record<EventGroupKey, string> = {
  earlier: '更早',
  today: '今天',
  tomorrow: '明天',
  thisWeek: '本周剩余',
  later: '以后',
}

const TASK_TYPES: readonly TaskType[] = ['todo', 'event']
const TASK_PRIORITIES: readonly TaskPriority[] = ['low', 'normal', 'high']
const RECORD_SOURCES: readonly RecordSource[] = [
  'text',
  'voice',
  'lan',
  'relay',
  'clipboard',
  'plugin',
  'ai',
]

const MS_PER_DAY = 86_400_000
const TEN_MINUTES_MS = 10 * 60_000
const ONE_HOUR_MS = 60 * 60_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function optionalTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return value
}

function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && TASK_TYPES.some((candidate) => candidate === value)
}

function isTaskPriority(value: unknown): value is TaskPriority {
  return (
    typeof value === 'string' &&
    TASK_PRIORITIES.some((candidate) => candidate === value)
  )
}

function isRecordSource(value: unknown): value is RecordSource {
  return (
    typeof value === 'string' &&
    RECORD_SOURCES.some((candidate) => candidate === value)
  )
}

function isTaskStatus(value: unknown): value is TaskRecord['status'] {
  return value === 'pending' || value === 'completed'
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatLocalDateTime(ms: number): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    return '--:--'
  }
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function formatLocalClock(ms: number): string {
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    return '--:--'
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function getRecordSourceLabel(source: string | null): string {
  if (source === null) {
    return '未知'
  }
  return RECORD_SOURCE_LABELS[source] ?? source
}

function normalizeTaskRecord(raw: unknown): TaskRecord | null {
  if (!isRecord(raw)) {
    return null
  }
  const id = finiteNumber(raw['id'])
  const title = raw['title']
  const startTime = raw['startTime']
  const status = raw['status']
  if (
    id === null ||
    !Number.isInteger(id) ||
    id <= 0 ||
    typeof title !== 'string' ||
    typeof startTime !== 'string' ||
    !isTaskStatus(status)
  ) {
    return null
  }
  const createdAt = finiteNumber(raw['createdAt']) ?? 0
  const updatedAt = finiteNumber(raw['updatedAt']) ?? createdAt
  return {
    id,
    title,
    startTime,
    status,
    createdAt,
    type: isTaskType(raw['type']) ? raw['type'] : 'todo',
    dueAt: optionalTimestamp(raw['dueAt']),
    remindAt: optionalTimestamp(raw['remindAt']),
    priority: isTaskPriority(raw['priority']) ? raw['priority'] : 'normal',
    source: isRecordSource(raw['source']) ? raw['source'] : null,
    updatedAt,
    deletedAt: optionalTimestamp(raw['deletedAt']),
  }
}

export function normalizeTaskRecords(raw: unknown): TaskRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const tasks: TaskRecord[] = []
  for (const item of raw) {
    const task = normalizeTaskRecord(item)
    if (task !== null) {
      tasks.push(task)
    }
  }
  return tasks
}

function normalizeReminderRecord(raw: unknown): ReminderRecord | null {
  if (!isRecord(raw)) {
    return null
  }
  const id = raw['id']
  const title = raw['title']
  const dueAt = finiteNumber(raw['dueAt'])
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    typeof title !== 'string' ||
    dueAt === null
  ) {
    return null
  }
  const createdAt = finiteNumber(raw['createdAt']) ?? dueAt
  return {
    id,
    title,
    dueAt,
    repeatRule: typeof raw['repeatRule'] === 'string' ? raw['repeatRule'] : null,
    notifiedAt: optionalTimestamp(raw['notifiedAt']),
    snoozedUntil: optionalTimestamp(raw['snoozedUntil']),
    source: isRecordSource(raw['source']) ? raw['source'] : null,
    createdAt,
    deletedAt: optionalTimestamp(raw['deletedAt']),
    updatedAt: finiteNumber(raw['updatedAt']) ?? createdAt,
  }
}

export function normalizeReminderRecords(raw: unknown): ReminderRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const reminders: ReminderRecord[] = []
  for (const item of raw) {
    const reminder = normalizeReminderRecord(item)
    if (reminder !== null) {
      reminders.push(reminder)
    }
  }
  return reminders
}

export function toTaskCard(task: TaskRecord): TaskCardModel {
  return {
    id: task.id,
    title: task.title,
    startTime: task.startTime,
    type: task.type,
    status: task.status,
    priority: task.priority,
    dueAt: task.dueAt,
    source: task.source,
  }
}

export function filterTasks<T extends { status: TaskRecord['status'] }>(
  tasks: readonly T[],
  segment: TaskSegment,
): T[] {
  if (segment === 'all') {
    return [...tasks]
  }
  return tasks.filter((task) => task.status === segment)
}

export function filterReminders(
  reminders: readonly ReminderRecord[],
  segment: ReminderSegment,
  now: number,
): ReminderRecord[] {
  const active = reminders.filter((reminder) => reminder.deletedAt === null)
  if (segment === 'all') {
    return active
  }
  if (segment === 'notified') {
    return active.filter((reminder) => reminder.notifiedAt !== null)
  }
  return active.filter(
    (reminder) => reminder.notifiedAt === null && reminder.dueAt >= now,
  )
}

export function paginate<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): PaginatedResult<T> {
  const size = Math.max(1, Math.trunc(pageSize))
  const total = items.length
  const pageCount = Math.max(1, Math.ceil(total / size))
  const safePage = Math.min(Math.max(1, Math.trunc(page)), pageCount)
  const start = (safePage - 1) * size
  return {
    items: items.slice(start, start + size),
    page: safePage,
    pageCount,
    total,
  }
}

export function getReminderStatusKind(
  reminder: ReminderRecord,
  now: number,
): ReminderStatusKind {
  if (reminder.snoozedUntil !== null && reminder.snoozedUntil > now) {
    return 'snoozed'
  }
  if (reminder.notifiedAt !== null) {
    return 'notified'
  }
  if (reminder.dueAt <= now) {
    return 'due'
  }
  return 'pending'
}

/** 沿用 Batch C / RemindersSection 的既有状态文案，不改成新三态。 */
export function describeReminderStatus(
  reminder: ReminderRecord,
  now: number,
): string {
  const kind = getReminderStatusKind(reminder, now)
  if (kind === 'snoozed') {
    return `已推迟至 ${formatLocalDateTime(reminder.snoozedUntil ?? reminder.dueAt)}`
  }
  if (kind === 'notified') {
    return '已提醒'
  }
  if (kind === 'due') {
    return '已到点，等待通知'
  }
  return '待提醒'
}

export function toReminderCard(
  reminder: ReminderRecord,
  now: number,
): ReminderCardModel {
  return {
    id: reminder.id,
    title: reminder.title,
    dueAt: reminder.dueAt,
    statusKind: getReminderStatusKind(reminder, now),
    statusLabel: describeReminderStatus(reminder, now),
    repeatLabel: reminder.repeatRule === null ? '一次' : reminder.repeatRule,
    snoozedUntil: reminder.snoozedUntil,
    source: reminder.source,
  }
}

function validDateParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null
  }
  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null
  }
  return date.getTime()
}

/**
 * startTime 既可能是纯 HH:mm，也可能是本地日期或日期时间。
 * 纯 HH:mm 视为今天；其它格式直接按本地时间解析，不做时区转换。
 */
export function parseStartTimeAsLocal(
  startTime: string,
  now: number,
): number | null {
  const trimmed = startTime.trim()
  if (trimmed.length === 0) {
    return null
  }
  const clock = /^(\d{1,2}):(\d{2})$/.exec(trimmed)
  if (clock !== null) {
    const hour = Number(clock[1])
    const minute = Number(clock[2])
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null
    }
    const current = new Date(now)
    const date = new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate(),
      hour,
      minute,
      0,
      0,
    )
    return date.getTime()
  }

  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    trimmed,
  )
  if (parts !== null) {
    return validDateParts(
      Number(parts[1]),
      Number(parts[2]),
      Number(parts[3]),
      parts[4] === undefined ? 0 : Number(parts[4]),
      parts[5] === undefined ? 0 : Number(parts[5]),
      parts[6] === undefined ? 0 : Number(parts[6]),
    )
  }

  const fallback = new Date(trimmed)
  const timestamp = fallback.getTime()
  return Number.isFinite(timestamp) ? timestamp : null
}

export function taskEffectiveTime(
  task: Pick<TaskCardModel, 'dueAt' | 'startTime'>,
  now: number,
): number | null {
  if (task.dueAt !== null) {
    return task.dueAt
  }
  return parseStartTimeAsLocal(task.startTime, now)
}

function dayIndex(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY
}

function groupKeyForDate(
  date: Date,
  now: Date,
): Exclude<EventGroupKey, 'earlier'> | 'earlier' {
  const day = dayIndex(date)
  const today = dayIndex(now)
  if (day < today) {
    return 'earlier'
  }
  if (day === today) {
    return 'today'
  }
  if (day === today + 1) {
    return 'tomorrow'
  }
  const daysSinceMonday = (now.getDay() + 6) % 7
  const weekEnd = today + (6 - daysSinceMonday)
  if (day <= weekEnd) {
    return 'thisWeek'
  }
  return 'later'
}

export function groupScheduleEvents(
  events: readonly TaskCardModel[],
  now: number,
  options: { includePast?: boolean } = {},
): ScheduleEventGroup[] {
  const nowDate = new Date(now)
  const groups: Record<EventGroupKey, Array<{ item: TaskCardModel; time: number }>> = {
    earlier: [],
    today: [],
    tomorrow: [],
    thisWeek: [],
    later: [],
  }
  for (const event of events) {
    const time = taskEffectiveTime(event, now)
    if (time === null) {
      continue
    }
    const key = groupKeyForDate(new Date(time), nowDate)
    if (key === 'earlier' && options.includePast !== true) {
      continue
    }
    groups[key].push({ item: event, time })
  }

  const orderedKeys: EventGroupKey[] = [
    ...(options.includePast === true ? (['earlier'] as const) : []),
    'today',
    'tomorrow',
    'thisWeek',
    'later',
  ]
  const result: ScheduleEventGroup[] = []
  for (const key of orderedKeys) {
    const items = groups[key]
      .sort((left, right) => left.time - right.time || left.item.id - right.item.id)
      .map((entry) => entry.item)
    if (items.length > 0) {
      result.push({ key, label: EVENT_GROUP_LABELS[key], items })
    }
  }
  return result
}

export function computeDeferredDueAt(
  dueAt: number,
  now: number,
  option: TaskDeferOption,
): number {
  if (option === 'tomorrowNine') {
    const current = new Date(now)
    return new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + 1,
      9,
      0,
      0,
      0,
    ).getTime()
  }
  const base = Math.max(dueAt, now)
  return base + (option === 'tenMinutes' ? TEN_MINUTES_MS : ONE_HOUR_MS)
}

export function toLocalDateTimeInput(ms: number | null): string {
  if (ms === null) {
    return ''
  }
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return `${String(date.getFullYear())}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function parseLocalDateTimeInput(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return null
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(trimmed)
  if (match === null) {
    return null
  }
  return validDateParts(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    0,
  )
}
