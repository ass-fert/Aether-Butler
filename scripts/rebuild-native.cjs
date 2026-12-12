/**
 * 原生模块重建脚本（Sprint 6.3）。
 *
 * 为什么不用 `electron-rebuild -f -w better-sqlite3`：
 * better-sqlite3 的 binding.gyp 里有一道「预编译包存在就跳过编译」的开关：
 *
 *   'force_build%': 0,
 *   'prebuild_exists%': '<!(node lib/binding.js)',
 *   ['force_build==1 or prebuild_exists==0', { 真正的源码构建 }, { 'type': 'none' }]
 *
 * 因为包里自带 prebuilds/win32-x64.node（Node ABI），prebuild_exists 恒为 1，
 * 于是 gyp 生成的是一个 `type: none` 的空工程 —— MSBuild 会「成功」退出，
 * 但什么也不编译。electron-rebuild 会把这个空成功当成成功，于是你得到一句
 * “✔ Rebuild Complete”，却没有 build/Release/better_sqlite3.node。
 *
 * 解法是显式传 `--force_build=1`，让 gyp 走真正的源码构建分支。
 * 这个脚本就是为了把这一串参数固化下来，避免下次 npm install 后又踩同一个坑。
 */

const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const projectRoot = path.resolve(__dirname, '..')
const moduleDir = path.join(projectRoot, 'node_modules', 'better-sqlite3')

if (!fs.existsSync(moduleDir)) {
  console.error('[rebuild-native] 找不到 node_modules/better-sqlite3，请先 npm install')
  process.exit(1)
}

let electronVersion
try {
  electronVersion = require(path.join(projectRoot, 'node_modules', 'electron', 'package.json')).version
} catch (error) {
  console.error('[rebuild-native] 读不到 electron 版本:', error instanceof Error ? error.message : error)
  process.exit(1)
}

const nodeGyp = path.join(projectRoot, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js')
if (!fs.existsSync(nodeGyp)) {
  console.error('[rebuild-native] 找不到 node-gyp，请先 npm install')
  process.exit(1)
}

const args = [
  nodeGyp,
  'rebuild',
  `--target=${electronVersion}`,
  `--arch=${process.arch}`,
  '--dist-url=https://electronjs.org/headers',
  '--force_build=1',
]

console.info(`[rebuild-native] 为 Electron ${electronVersion} (${process.arch}) 重建 better-sqlite3…`)

const result = spawnSync(process.execPath, args, { cwd: moduleDir, stdio: 'inherit' })

if (result.status !== 0) {
  console.error('[rebuild-native] 重建失败，退出码:', result.status)
  process.exit(result.status === null ? 1 : result.status)
}

const binary = path.join(moduleDir, 'build', 'Release', 'better_sqlite3.node')
if (!fs.existsSync(binary)) {
  // 这正是 electron-rebuild 会漏掉的场景：命令成功但没有产物
  console.error('[rebuild-native] 命令成功但没生成 better_sqlite3.node —— 检查 force_build 是否生效')
  process.exit(1)
}

const size = fs.statSync(binary).size
console.info(`[rebuild-native] 完成：${binary}（${size} bytes）`)
