import { app, BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions, OpenDialogReturnValue } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm } from 'node:fs/promises'
import * as path from 'node:path'
import type {
  ModelDescriptor,
  ModelEntry,
  ModelExpressionOption,
  ModelImportResult,
  ModelMotionOption,
} from '../shared/ipc'
import { extractArchive } from './archive'
import { normalizeModelPackage } from './modelNormalizer'

/**
 * 模型库（Sprint 9）。
 *
 * 两个来源：
 * 1. <userData>/models：用户导入/手动放入的模型，不需要重新打包；
 * 2. 安装目录 / 项目 public 下的 models：随版本分发的内置模型。
 *
 * 返回给渲染层的一律是 '/models/<相对路径>' 形式的 URL，由 app:// 协议按
 * 「先用户目录、后安装目录」的顺序查找，和 appProtocol.ts 的双根策略保持一致。
 */

const MAX_MODEL_PATH_LENGTH = 1024
const MAX_SCAN_DEPTH = 4
const MAX_SCAN_FILES = 5_000

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function getUserModelsRoot(): string {
  return path.join(app.getPath('userData'), 'models')
}

/**
 * 内置模型可能在三个位置：开发期的 public/models、构建后的 dist/models、
 * 以及 __dirname 相对路径。只返回真实存在的目录，避免每次扫描都做无用功。
 */
export function getBundledModelRoots(): string[] {
  const appPath = app.getAppPath()
  const candidates = [
    path.join(appPath, 'public', 'models'),
    path.join(appPath, 'dist', 'models'),
    path.join(__dirname, '..', 'dist', 'models'),
  ]

  const seen = new Set<string>()
  const roots: string[] = []
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate)
    if (!seen.has(resolved) && existsSync(resolved)) {
      seen.add(resolved)
      roots.push(resolved)
    }
  }
  return roots
}

/** 递归收集文件；跳过隐藏目录（含 .staging）与 __MACOSX */
async function walkModelFiles(root: string, maxDepth: number): Promise<string[]> {
  const files: string[] = []

  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > maxDepth || files.length >= MAX_SCAN_FILES) {
      return
    }
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) {
        return
      }
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === '__MACOSX') {
          continue
        }
        await visit(fullPath, depth + 1)
      } else if (entry.isFile()) {
        files.push(fullPath)
      }
    }
  }

  await visit(root, 0)
  return files
}

function resolveInside(root: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(root)
  const candidate = path.resolve(normalizedRoot, relativePath)
  const relative = path.relative(normalizedRoot, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null
  }
  return candidate
}

/** 用户导入的模型用 app:// 绝对地址：开发环境页面来自 Vite 的 http 源，相对 /models 会 404 */
function toUserModelUrl(relativeUrl: string): string {
  return `app://local${relativeUrl}`
}

/**
 * 把 URL 形式的模型路径还原成磁盘文件；只允许落在两个白名单根内。
 *
 * 接受两种形式：
 * - '/models/…'（内置模型、旧存档）
 * - 'app://local/models/…'（用户导入模型，开发/生产都能工作）
 */
function resolveModelFile(rawPath: string): string | null {
  if (rawPath.length === 0 || rawPath.length > MAX_MODEL_PATH_LENGTH) {
    return null
  }

  let pathname = rawPath
  if (rawPath.startsWith('app://')) {
    try {
      pathname = new URL(rawPath).pathname
    } catch {
      return null
    }
  }

  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded.startsWith('/models/')) {
    return null
  }

  const relativePath = decoded.slice('/models/'.length).replace(/\\/g, '/')
  if (relativePath.length === 0 || relativePath.includes('\0')) {
    return null
  }

  const roots = [getUserModelsRoot(), ...getBundledModelRoots()]
  for (const root of roots) {
    const candidate = resolveInside(root, relativePath)
    if (candidate !== null && existsSync(candidate)) {
      return candidate
    }
  }
  return null
}

export type ModelPathCheckState = 'ready' | 'missing' | 'unreadable' | 'remote' | 'error'

export interface ModelPathCheck {
  state: ModelPathCheckState
  /** 可展示的本地路径（不返回 http(s) URL；app:// 形式会被还原成 URL pathname） */
  path: string
}

function displayModelPath(rawPath: string): string {
  if (!rawPath.startsWith('app://')) {
    return rawPath
  }
  try {
    return decodeURIComponent(new URL(rawPath).pathname)
  } catch {
    return rawPath
  }
}

/**
 * 只读：检查当前配置的 Live2D 模型入口是否存在且可读。
 * 远端 http(s) 模型不在离线检查范围内，返回 remote；不主动联网。
 */
export async function inspectModelPath(rawPath: string): Promise<ModelPathCheck> {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) {
    return { state: 'missing', path: '' }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { state: 'remote', path: '' }
  }
  if (trimmed.length > MAX_MODEL_PATH_LENGTH) {
    return { state: 'missing', path: displayModelPath(trimmed) }
  }

  let resolved: string | null
  try {
    resolved = resolveModelFile(trimmed)
  } catch {
    return { state: 'error', path: displayModelPath(trimmed) }
  }
  if (resolved === null) {
    return { state: 'missing', path: displayModelPath(trimmed) }
  }

  try {
    await readFile(resolved)
    return { state: 'ready', path: resolved }
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { state: 'missing', path: displayModelPath(trimmed) }
    }
    return { state: 'unreadable', path: displayModelPath(resolved) }
  }
}

/** 展示名优先取导入时写入的 model.meta.json，其次用去掉扩展名的文件名 */
async function readDisplayName(manifestPath: string, fallback: string): Promise<string> {
  try {
    const metaRaw = await readFile(path.join(path.dirname(manifestPath), 'model.meta.json'), 'utf8')
    const meta = asRecord(JSON.parse(metaRaw))
    const displayName = meta === null ? null : asString(meta['displayName'])
    if (displayName !== null && displayName.trim().length > 0) {
      return displayName.trim()
    }
  } catch {
    // 没有元数据文件是正常情况（内置模型、手动放入的模型）
  }
  return fallback
}

export async function listModels(): Promise<ModelEntry[]> {
  const entries: ModelEntry[] = []

  async function collect(root: string, source: ModelEntry['source']): Promise<void> {
    if (!existsSync(root)) {
      return
    }
    const files = await walkModelFiles(root, MAX_SCAN_DEPTH)
    for (const filePath of files) {
      if (!filePath.toLowerCase().endsWith('.model3.json')) {
        continue
      }
      const relative = path.relative(root, filePath).split(path.sep).join('/')
      const fallbackName = path.basename(filePath).replace(/\.model3\.json$/i, '')
      const name = await readDisplayName(filePath, fallbackName)
      const relativeUrl = `/models/${relative}`
      entries.push({
        path: source === 'user' ? toUserModelUrl(relativeUrl) : relativeUrl,
        name: name.length > 0 ? name : relative,
        source,
      })
    }
  }

  try {
    await collect(getUserModelsRoot(), 'user')
    for (const root of getBundledModelRoots()) {
      await collect(root, 'bundled')
    }
  } catch (error: unknown) {
    console.error('[modelLibrary] 扫描模型失败:', toMessage(error))
    return entries
  }

  const seen = new Set<string>()
  return entries
    .filter((entry) => {
      if (seen.has(entry.path)) {
        return false
      }
      seen.add(entry.path)
      return true
    })
    .sort((left, right) => {
      if (left.source !== right.source) {
        return left.source === 'user' ? -1 : 1
      }
      return left.name.localeCompare(right.name, 'zh-CN')
    })
}

/** 从清单里拍平动作：group + 组内序号 + 文件相对路径 */
function collectManifestMotions(manifest: Record<string, unknown>): ModelMotionOption[] {
  const refs = asRecord(manifest['FileReferences'])
  const motionsRaw = refs === null ? null : asRecord(refs['Motions'])
  if (motionsRaw === null) {
    return []
  }

  const motions: ModelMotionOption[] = []
  for (const [group, list] of Object.entries(motionsRaw)) {
    if (!Array.isArray(list)) {
      continue
    }
    list.forEach((item, index) => {
      const entry = asRecord(item)
      const file = entry === null ? null : asString(entry['File'])
      if (file !== null && file.trim().length > 0) {
        motions.push({ group, index, file })
      }
    })
  }
  return motions
}

function collectManifestHitAreas(manifest: Record<string, unknown>): string[] {
  const list = manifest['HitAreas']
  if (!Array.isArray(list)) {
    return []
  }

  const names: string[] = []
  for (const item of list) {
    const name = typeof item === 'string' ? item : asString(asRecord(item)?.['Name'])
    if (name !== null && name.trim().length > 0) {
      names.push(name.trim())
    }
  }
  return [...new Set(names)]
}

function collectManifestExpressions(manifest: Record<string, unknown>): ModelExpressionOption[] {
  const refs = asRecord(manifest['FileReferences'])
  const list = refs === null ? [] : refs['Expressions']
  if (!Array.isArray(list)) {
    return []
  }

  const expressions: ModelExpressionOption[] = []
  for (const item of list) {
    const entry = asRecord(item)
    if (entry === null) {
      continue
    }
    const file = asString(entry['File'])
    const name = asString(entry['Name'])
    if (file !== null && name !== null && name.trim().length > 0) {
      expressions.push({ name: name.trim(), file })
    }
  }
  return expressions
}

/**
 * 读取模型真实动作 / 表情。
 *
 * 对「清单里没写 Motions / Expressions」的散装模型（内置 Blue cat 就是），
 * 这里直接扫目录把 .motion3.json / .exp3.json 找出来 —— 设置面板因此也能给
 * 这类模型提供下拉框，渲染层再用同一份结果补进清单。
 */
export async function describeModel(rawPath: string): Promise<ModelDescriptor | null> {
  const manifestPath = resolveModelFile(rawPath)
  if (manifestPath === null) {
    return null
  }

  let manifest: Record<string, unknown> | null
  try {
    manifest = asRecord(JSON.parse(await readFile(manifestPath, 'utf8')))
  } catch (error: unknown) {
    console.warn('[modelLibrary] 模型清单读取失败:', toMessage(error))
    return null
  }
  if (manifest === null) {
    return null
  }

  const manifestMotions = collectManifestMotions(manifest)
  const manifestExpressions = collectManifestExpressions(manifest)
  const hitAreas = collectManifestHitAreas(manifest)

  let motions = manifestMotions
  let expressions = manifestExpressions

  if (motions.length === 0 || expressions.length === 0) {
    const modelDir = path.dirname(manifestPath)
    const files = await walkModelFiles(modelDir, 2)
    const looseMotions: ModelMotionOption[] = []
    const looseExpressions: ModelExpressionOption[] = []

    for (const filePath of files) {
      const lower = filePath.toLowerCase()
      const relative = path.relative(modelDir, filePath).split(path.sep).join('/')
      if (lower.endsWith('.motion3.json')) {
        looseMotions.push({ group: 'Idle', index: looseMotions.length, file: relative })
      }
      if (lower.endsWith('.exp3.json')) {
        looseExpressions.push({
          name: path.basename(filePath).replace(/\.exp3\.json$/i, ''),
          file: relative,
        })
      }
    }

    if (motions.length === 0) {
      motions = looseMotions
    }
    if (expressions.length === 0) {
      expressions = looseExpressions
    }
  }

  return {
    path: rawPath,
    motions,
    expressions,
    hitAreas,
    manifestMotions: manifestMotions.length > 0,
    manifestExpressions: manifestExpressions.length > 0,
  }
}

/**
 * 一键导入：选包 → 解压到 staging → 净化 → 落到 userData/models → 清理 staging。
 * staging 放在 models 目录下的隐藏目录，同一磁盘分区，copyFile 才是纯拷贝而不是跨盘搬运。
 */
export async function importModelArchive(parent: BrowserWindow | null): Promise<ModelImportResult> {
  const options: OpenDialogOptions = {
    title: '导入 Live2D 模型（.zip / .rar）',
    properties: ['openFile'],
    filters: [
      { name: 'Live2D 模型包', extensions: ['zip', 'rar'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  }

  let result: OpenDialogReturnValue
  try {
    result =
      parent === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
  } catch (error: unknown) {
    return { ok: false, message: `打开文件对话框失败：${toMessage(error)}` }
  }

  if (result.canceled || result.filePaths.length === 0) {
    return { ok: true, canceled: true, message: '已取消导入' }
  }

  const archivePath = result.filePaths[0]
  const modelsRoot = getUserModelsRoot()
  const stagingDir = path.join(modelsRoot, '.staging', randomUUID())

  try {
    await mkdir(stagingDir, { recursive: true })
    const extracted = await extractArchive(archivePath, stagingDir)

    const outcome = await normalizeModelPackage({
      stagingDir,
      modelsRoot,
      preferredName: path.basename(archivePath, path.extname(archivePath)),
      sourceLabel: path.basename(archivePath),
    })

    const warnings = [...outcome.warnings]
    if (extracted.skipped.length > 0) {
      warnings.push(`已跳过 ${String(extracted.skipped.length)} 个危险条目`)
    }

    if (!outcome.ok) {
      return { ok: false, message: outcome.error, warnings }
    }

    console.info(
      `[modelLibrary] 导入完成：${outcome.displayName}（贴图 ${String(outcome.stats.textures)} / ` +
        `动作 ${String(outcome.stats.motions)} / 表情 ${String(outcome.stats.expressions)}）`,
    )

    return {
      ok: true,
      message:
        `已导入「${outcome.displayName}」：` +
        `${String(outcome.stats.textures)} 张贴图、` +
        `${String(outcome.stats.motionGroups)} 组动作、` +
        `${String(outcome.stats.expressions)} 个表情`,
      model: {
        path: toUserModelUrl(outcome.relativeUrl),
        name: outcome.displayName,
        source: 'user',
      },
      warnings,
    }
  } catch (error: unknown) {
    return { ok: false, message: `导入失败：${toMessage(error)}` }
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
