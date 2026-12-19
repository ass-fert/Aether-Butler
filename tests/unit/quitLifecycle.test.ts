import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_QUIT_TIMEOUT_MS,
  MAX_QUIT_TIMEOUT_MS,
  MIN_QUIT_TIMEOUT_MS,
  createQuitController,
  resolveDebugHangModule,
  resolveQuitTimeoutMs,
  runDisposeWithTimeout,
  type DisposePhase,
  type QuitReport,
} from '../../electron/quitLifecycle'

const waitForExit = async (
  exit: ReturnType<typeof vi.fn<(code: number) => void>>,
): Promise<void> => {
  await vi.waitFor(() => {
    expect(exit).toHaveBeenCalledWith(0)
  })
}

describe('runDisposeWithTimeout', () => {
  it('全部完成时记录 completed 与耗时', async () => {
    const first = vi.fn<() => void>()
    const result = await runDisposeWithTimeout(
      [
        { name: 'sync-task', run: first },
        {
          name: 'async-task',
          run: async () => {
            await Promise.resolve()
          },
        },
      ],
      100,
    )

    expect(first).toHaveBeenCalledTimes(1)
    expect(result.results.map((item) => item.status)).toEqual([
      'completed',
      'completed',
    ])
    expect(result.timedOut).toBe(false)
    expect(result.unfinished).toEqual([])
    expect(result.failed).toEqual([])
  })

  it('同步抛错与异步 reject 分别记为 failed，其他任务继续完成', async () => {
    const result = await runDisposeWithTimeout(
      [
        {
          name: 'sync-failure',
          run: () => {
            throw new TypeError('secret-token-should-not-leak')
          },
        },
        {
          name: 'async-failure',
          run: async () => {
            throw new Error('another-secret')
          },
        },
        { name: 'ok', run: () => undefined },
      ],
      100,
    )

    expect(result.results.map((item) => [item.name, item.status])).toEqual([
      ['sync-failure', 'failed'],
      ['async-failure', 'failed'],
      ['ok', 'completed'],
    ])
    expect(result.results[0]?.errorName).toBe('TypeError')
    expect(result.results[1]?.errorName).toBe('Error')
    expect(result.failed).toEqual(['sync-failure', 'async-failure'])
    expect(result.timedOut).toBe(false)
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  it('挂起任务触发独立超时，不等待迟到结果', async () => {
    const result = await runDisposeWithTimeout(
      [
        {
          name: 'hung',
          run: () => new Promise<void>(() => undefined),
        },
        { name: 'fast', run: () => undefined },
      ],
      20,
    )

    expect(result.results.map((item) => [item.name, item.status])).toEqual([
      ['hung', 'timed_out'],
      ['fast', 'completed'],
    ])
    expect(result.timedOut).toBe(true)
    expect(result.unfinished).toEqual(['hung'])
  })
})

describe('退出配置解析', () => {
  it('默认 4 秒，环境变量限制在 3–5 秒', () => {
    expect(resolveQuitTimeoutMs({})).toBe(DEFAULT_QUIT_TIMEOUT_MS)
    expect(resolveQuitTimeoutMs({ BUTLER_QUIT_TIMEOUT_MS: '3500' })).toBe(3500)
    expect(resolveQuitTimeoutMs({ BUTLER_QUIT_TIMEOUT_MS: '100' })).toBe(MIN_QUIT_TIMEOUT_MS)
    expect(resolveQuitTimeoutMs({ BUTLER_QUIT_TIMEOUT_MS: '9000' })).toBe(MAX_QUIT_TIMEOUT_MS)
    expect(resolveQuitTimeoutMs({ BUTLER_QUIT_TIMEOUT_MS: 'not-a-number' })).toBe(
      DEFAULT_QUIT_TIMEOUT_MS,
    )
  })

  it('调试挂起模块仅读取显式环境变量', () => {
    expect(resolveDebugHangModule({})).toBeNull()
    expect(resolveDebugHangModule({ BUTLER_DEBUG_HANG_DISPOSE: '   ' })).toBeNull()
    expect(resolveDebugHangModule({ BUTLER_DEBUG_HANG_DISPOSE: ' plugins ' })).toBe(
      'plugins',
    )
  })
})

describe('before-quit 控制器', () => {
  it('全部成功时退出码为 0、幂等且日志完整', async () => {
    const logs: Array<{ message: string; fields: Record<string, unknown> }> = []
    const exit = vi.fn<(code: number) => void>()
    const task = vi.fn<() => void>()
    const phases: DisposePhase[] = [
      {
        name: 'stop',
        tasks: [{ name: 'task-a', run: task }],
      },
    ]
    const controller = createQuitController({
      phases,
      timeoutMs: 200,
      exit,
      log: (message, fields) => {
        logs.push({ message, fields })
      },
      snapshot: () => ({ heartbeatActive: false, pluginTimers: 0, port: null }),
    })
    const preventDefault = vi.fn<() => void>()

    controller.handleBeforeQuit({ preventDefault })
    controller.handleBeforeQuit({ preventDefault })
    await waitForExit(exit)

    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(task).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledTimes(1)
    expect(logs.map((entry) => entry.message)).toEqual([
      '[lifecycle] quit-start',
      '[lifecycle] quit-task',
      '[lifecycle] quit-end',
      '[lifecycle] quit-exit',
    ])
    const taskLog = logs.find((entry) => entry.message === '[lifecycle] quit-task')
    expect(taskLog?.fields['status']).toBe('completed')
    const endLog = logs.find((entry) => entry.message === '[lifecycle] quit-end')
    expect(endLog?.fields['timedOut']).toBe(false)
    expect(endLog?.fields['resources']).toEqual({
      heartbeatActive: false,
      pluginTimers: 0,
      port: null,
    })

    const report: QuitReport | null = controller.getLastReport()
    expect(report?.timedOut).toBe(false)
    expect(report?.unfinished).toEqual([])
    expect(report?.failed).toEqual([])
  })

  it('任务失败仍退出，日志和报告只记录错误类型名', async () => {
    const logs: Array<{ message: string; fields: Record<string, unknown> }> = []
    const exit = vi.fn<(code: number) => void>()
    const phases: DisposePhase[] = [
      {
        name: 'stop',
        tasks: [
          {
            name: 'broken',
            run: () => {
              throw new RangeError('secret-message')
            },
          },
          { name: 'ok', run: () => undefined },
        ],
      },
    ]
    const controller = createQuitController({
      phases,
      timeoutMs: 200,
      exit,
      log: (message, fields) => {
        logs.push({ message, fields })
      },
    })

    controller.handleBeforeQuit({ preventDefault: vi.fn<() => void>() })
    await waitForExit(exit)

    const failedLog = logs.find(
      (entry) =>
        entry.message === '[lifecycle] quit-task' && entry.fields['module'] === 'broken',
    )
    expect(failedLog?.fields['status']).toBe('failed')
    expect(failedLog?.fields['errorName']).toBe('RangeError')
    expect(JSON.stringify(logs)).not.toContain('secret-message')
    const report = controller.getLastReport()
    expect(report?.failed).toEqual(['broken'])
    expect(report?.unfinished).toEqual([])
    expect(report?.timedOut).toBe(false)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('调试挂起任务耗尽总预算，后续阶段标记 skipped 且日志列出未完成模块', async () => {
    const logs: Array<{ message: string; fields: Record<string, unknown> }> = []
    const exit = vi.fn<(code: number) => void>()
    const neverCalled = vi.fn<() => void>()
    const phases: DisposePhase[] = [
      {
        name: 'stop',
        tasks: [
          {
            name: 'hung',
            run: neverCalled,
          },
          { name: 'quick', run: () => undefined },
        ],
      },
      {
        name: 'network',
        tasks: [{ name: 'later', run: () => undefined }],
      },
    ]
    const controller = createQuitController({
      phases,
      timeoutMs: 25,
      exit,
      log: (message, fields) => {
        logs.push({ message, fields })
      },
      debugHangModule: 'hung',
    })

    controller.handleBeforeQuit({ preventDefault: vi.fn<() => void>() })
    await waitForExit(exit)

    expect(neverCalled).not.toHaveBeenCalled()
    const report = controller.getLastReport()
    expect(report?.timedOut).toBe(true)
    expect(report?.unfinished).toEqual(['hung', 'later'])
    expect(
      report?.results.map((result) => [result.name, result.status]),
    ).toEqual([
      ['hung', 'timed_out'],
      ['quick', 'completed'],
      ['later', 'skipped'],
    ])
    const skippedLog = logs.find(
      (entry) =>
        entry.message === '[lifecycle] quit-task' &&
        entry.fields['module'] === 'later',
    )
    expect(skippedLog?.fields['status']).toBe('skipped')
    expect(exit).toHaveBeenCalledTimes(1)
  })
})
