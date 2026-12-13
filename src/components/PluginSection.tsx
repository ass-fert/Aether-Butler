import { FileCode2, FolderOpen, Loader2, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { PluginListResult } from '../../shared/ipc'
import { HighlightField } from '@/components/settings/SettingsSearchContext'

export interface PluginSectionProps {
  themeColor: string
  active: boolean
}

const EMPTY_LIST: PluginListResult = { dir: '', plugins: [] }

/**
 * 用户插件面板（Sprint 8.5）。
 * 插件本身在主进程 vm 沙箱内执行；这里只负责列目录、重载、打开文件夹。
 */
export default function PluginSection({ themeColor, active }: PluginSectionProps): ReactElement {
  const [list, setList] = useState<PluginListResult>(EMPTY_LIST)
  const [loading, setLoading] = useState<boolean>(false)
  const [hint, setHint] = useState<string>('')
  const [expanded, setExpanded] = useState<boolean>(false)

  const refresh = useCallback(async (reload: boolean): Promise<void> => {
    setLoading(true)
    setHint('')
    try {
      const result = reload
        ? await window.electronAPI.reloadPlugins()
        : await window.electronAPI.listPlugins()
      setList(result)
      const okCount = result.plugins.filter((plugin) => plugin.error === null).length
      setHint(
        reload
          ? `已重新扫描：${String(okCount)} 个可用，${String(result.plugins.length - okCount)} 个失败`
          : `共 ${String(result.plugins.length)} 个插件，${String(okCount)} 个可用`,
      )
    } catch (error: unknown) {
      setHint(`读取插件失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active) {
      void refresh(false)
    }
  }, [active, refresh])

  return (
    <div className="space-y-3">
      <HighlightField fieldId="plugins-list">
        <section className="space-y-2.5 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink">
              <FileCode2 className="h-3.5 w-3.5" strokeWidth={2} />
              本地插件
            </h3>
            <p className="mt-1 text-[10px] leading-relaxed text-ink-faint">
              把 .js / .cjs 放进插件目录，实现 onUserInput / onAIResponse /
              onActionTriggered。插件运行在受限 vm 上下文，可用 fetch 与 api.emit。
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-white/70 bg-white/60 px-2.5 py-1 text-[10px] text-ink-soft">
            {list.plugins.length} 个
          </span>
        </div>

        <p className="select-text break-all rounded-xl bg-white/60 px-3 py-2 font-mono text-[10px] leading-relaxed text-ink-faint">
          {list.dir.length > 0 ? list.dir : '插件目录读取中…'}
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              void refresh(true)
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white shadow-card transition-opacity disabled:opacity-60"
            style={{ backgroundColor: themeColor }}
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} />
            )}
            重新加载
          </button>
          <button
            type="button"
            onClick={() => {
              void window.electronAPI.openPluginDir().then((ok) => {
                if (!ok) setHint('无法打开插件目录')
              })
            }}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-white/70 bg-white/70 px-3 py-2 text-xs font-semibold text-ink-soft transition-colors hover:bg-white/90"
          >
            <FolderOpen className="h-3.5 w-3.5" strokeWidth={2} />
            打开目录
          </button>
        </div>

        {hint.length > 0 ? (
          <p className="rounded-lg bg-white/60 px-3 py-2 text-[10px] leading-relaxed text-ink-soft">
            {hint}
          </p>
        ) : null}
        </section>
      </HighlightField>

      <HighlightField fieldId="plugins-dir">
        <section className="space-y-2 rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <h3 className="text-xs font-semibold tracking-wide text-ink">已加载插件</h3>
        {list.plugins.length === 0 ? (
          <p className="rounded-xl bg-white/60 px-3 py-2 text-[10px] leading-relaxed text-ink-faint">
            还没有插件。打开目录放入 .js 后点击「重新加载」即可。
          </p>
        ) : (
          <div className="space-y-2">
            {list.plugins.map((plugin) => (
              <div
                key={plugin.file}
                className="rounded-xl border border-white/50 bg-white/30 px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-[11px] font-semibold text-ink">{plugin.name}</p>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] ${
                      plugin.error === null
                        ? 'bg-emerald-50 text-emerald-600'
                        : 'bg-rose-50 text-rose-600'
                    }`}
                  >
                    {plugin.error === null ? '已加载' : '加载失败'}
                  </span>
                </div>
                <p className="mt-0.5 truncate font-mono text-[10px] text-ink-faint">{plugin.file}</p>
                <p className="mt-1 text-[10px] text-ink-soft">
                  hooks：{plugin.hooks.length > 0 ? plugin.hooks.join(' / ') : '无'}
                </p>
                {plugin.error !== null ? (
                  <p className="mt-1 break-words rounded-lg bg-rose-50/80 px-2 py-1 text-[10px] leading-relaxed text-rose-600">
                    {plugin.error}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
        </section>
      </HighlightField>

      <section className="rounded-2xl border border-white/60 bg-white/40 p-3.5">
        <button
          type="button"
          onClick={() => setExpanded((previous) => !previous)}
          className="text-[11px] font-medium tracking-wider text-ink-soft"
        >
          {expanded ? '收起插件 API 示例' : '查看插件 API 示例'}
        </button>
        {expanded ? (
          <pre className="select-text mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-ink/90 px-3 py-2 font-mono text-[10px] leading-relaxed text-halo-100">
{`module.exports = {
  name: 'MyCustomPlugin',
  onAIResponse: async (data, api) => {
    if (data.text.includes('开灯')) {
      return {
        action: 'control_mqtt',
        payload: { topic: 'home/light', msg: 'on' },
      }
    }
  },
}`}
          </pre>
        ) : null}
      </section>
    </div>
  )
}
