import { app, ipcMain } from 'electron'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import log from 'electron-log/main'
import { IPC_CHANNELS } from '../shared/ipc'

/**
 * 本地 RAG 记忆索引的持久化（Sprint 8.3）。
 *
 * 为什么放在主进程而不是 localStorage：
 * 1. 索引包含 384 维向量，几百条就会超过 localStorage 的 5MB 配额；
 * 2. localStorage 是同步 API，几 MB 的 JSON 读写会卡住渲染线程；
 * 3. 放 userData 下的 JSON 文件，用户可以直接备份/删除，也符合「完全本地」。
 *
 * 写入采用「临时文件 + rename」：进程在写一半时崩溃也不会留下半个 JSON，
 * 下次启动要么读到旧版本，要么读到新版本，不会读到损坏文件。
 */

/** 索引体积硬上限：正常 400 条记忆约 2~3MB，8MB 足够且能挡住异常膨胀 */
const MAX_INDEX_BYTES = 8 * 1024 * 1024

let registered = false

function getMemoryDirectory(): string {
  return path.join(app.getPath('userData'), 'memory')
}

function getMemoryFilePath(): string {
  return path.join(getMemoryDirectory(), 'memory-index.json')
}

async function loadIndexFile(): Promise<string | null> {
  const filePath = getMemoryFilePath()
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return null
    }
    if (info.size > MAX_INDEX_BYTES) {
      log.warn('[memory] 记忆索引超过体积上限，已忽略:', info.size)
      return null
    }
    return await readFile(filePath, 'utf8')
  } catch (error: unknown) {
    // ENOENT 是首次启动的正常分支，不打印错误
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    log.error('[memory] 读取记忆索引失败:', error instanceof Error ? error.message : String(error))
    return null
  }
}

async function saveIndexFile(json: string): Promise<boolean> {
  if (typeof json !== 'string' || json.length === 0) {
    return false
  }
  // 用字节数而不是字符串长度：中文在 UTF-8 下是 3 字节
  const bytes = Buffer.byteLength(json, 'utf8')
  if (bytes > MAX_INDEX_BYTES) {
    log.warn('[memory] 拒绝保存过大的记忆索引:', bytes)
    return false
  }

  const directory = getMemoryDirectory()
  const filePath = getMemoryFilePath()
  const tempPath = `${filePath}.tmp`

  try {
    await mkdir(directory, { recursive: true })
    await writeFile(tempPath, json, 'utf8')
    await rename(tempPath, filePath)
    return true
  } catch (error: unknown) {
    log.error('[memory] 保存记忆索引失败:', error instanceof Error ? error.message : String(error))
    return false
  }
}

/** 注册记忆持久化 IPC；由 electron/ipc.ts 统一调用 */
export function registerMemoryIpc(): void {
  if (registered) {
    return
  }
  registered = true

  ipcMain.handle(IPC_CHANNELS.memoryLoad, async (): Promise<string | null> => loadIndexFile())

  ipcMain.handle(IPC_CHANNELS.memorySave, async (_event, raw: unknown): Promise<boolean> => {
    if (typeof raw !== 'string') {
      return false
    }
    return saveIndexFile(raw)
  })
}
