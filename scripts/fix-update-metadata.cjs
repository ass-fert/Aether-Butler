/**
 * electron-builder 为 GitHub provider 生成 latest.yml 时，会把含非 ASCII 字符的
 * 安装包名替换成安全别名；而 win.artifactName 实际生成的文件仍是中文名。
 * 本脚本在 dist 后把 latest.yml 的 path / files[0].url 对齐到实际安装包，
 * 避免 electron-updater 下载 404。
 */

const fs = require('node:fs')
const path = require('node:path')

const projectRoot = path.resolve(__dirname, '..')
const packageJson = require(path.join(projectRoot, 'package.json'))
const builderConfig = require(path.join(projectRoot, 'electron-builder.json'))
const releaseDir = path.join(projectRoot, 'release')
const latestPath = path.join(releaseDir, 'latest.yml')

const template = builderConfig.win?.artifactName
if (typeof template !== 'string' || template.length === 0) {
  console.error('[fix-update-metadata] electron-builder.json 缺少 win.artifactName')
  process.exit(1)
}

const installerName = template
  .replace(/\$\{version\}/g, String(packageJson.version))
  .replace(/\$\{arch\}/g, process.arch)
  .replace(/\$\{ext\}/g, 'exe')

const installerPath = path.join(releaseDir, installerName)
if (!fs.existsSync(installerPath)) {
  console.error(`[fix-update-metadata] 找不到安装包: ${installerName}`)
  process.exit(1)
}

let latest
try {
  latest = fs.readFileSync(latestPath, 'utf8')
} catch (error) {
  console.error(
    '[fix-update-metadata] 读不到 release/latest.yml:',
    error instanceof Error ? error.message : String(error),
  )
  process.exit(1)
}

// 只改第一个 files[].url 和兼容字段 path；sha512/size/releaseDate 原样保留。
const updated = latest
  .replace(/^(\s*-\s*url:\s*).*$/m, `$1${installerName}`)
  .replace(/^path:\s*.*$/m, `path: ${installerName}`)

if (updated === latest) {
  console.info('[fix-update-metadata] latest.yml 无需修改')
  process.exit(0)
}

fs.writeFileSync(latestPath, updated, 'utf8')
console.info(`[fix-update-metadata] latest.yml 已对齐到 ${installerName}`)
