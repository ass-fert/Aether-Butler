import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.aibutler.mobile',
  appName: 'AI 管家',
  webDir: 'dist',
  // Plugin method arguments include short-lived tokens; never write them to
  // logcat or the JS console, even in debug builds.
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
  },
  android: {
    // LAN WebSocket is provided by the native ButlerWebSocket plugin, not by
    // relaxing the WebView's mixed-content policy.
    allowMixedContent: false,
  },
}

export default config
