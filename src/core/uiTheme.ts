/**
 * 设计 Token 的主题色派生。
 *
 * 只接受 #rgb / #rrggbb；非法值回落到默认靛蓝，避免把任意字符串写进
 * documentElement 的 CSS 变量。真正的设计 Token 值定义在 index.css 与
 * tailwind.config.js，本文件只负责运行时 accent。
 */

export const DEFAULT_UI_ACCENT = '#4f46e5'

const HEX_COLOR_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

export function resolveUiAccent(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? ''
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed : DEFAULT_UI_ACCENT
}
