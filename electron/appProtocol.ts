import { protocol } from 'electron'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { Readable } from 'node:stream'

/**
 * 生产环境的自定义协议（Sprint 7.2 / 7.3）。
 *
 * 为什么不能直接 loadFile（file://）：
 * Vite 产出的 index.html 里是 `<script type="module" crossorigin src="./assets/x.js">`。
 * Chromium 对 file:// 下的 module script 有 CORS 限制（origin 是 'null'），
 * 很多版本会直接拒绝加载 —— 表现是白屏且控制台只有一句
 * "Access to script at 'file:///…' from origin 'null' has been blocked by CORS policy"。
 *
 * 用自定义的 standard + secure scheme 就绕开了：
 * - standard: 让 URL 具备 origin（app://local），'self' 语义成立，相对路径能解析
 * - secure: 视为安全上下文（crypto.subtle、service worker 等能力可用）
 * - supportFetchAPI: 渲染进程里的 fetch 能直接请求 app:// 资源
 *
 * Sprint 7.3 起支持「双根目录」：
 *   /models/** 先查 userData/models（用户可自行替换模型），再回退到安装目录的 dist/models。
 *   其余路径只查 dist。
 */

export const APP_SCHEME = 'app'
export const APP_ORIGIN = 'app://local'
/** 允许用户从 userData 根目录覆盖的 Cubism Core 文件名 */
export const CUBISM_CORE_FILE_NAME = 'live2dcubismcore.min.js'

/** 需要明确 content-type 的类型；缺失时按二进制流返回也能工作 */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.moc3': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.gif': 'image/gif',
}

export interface AppProtocolOptions {
  /** 安装目录下的渲染资源根（通常是 <app>/dist） */
  distDir: string
  /** 用户可写目录下的模型根（通常是 <userData>/models） */
  userModelsDir: string
  /** 用户可写根目录（<userData>），用于放置 live2dcubismcore.min.js 这类根级文件 */
  userDataRoot: string
  /**
   * 把 app://local/media/<编码路径> 里的编码路径还原成绝对路径。
   * 返回 null 表示拒绝（不在用户授权白名单里）。
   * 由 media.ts 提供，协议层不关心白名单怎么实现。
   */
  resolveMediaPath?: (encodedPath: string) => string | null
}

/**
 * 允许用户用「自己的一份」覆盖安装包里同名文件的根级资源。
 *
 * 加这个白名单而不是对所有根文件做双根查找，是为了不把「用户目录」变成
 * 任意代码的注入点：能被覆盖的只有明确列出来的文件名。
 */
const USER_ROOT_OVERRIDES = new Set([CUBISM_CORE_FILE_NAME])

/**
 * 必须在 app ready 之前调用。
 * registerSchemesAsPrivileged 只在进程启动早期有效，ready 之后再调会被忽略。
 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ])
}

/**
 * 把相对路径安全地拼到 root 下，并确保没有逃逸出去。
 *
 * `app://local/../../../../Windows/System32/config/SAM` 这类请求在理论上能构造，
 * 协议处理器是最后一道闸门，不能依赖 CSP / will-navigate 在别处兜底。
 */
function resolveInside(root: string, relativePath: string): string | null {
  const normalizedRoot = path.resolve(root)
  const candidate = path.resolve(normalizedRoot, `.${path.sep}${relativePath.replace(/^[/\\]+/, '')}`)
  const relative = path.relative(normalizedRoot, candidate)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return null
  }
  return candidate
}

/**
 * 只读：把白名单里的根级覆盖文件解析成 userData 下的绝对路径。
 * 供协议处理器与 Batch E 的只读健康检查共用，避免两边对白名单各写一份。
 */
export function getUserRootOverridePath(
  userDataRoot: string,
  relativePath: string,
): string | null {
  if (!USER_ROOT_OVERRIDES.has(relativePath)) {
    return null
  }
  return resolveInside(userDataRoot, relativePath)
}

/** 读文件并包装成 Response；文件不存在返回 null（不是错误） */
async function readAsResponse(filePath: string): Promise<Response | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return null
    }
    const data = await readFile(filePath)
    const contentType =
      MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    return new Response(data, {
      status: 200,
      headers: {
        'content-type': contentType,
        'cache-control': 'no-cache',
      },
    })
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code)
        : ''
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.error(
        '[appProtocol] 读取失败:',
        filePath,
        error instanceof Error ? error.message : String(error),
      )
    }
    return null
  }
}

/**
 * 解析 Range 头（只支持单区间，`bytes=start-end` / `bytes=start-` / `bytes=-suffix`）。
 * 视频播放器几乎必然发 Range 请求，不支持会导致进度条拖不动、甚至无法起播。
 */
function parseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | null {
  if (header === null) {
    return null
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) {
    return null
  }

  const rawStart = match[1]
  const rawEnd = match[2]
  if (rawStart === '' && rawEnd === '') {
    return null
  }

  if (rawStart === '') {
    // 后缀区间：最后 N 字节
    const suffix = Number(rawEnd)
    if (!Number.isFinite(suffix) || suffix <= 0) {
      return null
    }
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }

  const start = Number(rawStart)
  const end = rawEnd === '' ? size - 1 : Number(rawEnd)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return null
  }
  return { start, end }
}

/**
 * 流式返回本地媒体文件（不整块读进内存）。
 * 视频动辄上百 MB，用 readFile 会直接把内存顶穿。
 */
async function serveMediaFile(filePath: string, rangeHeader: string | null): Promise<Response> {
  let size: number
  try {
    const info = await stat(filePath)
    if (!info.isFile()) {
      return new Response('Not Found', { status: 404 })
    }
    size = info.size
  } catch {
    return new Response('Not Found', { status: 404 })
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  const range = parseRange(rangeHeader, size)

  if (rangeHeader !== null && range === null) {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: { 'content-range': `bytes */${size}` },
    })
  }

  if (range !== null) {
    const stream = createReadStream(filePath, { start: range.start, end: range.end })
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 206,
      headers: {
        'content-type': contentType,
        'content-length': String(range.end - range.start + 1),
        'content-range': `bytes ${range.start}-${range.end}/${size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'no-cache',
      },
    })
  }

  const stream = createReadStream(filePath)
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: 200,
    headers: {
      'content-type': contentType,
      'content-length': String(size),
      'accept-ranges': 'bytes',
      'cache-control': 'no-cache',
    },
  })
}

export function registerAppProtocol(options: AppProtocolOptions): void {
  const distRoot = path.resolve(options.distDir)
  const userModelsRoot = path.resolve(options.userModelsDir)
  const userDataRoot = path.resolve(options.userDataRoot)

  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const pathname = decodeURIComponent(url.pathname)
      const relativePath = pathname.replace(/^[/\\]+/, '')

      // 根路径 → index.html
      if (relativePath.length === 0) {
        const indexResponse = await readAsResponse(path.join(distRoot, 'index.html'))
        return indexResponse ?? new Response('Not Found', { status: 404 })
      }

      /**
       * 根级可覆盖文件（目前只有 live2dcubismcore.min.js）。
       * 打包版不随包分发 Cubism Core（专有许可），用户把它放进 <userData> 根目录即可生效，
       * 不必重新打包，也不必去动 app.asar 内部。
       */
      const overridePath = getUserRootOverridePath(userDataRoot, relativePath)
      if (overridePath !== null) {
        const overrideResponse = await readAsResponse(overridePath)
        if (overrideResponse !== null) {
          return overrideResponse
        }
      }

      // 用户选择的背景媒体：只服务白名单内的绝对路径
      if (relativePath.startsWith('media/') && options.resolveMediaPath !== undefined) {
        const encoded = relativePath.slice('media/'.length)
        const absolutePath = options.resolveMediaPath(encoded)
        if (absolutePath === null) {
          console.warn('[appProtocol] 拒绝未授权的媒体路径:', relativePath)
          return new Response('Forbidden', { status: 403 })
        }
        return serveMediaFile(absolutePath, request.headers.get('range'))
      }

      // 模型目录：先查用户目录，再回退到安装目录
      if (relativePath.startsWith('models/')) {
        // 注意：userModelsDir 本身已经是 models 目录，这里要把 URL 里的 models/ 前缀去掉，
        // 否则会拼成 <userData>/models/models/xxx
        const modelRelative = relativePath.slice('models/'.length)
        const userPath = resolveInside(userModelsRoot, modelRelative)
        if (userPath !== null) {
          const userResponse = await readAsResponse(userPath)
          if (userResponse !== null) {
            return userResponse
          }
        } else {
          console.warn('[appProtocol] 拒绝越权的模型路径:', request.url)
          return new Response('Forbidden', { status: 403 })
        }

        const bundledPath = resolveInside(distRoot, relativePath)
        if (bundledPath !== null) {
          const bundledResponse = await readAsResponse(bundledPath)
          if (bundledResponse !== null) {
            return bundledResponse
          }
        }

        // 两个根都找不到：返回一段人能看懂的说明，而不是干巴巴的 404
        return new Response(
          [
            '模型文件未找到。',
            '',
            '请把模型放入以下目录之一：',
            `1) 用户目录（推荐，可自由替换）：${userModelsRoot}`,
            '2) 安装目录下的 dist/models（会被版本更新覆盖）',
            '',
            '并用 Cubism 4 Core 的 live2dcubismcore.min.js 一并放入应用根目录的 public/（开发时）。',
            `请求路径：${relativePath}`,
          ].join('\n'),
          { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } },
        )
      }

      // 其余资源只从安装目录读
      const filePath = resolveInside(distRoot, relativePath)
      if (filePath === null) {
        console.warn('[appProtocol] 拒绝越权路径:', request.url)
        return new Response('Forbidden', { status: 403 })
      }

      const response = await readAsResponse(filePath)
      return response ?? new Response('Not Found', { status: 404 })
    } catch (error: unknown) {
      console.error(
        '[appProtocol] 处理请求异常:',
        request.url,
        error instanceof Error ? error.message : String(error),
      )
      return new Response('Internal Error', { status: 500 })
    }
  })
}
