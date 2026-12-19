import { app, BrowserWindow, dialog, ipcMain, Notification } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import log from 'electron-log/main'
import { clearDesktopQuitting, markDesktopQuitting } from './desktopIntegration'
import {
  IPC_CHANNELS,
  UPDATE_STATUS_CHANNEL,
  type UpdateActionResult,
  type UpdateCheckResult,
  type UpdateEvent,
  type UpdatePhase,
} from '../shared/ipc'

/**
 * 自动更新引擎（Sprint 8.1 任务三）。
 *
 * 策略：
 * 1. autoDownload = false —— 绝不偷偷下载几百 MB 的安装包；
 * 2. 发现新版本先弹原生 Notification（点击 = 立即下载并重启安装），
 *    系统不支持通知时退回原生对话框，保证「询问」这一步永远存在；
 * 3. 下载完成后再给一次 Notification / 「关于」面板按钮，由用户决定何时重启；
 * 4. 开发模式（未打包）没有 app-update.yml，所有入口都返回可读的中文说明，
 *    而不是把 electron-updater 的英文异常扔给用户。
 *
 * 发布源在 electron-builder.json 的 publish 字段（GitHub Provider 占位），
 * electron-builder 打包时会生成 app-update.yml 供 electron-updater 读取。
 */

/** 自动检查间隔：4 小时。桌面管家不是常驻服务器，没必要更频繁 */
const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
/** 首次自动检查延迟：等窗口、语音、数据库都初始化完再联网 */
const FIRST_CHECK_DELAY_MS = 60 * 1000

let initialized = false
let ipcRegistered = false
let firstCheckTimer: NodeJS.Timeout | null = null
let autoCheckTimer: NodeJS.Timeout | null = null
/** 用户从原生通知点「立即下载并重启」时为 true；下载完成事件里据此直接安装 */
let restartAfterDownload = false

/** 最近一次广播给渲染进程的状态；IPC 快照与进度文案都基于它 */
let snapshot: UpdateEvent = {
  phase: 'idle',
  version: null,
  message: '尚未检查更新',
  progress: null,
}

function publish(
  phase: UpdatePhase,
  version: string | null,
  message: string,
  progress: number | null = null,
): UpdateEvent {
  snapshot = { phase, version, message, progress }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(UPDATE_STATUS_CHANNEL, snapshot)
    }
  }
  return snapshot
}

/** 原生通知：发现新版本 → 点击后下载并在完成后重启 */
function notifyUpdateAvailable(info: UpdateInfo): void {
  const version = info.version
  if (!Notification.isSupported()) {
    void askToDownload(version)
    return
  }

  const notification = new Notification({
    title: '发现新版本',
    body: `AI 管家 v${version} 已发布，点击此通知立即下载并在完成后重启安装。`,
  })
  notification.on('click', () => {
    void downloadUpdate(true)
  })
  notification.show()
  log.info('[updater] 已弹出更新通知:', version)
}

/** 系统通知不可用时的原生对话框兜底（同时也是无障碍场景的退路） */
async function askToDownload(version: string): Promise<void> {
  try {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: '发现新版本',
      message: `AI 管家 v${version} 已发布`,
      detail: '是否立即下载并在下载完成后重启安装？',
      buttons: ['立即下载', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    if (response === 0) {
      void downloadUpdate(true)
    }
  } catch (error: unknown) {
    log.error(
      '[updater] 弹出下载确认框失败:',
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** 下载完成：提示用户可以重启安装 */
function notifyUpdateDownloaded(info: UpdateInfo): void {
  if (!Notification.isSupported()) {
    return
  }
  const notification = new Notification({
    title: '更新已就绪',
    body: `AI 管家 v${info.version} 已下载，点击此通知重启并完成安装。`,
  })
  notification.on('click', () => {
    quitAndInstallUpdate()
  })
  notification.show()
}

/**
 * 手动检查更新。
 * 永远不抛异常：IPC handler 抛错会变成渲染进程里一句没有上下文的
 * "Error invoking remote method"，用户看不懂，也没法决定下一步。
 */
export async function checkForUpdatesManually(): Promise<UpdateCheckResult> {
  if (!app.isPackaged) {
    const message = '开发模式下不检查更新（打包安装后才会请求 GitHub Releases）'
    log.info('[updater]', message)
    return { ok: false, phase: 'not-available', version: null, message }
  }

  try {
    publish('checking', null, '正在检查更新…')
    const result = await autoUpdater.checkForUpdates()
    if (result === null) {
      const message = '更新服务未返回结果，请稍后重试'
      publish('error', null, message)
      return { ok: false, phase: 'error', version: null, message }
    }

    log.info(
      '[updater] 检查完成:',
      result.updateInfo.version,
      'isUpdateAvailable=',
      result.isUpdateAvailable,
    )
    return {
      ok: true,
      phase: snapshot.phase,
      version: snapshot.version,
      message: snapshot.message,
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    log.error('[updater] 检查更新失败:', message)
    publish('error', null, `检查更新失败：${message}`)
    return { ok: false, phase: 'error', version: null, message: `检查更新失败：${message}` }
  }
}

/**
 * 开始下载更新。
 * 不等待 downloadUpdate() 的 Promise：一个大安装包可能下载几分钟，
 * 让 IPC 一直挂着只会让按钮卡住。进度通过 update:status 事件推送。
 */
export function downloadUpdate(restartWhenDone = false): UpdateActionResult {
  if (!app.isPackaged) {
    return { ok: false, message: '开发模式（未打包）不支持下载更新' }
  }
  if (snapshot.phase === 'downloaded') {
    if (restartWhenDone) {
      quitAndInstallUpdate()
    }
    return { ok: true, message: '更新已下载完成，可直接重启安装' }
  }
  if (snapshot.phase !== 'available') {
    return { ok: false, message: '当前没有可下载的更新，请先检查更新' }
  }

  restartAfterDownload = restartWhenDone
  void autoUpdater.downloadUpdate().catch((error: unknown) => {
    restartAfterDownload = false
    const message = error instanceof Error ? error.message : String(error)
    log.error('[updater] 下载更新失败:', message)
    publish('error', snapshot.version, `下载更新失败：${message}`)
  })
  return { ok: true, message: '已开始下载更新，完成后会提示重启' }
}

/** 重启并安装已经下载好的更新 */
export function quitAndInstallUpdate(): boolean {
  if (snapshot.phase !== 'downloaded') {
    log.warn('[updater] 忽略重启安装请求：更新尚未下载完成')
    return false
  }

  log.info('[updater] 重启并安装更新:', snapshot.version)
  // 先把 IPC 返回值送出去，再进退出流程：
  // quitAndInstall 会立刻关闭所有窗口，同步调用会让 invoke 永远收不到结果
  setImmediate(() => {
    // autoUpdater.quitAndInstall 会关闭窗口；提前标记退出，避免被“关闭到托盘”拦截成隐藏。
    markDesktopQuitting()
    try {
      autoUpdater.quitAndInstall(false, true)
    } catch (error: unknown) {
      clearDesktopQuitting()
      log.error(
        '[updater] 安装更新失败:',
        error instanceof Error ? error.message : String(error),
      )
      publish('error', snapshot.version, '安装更新失败，请手动重启应用后重试')
    }
  })
  return true
}

/** 注册更新相关 IPC；由 electron/ipc.ts 统一调用 */
export function registerUpdaterIpc(): void {
  // initAutoUpdater 里也调用一次；两处都可能在启动顺序里先跑，必须幂等
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle(IPC_CHANNELS.updateSnapshot, (): UpdateEvent => snapshot)

  ipcMain.handle(IPC_CHANNELS.updateCheck, (): Promise<UpdateCheckResult> =>
    checkForUpdatesManually(),
  )

  ipcMain.handle(
    IPC_CHANNELS.updateDownload,
    (_event, raw: unknown): UpdateActionResult => downloadUpdate(raw === true),
  )

  ipcMain.handle(IPC_CHANNELS.updateQuitAndInstall, (): boolean => quitAndInstallUpdate())
}

export function initAutoUpdater(): void {
  if (initialized) {
    return
  }
  initialized = true

  // electron-log 与 electron-updater 的 Logger 接口兼容：info / warn / error 三件套
  autoUpdater.logger = log
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false

  autoUpdater.on('checking-for-update', () => {
    publish('checking', null, '正在检查更新…')
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    publish('available', info.version, `发现新版本 v${info.version}`)
    log.info('[updater] 发现新版本:', info.version)
    notifyUpdateAvailable(info)
  })

  autoUpdater.on('update-not-available', (info: UpdateInfo) => {
    publish('not-available', info.version, `已是最新版本（v${app.getVersion()}）`)
    log.info('[updater] 已是最新版本:', info.version)
  })

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    const percent = Math.round(progress.percent)
    publish('available', snapshot.version, `正在下载更新 ${percent}%`, percent)
  })

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    publish('downloaded', info.version, `v${info.version} 已下载，重启后完成安装`)
    log.info('[updater] 更新已下载:', info.version)

    if (restartAfterDownload) {
      restartAfterDownload = false
      quitAndInstallUpdate()
      return
    }
    notifyUpdateDownloaded(info)
  })

  autoUpdater.on('error', (error: Error) => {
    log.error('[updater] 更新出错:', error.message)
    publish('error', snapshot.version, `更新失败：${error.message}`)
  })

  registerUpdaterIpc()

  if (!app.isPackaged) {
    log.info('[updater] 开发模式：跳过自动检查（仍可手动点「检查更新」查看说明）')
    return
  }

  firstCheckTimer = setTimeout(() => {
    firstCheckTimer = null
    void checkForUpdatesManually()
  }, FIRST_CHECK_DELAY_MS)
  firstCheckTimer.unref()

  autoCheckTimer = setInterval(() => {
    void checkForUpdatesManually()
  }, AUTO_CHECK_INTERVAL_MS)
  autoCheckTimer.unref()

  log.info('[updater] 自动更新已启用：启动 60 秒后首检，之后每 4 小时一次')
}

/** 退出前清掉定时器：否则 interval 会在退出流程里再发起一次网络请求 */
export function disposeAutoUpdater(): void {
  if (firstCheckTimer !== null) {
    clearTimeout(firstCheckTimer)
    firstCheckTimer = null
  }
  if (autoCheckTimer !== null) {
    clearInterval(autoCheckTimer)
    autoCheckTimer = null
  }
}

export interface AutoUpdaterTimerState {
  firstCheckTimerActive: boolean
  autoCheckTimerActive: boolean
}

/** 只读：自动更新定时器状态，供退出日志和测试确认清理完成。 */
export function getAutoUpdaterTimerState(): AutoUpdaterTimerState {
  return {
    firstCheckTimerActive: firstCheckTimer !== null,
    autoCheckTimerActive: autoCheckTimer !== null,
  }
}
