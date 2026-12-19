import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PLUGIN_STATE_FILE_NAME,
  PLUGIN_STATE_VERSION,
  createEmptyPluginState,
  isPluginEnabled,
  normalizePluginState,
  pluginStatePath,
  readPluginState,
  setPluginEnabledState,
  writePluginState,
  type PluginState,
} from '../../electron/pluginState'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'butler-plugin-state-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  const dirs = tempDirs.splice(0)
  await Promise.all(
    dirs.map(async (dir) => {
      await rm(dir, { recursive: true, force: true })
    }),
  )
})

describe('插件启用状态存储', () => {
  it('文件不存在时返回空状态，插件默认启用', async () => {
    const dir = await makeTempDir()
    const state = await readPluginState(pluginStatePath(dir))

    expect(state).toEqual({ version: PLUGIN_STATE_VERSION, plugins: {} })
    expect(isPluginEnabled(state, 'weather.js')).toBe(true)
  })

  it('写入后可按原样读回，且不留下临时文件', async () => {
    const dir = await makeTempDir()
    const filePath = pluginStatePath(dir)
    const state: PluginState = {
      version: PLUGIN_STATE_VERSION,
      plugins: {
        'weather.js': { enabled: false },
        'helper.cjs': { enabled: true },
      },
    }

    await writePluginState(filePath, state)
    const restored = await readPluginState(filePath)

    expect(restored).toEqual(state)
    expect(isPluginEnabled(restored, 'weather.js')).toBe(false)
    expect(isPluginEnabled(restored, 'helper.cjs')).toBe(true)
    expect(await readdir(dir)).toEqual([PLUGIN_STATE_FILE_NAME])
  })

  it('非法 JSON、版本或字段回落到默认启用', async () => {
    const dir = await makeTempDir()
    const filePath = pluginStatePath(dir)
    await writeFile(filePath, '{not-json', 'utf8')
    expect(await readPluginState(filePath)).toEqual(createEmptyPluginState())

    const normalized = normalizePluginState({
      version: 2,
      plugins: { 'weather.js': { enabled: false } },
    })
    expect(normalized).toEqual(createEmptyPluginState())

    const mixed = normalizePluginState({
      version: PLUGIN_STATE_VERSION,
      plugins: {
        'ok.js': { enabled: false },
        'also.cjs': { enabled: true },
        'bad-value.js': { enabled: 'maybe' },
        'bad-entry.js': null,
        '../escape.js': { enabled: false },
        'readme.txt': { enabled: false },
      },
    })
    expect(mixed.plugins).toEqual({
      'ok.js': { enabled: false },
      'also.cjs': { enabled: true },
    })
    expect(isPluginEnabled(mixed, 'bad-value.js')).toBe(true)
  })

  it('更新单个插件状态不修改原对象，非法文件名不写入', () => {
    const original = createEmptyPluginState()
    const disabled = setPluginEnabledState(original, 'weather.js', false)
    const enabled = setPluginEnabledState(disabled, 'weather.js', true)

    expect(original.plugins).toEqual({})
    expect(disabled.plugins['weather.js']).toEqual({ enabled: false })
    expect(enabled.plugins['weather.js']).toEqual({ enabled: true })
    expect(setPluginEnabledState(disabled, '../escape.js', false)).toBe(disabled)
  })
})
