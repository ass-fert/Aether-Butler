import { Loader2, PieChart as PieChartIcon, RefreshCw, X } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useAppStore } from '@/store/useAppStore'
import type { CategoryExpenseTotal, DailyExpenseTotal } from '../../shared/ipc'

export interface ExpenseChartProps {
  open: boolean
  onClose: () => void
}

const TREND_DAYS = 7

/** 浅色毛玻璃 Tooltip：在暗色卡片上提亮，同时用深色文字保证可读性 */
const TOOLTIP_STYLE: CSSProperties = {
  background: 'rgba(255, 255, 255, 0.82)',
  backdropFilter: 'blur(10px)',
  border: '1px solid rgba(255, 255, 255, 0.7)',
  borderRadius: '10px',
  color: '#1f2937',
  fontSize: '12px',
  boxShadow: '0 8px 24px rgba(15, 23, 42, 0.18)',
}

const TOOLTIP_ITEM_STYLE: CSSProperties = { color: '#1f2937' }
const TOOLTIP_LABEL_STYLE: CSSProperties = { color: 'rgba(31, 41, 55, 0.65)' }

/** 坐标轴与网格：白/浅灰 + 低透明度，叠在深色毛玻璃上 */
const AXIS_TICK = { fill: 'rgba(255, 255, 255, 0.72)', fontSize: 11 }
const AXIS_LINE = { stroke: 'rgba(255, 255, 255, 0.22)' }
const GRID_STROKE = 'rgba(255, 255, 255, 0.8)'

interface RgbColor {
  r: number
  g: number
  b: number
}

interface HslColor {
  h: number
  s: number
  l: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 解析 #rgb / #rrggbb / rgb() / rgba()；失败返回 null */
function parseColor(value: string): RgbColor | null {
  const input = value.trim()
  const shortHex = /^#([0-9a-f]{3})$/i.exec(input)
  if (shortHex !== null) {
    const digits = shortHex[1] ?? ''
    return {
      r: Number.parseInt(`${digits[0]}${digits[0]}`, 16),
      g: Number.parseInt(`${digits[1]}${digits[1]}`, 16),
      b: Number.parseInt(`${digits[2]}${digits[2]}`, 16),
    }
  }

  const fullHex = /^#([0-9a-f]{6})$/i.exec(input)
  if (fullHex !== null) {
    const digits = fullHex[1] ?? ''
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
    }
  }

  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(input)
  if (rgb !== null) {
    return {
      r: clamp(Number(rgb[1] ?? 0), 0, 255),
      g: clamp(Number(rgb[2] ?? 0), 0, 255),
      b: clamp(Number(rgb[3] ?? 0), 0, 255),
    }
  }

  return null
}

function rgbToHsl(color: RgbColor): HslColor {
  const r = color.r / 255
  const g = color.g / 255
  const b = color.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min

  let h = 0
  if (delta > 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6
    } else if (max === g) {
      h = (b - r) / delta + 2
    } else {
      h = (r - g) / delta + 4
    }
  }

  const lightness = (max + min) / 2
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1))

  return {
    h: (h * 60 + 360) % 360,
    s: saturation * 100,
    l: lightness * 100,
  }
}

/**
 * 以主题色为基准，沿色相环左右偏移生成 7 个分类颜色。
 * 同时把亮度限制在 42%~70%，保证暗色毛玻璃上的扇区仍然清晰。
 */
function buildPiePalette(themeColor: string): string[] {
  const base = parseColor(themeColor) ?? { r: 79, g: 70, b: 229 }
  const hsl = rgbToHsl(base)
  const baseHue = hsl.s < 5 ? 230 : hsl.h
  const offsets = [0, 22, -22, 44, -44, 66, -66]

  return offsets.map((offset, index) => {
    const hue = (baseHue + offset + 360) % 360
    const saturation = clamp(hsl.s + (index === 0 ? 0 : 8), 40, 85)
    const lightness = clamp(hsl.l + (index % 2 === 0 ? 4 : -4), 42, 70)
    return `hsl(${Math.round(hue)} ${Math.round(saturation)}% ${Math.round(lightness)}%)`
  })
}

function currentMonth(): { key: string; label: string } {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return {
    key: `${now.getFullYear()}-${month}`,
    label: `${now.getFullYear()} 年 ${now.getMonth() + 1} 月`,
  }
}

function formatAmount(value: number): string {
  return `¥${value.toFixed(2)}`
}

function tooltipValue(value: unknown): string {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? formatAmount(numeric) : String(value)
}

/**
 * 财务可视化面板（Sprint 13）。
 *
 * 数据全部通过 preload 白名单 IPC 读取，渲染进程不碰 SQLite。
 * 图表容器必须有显式高度，否则 ResponsiveContainer 会量到 0 而完全不渲染；
 * 这里饼图 h-56、趋势图 h-64，都是写死的有效高度。
 */
export default function ExpenseChart({ open, onClose }: ExpenseChartProps): ReactElement {
  const themeColor = useAppStore((state) => state.layout.themeColor)
  const refreshKey = useAppStore((state) => state.expensePanelRefreshKey)
  const [month, setMonth] = useState<{ key: string; label: string }>(currentMonth)
  const [categories, setCategories] = useState<CategoryExpenseTotal[]>([])
  const [trend, setTrend] = useState<DailyExpenseTotal[]>([])
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState<number>(0)

  // 每次打开、AI 触发 show_expenses、手动重试都重新取数
  useEffect(() => {
    if (!open) {
      return
    }

    let disposed = false
    const nextMonth = currentMonth()
    setMonth(nextMonth)
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const [categoryData, trendData] = await Promise.all([
          window.electronAPI.getExpensesByCategory(nextMonth.key),
          window.electronAPI.getRecentExpensesTrend(TREND_DAYS),
        ])
        if (disposed) {
          return
        }
        setCategories(categoryData)
        setTrend(trendData)
      } catch (loadError: unknown) {
        if (disposed) {
          return
        }
        setCategories([])
        setTrend([])
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      } finally {
        if (!disposed) {
          setLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
    }
  }, [open, refreshKey, reloadKey])

  // Esc 关闭；只在打开时挂监听，关闭后不占用键盘
  useEffect(() => {
    if (!open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open, onClose])

  const total = categories.reduce((sum, item) => sum + item.total, 0)
  const hasData = categories.length > 0 || trend.some((item) => item.total > 0)
  const pieColors = useMemo(() => buildPiePalette(themeColor), [themeColor])

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="expense-chart-layer"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          <button
            type="button"
            aria-label="关闭财务图表"
            onClick={onClose}
            className="absolute inset-0 h-full w-full cursor-default bg-ink/35 backdrop-blur-sm"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="expense-chart-title"
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 260, damping: 26 }}
            className="relative max-h-[94vh] w-[min(920px,94vw)] overflow-y-auto rounded-3xl border border-white/20 bg-slate-900/60 p-6 text-white shadow-2xl backdrop-blur-2xl"
          >
            <header className="mb-5 flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className="flex h-8 w-8 items-center justify-center rounded-xl"
                    style={{ backgroundColor: `${themeColor}33`, color: '#fff' }}
                  >
                    <PieChartIcon className="h-4 w-4" strokeWidth={2} />
                  </span>
                  <h2 id="expense-chart-title" className="text-base font-semibold tracking-wide">
                    财务可视化
                  </h2>
                </div>
                <p className="mt-1.5 text-[11px] text-white/55">
                  {month.label} · 本月支出 {formatAmount(total)}
                </p>
              </div>

              <button
                type="button"
                aria-label="关闭财务图表"
                onClick={onClose}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white/70 transition-colors hover:bg-white/20 hover:text-white"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </header>

            {loading ? (
              <div className="flex h-[26rem] flex-col items-center justify-center gap-3 text-white/70">
                <Loader2 className="h-6 w-6 animate-spin" strokeWidth={2} />
                <p className="text-xs tracking-wider">正在读取账单…</p>
              </div>
            ) : error !== null ? (
              <div className="flex h-[26rem] flex-col items-center justify-center gap-3 text-center">
                <p className="text-sm text-rose-200">读取账单失败：{error}</p>
                <button
                  type="button"
                  onClick={() => {
                    setReloadKey((value) => value + 1)
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-[11px] text-white/80 transition-colors hover:bg-white/20"
                >
                  <RefreshCw className="h-3 w-3" strokeWidth={2} />
                  重试
                </button>
              </div>
            ) : !hasData ? (
              <div className="flex h-[26rem] flex-col items-center justify-center gap-2 text-center">
                <PieChartIcon className="h-9 w-9 text-white/25" strokeWidth={1.5} />
                <p className="text-sm text-white/80">主人，最近还没有记账哦~</p>
                <p className="text-[11px] text-white/40">对管家说「记一笔 20 块饭钱」就会出现在这里。</p>
              </div>
            ) : (
              <div className="space-y-5">
                <section>
                  <div className="mb-2 flex items-end justify-between">
                    <div>
                      <h3 className="text-sm font-medium text-white/90">本月支出分类</h3>
                      <p className="mt-0.5 text-[10px] text-white/40">按类别汇总，悬停查看金额</p>
                    </div>
                    <span className="font-mono text-xs text-white/60">{formatAmount(total)}</span>
                  </div>

                  {categories.length > 0 ? (
                    <>
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={categories}
                              dataKey="total"
                              nameKey="category"
                              cx="50%"
                              cy="50%"
                              innerRadius={58}
                              outerRadius={92}
                              paddingAngle={2}
                              stroke="rgba(255, 255, 255, 0.16)"
                              strokeWidth={1}
                              isAnimationActive={false}
                            >
                              {categories.map((item, index) => (
                                <Cell
                                  key={item.category}
                                  fill={pieColors[index % pieColors.length]}
                                />
                              ))}
                            </Pie>
                            <Tooltip
                              contentStyle={TOOLTIP_STYLE}
                              itemStyle={TOOLTIP_ITEM_STYLE}
                              labelStyle={TOOLTIP_LABEL_STYLE}
                              formatter={(value) => [tooltipValue(value), '支出']}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>

                      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                        {categories.map((item, index) => (
                          <div
                            key={item.category}
                            className="flex min-w-0 items-center gap-2 text-[11px]"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: pieColors[index % pieColors.length] }}
                            />
                            <span className="truncate text-white/65">{item.category}</span>
                            <span className="font-mono text-white/80">
                              {formatAmount(item.total)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="flex h-64 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-xs text-white/45">
                      本月还没有分类支出
                    </div>
                  )}
                </section>

                <section>
                  <div className="mb-2 flex items-end justify-between">
                    <div>
                      <h3 className="text-sm font-medium text-white/90">近 7 天支出趋势</h3>
                      <p className="mt-0.5 text-[10px] text-white/40">没有支出的日期以 0 补齐</p>
                    </div>
                    <span className="font-mono text-xs text-white/60">
                      {formatAmount(trend.reduce((sum, item) => sum + item.total, 0))}
                    </span>
                  </div>

                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={trend} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                        <defs>
                          <linearGradient id="expense-area-gradient" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={themeColor} stopOpacity={0.5} />
                            <stop offset="100%" stopColor={themeColor} stopOpacity={0.02} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          stroke={GRID_STROKE}
                          strokeOpacity={0.2}
                          vertical={false}
                        />
                        <XAxis
                          dataKey="date"
                          tick={AXIS_TICK}
                          axisLine={AXIS_LINE}
                          tickLine={false}
                          minTickGap={10}
                        />
                        <YAxis
                          width={44}
                          tick={AXIS_TICK}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip
                          contentStyle={TOOLTIP_STYLE}
                          itemStyle={TOOLTIP_ITEM_STYLE}
                          labelStyle={TOOLTIP_LABEL_STYLE}
                          cursor={{ stroke: 'rgba(255, 255, 255, 0.2)' }}
                          formatter={(value) => [tooltipValue(value), '支出']}
                        />
                        <Area
                          type="monotone"
                          dataKey="total"
                          stroke={themeColor}
                          strokeWidth={2.5}
                          fill="url(#expense-area-gradient)"
                          activeDot={{ r: 4, strokeWidth: 0, fill: '#fff' }}
                          isAnimationActive={false}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </section>
              </div>
            )}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
