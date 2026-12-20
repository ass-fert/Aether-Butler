import { existsSync } from 'node:fs'
import * as path from 'node:path'

export interface LanMobileAssets {
  distDir: string
  indexFile: string
}

/**
 * 定位随安装包/开发目录发布的 mobile/dist。
 * 找不到时由 lanRemote 回退到旧内联页，确保 LAN 遥控仍可使用。
 */
export function resolveLanMobileAssets(appPath: string): LanMobileAssets | null {
  const distDir = path.join(appPath, 'mobile', 'dist')
  const indexFile = path.join(distDir, 'index.html')
  return existsSync(indexFile) ? { distDir, indexFile } : null
}
