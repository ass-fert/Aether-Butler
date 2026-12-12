import { mkdir, open, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import * as path from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'

/**
 * 零依赖 ZIP 读取器（Sprint 9 模型一键导入）。
 *
 * 为什么不引第三方库：
 * 1. 打包体积：模型导入是低频功能，不值得为一个解压再加一棵依赖树；
 * 2. 安全：unzipper / adm-zip 历史上都出过 Zip Slip（`../` 逃逸）；
 *    这里在「解析 → 校验 → 落盘」每一步都由我们自己的白名单路径函数把关；
 * 3. 编码：中文 Windows 打的包，文件名常是 GBK 而不是 UTF-8。
 *    第三方库大多按 CP437 硬解，解出来是乱码；这里先严格 UTF-8，失败再回退 GBK。
 *
 * 只支持模型包真正会用到的两种压缩方式：
 * - 0 = stored（不压缩）
 * - 8 = deflate
 * 其余（bzip2 / lzma / 加密）明确报错，而不是解出一堆坏文件。
 */

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/** 解压硬上限：防止 zip bomb 把磁盘/内存打满 */
const MAX_ENTRIES = 50_000
const MAX_FILE_SIZE = 512 * 1024 * 1024
const MAX_TOTAL_SIZE = 2 * 1024 * 1024 * 1024
const MAX_CENTRAL_DIR_SIZE = 128 * 1024 * 1024

/** Windows 保留设备名：写进这些名字会失败或被系统重定向 */
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

interface CentralEntry {
  /** 已经解码好的原始文件名（含目录结构，可能带反斜杠） */
  name: string
  flags: number
  method: number
  compressedSize: number
  uncompressedSize: number
  crc: number
  localOffset: number
  isDirectory: boolean
  isSymlink: boolean
}

export interface ZipExtractResult {
  /** 成功落盘的相对路径（用 / 分隔） */
  files: string[]
  /** 被安全策略跳过的条目，附带原因 */
  skipped: string[]
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) {
      break
    }
    offset += bytesRead
  }
  if (offset !== length) {
    throw new Error('压缩包已损坏：文件长度不足')
  }
  return buffer
}

/** 从文件尾部找 EOCD（注释最长 64KB，所以最多回看 65557 字节） */
function findEndOfCentralDirectory(tail: Buffer): number {
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD_SIGNATURE) {
      return i
    }
  }
  return -1
}

/**
 * 文件名解码。
 * 有 UTF-8 标志位就用 UTF-8；否则先严格试 UTF-8（很多工具不设标志位但写的是 UTF-8），
 * 再回退 GBK（中文 Windows 资源管理器），最后才用 latin1 兜底（保证不抛错）。
 */
function decodeName(raw: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) {
    return raw.toString('utf8')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    // 不是合法 UTF-8，继续尝试 GBK
  }
  try {
    return new TextDecoder('gbk').decode(raw)
  } catch {
    return raw.toString('latin1')
  }
}

/** 解析 zip64 扩展字段（只取被 0xFFFFFFFF 标记的那几项，顺序固定） */
function applyZip64Extra(
  extra: Buffer,
  entry: CentralEntry,
): void {
  let cursor = 0
  while (cursor + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(cursor)
    const size = extra.readUInt16LE(cursor + 2)
    cursor += 4
    if (cursor + size > extra.length) {
      return
    }
    if (headerId === 0x0001) {
      let field = cursor
      if (entry.uncompressedSize === 0xffffffff && field + 8 <= cursor + size) {
        entry.uncompressedSize = Number(extra.readBigUInt64LE(field))
        field += 8
      }
      if (entry.compressedSize === 0xffffffff && field + 8 <= cursor + size) {
        entry.compressedSize = Number(extra.readBigUInt64LE(field))
        field += 8
      }
      if (entry.localOffset === 0xffffffff && field + 8 <= cursor + size) {
        entry.localOffset = Number(extra.readBigUInt64LE(field))
      }
      return
    }
    cursor += size
  }
}

async function readCentralDirectory(handle: FileHandle, fileSize: number): Promise<CentralEntry[]> {
  const tailLength = Math.min(fileSize, 65_557)
  const tail = await readAt(handle, fileSize - tailLength, tailLength)
  const eocdIndex = findEndOfCentralDirectory(tail)
  if (eocdIndex < 0) {
    throw new Error('不是有效的 ZIP 压缩包（找不到中央目录结尾）')
  }

  const eocdPosition = fileSize - tailLength + eocdIndex
  const eocd = tail.subarray(eocdIndex, eocdIndex + 22)
  let entryCount = eocd.readUInt16LE(10)
  let directorySize = eocd.readUInt32LE(12)
  let directoryOffset = eocd.readUInt32LE(16)

  // zip64：三个关键字段任意一个是 0xFFFFFFFF，就去找 zip64 EOCD
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    if (eocdPosition >= 20) {
      const locator = await readAt(handle, eocdPosition - 20, 20)
      if (locator.readUInt32LE(0) === ZIP64_LOCATOR_SIGNATURE) {
        const zip64Offset = Number(locator.readBigUInt64LE(8))
        const zip64 = await readAt(handle, zip64Offset, 56)
        if (zip64.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
          throw new Error('压缩包 zip64 目录结构损坏')
        }
        entryCount = Number(zip64.readBigUInt64LE(32))
        directorySize = Number(zip64.readBigUInt64LE(40))
        directoryOffset = Number(zip64.readBigUInt64LE(48))
      }
    }
  }

  if (!Number.isSafeInteger(entryCount) || entryCount < 0 || entryCount > MAX_ENTRIES) {
    throw new Error(`压缩包条目数异常（${String(entryCount)}），已拒绝解压`)
  }
  if (!Number.isSafeInteger(directorySize) || directorySize <= 0 || directorySize > MAX_CENTRAL_DIR_SIZE) {
    throw new Error('压缩包中央目录大小异常，已拒绝解压')
  }

  const central = await readAt(handle, directoryOffset, directorySize)
  const entries: CentralEntry[] = []
  let cursor = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > central.length) {
      throw new Error('压缩包中央目录被截断')
    }
    if (central.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new Error('压缩包中央目录签名不正确')
    }

    const flags = central.readUInt16LE(cursor + 8)
    const method = central.readUInt16LE(cursor + 10)
    const compressedSize = central.readUInt32LE(cursor + 20)
    const uncompressedSize = central.readUInt32LE(cursor + 24)
    const nameLength = central.readUInt16LE(cursor + 28)
    const extraLength = central.readUInt16LE(cursor + 30)
    const commentLength = central.readUInt16LE(cursor + 32)
    const externalAttributes = central.readUInt32LE(cursor + 38)
    const localOffset = central.readUInt32LE(cursor + 42)

    const nameStart = cursor + 46
    const nameEnd = nameStart + nameLength
    if (nameEnd > central.length) {
      throw new Error('压缩包条目名被截断')
    }

    const rawName = central.subarray(nameStart, nameEnd)
    const extraStart = nameEnd
    const extraEnd = extraStart + extraLength
    const extra = extraEnd <= central.length ? central.subarray(extraStart, extraEnd) : Buffer.alloc(0)

    const entry: CentralEntry = {
      name: decodeName(rawName, (flags & 0x800) !== 0),
      flags,
      method,
      compressedSize,
      uncompressedSize,
      crc: central.readUInt32LE(cursor + 16),
      localOffset,
      isDirectory: false,
      isSymlink: false,
    }

    if (
      entry.compressedSize === 0xffffffff ||
      entry.uncompressedSize === 0xffffffff ||
      entry.localOffset === 0xffffffff
    ) {
      applyZip64Extra(extra, entry)
    }

    const unixMode = (externalAttributes >>> 16) & 0xffff
    entry.isSymlink = (unixMode & 0xf000) === 0xa000
    entry.isDirectory =
      entry.name.endsWith('/') ||
      entry.name.endsWith('\\') ||
      (unixMode & 0xf000) === 0x4000

    entries.push(entry)
    cursor = extraEnd + commentLength
  }

  return entries
}

/**
 * 把压缩包内路径收敛成「安全的相对路径」。
 *
 * 拒绝：绝对路径、盘符、`..`、NUL、Windows 保留名。
 * 处理：反斜杠统一、去掉空段与 `.`、去掉 Windows 不允许的尾随点/空格。
 * 返回 null 表示该条目必须丢弃。
 */
function sanitizeEntryPath(rawName: string): string | null {
  const unified = rawName.replace(/\\/g, '/')
  const segments: string[] = []

  for (const rawSegment of unified.split('/')) {
    if (rawSegment === '' || rawSegment === '.') {
      continue
    }
    if (rawSegment === '..' || rawSegment.includes('\0') || /^[a-zA-Z]:$/.test(rawSegment)) {
      return null
    }
    const segment = rawSegment.replace(/[. ]+$/g, '')
    if (segment.length === 0) {
      continue
    }
    if (RESERVED_WINDOWS_NAME.test(segment)) {
      return null
    }
    segments.push(segment)
  }

  // 过深的目录没有正常模型包会用到，反而可能是构造出来的攻击样本
  if (segments.length === 0 || segments.length > 32) {
    return null
  }
  return segments.join(path.sep)
}

/** 确保拼出来的绝对路径仍在 destination 之内 */
function resolveInside(root: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(root)
  const candidate = path.resolve(normalizedRoot, relativePath)
  const relative = path.relative(normalizedRoot, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null
  }
  return candidate
}

async function extractEntry(
  handle: FileHandle,
  entry: CentralEntry,
  destination: string,
  relativePath: string,
): Promise<void> {
  if ((entry.flags & 0x1) !== 0) {
    throw new Error(`压缩包内文件已加密，无法解压：${entry.name}`)
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`不支持的压缩方式 ${String(entry.method)}（仅支持 store / deflate）：${entry.name}`)
  }
  if (entry.uncompressedSize > MAX_FILE_SIZE) {
    throw new Error(`单个文件超过 ${String(MAX_FILE_SIZE / 1024 / 1024)}MB 上限：${entry.name}`)
  }

  const localHeader = await readAt(handle, entry.localOffset, 30)
  if (localHeader.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    throw new Error(`压缩包局部头签名不正确：${entry.name}`)
  }
  const localNameLength = localHeader.readUInt16LE(26)
  const localExtraLength = localHeader.readUInt16LE(28)
  const dataOffset = entry.localOffset + 30 + localNameLength + localExtraLength

  const compressed = await readAt(handle, dataOffset, entry.compressedSize)
  const data = entry.method === 8 ? inflateRawSync(compressed) : compressed

  if (data.length !== entry.uncompressedSize) {
    throw new Error(
      `解压后大小与目录记录不一致（${String(data.length)} ≠ ${String(entry.uncompressedSize)}）：${entry.name}`,
    )
  }
  if (entry.crc !== 0 && crc32(data) !== entry.crc) {
    throw new Error(`CRC 校验失败，压缩包可能已损坏：${entry.name}`)
  }

  const target = resolveInside(destination, relativePath)
  if (target === null) {
    throw new Error(`检测到路径逃逸，已中止解压：${entry.name}`)
  }
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, data)
}

/**
 * 解压 zip 到 destination（目录需已存在）。
 * 所有条目先校验路径再落盘；单个条目异常会让整包失败 —— 模型包缺一张贴图都跑不起来，
 * 与其导入一个「看起来成功」的坏模型，不如让用户换一个包。
 */
export async function extractZip(
  archivePath: string,
  destination: string,
): Promise<ZipExtractResult> {
  const handle = await open(archivePath, 'r')
  try {
    const info = await handle.stat()
    const entries = await readCentralDirectory(handle, info.size)

    const files: string[] = []
    const skipped: string[] = []
    let totalSize = 0

    for (const entry of entries) {
      if (entry.isDirectory) {
        continue
      }
      if (entry.isSymlink) {
        skipped.push(`${entry.name}（符号链接）`)
        continue
      }

      const relativePath = sanitizeEntryPath(entry.name)
      if (relativePath === null) {
        // 不静默跳过：带 ../ 的包本身就是可疑样本，整包拒绝，用户才知道要换包
        throw new Error(`压缩包含有非法路径，已拒绝解压：${entry.name}`)
      }

      totalSize += entry.uncompressedSize
      if (totalSize > MAX_TOTAL_SIZE) {
        throw new Error(`解压后总大小超过 ${String(MAX_TOTAL_SIZE / 1024 / 1024 / 1024)}GB 上限，已中止`)
      }

      await extractEntry(handle, entry, destination, relativePath)
      files.push(relativePath.split(path.sep).join('/'))
    }

    if (files.length === 0) {
      throw new Error('压缩包里没有任何文件（是不是空包？）')
    }

    return { files, skipped }
  } finally {
    await handle.close()
  }
}
