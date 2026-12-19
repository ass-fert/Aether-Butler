import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'

/**
 * 插件启用状态持久化（Batch D）。
 *
 * 文件位于 userData/plugins-state.json。key 使用插件文件名（含扩展名），
 * 这样禁用插件时无需执行插件代码即可读取状态；文件重命名后回到默认启用。
 */

export const PLUGIN_STATE_FILE_NAME = 'plugins-state.json'
export const PLUGIN_STATE_VERSION = 1

export interface PluginEnabledEntry {
  enabled: boolean
}

export interface PluginState {
  version: 1
  plugins: Record<string, PluginEnabledEntry>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 只接受可安全作为状态 key 的文件名；禁止路径分隔符和空目录项。 */
export function isValidPluginFileName(file: string): boolean {
  if (file.length === 0 || file.length > 200) {
    return false
  }
  if (file === '.' || file === '..') {
    return false
  }
  if (file.includes('/') || file.includes('\\')) {
    return false
  }
  return /\.(js|cjs)$/i.test(file)
}

export function createEmptyPluginState(): PluginState {
  return { version: PLUGIN_STATE_VERSION, plugins: {} }
}

/** 非法版本、非法条目、非对象一律忽略；缺失条目默认启用。 */
export function normalizePluginState(raw: unknown): PluginState {
  if (
    !isRecord(raw) ||
    raw['version'] !== PLUGIN_STATE_VERSION ||
    !isRecord(raw['plugins'])
  ) {
    return createEmptyPluginState()
  }

  const plugins: Record<string, PluginEnabledEntry> = {}
  for (const [file, entry] of Object.entries(raw['plugins'])) {
    if (!isValidPluginFileName(file) || !isRecord(entry)) {
      continue
    }
    if (typeof entry['enabled'] !== 'boolean') {
      continue
    }
    plugins[file] = { enabled: entry['enabled'] }
  }
  return { version: PLUGIN_STATE_VERSION, plugins }
}

export function isPluginEnabled(state: PluginState, file: string): boolean {
  return state.plugins[file]?.enabled ?? true
}

export function setPluginEnabledState(
  state: PluginState,
  file: string,
  enabled: boolean,
): PluginState {
  if (!isValidPluginFileName(file)) {
    return state
  }
  return {
    version: PLUGIN_STATE_VERSION,
    plugins: {
      ...state.plugins,
      [file]: { enabled },
    },
  }
}

export function pluginStatePath(userDataDir: string): string {
  return path.join(userDataDir, PLUGIN_STATE_FILE_NAME)
}

export async function readPluginState(filePath: string): Promise<PluginState> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return normalizePluginState(parsed)
  } catch {
    return createEmptyPluginState()
  }
}

/**
 * 先写同目录临时文件再 rename；临时文件写失败不会破坏已有状态。
 */
export async function writePluginState(
  filePath: string,
  state: PluginState,
): Promise<void> {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${String(process.pid)}.${randomUUID()}.tmp`,
  )
  const payload = `${JSON.stringify(normalizePluginState(state), null, 2)}\n`
  try {
    await writeFile(tempPath, payload, 'utf8')
    await rename(tempPath, filePath)
  } catch (error: unknown) {
    try {
      await rm(tempPath, { force: true })
    } catch {
      // 清理临时文件失败不覆盖原始写入错误
    }
    throw error
  }
}
