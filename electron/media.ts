import { app, dialog } from 'electron'
import type { BrowserWindow, OpenDialogOptions, OpenDialogReturnValue } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { MediaSelection } from '../shared/ipc'

/**
 * 背景媒体选择（Sprint 8）。
 *
 * 安全模型：主进程维护一份「用户显式选择过的文件」白名单（落在 userData 里）。
 * 渲染进程拿到的只是 app://local/media/<编码后的绝对路径>，
 * 而协议处理器只服务白名单内的路径 —— 即使渲染进程被注入、伪造一个
 * app://local/media/C:\Windows\... 的 URL，也只会得到 403。
 *
 * 为什么不用 file://：
 * 渲染进程的 origin 是 app://local，Chromium 会拒绝跨 scheme 读取 file://，
 * 而且 CSP 里也不该为它开一个口子。
 */

const ALLOWLIST_FILE = 'media-allowlist.json'

/** 允许被 app:// 读取的绝对路径（内存副本，启动时从磁盘加载） */
const allowedPaths = new Set<string>()
let allowlistLoaded = false

function getAllowlistPath(): string {
  return path.join(app.getPath('userData'), ALLOWLIST_FILE)
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 启动时加载白名单；文件不存在属正常情况 */
export async function loadMediaAllowlist(): Promise<void> {
  if (allowlistLoaded) {
    return
  }
  allowlistLoaded = true

  try {
    const raw = await readFile(getAllowlistPath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return
    }
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0) {
        allowedPaths.add(item)
      }
    }
    console.info(`[media] 已加载 ${allowedPaths.size} 条背景媒体授权`)
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
    if (code !== 'ENOENT') {
      console.warn('[media] 读取白名单失败（将视为空）:', toMessage(error))
    }
  }
}

async function persistAllowlist(): Promise<void> {
  try {
    await writeFile(getAllowlistPath(), `${JSON.stringify([...allowedPaths], null, 2)}\n`, 'utf8')
  } catch (error: unknown) {
    // 写盘失败不影响本次会话使用，只是重启后要重新选一次
    console.warn('[media] 保存白名单失败:', toMessage(error))
  }
}

/** 该绝对路径是否被允许通过 app:// 读取 */
export function isMediaAllowed(absolutePath: string): boolean {
  return allowedPaths.has(path.resolve(absolutePath))
}

/**
 * 把某个绝对路径加入白名单并落盘。
 * 只应在「用户通过系统对话框显式选择了这个文件」之后调用 —— 它是信任提升的唯一入口。
 */
export async function addAllowedMedia(absolutePath: string): Promise<string> {
  const resolved = path.resolve(absolutePath)
  allowedPaths.add(resolved)
  await persistAllowlist()
  return resolved
}

/**
 * 把绝对路径编码成 app:// URL。
 * 用 encodeURIComponent 而不是原样拼：路径里可能有空格、中文、`#`、`?`，
 * 原样拼会让 URL 解析把 `#` 之后当成 fragment，直接找不到文件。
 */
export function toMediaUrl(absolutePath: string): string {
  return `app://local/media/${encodeURIComponent(path.resolve(absolutePath))}`
}

/** 从 URL 里取出的编码段还原成绝对路径；不合法返回 null */
export function decodeMediaUrlPath(encoded: string): string | null {
  try {
    const decoded = decodeURIComponent(encoded)
    if (decoded.trim().length === 0) {
      return null
    }
    return path.resolve(decoded)
  } catch {
    return null
  }
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm'])

function detectKind(filePath: string): 'image' | 'video' | null {
  const ext = path.extname(filePath).toLowerCase()
  if (IMAGE_EXTENSIONS.has(ext)) {
    return 'image'
  }
  if (VIDEO_EXTENSIONS.has(ext)) {
    return 'video'
  }
  return null
}

/**
 * 弹出系统文件对话框并返回可用的媒体 URL。
 *
 * @param parent 用模态对话框挂在主窗口上，避免用户把窗口拖到别处后找不到对话框
 */
export async function selectMediaFile(parent: BrowserWindow | null): Promise<MediaSelection | null> {
  const options: OpenDialogOptions = {
    title: '选择背景（图片或视频）',
    properties: ['openFile'],
    filters: [
      { name: 'Media', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', 'webm'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  }

  let result: OpenDialogReturnValue
  try {
    result = parent === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options)
  } catch (error: unknown) {
    console.error('[media] 打开文件对话框失败:', toMessage(error))
    return null
  }

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  const filePath = result.filePaths[0]
  const kind = detectKind(filePath)
  if (kind === null) {
    console.warn('[media] 不支持的文件类型:', filePath)
    return null
  }

  // 只有用户亲自选中的文件才进入白名单
  const resolved = await addAllowedMedia(filePath)

  return {
    url: toMediaUrl(resolved),
    kind,
    fileName: path.basename(resolved),
  }
}
