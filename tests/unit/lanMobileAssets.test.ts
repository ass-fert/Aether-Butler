import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveLanMobileAssets } from '../../electron/lanMobileAssets'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('LAN mobile/dist 定位与旧页兜底', () => {
  it('未构建时返回 null（由 lanRemote 回退旧内联页），存在 index.html 时返回 dist/index', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'butler-lan-mobile-'))
    tempDirs.push(root)
    expect(resolveLanMobileAssets(root)).toBeNull()

    const distDir = path.join(root, 'mobile', 'dist')
    await mkdir(distDir, { recursive: true })
    await writeFile(path.join(distDir, 'index.html'), '<!doctype html>')
    expect(resolveLanMobileAssets(root)).toEqual({
      distDir,
      indexFile: path.join(distDir, 'index.html'),
    })
  })
})
