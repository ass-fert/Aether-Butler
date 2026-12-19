import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => {
  const logMessages: string[] = []
  return {
    userDataDir: '',
    browserWindowCalls: 0,
    logMessages,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    log: {
      info: (...args: unknown[]): void => {
        logMessages.push(args.map((arg) => String(arg)).join(' '))
      },
      warn: (...args: unknown[]): void => {
        logMessages.push(args.map((arg) => String(arg)).join(' '))
      },
      error: (...args: unknown[]): void => {
        logMessages.push(args.map((arg) => String(arg)).join(' '))
      },
    },
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: (_name: string): string => hoisted.userDataDir,
    getVersion: (): string => 'test-version',
  },
  BrowserWindow: {
    getAllWindows: (): unknown[] => {
      hoisted.browserWindowCalls += 1
      return []
    },
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown): void => {
      hoisted.handlers.set(channel, handler)
    },
  },
  shell: {
    openPath: async (_filePath: string): Promise<string> => '',
  },
}))

vi.mock('electron-log/main', () => ({
  default: hoisted.log,
}))

type PluginsModule = typeof import('../../electron/plugins')

const tempDirs: string[] = []
const loadedModules: PluginsModule[] = []

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: (() => void) | null = null
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return {
    promise,
    resolve: () => {
      resolve?.()
    },
  }
}

async function importPlugins(): Promise<PluginsModule> {
  const module = await import('../../electron/plugins')
  loadedModules.push(module)
  return module
}

async function writePlugin(file: string, source: string): Promise<void> {
  await writeFile(path.join(hoisted.userDataDir, 'plugins', file), source, 'utf8')
}

beforeEach(async () => {
  hoisted.userDataDir = await mkdtemp(path.join(tmpdir(), 'butler-plugin-runtime-'))
  tempDirs.push(hoisted.userDataDir)
  hoisted.browserWindowCalls = 0
  hoisted.logMessages.length = 0
  hoisted.handlers.clear()
  vi.resetModules()
  await mkdir(path.join(hoisted.userDataDir, 'plugins'), { recursive: true })
})

afterEach(async () => {
  for (const module of loadedModules.splice(0)) {
    await module.disposePlugins()
  }
  const dirs = tempDirs.splice(0)
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { recursive: true, force: true })
    }),
  )
})

describe('插件运行时启停与清理', () => {
  it('禁用后不参与 dispatch、清空定时器，并保留展示元数据', async () => {
    await writePlugin(
      'timer.js',
      [
        'let ticks = 0',
        'setInterval(() => { ticks += 1 }, 1000)',
        'module.exports = {',
        "  name: 'TimerPlugin',",
        "  onUserInput: () => ({ text: 'ticks:' + ticks }),",
        '}',
      ].join('\n'),
    )
    const plugins = await importPlugins()
    const before = await plugins.listPlugins()
    expect(before.plugins).toHaveLength(1)
    expect(before.plugins[0]).toMatchObject({
      file: 'timer.js',
      name: 'TimerPlugin',
      enabled: true,
      timerCount: 1,
      error: null,
    })

    const activeDispatch = await plugins.dispatchPluginEvent('onUserInput', {})
    expect(activeDispatch.results).toHaveLength(1)
    expect(activeDispatch.errors).toEqual([])

    const toggled = await plugins.setPluginEnabled('timer.js', false)
    expect(toggled.ok).toBe(true)
    const disabled = toggled.list.plugins[0]
    expect(disabled).toMatchObject({
      file: 'timer.js',
      name: 'TimerPlugin',
      enabled: false,
      hooks: [],
      error: null,
      timerCount: 0,
    })
    expect(disabled?.lastLoadedAt).not.toBeNull()

    const disabledDispatch = await plugins.dispatchPluginEvent('onUserInput', {})
    expect(disabledDispatch).toEqual({ results: [], errors: [] })
    expect(plugins.getPluginRuntimeState()).toMatchObject({
      loadedCount: 1,
      enabledCount: 0,
      timerCount: 0,
    })
  })

  it('禁用时丢弃在途 hook 结果，并停止 emit / 日志副作用', async () => {
    const started = createDeferred()
    const gate = createDeferred()
    const late = createDeferred()
    await writePlugin(
      'slow.js',
      [
        'module.exports = {',
        "  name: 'SlowPlugin',",
        '  onUserInput: async (data, api) => {',
        '    data.started()',
        '    await data.gate',
        "    console.log('late-console-should-not-appear')",
        "    api.log('late-log-should-not-appear')",
        "    api.emit('late-event', {})",
        '    data.late()',
        "    return { text: 'late-result-should-not-appear' }",
        '  },',
        '}',
      ].join('\n'),
    )
    const plugins = await importPlugins()
    await plugins.listPlugins()

    const dispatchPromise = plugins.dispatchPluginEvent('onUserInput', {
      started: started.resolve,
      gate: gate.promise,
      late: late.resolve,
    })
    await started.promise

    const toggled = await plugins.setPluginEnabled('slow.js', false)
    expect(toggled.ok).toBe(true)
    await expect(dispatchPromise).resolves.toEqual({ results: [], errors: [] })

    gate.resolve()
    await late.promise
    await Promise.resolve()

    expect(
      hoisted.logMessages.some((message) =>
        message.includes('late-log-should-not-appear'),
      ),
    ).toBe(false)
    expect(
      hoisted.logMessages.some((message) =>
        message.includes('late-console-should-not-appear'),
      ),
    ).toBe(false)
    expect(hoisted.browserWindowCalls).toBe(0)
    expect(
      hoisted.logMessages.some((message) =>
        message.includes('结果已丢弃（插件已禁用）'),
      ),
    ).toBe(true)
  })

  it('全新进程中的禁用插件不执行代码，保持文件名字段且可重新启用', async () => {
    await writeFile(
      path.join(hoisted.userDataDir, 'plugins-state.json'),
      JSON.stringify({
        version: 1,
        plugins: { 'disabled.js': { enabled: false } },
      }),
      'utf8',
    )
    await writePlugin(
      'disabled.js',
      [
        'setInterval(() => {}, 1000)',
        'module.exports = {',
        "  name: 'ShouldNotLoad',",
        "  onUserInput: () => ({ text: 'loaded' }),",
        '}',
      ].join('\n'),
    )
    const plugins = await importPlugins()
    const list = await plugins.listPlugins()
    expect(list.plugins).toHaveLength(1)
    expect(list.plugins[0]).toMatchObject({
      file: 'disabled.js',
      name: 'disabled.js',
      hooks: [],
      error: null,
      enabled: false,
      lastLoadedAt: null,
      timerCount: 0,
    })
    expect(await plugins.dispatchPluginEvent('onUserInput', {})).toEqual({
      results: [],
      errors: [],
    })
    expect(plugins.getPluginRuntimeState()).toMatchObject({
      loadedCount: 1,
      enabledCount: 0,
      timerCount: 0,
    })

    const enabled = await plugins.setPluginEnabled('disabled.js', true)
    expect(enabled.ok).toBe(true)
    expect(enabled.list.plugins[0]).toMatchObject({
      file: 'disabled.js',
      name: 'ShouldNotLoad',
      enabled: true,
      hooks: ['onUserInput'],
      error: null,
      timerCount: 1,
    })
    expect(enabled.list.plugins[0]?.lastLoadedAt).not.toBeNull()
  })

  it('disposePlugins 清理资源、阻塞新加载且不重复恢复', async () => {
    await writePlugin(
      'dispose.js',
      [
        'setInterval(() => {}, 1000)',
        'module.exports = {',
        "  name: 'DisposePlugin',",
        "  onUserInput: () => ({ text: 'ok' }),",
        '}',
      ].join('\n'),
    )
    const plugins = await importPlugins()
    await plugins.listPlugins()
    expect(plugins.getPluginRuntimeState().timerCount).toBe(1)

    await plugins.disposePlugins()

    expect(plugins.getPluginRuntimeState()).toEqual({
      shuttingDown: true,
      loadedCount: 0,
      enabledCount: 0,
      timerCount: 0,
    })
    expect(await plugins.listPlugins()).toEqual({
      dir: path.join(hoisted.userDataDir, 'plugins'),
      plugins: [],
    })
    expect(await plugins.dispatchPluginEvent('onUserInput', {})).toEqual({
      results: [],
      errors: [],
    })
    const toggled = await plugins.setPluginEnabled('dispose.js', false)
    expect(toggled.ok).toBe(false)
  })
})
