import { BrowserWindow, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import log from 'electron-log/main'
import {
  IPC_CHANNELS,
  MEDIA_CHANGED_CHANNEL,
  type MediaControlAction,
  type MediaControlResult,
  type MediaInfo,
  type MediaPlaybackStatus,
} from '../shared/ipc'

/**
 * Windows SMTC（System Media Transport Controls）媒体感知（Sprint 8.4）。
 *
 * 为什么用 PowerShell 而不是 native addon：
 * 1. 现成的 windows-media-sessions 只能读、不能控制，且要附带 15MB 的 .NET 后端；
 * 2. NodeRT / node-gyp 类原生模块必须与 Electron 45 的 ABI 每次重新编译，升级易碎；
 * 3. Windows 10 1809+ 自带 WinRT GSMTC API，PowerShell 5.1 可以直接调用。
 *    一个常驻 PowerShell 进程每秒轮询一次，主进程只读 stdout 的 JSON 行。
 *
 * 平台策略：非 Windows 完全不 spawn 子进程，IPC 返回 supported=false 的安全结构。
 * 异常策略：没有媒体会话时脚本输出 {"available":false}；WinRT 初始化失败会每 10 秒
 * 重试并回报错误，主进程做限流日志，绝不把异常抛给渲染进程。
 */

/** 控制指令超时：PowerShell 启动 + WinRT 调用通常在 1 秒内 */
const CONTROL_TIMEOUT_MS = 8_000
/** 轮询进程异常退出后的重启退避 */
const RESTART_BASE_MS = 2_000
const RESTART_MAX_MS = 30_000
/** 日志限流：脚本每 10 秒重试一次，不要刷满主日志 */
const ERROR_LOG_INTERVAL_MS = 60_000
const MAX_TEXT_LENGTH = 200
/** 全屏探测超过这个时间没有更新，就认为 PowerShell 通道已不可用并降级。 */
const SHELL_PROBE_MAX_AGE_MS = 90_000

const PS_HEADER = `
$ErrorActionPreference = 'Stop'
$stdout = [Console]::OpenStandardOutput()
function Write-JsonLine([string]$text) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text + "\`n")
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await-Async($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
`

const PS_POLL_SCRIPT = `${PS_HEADER}
$shellProbeAvailable = $false
try {
  Add-Type -TypeDefinition @'
  using System;
  using System.Runtime.InteropServices;
  public static class ButlerShellNotificationState {
    [DllImport("shell32.dll")]
    public static extern int SHQueryUserNotificationState(out int state);
  }
'@
  $shellProbeAvailable = $true
} catch {
  $shellProbeAvailable = $false
}
function Get-ShellNotificationState {
  if (-not $shellProbeAvailable) {
    return -1
  }
  try {
    $probeState = 0
    $probeHr = [ButlerShellNotificationState]::SHQueryUserNotificationState([ref]$probeState)
    if ($probeHr -ne 0) {
      return -1
    }
    return [int]$probeState
  } catch {
    return -1
  }
}
$fullscreenCounter = 0
$manager = $null
while ($null -eq $manager) {
  try {
    $manager = Await-Async ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  } catch {
    $shellState = Get-ShellNotificationState
    Write-JsonLine (@{ available = $false; error = [string]$_.Exception.Message; shellState = $shellState } | ConvertTo-Json -Compress)
    Start-Sleep -Seconds 10
  }
}

while ($true) {
  $shellState = $null
  if (($fullscreenCounter % 30) -eq 0) {
    $shellState = Get-ShellNotificationState
  }
  try {
    $session = $manager.GetCurrentSession()
    if ($null -eq $session) {
      if ($null -ne $shellState) {
        Write-JsonLine (@{ available = $false; shellState = $shellState } | ConvertTo-Json -Compress)
      } else {
        Write-JsonLine '{"available":false}'
      }
    } else {
      $props = Await-Async ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $playback = $session.GetPlaybackInfo()
      $payload = [ordered]@{
        available = $true
        title = [string]$props.Title
        artist = [string]$props.Artist
        album = [string]$props.AlbumTitle
        playbackStatus = [int]$playback.PlaybackStatus
        sourceAppId = [string]$session.SourceAppUserModelId
      }
      if ($null -ne $shellState) {
        $payload['shellState'] = $shellState
      }
      Write-JsonLine ($payload | ConvertTo-Json -Compress)
    }
  } catch {
    Write-JsonLine (@{ available = $false; error = [string]$_.Exception.Message } | ConvertTo-Json -Compress)
  }
  $fullscreenCounter += 1
  Start-Sleep -Milliseconds 1000
}
`

function buildControlScript(action: MediaControlAction): string {
  // action 已经过白名单校验，可以安全嵌进脚本
  return `${PS_HEADER}
$manager = $null
try {
  $manager = Await-Async ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
} catch {
  Write-JsonLine (@{ ok = $false; message = '无法连接系统媒体服务：' + [string]$_.Exception.Message } | ConvertTo-Json -Compress)
  exit 0
}

$session = $manager.GetCurrentSession()
if ($null -eq $session) {
  Write-JsonLine '{"ok":false,"message":"当前没有可控制的媒体会话"}'
  exit 0
}

try {
  $status = [int]$session.GetPlaybackInfo().PlaybackStatus
  $action = '${action}'
  $op = $null
  switch ($action) {
    'play' { $op = $session.TryPlayAsync() }
    'pause' { $op = $session.TryPauseAsync() }
    'toggle' {
      if ($status -eq 4) { $op = $session.TryPauseAsync() } else { $op = $session.TryPlayAsync() }
    }
    'next' { $op = $session.TrySkipNextAsync() }
    'previous' { $op = $session.TrySkipPreviousAsync() }
    default {
      Write-JsonLine '{"ok":false,"message":"未知的媒体操作"}'
      exit 0
    }
  }
  $accepted = [bool](Await-Async $op ([bool]))
  if ($accepted) {
    Write-JsonLine '{"ok":true,"message":"已发送媒体控制指令"}'
  } else {
    Write-JsonLine '{"ok":false,"message":"播放器没有接受该指令（可能不支持当前操作）"}'
  }
} catch {
  Write-JsonLine (@{ ok = $false; message = [string]$_.Exception.Message } | ConvertTo-Json -Compress)
}
`
}

function encodeCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

function spawnPowerShell(script: string): ChildProcess {
  return spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeCommand(script)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMediaControlAction(value: unknown): value is MediaControlAction {
  return (
    value === 'play' ||
    value === 'pause' ||
    value === 'toggle' ||
    value === 'next' ||
    value === 'previous'
  )
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT_LENGTH) : ''
}

function mapPlaybackStatus(value: unknown): MediaPlaybackStatus {
  if (value === 4) {
    return 'playing'
  }
  if (value === 5) {
    return 'paused'
  }
  if (value === 3) {
    return 'stopped'
  }
  return 'unknown'
}

function createEmptyMediaInfo(supported: boolean): MediaInfo {
  return {
    available: false,
    supported,
    title: '',
    artist: '',
    album: '',
    isPlaying: false,
    playbackStatus: 'unknown',
    sourceAppId: '',
    updatedAt: Date.now(),
  }
}

let initialized = false
let disposed = false
let supported = process.platform === 'win32'
let currentMedia: MediaInfo = createEmptyMediaInfo(supported)
let poller: ChildProcess | null = null
let activeControlChild: ChildProcess | null = null
let pollBuffer = ''
let restartTimer: NodeJS.Timeout | null = null
let restartDelay = RESTART_BASE_MS
let lastErrorLogAt = 0
let controlChain: Promise<void> = Promise.resolve()
let shellProbeState: number | null = null
let shellProbeUpdatedAt = 0

function logThrottled(message: string, detail: string): void {
  const now = Date.now()
  if (now - lastErrorLogAt < ERROR_LOG_INTERVAL_MS) {
    return
  }
  lastErrorLogAt = now
  log.warn(message, detail)
}

function broadcast(media: MediaInfo): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(MEDIA_CHANGED_CHANNEL, media)
    }
  }
}

function sameMedia(a: MediaInfo, b: MediaInfo): boolean {
  return (
    a.available === b.available &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.album === b.album &&
    a.isPlaying === b.isPlaying &&
    a.sourceAppId === b.sourceAppId
  )
}

function parseMediaLine(line: string): MediaInfo | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }

  const rawShellState = parsed['shellState']
  if (
    typeof rawShellState === 'number' &&
    Number.isInteger(rawShellState)
  ) {
    shellProbeState = rawShellState
    shellProbeUpdatedAt = Date.now()
  }

  const errorText = typeof parsed['error'] === 'string' ? parsed['error'].trim() : ''
  if (errorText.length > 0) {
    logThrottled('[media] SMTC 轮询返回错误:', errorText)
    return null
  }

  const available = parsed['available'] === true
  const title = asText(parsed['title'])
  const artist = asText(parsed['artist'])
  const album = asText(parsed['album'])
  const playbackStatus = mapPlaybackStatus(parsed['playbackStatus'])

  return {
    available: available && (title.length > 0 || artist.length > 0),
    supported: true,
    title,
    artist,
    album,
    isPlaying: playbackStatus === 'playing',
    playbackStatus,
    sourceAppId: asText(parsed['sourceAppId']).slice(0, 260),
    updatedAt: Date.now(),
  }
}

function commitMedia(next: MediaInfo): void {
  if (sameMedia(currentMedia, next)) {
    return
  }
  currentMedia = next
  restartDelay = RESTART_BASE_MS
  broadcast(currentMedia)
}

function handleStdout(chunk: string): void {
  pollBuffer += chunk
  if (pollBuffer.length > 64 * 1024) {
    // 脚本异常时防止无限增长；正常每行只有几百字节
    pollBuffer = pollBuffer.slice(-4096)
  }

  let newlineIndex = pollBuffer.indexOf('\n')
  while (newlineIndex !== -1) {
    const line = pollBuffer.slice(0, newlineIndex).trim()
    pollBuffer = pollBuffer.slice(newlineIndex + 1)
    if (line.startsWith('{')) {
      const media = parseMediaLine(line)
      if (media !== null) {
        commitMedia(media)
      }
    }
    newlineIndex = pollBuffer.indexOf('\n')
  }
}

function scheduleRestart(): void {
  if (disposed || !supported || restartTimer !== null) {
    return
  }
  const delay = restartDelay
  restartDelay = Math.min(RESTART_MAX_MS, restartDelay * 2)
  restartTimer = setTimeout(() => {
    restartTimer = null
    startPoller()
  }, delay)
  restartTimer.unref()
}

function startPoller(): void {
  if (disposed || !supported || poller !== null) {
    return
  }

  let child: ChildProcess
  try {
    child = spawnPowerShell(PS_POLL_SCRIPT)
  } catch (error: unknown) {
    log.warn('[media] 无法启动 PowerShell:', error instanceof Error ? error.message : String(error))
    supported = false
    currentMedia = createEmptyMediaInfo(false)
    broadcast(currentMedia)
    return
  }

  poller = child
  pollBuffer = ''
  shellProbeState = null
  shellProbeUpdatedAt = 0
  let stderrTail = ''

  child.stdout?.on('data', (data: Buffer) => {
    handleStdout(data.toString('utf8'))
  })
  child.stderr?.on('data', (data: Buffer) => {
    stderrTail = `${stderrTail}${data.toString('utf8')}`.slice(-2000)
  })
  child.on('error', (error: NodeJS.ErrnoException) => {
    poller = null
    log.warn('[media] PowerShell 进程错误:', error.message)
    if (error.code === 'ENOENT') {
      supported = false
      currentMedia = createEmptyMediaInfo(false)
      broadcast(currentMedia)
      return
    }
    scheduleRestart()
  })
  child.on('close', (code) => {
    poller = null
    if (disposed || !supported) {
      return
    }
    if (stderrTail.trim().length > 0) {
      logThrottled('[media] PowerShell 轮询异常退出:', stderrTail.trim())
    } else if (code !== 0 && code !== null) {
      logThrottled('[media] PowerShell 轮询退出:', `code=${String(code)}`)
    }
    scheduleRestart()
  })
}

function parseControlOutput(stdout: string, stderr: string): MediaControlResult {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (line === undefined) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(line)
      if (isRecord(parsed) && typeof parsed['ok'] === 'boolean') {
        return {
          ok: parsed['ok'],
          message:
            typeof parsed['message'] === 'string'
              ? parsed['message'].slice(0, 300)
              : parsed['ok']
                ? '已发送媒体控制指令'
                : '媒体控制失败',
        }
      }
    } catch {
      // 继续尝试上一行
    }
  }

  const detail = stderr.trim()
  return {
    ok: false,
    message: detail.length > 0 ? `系统媒体控制失败：${detail.slice(-300)}` : '系统媒体控制没有返回结果',
  }
}

function runControlScript(action: MediaControlAction): Promise<MediaControlResult> {
  if (disposed) {
    return Promise.resolve({ ok: false, message: '应用正在退出，无法发送媒体控制指令' })
  }
  return new Promise((resolve) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let timer: NodeJS.Timeout | null = null
    let child: ChildProcess

    const finish = (result: MediaControlResult): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (activeControlChild === child) {
        activeControlChild = null
      }
      resolve(result)
    }

    try {
      child = spawnPowerShell(buildControlScript(action))
    } catch (error: unknown) {
      resolve({
        ok: false,
        message: `无法启动系统媒体控制：${error instanceof Error ? error.message : String(error)}`,
      })
      return
    }

    activeControlChild = child
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 进程可能已经退出
      }
      finish({ ok: false, message: '系统媒体控制超时，请重试' })
    }, CONTROL_TIMEOUT_MS)

    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString('utf8')
    })
    child.stderr?.on('data', (data: Buffer) => {
      stderr = `${stderr}${data.toString('utf8')}`.slice(-2000)
    })
    child.on('error', (error) => {
      finish({ ok: false, message: `系统媒体控制失败：${error.message}` })
    })
    child.on('close', () => {
      finish(parseControlOutput(stdout, stderr))
    })
  })
}

export function getMediaSnapshot(): MediaInfo {
  return {
    ...currentMedia,
    supported,
    available: supported && currentMedia.available,
  }
}

export interface ShellNotificationProbe {
  supported: boolean
  available: boolean
  fullscreen: boolean
  updatedAt: number
  degraded: boolean
}

/**
 * 复用媒体轮询的 PowerShell 进程查询 Windows Shell 通知状态。
 *
 * QUNS_RUNNING_D3D_FULL_SCREEN(3) 与 QUNS_PRESENTATION_MODE(4) 视为全屏；
 * 非 Windows、PowerShell 失败、增补查询脚本失败或结果过期都标 degraded，
 * 由 fullscreenDetector 回落到 Electron 近似，绝不能因此拒绝所有主动行为。
 */
export function getShellNotificationProbe(): ShellNotificationProbe {
  const now = Date.now()
  const fresh =
    shellProbeState !== null &&
    now - shellProbeUpdatedAt <= SHELL_PROBE_MAX_AGE_MS
  const available =
    process.platform === 'win32' &&
    supported &&
    fresh &&
    shellProbeState !== null &&
    shellProbeState > 0
  return {
    supported: process.platform === 'win32',
    available,
    fullscreen: available && (shellProbeState === 3 || shellProbeState === 4),
    updatedAt: shellProbeUpdatedAt,
    degraded: !available,
  }
}

/** 控制系统媒体；同一时间只执行一条指令，避免 PowerShell 进程互相踩 */
export function controlMedia(action: MediaControlAction): Promise<MediaControlResult> {
  if (disposed) {
    return Promise.resolve({ ok: false, message: '应用正在退出，无法发送媒体控制指令' })
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, message: '当前平台不支持系统媒体控制（仅 Windows 可用）' })
  }

  const task = controlChain.then(() => runControlScript(action))
  controlChain = task.then(
    () => undefined,
    () => undefined,
  )
  return task
}

/** 注册媒体 IPC；由 electron/ipc.ts 统一调用 */
export function registerMediaIpc(): void {
  ipcMain.handle(IPC_CHANNELS.mediaGet, (): MediaInfo => getMediaSnapshot())

  ipcMain.handle(
    IPC_CHANNELS.mediaControl,
    (_event, raw: unknown): Promise<MediaControlResult> => {
      if (!isMediaControlAction(raw)) {
        return Promise.resolve({ ok: false, message: '未知的媒体操作' })
      }
      return controlMedia(raw)
    },
  )
}

export function initMediaSession(): void {
  if (initialized) {
    return
  }
  initialized = true

  if (process.platform !== 'win32') {
    supported = false
    currentMedia = createEmptyMediaInfo(false)
    log.info('[media] 非 Windows 平台，系统媒体感知已禁用')
    return
  }

  log.info('[media] 启动 Windows SMTC 轮询（PowerShell / WinRT）')
  startPoller()
}

export interface MediaSessionRuntimeState {
  disposed: boolean
  pollerActive: boolean
  controlChildActive: boolean
  restartTimerActive: boolean
}

/** 只读：媒体轮询子进程与重启定时器状态；不包含媒体标题或路径。 */
export function getMediaSessionState(): MediaSessionRuntimeState {
  return {
    disposed,
    pollerActive: poller !== null,
    controlChildActive: activeControlChild !== null,
    restartTimerActive: restartTimer !== null,
  }
}

function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      resolve()
    }
    child.once('close', done)
    child.once('error', done)
    try {
      child.kill()
    } catch {
      done()
    }
  })
}

/** 退出时杀掉常驻轮询与在途控制 PowerShell，并等待子进程 close，避免留下孤儿进程。 */
export async function disposeMediaSession(): Promise<void> {
  disposed = true
  if (restartTimer !== null) {
    clearTimeout(restartTimer)
    restartTimer = null
  }

  const children = new Set<ChildProcess>()
  const pollerChild = poller
  poller = null
  if (pollerChild !== null) {
    children.add(pollerChild)
  }
  const controlChild = activeControlChild
  activeControlChild = null
  if (controlChild !== null) {
    children.add(controlChild)
  }

  await Promise.all(
    [...children].map((child) => {
      return terminateChild(child)
    }),
  )
}
