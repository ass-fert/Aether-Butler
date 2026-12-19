import * as path from 'node:path'
import { app, BrowserWindow, dialog, powerMonitor } from 'electron'
import log from 'electron-log/main'
import {
  MQTT_STATUS_CHANNEL,
  QUICK_INPUT_OPEN_CHANNEL,
  RELAY_STATUS_CHANNEL,
  SILENT_MODE_TOGGLE_CHANNEL,
  type MqttStatus,
} from '../shared/ipc'
import { APP_ORIGIN, registerAppProtocol, registerAppScheme } from './appProtocol'
import { disposeAiClients, getActiveAiRequestCount } from './aiClient'
import { disposeFocusTimer, getFocusTimerState } from './focusTimer'
import { disposeReminderScheduler, initReminderScheduler } from './reminderScheduler'
import { closeDatabase, initDatabase, isDatabaseOpen } from './db'
import { registerIpcHandlers } from './ipc'
import { disposeHeartbeat, initHeartbeat, isHeartbeatTimerActive } from './heartbeat'
import { initLogger } from './logger'
import {
  disposeMediaSession,
  getMediaSessionState,
  initMediaSession,
} from './mediaSession'
import {
  disposePlugins,
  getPluginRuntimeState,
  initPlugins,
} from './plugins'
import { disposeLanRemote, getLanRemoteState } from './lanRemote'
import { initSmtpFromDisk } from './mailer'
import {
  disposeRelayClient,
  getRelayLifecycleSnapshot,
  getRelayStatus,
  initRelayFromDisk,
} from './relayClient'
import { decodeMediaUrlPath, isMediaAllowed, loadMediaAllowlist } from './media'
import {
  disconnectMQTT,
  getMqttStatus,
  initMqttFromDisk,
  isMqttClientActive,
  onMqttStatusChange,
} from './mqttService'
import {
  disposeAutoUpdater,
  getAutoUpdaterTimerState,
  initAutoUpdater,
} from './updater'
import {
  attachVoiceRuntime,
  disposeVoiceRuntime,
  initVoiceRuntime,
  isVoiceRuntimeActive,
} from './voiceRuntime'
import { initializeSingleInstance } from './singleInstance'
import {
  disposeDesktopIntegration,
  initDesktopIntegration,
  isStartupHiddenRequested,
  isTrayAvailable,
  markDesktopQuitting,
  shouldHideWindowOnClose,
} from './desktopIntegration'
import {
  createQuitController,
  resolveDebugHangModule,
  resolveQuitTimeoutMs,
  type DisposePhase,
} from './quitLifecycle'

/**
 * 开发环境由 vite-plugin-electron 注入的地址；生产环境为 undefined。
 * 注意：这里不能用 import.meta.url —— 主进程构建产物是 CJS，
 * rollup 会把它改写成 require 形式，__dirname 才是可靠来源。
 */
const DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']

/** 生产环境的渲染资源根目录：dist-electron/../dist */
const RENDERER_DIST_DIR = path.join(__dirname, '../dist')

/** 空闲判定阈值：5 分钟，与需求 300 秒对齐 */
const IDLE_THRESHOLD_SECONDS = 300
/** 空闲轮询间隔：10 秒 */
const IDLE_POLL_INTERVAL_MS = 10_000

/** 退出清理各阶段的单任务超时；总超时由环境变量/quitLifecycle 统一控制。 */
const QUIT_TASK_TIMEOUT_MS = 1_000
const QUIT_PLUGIN_TIMEOUT_MS = 2_000
const QUIT_MEDIA_TIMEOUT_MS = 1_500
const QUIT_NETWORK_TIMEOUT_MS = 1_500
const QUIT_DATABASE_TIMEOUT_MS = 1_000

let mainWindow: BrowserWindow | null = null
let idleTimer: NodeJS.Timeout | null = null
let isSleeping = false

/**
 * 创建无边框透明主窗口。
 * transparent + frame:false 时 Windows 上若保留系统阴影会出现黑边，
 * 因此显式关掉 hasShadow，并把 backgroundColor 设为全透明色。
 */
function createMainWindow(options: { startHidden?: boolean } = {}): BrowserWindow {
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
    if (options.startHidden !== true) {
      win.show()
    }
  })

  // 页面加载完成后补推一次当前 MQTT 状态：否则渲染进程要等到下一次状态变化
  // 才知道主进程这边的连接情况（首屏会一直显示“未知”）
  win.webContents.on('did-finish-load', () => {
    console.info('[main] 渲染进程已加载:', win.webContents.getURL())
    if (!win.isDestroyed()) {
      win.webContents.send(MQTT_STATUS_CHANNEL, getMqttStatus())
      win.webContents.send(RELAY_STATUS_CHANNEL, getRelayStatus())
      // 语音：每次页面加载都要重新交出 MessagePort（刷新后旧端口已作废）
      attachVoiceRuntime(win)
    }
  })

  // 加载失败必须留痕：生产环境白屏时，这是唯一能定位问题的线索
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[main] 页面加载失败 (${errorCode}): ${errorDescription} @ ${validatedURL}`)
  })

  // 渲染进程整体崩溃（GPU 驱动、原生模块越界等）不属于 React ErrorBoundary 的管辖范围，
  // 这里至少把 reason 写进日志，用户反馈「白屏」时才有据可查
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] 渲染进程异常退出:', details.reason, 'exitCode=', details.exitCode)
  })

  // 禁止应用内任何形式的跳转与弹出新窗口（防止被 AI 返回的内容或第三方页面劫持）
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    const isDevServer = DEV_SERVER_URL !== undefined && url.startsWith(DEV_SERVER_URL)
    // 允许同源导航：ErrorBoundary 的「重载页面」用的是 location.reload()，
    // 生产环境是 app://local/index.html，全部拦掉会让恢复按钮失效。
    const isSelfOrigin = url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)
    if (!isDevServer && !isSelfOrigin) {
      event.preventDefault()
    }
  })

  // 窗口销毁后必须把引用置空，否则空闲检测会持续往已销毁的 webContents 发消息
  win.on('closed', () => {
    mainWindow = null
    stopIdleWatch()
  })

  // Batch F：关闭到托盘开启时，用户关窗只隐藏；before-quit / 系统退出时不能拦截。
  win.on('close', (event) => {
    if (shouldHideWindowOnClose()) {
      event.preventDefault()
      win.hide()
    }
  })

  // Windows 注销/关机路径可能先触发 session-end；同样不能把关闭拦截成隐藏。
  win.on('session-end', () => {
    markDesktopQuitting()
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

/** 托盘、快捷输入与单实例共用的主窗口显示入口。 */
function showMainWindow(): void {
  const win = mainWindow
  if (win === null || win.isDestroyed()) {
    return
  }
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  win.focus()
}

function hideMainWindow(): void {
  const win = mainWindow
  if (win === null || win.isDestroyed()) {
    return
  }
  win.hide()
}

function openQuickInputFromGlobalShortcut(): void {
  showMainWindow()
  const win = mainWindow
  if (win === null || win.isDestroyed()) {
    return
  }
  win.webContents.send(QUICK_INPUT_OPEN_CHANNEL)
}

function toggleSilentModeFromTray(): void {
  const win = mainWindow
  if (win === null || win.isDestroyed()) {
    return
  }
  win.webContents.send(SILENT_MODE_TOGGLE_CHANNEL)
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

/** 三阶段退出顺序：先停触发源/在途任务，再断网络，最后关数据库。 */
function buildQuitPhases(): readonly DisposePhase[] {
  return [
    {
      name: 'stop',
      tasks: [
        { name: 'idleWatch', run: stopIdleWatch, timeoutMs: QUIT_TASK_TIMEOUT_MS },
        {
          name: 'reminderScheduler',
          run: disposeReminderScheduler,
          timeoutMs: QUIT_TASK_TIMEOUT_MS,
        },
        { name: 'heartbeat', run: disposeHeartbeat, timeoutMs: QUIT_TASK_TIMEOUT_MS },
        { name: 'autoUpdater', run: disposeAutoUpdater, timeoutMs: QUIT_TASK_TIMEOUT_MS },
        { name: 'focusTimer', run: disposeFocusTimer, timeoutMs: QUIT_TASK_TIMEOUT_MS },
        {
          name: 'desktopIntegration',
          run: disposeDesktopIntegration,
          timeoutMs: QUIT_TASK_TIMEOUT_MS,
        },
        { name: 'aiClients', run: disposeAiClients, timeoutMs: QUIT_TASK_TIMEOUT_MS },
        { name: 'plugins', run: disposePlugins, timeoutMs: QUIT_PLUGIN_TIMEOUT_MS },
        {
          name: 'mediaSession',
          run: disposeMediaSession,
          timeoutMs: QUIT_MEDIA_TIMEOUT_MS,
        },
        {
          name: 'voiceRuntime',
          run: disposeVoiceRuntime,
          timeoutMs: QUIT_TASK_TIMEOUT_MS,
        },
        {
          name: 'relayClient',
          run: disposeRelayClient,
          timeoutMs: QUIT_TASK_TIMEOUT_MS,
        },
      ],
    },
    {
      name: 'network',
      tasks: [
        {
          name: 'lanRemote',
          run: disposeLanRemote,
          timeoutMs: QUIT_NETWORK_TIMEOUT_MS,
        },
        { name: 'mqtt', run: disconnectMQTT, timeoutMs: QUIT_TASK_TIMEOUT_MS },
      ],
    },
    {
      name: 'database',
      tasks: [
        {
          name: 'database',
          run: closeDatabase,
          timeoutMs: QUIT_DATABASE_TIMEOUT_MS,
        },
      ],
    },
  ]
}

/**
 * 只读资源快照：只包含布尔值、计数和端口。
 * 不包含 token、API Key、URL、二维码、路径、用户标题、插件代码或插件文件名。
 */
function collectLifecycleResources(): Record<string, unknown> {
  return {
    idleWatch: { timerActive: idleTimer !== null },
    heartbeat: { timerActive: isHeartbeatTimerActive() },
    focusTimer: getFocusTimerState(),
    aiClients: { activeRequests: getActiveAiRequestCount() },
    plugins: getPluginRuntimeState(),
    mediaSession: getMediaSessionState(),
    voiceRuntime: { active: isVoiceRuntimeActive() },
    lanRemote: getLanRemoteState(),
    relay: getRelayLifecycleSnapshot(),
    mqtt: { clientActive: isMqttClientActive() },
    autoUpdater: getAutoUpdaterTimerState(),
    database: { open: isDatabaseOpen() },
  }
}

function installLifecycleHandlers(): void {
  const controller = createQuitController({
    phases: buildQuitPhases(),
    timeoutMs: resolveQuitTimeoutMs(process.env),
    debugHangModule: resolveDebugHangModule(process.env),
    exit: (code) => {
      app.exit(code)
    },
    log: (message, fields) => {
      log.info(message, fields)
    },
    snapshot: collectLifecycleResources,
  })

  // 所有窗口关闭：保持原行为，先停表再退出；真正清理由 before-quit runner 统一执行。
  app.on('window-all-closed', () => {
    stopIdleWatch()
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  // 首次 before-quit 阻止默认退出并进入异步清理；后续重复触发由 controller 幂等忽略。
  app.on('before-quit', (event) => {
    // 系统注销/关机/更新重启也会走这里：先标记，close 事件不得再把窗口藏进托盘。
    markDesktopQuitting()
    controller.handleBeforeQuit(event)
  })
}

function startPrimaryInstance(): void {
  // 单实例锁成功后才初始化日志与协议；第二实例不触碰任何服务。
  initLogger()

  /**
   * 必须在 ready 之前注册 privileged scheme。
   * 放在主流程最开头而不是 bootstrap 里，是因为 app 可能已经被其他模块先 await 过，
   * 这里的执行顺序只由模块加载顺序保证，越早越安全。
   */
  registerAppScheme()

  installLifecycleHandlers()

  bootstrap().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error('[main] 主进程启动失败:', message)
    stopIdleWatch()
    app.quit()
  })
}

async function bootstrap(): Promise<void> {
  await app.whenReady()
  let databaseInitError: string | null = null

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
    await initDatabase()
  } catch (error: unknown) {
    // 数据库挂了不该让整个应用起不来：记账相关操作会在运行时返回错误
    databaseInitError = error instanceof Error ? error.message : String(error)
    console.error('[main] 数据库初始化失败:', databaseInitError)
  }

  // MQTT 状态广播：主进程不直接持有窗口引用，靠这个回调推给所有窗口
  onMqttStatusChange((status: MqttStatus) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(MQTT_STATUS_CHANNEL, status)
      }
    }
  })

  const startHidden = isStartupHiddenRequested()
  mainWindow = createMainWindow({ startHidden })
  await initDesktopIntegration({
    showMainWindow,
    hideMainWindow,
    openQuickInput: openQuickInputFromGlobalShortcut,
    toggleSilentMode: toggleSilentModeFromTray,
    quitApp: () => {
      app.quit()
    },
  })
  // 如果自启要求了 --hidden，但托盘创建失败，必须把窗口显示出来，避免应用完全不可达。
  if (startHidden && !isTrayAvailable()) {
    showMainWindow()
  }
  initReminderScheduler()
  if (databaseInitError !== null) {
    // 不 await：错误对话框不能阻塞主进程继续启动；聊天/静默/专注等不依赖 DB 的能力保持可用
    void dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: '数据库不可用',
      message: '本地数据库初始化失败，应用已降级运行。',
      detail: `${databaseInitError}\n\n聊天、静默与专注仍可使用；记账、待办与提醒不可用。`,
    }).catch((dialogError: unknown) => {
      console.error(
        '[main] 显示数据库错误对话框失败:',
        dialogError instanceof Error ? dialogError.name : 'unknown',
      )
    })
  }
  startIdleWatch()

  // 自动更新：IPC 已在 registerIpcHandlers 里注册，这里开启后台检查与事件监听。
  // 开发模式内部会跳过联网检查，只保留「关于」面板里的可读提示。
  initAutoUpdater()

  // 主动心跳：每分钟检查闲置/固定时间点；天气突变由渲染进程上报后即时判定。
  initHeartbeat()

  // Windows 系统媒体感知：常驻 PowerShell / WinRT 每秒轮询；非 Windows 自动降级。
  initMediaSession()

  // 用户插件：后台扫描 userData/plugins，失败不影响主流程
  initPlugins()

  // 有历史配置就静默连接，失败只打日志、不打扰用户
  initMqttFromDisk()

  // SMTP 只加载配置，不建立连接（发信时才连）
  initSmtpFromDisk()

  // 中继：加载配置；autoConnect=true 且配置完整时自动连接
  initRelayFromDisk()

  // macOS 点击 Dock 图标且无窗口时重建（Windows 下不会触发，但保持跨平台一致）
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow()
      startIdleWatch()
    }
  })
}

/**
 * 单实例锁必须在 app.whenReady() 之前抢；失败时 initializeSingleInstance 会立刻 quit，
 * 不会调用 startPrimaryInstance，因此不会初始化 DB、调度器、MQTT、语音、LAN 或插件。
 */
initializeSingleInstance(app, () => mainWindow, startPrimaryInstance)
