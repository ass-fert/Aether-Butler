import { fileURLToPath, URL } from 'node:url'
import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'
import wasm from 'vite-plugin-wasm'

/**
 * 主进程 / 预加载脚本中必须保持 external 的原生模块。
 * better-sqlite3 含 .node 二进制，被打包进 bundle 会直接崩溃；
 * mqtt / nodemailer / node-schedule 为 CommonJS 且依赖动态 require，同样外置。
 *
 * Sprint 13 追加 @runanywhere/*：SDK 用 __dirname 定位宿主脚本
 * （dist/process/host.js）与 prebuilds 里的 .node/.dll，一旦被 rollup 内联，
 * 这些相对路径全部失效。保持 external 后，运行时 require 到的就是
 * node_modules 下的真实文件，打包时再由 electron-builder 的 asarUnpack 解出来。
 *
 * Sprint 8.1 追加 electron-log / electron-updater：
 * 两者都是 CJS 且带运行时动态 require（electron-updater 还要读 userData 下的
 * app-update.yml），被内联进 bundle 后要么路径失效，要么体积暴涨。
 */
const MAIN_EXTERNALS: (string | RegExp)[] = [
  'electron',
  ...builtinModules,
  ...builtinModules.map((mod) => `node:${mod}`),
  'better-sqlite3',
  'mqtt',
  'nodemailer',
  'node-schedule',
  'electron-log',
  'electron-log/main',
  'electron-updater',
  'express',
  'ws',
  'qrcode',
  /^@runanywhere\//,
]

export default defineConfig({
  // 打包后通过 file:// 加载 index.html，必须使用相对路径
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  /**
   * transformers.js 内含大量动态 import 与 wasm 加载逻辑，
   * 交给 esbuild 预打包容易把 fs/path 的浏览器垫片处理错；
   * 直接排除，让 Vite 按源码 ESM 处理。
   */
  optimizeDeps: {
    exclude: ['@xenova/transformers'],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    // voy-search 的 wasm 胶水代码用顶层 await 实例化 WebAssembly；
    // Electron 45 的 Chromium 156 原生支持 ES2022，不需要再降级转译
    target: 'es2022',
    rollupOptions: {
      output: {
        /**
         * 手动分包（Sprint 3.1 的承诺）：
         * pixi 与 Live2D 是最大的两块，framer-motion 次之。
         * 拆开之后首屏只需要 react + 应用代码，pixi 与模型相关代码可以晚一拍加载，
         * 也让「改业务代码」时的缓存命中更稳（vendor 不变就不重新下载）。
         */
        manualChunks: (id: string): string | undefined => {
          if (id.includes('node_modules/pixi.js') || id.includes('node_modules/@pixi/')) {
            return 'vendor-pixi'
          }
          if (id.includes('node_modules/framer-motion') || id.includes('node_modules/motion-')) {
            return 'vendor-motion'
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) {
            return 'vendor-react'
          }
          return undefined
        },
      },
    },
    // 打包后单文件超 500kB 属预期（pixi 本体就 400+），不刷警告
    chunkSizeWarningLimit: 900,
  },
  plugins: [
    react(),
    // voy-search 的 wasm-pack 产物用 `import * as wasm from './x.wasm'`，
    // 原生 Vite 只会把它当 URL；这个插件把它转成真正的 WebAssembly 模块。
    wasm(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          build: {
            outDir: 'dist-electron',
            emptyOutDir: false,
            sourcemap: true,
            minify: false,
            rollupOptions: {
              external: MAIN_EXTERNALS,
              output: {
                // package.json 中没有 "type": "module"，主进程必须输出 CJS
                format: 'cjs',
                entryFileNames: '[name].js',
              },
            },
          },
        },
      },
      preload: {
        input: 'electron/preload.ts',
        vite: {
          build: {
            outDir: 'dist-electron',
            emptyOutDir: false,
            sourcemap: true,
            minify: false,
            rollupOptions: {
              external: MAIN_EXTERNALS,
              output: {
                // sandbox: true 的预加载脚本只能是 CommonJS，不能是 ESM
                format: 'cjs',
                entryFileNames: '[name].js',
              },
            },
          },
        },
      },
    }),
  ],
  /**
   * 向量化 Worker 必须用 ES 格式：
   * 它要 import wasm 模块与共享 chunk，IIFE 格式不支持代码分割。
   */
  worker: {
    format: 'es',
    plugins: () => [wasm()],
  },
})
