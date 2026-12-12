import { copyFile, mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import * as path from 'node:path'

/**
 * 模型包「强制净化」（Sprint 9）。
 *
 * 目标：不管用户丢进来的是多乱的包（中文名、空格、深层目录、贴图散落、动作没写进清单），
 * 导入后都统一成下面这套可预测的结构：
 *
 *   <userData>/models/<slug>/
 *     model.model3.json       ← 清单固定名，内部引用全部指向 ASCII 相对路径
 *     model.moc3              ← 固定名，避免中文/空格进 URL
 *     textures/texture_00.png …
 *     motions/<组名>/00_motion.motion3.json
 *     expressions/exp_00.exp3.json
 *     sounds/sound_00.wav
 *     model.meta.json         ← 原始展示名等元数据
 *
 * 这么做同时解决三件事：
 * 1. app:// 协议下的中文/空格路径编码问题（净化后路径全 ASCII）；
 * 2. 打包者把 model3.json 放在奇怪层级、贴图引用大小写不一致；
 * 3. 散装动作/表情（清单里没写）在导入时自动登记，否则换个模型 AI 就「只会站着」。
 *
 * 本文件刻意不依赖 Electron：纯 fs/path，方便用 Node 直接跑端到端测试。
 */

const MAX_SCAN_FILES = 20_000
const MAX_SCAN_DEPTH = 8
const MAX_DISPLAY_NAME = 80

export interface NormalizeInput {
  /** 解压出来的临时目录（只读，不会被修改） */
  stagingDir: string
  /** 目标根目录：<userData>/models */
  modelsRoot: string
  /** 压缩包名（不含扩展名），用于兜底展示名 */
  preferredName: string
  /** 来源描述，写进 model.meta.json，便于排查「这个模型哪来的」 */
  sourceLabel: string
}

export interface NormalizeStats {
  textures: number
  motionGroups: number
  motions: number
  expressions: number
}

export interface NormalizeSuccess {
  ok: true
  modelDir: string
  /** '/models/<slug>/model.model3.json' */
  relativeUrl: string
  displayName: string
  stats: NormalizeStats
  warnings: string[]
}

export interface NormalizeFailure {
  ok: false
  error: string
  warnings: string[]
}

export type NormalizeOutcome = NormalizeSuccess | NormalizeFailure

interface ModelCandidate {
  manifestPath: string
  baseDir: string
  depth: number
  score: number
}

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

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

async function isFileAsync(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.isFile()
  } catch {
    return false
  }
}

/** candidate 是否在 root 之内（用于把清单引用锁死在解压目录里） */
function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function walkFiles(root: string): Promise<string[]> {
  const files: string[] = []

  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > MAX_SCAN_DEPTH || files.length >= MAX_SCAN_FILES) {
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
        // __MACOSX / .DS_Store 之类的垃圾目录直接跳过
        if (entry.name === '__MACOSX' || entry.name.startsWith('.')) {
          continue
        }
        await visit(fullPath, depth + 1)
      } else if (entry.isFile()) {
        files.push(fullPath)
      }
      // 符号链接既不进也不读：避免环路与越界
    }
  }

  await visit(root, 0)
  return files
}

/** 收集所有 .model3.json，按「贴图/动作/表情数量」打分，选内容最完整的一个 */
async function findModelCandidates(stagingDir: string): Promise<ModelCandidate[]> {
  const files = await walkFiles(stagingDir)
  const candidates: ModelCandidate[] = []

  for (const filePath of files) {
    if (!filePath.toLowerCase().endsWith('.model3.json')) {
      continue
    }
    try {
      const manifest = asRecord(JSON.parse(await readFile(filePath, 'utf8')))
      if (manifest === null) {
        continue
      }
      const refs = asRecord(manifest['FileReferences'])
      if (refs === null || asString(refs['Moc']) === null) {
        continue
      }
      const textures = asArray(refs['Textures'])
      const motions = asRecord(refs['Motions'])
      const expressions = asArray(refs['Expressions'])
      const score =
        textures.length * 2 +
        (motions === null ? 0 : Object.keys(motions).length * 3) +
        expressions.length +
        (asString(refs['Physics']) === null ? 0 : 1)

      const relative = path.relative(stagingDir, filePath)
      candidates.push({
        manifestPath: filePath,
        baseDir: path.dirname(filePath),
        depth: relative.split(path.sep).length,
        score,
      })
    } catch {
      // 不是合法 JSON：不是候选，继续找下一个
    }
  }

  candidates.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score
    }
    if (left.depth !== right.depth) {
      return left.depth - right.depth
    }
    return left.manifestPath.length - right.manifestPath.length
  })
  return candidates
}

/** 建立「相对路径小写 → 绝对路径」索引，用于大小写不敏感查找 */
function buildFileIndex(files: string[], baseDir: string): Map<string, string> {
  const index = new Map<string, string>()
  for (const filePath of files) {
    const relative = path.relative(baseDir, filePath).split(path.sep).join('/')
    index.set(relative.toLowerCase(), filePath)
  }
  return index
}

/**
 * 把清单里的引用解析成磁盘上的真实文件。
 *
 * 依次尝试：原样路径 → URL 解码后的路径 → 大小写不敏感索引 →
 * 「全目录里同名文件唯一」兜底。最后一步专治「贴图被挪了目录但文件名没变」。
 *
 * rootDir 是解压出来的 staging 目录：清单里写 `../../Windows/...` 时，
 * 直接 path.resolve 会读出用户机器上的任意文件再复制进模型目录（信息泄露）。
 * 因此这里只接受 rootDir 之内的绝对路径。
 */
async function resolveRef(
  ref: string,
  baseDir: string,
  index: Map<string, string>,
  rootDir: string,
): Promise<string | null> {
  const unified = ref.trim().replace(/\\/g, '/')
  if (unified.length === 0) {
    return null
  }

  const variants = [unified]
  try {
    const decoded = decodeURIComponent(unified)
    if (decoded !== unified) {
      variants.push(decoded)
    }
  } catch {
    // 引用里有非法的 % 序列：按原样处理
  }

  for (const variant of variants) {
    const direct = path.resolve(baseDir, variant)
    if (isInsideRoot(rootDir, direct) && (await isFileAsync(direct))) {
      return direct
    }
    const indexed = index.get(variant.toLowerCase())
    if (indexed !== undefined) {
      return indexed
    }
  }

  const basename = path.basename(variants[variants.length - 1]).toLowerCase()
  let match: string | null = null
  for (const [relative, absolute] of index) {
    if (path.basename(relative) === basename) {
      if (match !== null) {
        // 同名文件不止一个：猜错贴图比导入失败更糟，直接放弃
        return null
      }
      match = absolute
    }
  }
  return match
}

async function copyTo(source: string, destination: string): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true })
  await copyFile(source, destination)
}

function sanitizeExtension(extension: string): string {
  const lowered = extension.toLowerCase()
  return /^\.[a-z0-9]{2,5}$/.test(lowered) ? lowered : '.png'
}

function uniqueName(rawName: string, used: Set<string>, fallback: string): string {
  const base = rawName.trim().length > 0 ? rawName.trim() : fallback
  let candidate = base
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${String(suffix)}`
    suffix += 1
  }
  used.add(candidate.toLowerCase())
  return candidate
}

function slugify(value: string): string {
  const ascii = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  const slug = ascii
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .toLowerCase()
    .slice(0, 48)
  return slug.length > 0 ? slug : 'model'
}

async function allocateModelDir(modelsRoot: string, displayName: string): Promise<string> {
  await mkdir(modelsRoot, { recursive: true })
  const baseSlug = slugify(displayName)
  for (let suffix = 1; suffix <= 99; suffix += 1) {
    const slug = suffix === 1 ? baseSlug : `${baseSlug}-${String(suffix)}`
    const candidate = path.join(modelsRoot, slug)
    if (!existsSync(candidate)) {
      return slug
    }
  }
  return `${baseSlug}-${Date.now().toString(36)}`
}

async function readMagic(filePath: string, length: number): Promise<string> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, 0)
    return buffer.toString('latin1')
  } finally {
    await handle.close()
  }
}

/** 清洗展示名：去掉控制字符，限制长度；空则回退 */
function sanitizeDisplayName(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (cleaned.length === 0) {
    return '导入的模型'
  }
  return cleaned.slice(0, MAX_DISPLAY_NAME)
}

export async function normalizeModelPackage(input: NormalizeInput): Promise<NormalizeOutcome> {
  const warnings: string[] = []
  const rootDir = input.stagingDir

  const candidates = await findModelCandidates(input.stagingDir)
  if (candidates.length === 0) {
    return {
      ok: false,
      error:
        '压缩包里没有找到可用的 .model3.json。' +
        '请确认这是 Cubism 3/4 模型包（而不是 .moc 时代的旧模型，或只放了贴图的素材包）',
      warnings,
    }
  }

  const candidate = candidates[0]
  if (candidates.length > 1) {
    warnings.push(
      `包内有 ${String(candidates.length)} 个模型清单，已选择内容最完整的一个：` +
        path.relative(input.stagingDir, candidate.manifestPath).split(path.sep).join('/'),
    )
  }

  let manifest: Record<string, unknown>
  try {
    manifest = asRecord(JSON.parse(await readFile(candidate.manifestPath, 'utf8'))) ?? {}
  } catch (error: unknown) {
    return { ok: false, error: `模型清单不是合法 JSON：${toMessage(error)}`, warnings }
  }

  const originalRefs = asRecord(manifest['FileReferences'])
  if (originalRefs === null) {
    return { ok: false, error: 'model3.json 缺少 FileReferences 段', warnings }
  }

  const baseDir = candidate.baseDir
  const files = await walkFiles(baseDir)
  const index = buildFileIndex(files, baseDir)

  const baseName = path.basename(baseDir)
  const rawDisplayName =
    path.resolve(baseDir) === path.resolve(input.stagingDir) || baseName.length === 0
      ? input.preferredName
      : baseName
  const displayName = sanitizeDisplayName(rawDisplayName)

  const slug = await allocateModelDir(input.modelsRoot, displayName)
  const targetDir = path.join(input.modelsRoot, slug)

  try {
    await mkdir(targetDir, { recursive: true })
    const refsOut: Record<string, unknown> = { ...originalRefs }

    // ---------- 1. Moc：固定名，且必须真的是 moc3 ----------
    const mocRef = asString(refsOut['Moc'])
    if (mocRef === null) {
      throw new Error('FileReferences.Moc 缺失')
    }
    const mocSource = await resolveRef(mocRef, baseDir, index, rootDir)
    if (mocSource === null) {
      throw new Error(`找不到模型骨架文件：${mocRef}`)
    }
    const magic = await readMagic(mocSource, 4)
    if (magic !== 'MOC3') {
      throw new Error(`Moc 文件不是有效的 .moc3（缺少 MOC3 文件头）：${path.basename(mocSource)}`)
    }
    await copyTo(mocSource, path.join(targetDir, 'model.moc3'))
    refsOut['Moc'] = 'model.moc3'

    // ---------- 2. 贴图：全部收进 textures/ 并重命名 ----------
    const texturesRaw = asArray(refsOut['Textures'])
    const textureDestinations: string[] = []
    const destinationBySource = new Map<string, string>()
    const missingTextures: string[] = []

    for (const item of texturesRaw) {
      const textureRef = asString(item)
      if (textureRef === null) {
        continue
      }
      const source = await resolveRef(textureRef, baseDir, index, rootDir)
      if (source === null) {
        missingTextures.push(textureRef)
        continue
      }

      const existing = destinationBySource.get(source)
      if (existing !== undefined) {
        textureDestinations.push(existing)
        continue
      }

      const extension = sanitizeExtension(path.extname(source))
      const destination = `textures/texture_${String(textureDestinations.length).padStart(2, '0')}${extension}`
      await copyTo(source, path.join(targetDir, ...destination.split('/')))
      destinationBySource.set(source, destination)
      textureDestinations.push(destination)
    }

    if (missingTextures.length > 0) {
      const preview = missingTextures.slice(0, 5).join('、')
      throw new Error(
        `有 ${String(missingTextures.length)} 张贴图在包内找不到：${preview}` +
          (missingTextures.length > 5 ? ' …' : ''),
      )
    }
    if (textureDestinations.length === 0) {
      throw new Error('模型清单没有引用任何贴图（FileReferences.Textures 为空）')
    }
    refsOut['Textures'] = textureDestinations

    // ---------- 3. 可选骨架附属文件 ----------
    async function copyOptional(key: string, destinationName: string): Promise<void> {
      const ref = asString(refsOut[key])
      if (ref === null || ref.trim().length === 0) {
        return
      }
      const source = await resolveRef(ref, baseDir, index, rootDir)
      if (source === null) {
        warnings.push(`${key} 引用的文件缺失，已从清单移除：${ref}`)
        delete refsOut[key]
        return
      }
      await copyTo(source, path.join(targetDir, destinationName))
      refsOut[key] = destinationName
    }

    await copyOptional('Physics', 'model.physics3.json')
    await copyOptional('Pose', 'model.pose3.json')
    await copyOptional('DisplayInfo', 'model.cdi3.json')
    await copyOptional('UserData', 'model.userdata3.json')

    // ---------- 4. 表情：统一 exp_XX.exp3.json，保留 Name ----------
    const expressionsOut: Array<Record<string, unknown>> = []
    const usedExpressionNames = new Set<string>()
    const usedSources = new Set<string>()

    for (const item of asArray(refsOut['Expressions'])) {
      const entry = asRecord(item)
      if (entry === null) {
        continue
      }
      const fileRef = asString(entry['File'])
      if (fileRef === null || fileRef.trim().length === 0) {
        continue
      }
      const source = await resolveRef(fileRef, baseDir, index, rootDir)
      if (source === null) {
        warnings.push(`表情文件缺失，已跳过：${fileRef}`)
        continue
      }
      usedSources.add(source)

      const destination = `expressions/exp_${String(expressionsOut.length).padStart(2, '0')}.exp3.json`
      await copyTo(source, path.join(targetDir, ...destination.split('/')))

      const fallbackName = path.basename(fileRef).replace(/\.exp3\.json$/i, '')
      const name = uniqueName(asString(entry['Name']) ?? '', usedExpressionNames, fallbackName)
      expressionsOut.push({ ...entry, Name: name, File: destination })
    }

    // 散装表情（清单里没登记的 exp3）也收编，否则用户导入后看不到任何表情
    for (const filePath of files) {
      if (!filePath.toLowerCase().endsWith('.exp3.json') || usedSources.has(filePath)) {
        continue
      }
      const destination = `expressions/exp_${String(expressionsOut.length).padStart(2, '0')}.exp3.json`
      await copyTo(filePath, path.join(targetDir, ...destination.split('/')))
      const name = uniqueName(
        path.basename(filePath).replace(/\.exp3\.json$/i, ''),
        usedExpressionNames,
        'expression',
      )
      expressionsOut.push({ Name: name, File: destination })
      usedSources.add(filePath)
    }
    refsOut['Expressions'] = expressionsOut

    // ---------- 5. 动作：按组归档，Sound 一起搬 ----------
    const motionsOut: Record<string, Array<Record<string, unknown>>> = {}
    const motionsRaw = asRecord(refsOut['Motions']) ?? {}
    let soundCounter = 0

    for (const [group, list] of Object.entries(motionsRaw)) {
      if (!Array.isArray(list)) {
        continue
      }
      const groupFolder = slugify(group)
      const outList: Array<Record<string, unknown>> = []

      for (const item of list) {
        const entry = asRecord(item)
        if (entry === null) {
          continue
        }
        const fileRef = asString(entry['File'])
        if (fileRef === null || fileRef.trim().length === 0) {
          continue
        }
        const source = await resolveRef(fileRef, baseDir, index, rootDir)
        if (source === null) {
          warnings.push(`动作文件缺失，已跳过：${fileRef}`)
          continue
        }
        usedSources.add(source)

        const destination =
          `motions/${groupFolder}/${String(outList.length).padStart(2, '0')}_motion.motion3.json`
        await copyTo(source, path.join(targetDir, ...destination.split('/')))

        const next: Record<string, unknown> = { ...entry, File: destination }
        const soundRef = asString(entry['Sound'])
        if (soundRef !== null && soundRef.trim().length > 0) {
          const soundSource = await resolveRef(soundRef, baseDir, index, rootDir)
          if (soundSource === null) {
            warnings.push(`动作音效缺失，已移除引用：${soundRef}`)
            delete next['Sound']
          } else {
            const extension = sanitizeExtension(path.extname(soundSource))
            const soundDestination = `sounds/sound_${String(soundCounter).padStart(2, '0')}${extension}`
            await copyTo(soundSource, path.join(targetDir, ...soundDestination.split('/')))
            next['Sound'] = soundDestination
            soundCounter += 1
          }
        }
        outList.push(next)
      }

      if (outList.length > 0) {
        motionsOut[group] = outList
      }
    }

    // 散装动作（清单没登记）统一挂到 Idle：没有 Idle 组时才收编，避免污染完整包
    const hasIdle = Object.keys(motionsOut).some((group) => group.toLowerCase() === 'idle')
    if (!hasIdle) {
      const looseMotions = files.filter(
        (filePath) => filePath.toLowerCase().endsWith('.motion3.json') && !usedSources.has(filePath),
      )
      if (looseMotions.length > 0) {
        const outList: Array<Record<string, unknown>> = []
        for (const filePath of looseMotions) {
          const destination = `motions/idle/${String(outList.length).padStart(2, '0')}_motion.motion3.json`
          await copyTo(filePath, path.join(targetDir, ...destination.split('/')))
          outList.push({ File: destination, FadeInTime: 0.6 })
          usedSources.add(filePath)
        }
        motionsOut['Idle'] = outList
        warnings.push(`清单里没有动作组，已把 ${String(looseMotions.length)} 个散装动作登记为 Idle`)
      }
    }
    refsOut['Motions'] = motionsOut

    // ---------- 6. 写净化后的清单与元数据 ----------
    const manifestOut: Record<string, unknown> = {
      ...manifest,
      Version: typeof manifest['Version'] === 'number' ? manifest['Version'] : 3,
      FileReferences: refsOut,
    }
    await writeFile(
      path.join(targetDir, 'model.model3.json'),
      `${JSON.stringify(manifestOut, null, 2)}\n`,
      'utf8',
    )
    await writeFile(
      path.join(targetDir, 'model.meta.json'),
      `${JSON.stringify(
        {
          displayName,
          source: input.sourceLabel,
          importedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )

    const stats: NormalizeStats = {
      textures: textureDestinations.length,
      motionGroups: Object.keys(motionsOut).length,
      motions: Object.values(motionsOut).reduce((sum, list) => sum + list.length, 0),
      expressions: expressionsOut.length,
    }

    return {
      ok: true,
      modelDir: targetDir,
      relativeUrl: `/models/${slug}/model.model3.json`,
      displayName,
      stats,
      warnings,
    }
  } catch (error: unknown) {
    // 半个模型比没有模型更难排查：失败就把目标目录清掉，让用户重来
    await rm(targetDir, { recursive: true, force: true }).catch(() => undefined)
    return { ok: false, error: toMessage(error), warnings }
  }
}
