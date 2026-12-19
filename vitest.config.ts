import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * 单元测试配置（Batch D0）。
 *
 * - 测试文件放在 tests/ 下，默认 node 环境：当前单测只覆盖纯函数，
 *   Electron / DOM 相关依赖在模块被导入时也不会访问浏览器对象。
 * - 别名与 vite.config.ts 保持一致，测试直接 import '@/core/...'。
 * - 与 vite.config.ts 分开，避免 electron 插件在跑单测时被加载。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./tests/setup.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
})
