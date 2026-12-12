import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import * as path from 'node:path'
import { extractZip } from './zip'
import type { ZipExtractResult } from './zip'

/**
 * 压缩包解压入口（Sprint 9）。
 *
 * - .zip：走自研 zip.ts（零依赖、自带 Zip Slip 防护、GBK 文件名回退）。
 * - .rar：RAR 的压缩算法不适合手写，改用 Windows 10 1803+ 自带的 bsdtar（libarchive）。
 *   解压前先 `-t` 列一遍条目，自行拒绝绝对路径与 `..`，再真正解压 ——
 *   外部工具的行为不能假设，前置校验比事后补救可靠。
 */

const MAX_ARCHIVE_SIZE = 2 * 1024 * 1024 * 1024
const TAR_MAX_BUFFER = 32 * 1024 * 1024

export interface ArchiveExtractResult extends ZipExtractResult {
  format: 'zip' | 'rar'
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function runProcess(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { windowsHide: true, maxBuffer: TAR_MAX_BUFFER, encoding: 'utf8' },
      (error, stdout) => {
        if (error !== null) {
          reject(new Error(toMessage(error)))
          return
        }
        resolve(stdout)
      },
    )
  })
}

function getTarExecutable(): string {
  if (process.platform === 'win32') {
    const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
    return path.join(systemRoot, 'System32', 'tar.exe')
  }
  return 'tar'
}

/** 条目路径不能是绝对路径，也不能含 .. —— 在解压真正发生之前就拦下来 */
function isSafeArchiveEntry(entry: string): boolean {
  const unified = entry.replace(/\\/g, '/').trim()
  if (unified.length === 0) {
    return false
  }
  if (unified.startsWith('/') || /^[a-zA-Z]:/.test(unified)) {
    return false
  }
  return !unified.split('/').some((segment) => segment === '..')
}

async function extractRar(archivePath: string, destination: string): Promise<ZipExtractResult> {
  const tar = getTarExecutable()
  if (!existsSync(tar)) {
    throw new Error('系统缺少 tar.exe，无法解压 RAR。请安装 7-Zip 后把模型转成 .zip 再导入')
  }

  let listing: string
  try {
    listing = await runProcess(tar, ['-tf', archivePath])
  } catch (error: unknown) {
    throw new Error(
      `RAR 读取失败：${toMessage(error)}。` +
        '当前系统的 tar 可能不带 RAR 支持，请把模型重新打包成 .zip 后导入',
    )
  }

  const entries = listing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (entries.length === 0) {
    throw new Error('压缩包里没有任何文件（是不是空包？）')
  }

  const unsafe = entries.filter((entry) => !isSafeArchiveEntry(entry))
  if (unsafe.length > 0) {
    throw new Error(`压缩包含有越界路径，已拒绝解压：${unsafe.slice(0, 3).join(' | ')}`)
  }

  try {
    // 只给最小参数集：不同版本的 bsdtar 对长选项支持不一致，多传一个就可能整个失败
    await runProcess(tar, ['-xf', archivePath, '-C', destination])
  } catch (error: unknown) {
    throw new Error(`RAR 解压失败：${toMessage(error)}`)
  }

  return { files: entries, skipped: [] }
}

export async function extractArchive(
  archivePath: string,
  destination: string,
): Promise<ArchiveExtractResult> {
  const stats = await stat(archivePath)
  if (!stats.isFile()) {
    throw new Error('选择的不是一个文件')
  }
  if (stats.size > MAX_ARCHIVE_SIZE) {
    throw new Error(`压缩包超过 ${String(MAX_ARCHIVE_SIZE / 1024 / 1024 / 1024)}GB 上限`)
  }

  const extension = path.extname(archivePath).toLowerCase()
  if (extension === '.zip') {
    const result = await extractZip(archivePath, destination)
    return { ...result, format: 'zip' }
  }
  if (extension === '.rar') {
    const result = await extractRar(archivePath, destination)
    return { ...result, format: 'rar' }
  }
  throw new Error(`不支持的文件类型：${extension || '(无扩展名)'}，请选择 .zip 或 .rar`)
}
