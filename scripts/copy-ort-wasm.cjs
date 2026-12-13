/**
 * 把 onnxruntime-web 的 wasm 运行时复制到 public/ort（Sprint 8.3）。
 *
 * 为什么不在运行时用 CDN：
 * - 应用定位是「完全本地」的桌面管家，离线时也必须能向量化；
 * - 打包后这些文件随 dist 一起进安装包，由 app:// 协议提供。
 *
 * 只复制单线程版本：Electron 页面没有 cross-origin isolation，
 * 多线程 wasm 需要 SharedArrayBuffer，会直接初始化失败。
 * SIMD 版是主路径，普通版是极老环境/检测失败时的兜底。
 */
const fs = require('node:fs')
const path = require('node:path')

const projectRoot = path.join(__dirname, '..')
const sourceDir = path.join(projectRoot, 'node_modules', 'onnxruntime-web', 'dist')
const targetDir = path.join(projectRoot, 'public', 'ort')
const files = ['ort-wasm.wasm', 'ort-wasm-simd.wasm']

fs.mkdirSync(targetDir, { recursive: true })

for (const file of files) {
  const source = path.join(sourceDir, file)
  const target = path.join(targetDir, file)
  if (!fs.existsSync(source)) {
    console.error(`[copy-ort-wasm] 缺少 ${source}，请先安装依赖`)
    process.exitCode = 1
    continue
  }

  const sourceSize = fs.statSync(source).size
  const targetSize = fs.existsSync(target) ? fs.statSync(target).size : -1
  if (sourceSize === targetSize) {
    continue
  }

  fs.copyFileSync(source, target)
  console.log(`[copy-ort-wasm] ${file} → public/ort/ (${sourceSize} bytes)`)
}
