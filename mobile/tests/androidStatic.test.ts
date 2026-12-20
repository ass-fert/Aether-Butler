import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

async function readText(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, import.meta.url), 'utf8')
}

describe('Capacitor Android 壳静态边界', () => {
  it('禁用 mixed content 与调试日志，Android 权限保持最小化', async () => {
    const config = await readText('../capacitor.config.ts')
    expect(config).toContain("appId: 'com.aibutler.mobile'")
    expect(config).toContain("appName: 'AI 管家'")
    expect(config).toContain("loggingBehavior: 'none'")
    expect(config).toContain('allowMixedContent: false')
    const pkg = await readText('../package.json')
    expect(pkg).toContain('@capacitor/android')
    expect(pkg).toContain('@capacitor/barcode-scanner')
    expect(pkg).not.toContain('@capacitor/local-notifications')

    const manifest = await readText('../android/app/src/main/AndroidManifest.xml')
    for (const permission of [
      'android.permission.INTERNET',
      'android.permission.CAMERA',
      'android.permission.POST_NOTIFICATIONS',
    ]) {
      expect(manifest).toContain(permission)
    }
    for (const forbidden of [
      'android.permission.SEND_SMS',
      'android.permission.READ_SMS',
      'android.permission.READ_CALENDAR',
      'android.permission.WRITE_CALENDAR',
      'android.permission.SCHEDULE_EXACT_ALARM',
    ]) {
      expect(manifest).not.toContain(forbidden)
    }
    expect(manifest).toContain('<queries>')
    expect(manifest).toContain('android.intent.action.SENDTO')
    expect(manifest).toContain('android.intent.action.SET_ALARM')
    expect(manifest).toContain('ButlerNotificationReceiver')
    expect(manifest).toContain('networkSecurityConfig')
  })
})
