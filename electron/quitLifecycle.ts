/**
 * 退出清理框架（Batch D）。
 *
 * 这里不依赖 Electron：任务列表、超时控制、阶段顺序、日志和退出回调
 * 都由主进程组装注入，便于用纯函数测试。
 */

export const DEFAULT_QUIT_TIMEOUT_MS = 4_000
export const MIN_QUIT_TIMEOUT_MS = 3_000
export const MAX_QUIT_TIMEOUT_MS = 5_000

export const QUIT_TIMEOUT_ENV = 'BUTLER_QUIT_TIMEOUT_MS'
export const DEBUG_HANG_ENV = 'BUTLER_DEBUG_HANG_DISPOSE'

export type DisposeTaskStatus = 'completed' | 'failed' | 'timed_out' | 'skipped'

export interface DisposeTask {
  name: string
  run: () => void | Promise<void>
  /** 单任务超时；不填则使用整个阶段的预算。 */
  timeoutMs?: number
}

export interface DisposeTaskResult {
  name: string
  status: DisposeTaskStatus
  durationMs: number
  timeoutMs: number
  /** 只记录错误类型名，不记录异常正文，避免把敏感内容写进日志。 */
  errorName?: string
}

export interface DisposeRunResult {
  results: DisposeTaskResult[]
  timedOut: boolean
  unfinished: string[]
  failed: string[]
  durationMs: number
}

export interface DisposePhase {
  name: string
  tasks: readonly DisposeTask[]
}

export interface QuitEvent {
  preventDefault(): void
}

export interface QuitReport {
  results: DisposeTaskResult[]
  timedOut: boolean
  /** 超时 + 因总预算耗尽而跳过的模块名。 */
  unfinished: string[]
  failed: string[]
  durationMs: number
  resources: Record<string, unknown>
}

export interface QuitControllerOptions {
  phases: readonly DisposePhase[]
  timeoutMs: number
  exit: (code: number) => void
  log: (message: string, fields: Record<string, unknown>) => void
  /** 仅测试/调试：指定模块永不结束，用于验证总超时兜底。 */
  debugHangModule?: string | null
  /** 清理后收集安全的只读资源快照，供日志确认零残留。 */
  snapshot?: () => Record<string, unknown>
}

export interface QuitController {
  handleBeforeQuit(event: QuitEvent): void
  getLastReport(): QuitReport | null
}

function toErrorName(error: unknown): string {
  if (error instanceof Error && error.name.length > 0) {
    return error.name
  }
  return 'unknown'
}

function settleTask(task: DisposeTask, budgetMs: number): Promise<DisposeTaskResult> {
  const startedAt = Date.now()
  const perTaskTimeout = Math.max(0, Math.min(task.timeoutMs ?? budgetMs, budgetMs))

  return new Promise<DisposeTaskResult>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null

    const finish = (status: DisposeTaskStatus, error?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      const result: DisposeTaskResult = {
        name: task.name,
        status,
        durationMs: Date.now() - startedAt,
        timeoutMs: perTaskTimeout,
      }
      if (status === 'failed') {
        result.errorName = toErrorName(error)
      }
      resolve(result)
    }

    timer = setTimeout(() => {
      finish('timed_out')
    }, perTaskTimeout)

    try {
      const value = task.run()
      Promise.resolve(value).then(
        () => {
          finish('completed')
        },
        (error: unknown) => {
          finish('failed', error)
        },
      )
    } catch (error: unknown) {
      finish('failed', error)
    }
  })
}

/**
 * 并行执行一组清理任务，每个任务独立超时，整体不超过 timeoutMs。
 * 任何同步异常、Promise rejection 都转成失败结果，绝不向外抛错。
 */
export async function runDisposeWithTimeout(
  tasks: readonly DisposeTask[],
  timeoutMs: number,
): Promise<DisposeRunResult> {
  const startedAt = Date.now()
  const budgetMs = Math.max(0, timeoutMs)
  const results = await Promise.all(tasks.map((task) => settleTask(task, budgetMs)))
  return {
    results,
    timedOut: results.some((result) => result.status === 'timed_out'),
    unfinished: results
      .filter((result) => result.status === 'timed_out')
      .map((result) => result.name),
    failed: results
      .filter((result) => result.status === 'failed')
      .map((result) => result.name),
    durationMs: Date.now() - startedAt,
  }
}

export function resolveQuitTimeoutMs(
  env: Readonly<Record<string, string | undefined>>,
): number {
  const raw = env[QUIT_TIMEOUT_ENV]
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return DEFAULT_QUIT_TIMEOUT_MS
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) {
    return DEFAULT_QUIT_TIMEOUT_MS
  }
  return Math.min(MAX_QUIT_TIMEOUT_MS, Math.max(MIN_QUIT_TIMEOUT_MS, Math.trunc(parsed)))
}

/**
 * 调试开关只读取显式环境变量；未设置时始终关闭，打包版本不内置任何挂起行为。
 */
export function resolveDebugHangModule(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const raw = env[DEBUG_HANG_ENV]
  if (typeof raw !== 'string') {
    return null
  }
  const value = raw.trim()
  return value.length > 0 ? value : null
}

function collectSnapshot(
  snapshot: (() => Record<string, unknown>) | undefined,
): { resources: Record<string, unknown>; failed: boolean } {
  if (snapshot === undefined) {
    return { resources: {}, failed: false }
  }
  try {
    return { resources: snapshot(), failed: false }
  } catch {
    return { resources: {}, failed: true }
  }
}

/**
 * 主进程 before-quit 的幂等控制器。
 *
 * 阶段按声明顺序串行，阶段内任务并行；一旦总预算耗尽，剩余阶段全部标记 skipped。
 */
export function createQuitController(options: QuitControllerOptions): QuitController {
  const {
    phases,
    timeoutMs,
    exit,
    log,
    debugHangModule = null,
    snapshot,
  } = options

  let started = false
  let exited = false
  let report: QuitReport | null = null

  const safeLog = (message: string, fields: Record<string, unknown>): void => {
    try {
      log(message, fields)
    } catch {
      // 日志失败不能阻止退出
    }
  }

  const safeExit = (): void => {
    if (exited) {
      return
    }
    exited = true
    exit(0)
  }

  const execute = async (): Promise<void> => {
    const startedAt = Date.now()
    const deadline = startedAt + Math.max(0, timeoutMs)
    const results: DisposeTaskResult[] = []

    safeLog('[lifecycle] quit-start', {
      timeoutMs,
      phases: phases.map((phase) => phase.name),
    })

    for (const phase of phases) {
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        const skipped: DisposeTaskResult[] = phase.tasks.map((task) => ({
          name: task.name,
          status: 'skipped',
          durationMs: 0,
          timeoutMs: task.timeoutMs ?? 0,
        }))
        results.push(...skipped)
        for (const result of skipped) {
          safeLog('[lifecycle] quit-task', {
            phase: phase.name,
            module: result.name,
            status: result.status,
            durationMs: result.durationMs,
            timeoutMs: result.timeoutMs,
          })
        }
        continue
      }

      const phaseTasks: DisposeTask[] = phase.tasks.map((task) => {
        const debugHang = debugHangModule !== null && debugHangModule === task.name
        if (debugHang) {
          return {
            name: task.name,
            timeoutMs: remainingMs,
            run: () => new Promise<void>(() => undefined),
          }
        }
        return {
          name: task.name,
          timeoutMs: Math.min(task.timeoutMs ?? remainingMs, remainingMs),
          run: task.run,
        }
      })

      const phaseResult = await runDisposeWithTimeout(phaseTasks, remainingMs)
      for (const result of phaseResult.results) {
        results.push(result)
        const fields: Record<string, unknown> = {
          phase: phase.name,
          module: result.name,
          status: result.status,
          durationMs: result.durationMs,
          timeoutMs: result.timeoutMs,
        }
        if (result.errorName !== undefined) {
          fields['errorName'] = result.errorName
        }
        safeLog('[lifecycle] quit-task', fields)
      }
    }

    const snapshotResult = collectSnapshot(snapshot)
    if (snapshotResult.failed) {
      safeLog('[lifecycle] quit-snapshot-failed', { errorName: 'Error' })
    }

    const timedOut = results.some(
      (result) => result.status === 'timed_out' || result.status === 'skipped',
    )
    const unfinished = results
      .filter((result) => result.status === 'timed_out' || result.status === 'skipped')
      .map((result) => result.name)
    const failed = results
      .filter((result) => result.status === 'failed')
      .map((result) => result.name)
    const totalDurationMs = Date.now() - startedAt

    report = {
      results,
      timedOut,
      unfinished,
      failed,
      durationMs: totalDurationMs,
      resources: snapshotResult.resources,
    }

    safeLog('[lifecycle] quit-end', {
      totalDurationMs,
      timedOut,
      unfinished,
      failed,
      resources: snapshotResult.resources,
    })
    safeLog('[lifecycle] quit-exit', { code: 0 })
    safeExit()
  }

  return {
    handleBeforeQuit(event: QuitEvent): void {
      event.preventDefault()
      if (started) {
        return
      }
      started = true
      void execute().catch((error: unknown) => {
        safeLog('[lifecycle] quit-error', { errorName: toErrorName(error) })
        safeExit()
      })
    },
    getLastReport(): QuitReport | null {
      return report
    },
  }
}
