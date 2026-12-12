import * as path from 'node:path'
import { app, BrowserWindow, powerMonitor } from 'electron'
import { MQTT_STATUS_CHANNEL, type MqttStatus } from '../shared/ipc'
import { APP_ORIGIN, registerAppProtocol, registerAppScheme } from './appProtocol'
import { closeDatabase, initDatabase } from './db'
import { registerIpcHandlers } from './ipc'
import { initSmtpFromDisk } from './mailer'
import { decodeMediaUrlPath, isMediaAllowed, loadMediaAllowlist } from './media'
import {
  disconnectMQTT,
  getMqttStatus,
  initMqttFromDisk,
  onMqttStatusChange,
} from './mqttService'
import {
  attachVoiceRuntime,
  disposeVoiceRuntime,
  initVoiceRuntime,
} from './voiceRuntime'

/**
 * 开发环境由 vite-plugin-electron 注入的地址；生产环境为 undefined。
 * 注意：这里不能用 import.meta.url —— 主进程构建产物是 CJS，
 * rollup 会把它改写成 require 形式，__dirname 才是可靠来源。
 */
const DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']

/**
 * 必须在 ready 之前注册 privileged scheme。
 * 放在模块顶层而不是 bootstrap 里，是因为 app 可能已经被其他模块先 await 过，
 * 这里的执行顺序只由模块加载顺序保证，越早越安全。
 */
registerAppScheme()

/** 生产环境的渲染资源根目录：dist-electron/../dist */
const RENDERER_DIST_DIR = path.join(__dirname, '../dist')

/** 空闲判定阈值：5 分钟，与需求 300 秒对齐 */
const IDLE_THRESHOLD_SECONDS = 300
/** 空闲轮询间隔：10 秒 */
const IDLE_POLL_INTERVAL_MS = 10_000

let mainWindow: BrowserWindow | null = null
let idleTimer: NodeJS.Timeout | null = null
let isSleeping = false

/**
 * 创建无边框透明主窗口。
 * transparent + frame:false 时 Windows 上若保留系统阴影会出现黑边，
 * 因此显式关掉 hasShadow，并把 backgroundColor 设为全透明色。
 */
function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      // 预加载脚本与 main.js 同目录（dist-electron/），由 vite 同时产出
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      /**
       * Sprint 13 起必须为 false。
       *
       * 预加载脚本里要 require('@runanywhere/electron/preload')，而那个模块自己
       * require 了 SDK 的若干文件（含 node:fs / node:path 的传递依赖）。
       * sandbox: true 的预加载只有极少数内置模块可用，require 会直接抛
       * "Cannot find module 'fs'"，表现是页面白屏且 window.runanywhere 不存在。
       *
       * 安全边界没有变化：contextIsolation 仍为 true、nodeIntegration 仍为 false，
       * 页面（主世界）拿不到任何 Node 能力，只有我们自己写的预加载脚本能访问。
       */
      sandbox: false,
      // 显式声明，杜绝任何人后续改成 true
      nodeIntegration: false,
      // 关闭 <webview>，渲染进程不需要嵌套网页
      webviewTag: false,
    },
  })

  // 透明窗口若在内容就绪前显示，会先闪一块白底，因此等 ready-to-show
  win.once('ready-to-show', () => {
    win.show()
  })

  // 页面加载完成后补推一次当前 MQTT 状态：否则渲染进程要等到下一次状态变化
  // 才知道主进程这边的连接情况（首屏会一直显示“未知”）
  win.webContents.on('did-finish-load', () => {
    console.info('[main] 渲染进程已加载:', win.webContents.getURL())
    if (!win.isDestroyed()) {
      win.webContents.send(MQTT_STATUS_CHANNEL, getMqttStatus())
      // 语音：每次页面加载都要重新交出 MessagePort（刷新后旧端口已作废）
      attachVoiceRuntime(win)
    }
  })

  // 加载失败必须留痕：生产环境白屏时，这是唯一能定位问题的线索
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[main] 页面加载失败 (${errorCode}): ${errorDescription} @ ${validatedURL}`)
  })

  // 禁止应用内任何形式的跳转与弹出新窗口（防止被 AI 返回的内容或第三方页面劫持）
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    const isDevServer = DEV_SERVER_URL !== undefined && url.startsWith(DEV_SERVER_URL)
    if (!isDevServer) {
      event.preventDefault()
    }
  })

  // 窗口销毁后必须把引用置空，否则空闲检测会持续往已销毁的 webContents 发消息
  win.on('closed', () => {
    mainWindow = null
    stopIdleWatch()
  })

  /**
   * 生产环境走自定义 app:// 协议，而不是 loadFile。
   *
   * 原因：Vite 产出的是 ESM（<script type="module">），Chromium 在 file:// 下
   * 把页面 origin 视为 'null'，模块脚本会被 CORS 拒绝加载 —— 表现是白屏，
   * 控制台只有一句 "blocked by CORS policy"。app:// 是 standard + secure scheme，
   * 有真实 origin、相对路径能解析、fetch 也能用。
   */
  const loadPromise = DEV_SERVER_URL
    ? win.loadURL(DEV_SERVER_URL)
    : win.loadURL(`${APP_ORIGIN}/index.html`)

  loadPromise.catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[main] 渲染进程页面加载失败:', message)
  })

  return win
}

/** 向渲染进程投递休眠 / 唤醒指令，窗口不存在时静默降级 */
function sendLifecycleEvent(channel: 'system-sleep' | 'system-wake'): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return
  }
  mainWindow.webContents.send(channel)
}

/** 启动空闲轮询：一个进程内只允许存在一个定时器 */
function startIdleWatch(): void {
  if (idleTimer !== null) {
    return
  }

  idleTimer = setInterval(() => {
    try {
      const idleSeconds = powerMonitor.getSystemIdleTime()

      if (idleSeconds >= IDLE_THRESHOLD_SECONDS && !isSleeping) {
        isSleeping = true
        sendLifecycleEvent('system-sleep')
        return
      }

      if (idleSeconds < IDLE_THRESHOLD_SECONDS && isSleeping) {
        isSleeping = false
        sendLifecycleEvent('system-wake')
      }
    } catch (error: unknown) {
      // 空闲检测失败不应拖垮整个应用，记录后继续下一轮
      const message = error instanceof Error ? error.message : String(error)
      console.error('[main] 空闲检测异常:', message)
    }
  }, IDLE_POLL_INTERVAL_MS)
}

/** 清理空闲定时器并复位休眠状态：窗口全关、退出前都必须调用 */
function stopIdleWatch(): void {
  if (idleTimer !== null) {
    clearInterval(idleTimer)
    idleTimer = null
  }
  isSleeping = false
}

async function bootstrap(): Promise<void> {
  await app.whenReady()

  /**
   * 协议在开发模式也要注册：
   * 生产环境用它加载整个渲染进程；开发环境虽然页面来自 Vite 的 http://localhost，
   * 但背景媒体返回的是 app://local/media/... 的 URL —— 不注册就会 404。
   * distDir 在开发期可能不存在，只影响其他资源路径（用不到），不影响 media。
   */
  await loadMediaAllowlist()

  registerAppProtocol({
    distDir: RENDERER_DIST_DIR,
    // 用户可写目录：装好应用后把模型丢进这里就能用，不需要重新打包
    userModelsDir: path.join(app.getPath('userData'), 'models'),
    // 根目录：允许用户放 live2dcubismcore.min.js（专有运行时，不随包分发）
    userDataRoot: app.getPath('userData'),
    // 背景媒体：只有用户显式在对话框里选过的路径才放行
    resolveMediaPath: (encodedPath: string): string | null => {
      const absolutePath = decodeMediaUrlPath(encodedPath)
      if (absolutePath === null || !isMediaAllowed(absolutePath)) {
        return null
      }
      return absolutePath
    },
  })

  // IPC 必须先于窗口注册，避免页面抢先调用时拿到 "No handler registered"
  registerIpcHandlers()

  // 离线语音：登记 Sherpa 插件、创建 utility 宿主、注册 voice:* 通道。
  // 必须在 createMainWindow 之前 —— 窗口的 did-finish-load 会立刻调用 attach。
  initVoiceRuntime()

  // 数据库在 IPC 注册之后、窗口创建之前初始化：
  // 这样第一个 db:operation 到来时表已经建好
  try {
    initDatabase()
  } catch (error: unknown) {
    // 数据库挂了不该让整个应用起不来：记账相关操作会在运行时返回错误
    console.error('[main] 数据库初始化失败:', error instanceof Error ? error.message : String(error))
  }

  // MQTT 状态广播：主进程不直接持有窗口引用，靠这个回调推给所有窗口
  onMqttStatusChange((status: MqttStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(MQTT_STATUS_CHANNEL, status)
      }
    }
  })

  mainWindow = createMainWindow()
  startIdleWatch()

  // 有历史配置就静默连接，失败只打日志、不打扰用户
  initMqttFromDisk()

  // SMTP 只加载配置，不建立连接（发信时才连）
  initSmtpFromDisk()

  // macOS 点击 Dock 图标且无窗口时重建（Windows 下不会触发，但保持跨平台一致）
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow()
      startIdleWatch()
    }
  })
}

// 所有窗口关闭：先停表再退出，避免定时器在退出流程中继续跑
app.on('window-all-closed', () => {
  stopIdleWatch()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// 用户从任务栏/托盘退出、或 app.quit() 被调用时的兜底清理
app.on('before-quit', () => {
  stopIdleWatch()
  // 杀掉语音 utility 宿主：否则子进程会比主窗口活得久
  disposeVoiceRuntime()
  // 优雅断开 MQTT：force=true 不等未确认报文，避免退出流程被网络卡住
  disconnectMQTT()
  // 关库：WAL 模式下不 close 会留下 -wal/-shm 文件，下次启动虽然能恢复但会慢一拍
  closeDatabase()
})

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error('[main] 主进程启动失败:', message)
  stopIdleWatch()
  app.quit()
})
