import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestProactivity } from '@/core/proactivityClient'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('渲染层主动行为闸门', () => {
  it('桥不可用时 fail-closed', async () => {
    expect(await requestProactivity('plugin_message')).toEqual({
      allowed: false,
      reason: 'invalid_request',
      category: null,
    })
  })

  it('把 kind 原样交给主进程并返回决定', async () => {
    const request = vi.fn(async () => ({
      allowed: true,
      reason: null,
      category: null,
    }))
    vi.stubGlobal('window', { electronAPI: { proactivity: { request } } })

    const decision = await requestProactivity('plugin_message')

    expect(request).toHaveBeenCalledWith('plugin_message')
    expect(decision).toEqual({ allowed: true, reason: null, category: null })
  })

  it('主进程请求抛错时 fail-closed，不静默放行', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal('window', {
      electronAPI: {
        proactivity: {
          request: vi.fn(async () => {
            throw new Error('ipc unavailable')
          }),
        },
      },
    })

    await expect(requestProactivity('weather_suggestion')).resolves.toEqual({
      allowed: false,
      reason: 'invalid_request',
      category: null,
    })
  })
})
