import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

async function readText(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8')
}

describe('mobile 静态安全与 PWA 资源', () => {
  it('index.html 含约定 CSP 且不引入 unsafe-eval', async () => {
    const html = await readText('../index.html')
    expect(html).toContain('http-equiv="Content-Security-Policy"')
    for (const directive of [
      "default-src 'self'",
      "connect-src 'self' ws: wss:",
      "img-src 'self' data:",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
    ]) {
      expect(html).toContain(directive)
    }
    expect(html).not.toContain("'unsafe-eval'")
    expect(html).toContain('./manifest.webmanifest')
  })

  it('manifest 声明 standalone、192/512 图标；SW 只处理静态缓存，不触达 localStorage/API Key', async () => {
    const manifest = JSON.parse(await readText('../public/manifest.webmanifest')) as {
      display: string
      start_url: string
      icons: Array<{ sizes: string }>
    }
    expect(manifest.display).toBe('standalone')
    expect(manifest.start_url).toBe('./')
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(['192x192', '512x512'])

    const sw = await readText('../public/sw.js')
    expect(sw).toContain('SHELL_CACHE')
    expect(sw).toContain('url.search.length > 0')
    expect(sw).not.toContain('localStorage')
    expect(sw.toLowerCase()).not.toContain('apikey')
    expect(sw).not.toContain('indexedDB')
    expect(sw).not.toContain('WebSocket')
  })
})
