import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  X,
  XCircle,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FocusEvent, ReactElement } from 'react'
import { Button, IconButton } from '@/components/ui'
import {
  dismissOverlay,
  setOverlayCollapsed,
  setOverlayPaused,
  useOverlayQueue,
  type OverlayItem,
  type OverlayTone,
} from '@/core/overlayQueue'

const TONE_META: Record<
  OverlayTone,
  { icon: typeof Info; iconClass: string; borderClass: string }
> = {
  info: {
    icon: Info,
    iconClass: 'text-accent',
    borderClass: 'border-border',
  },
  success: {
    icon: CheckCircle2,
    iconClass: 'text-success',
    borderClass: 'border-emerald-200/80',
  },
  warning: {
    icon: AlertTriangle,
    iconClass: 'text-warning',
    borderClass: 'border-amber-200/80',
  },
  error: {
    icon: XCircle,
    iconClass: 'text-danger',
    borderClass: 'border-rose-200/80',
  },
}

function OverlayCard({ item }: { item: OverlayItem }): ReactElement {
  const [hovered, setHovered] = useState<boolean>(false)
  const [focused, setFocused] = useState<boolean>(false)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const measuredRevisionRef = useRef<number | null>(null)
  const { icon: Icon, iconClass, borderClass } = TONE_META[item.tone]
  const important = item.tone === 'warning' || item.tone === 'error'

  useEffect(() => {
    setOverlayPaused(item.id, hovered || focused)
  }, [focused, hovered, item.id])

  // 每次内容 revision 变化后测一次自然高度；超过卡片上限就按胶囊入列。
  // 测量在 layout 阶段完成，并在同一帧恢复 maxHeight，避免展开闪现。
  useLayoutEffect(() => {
    if (item.collapsed || measuredRevisionRef.current === item.revision) {
      return
    }
    const card = cardRef.current
    if (card === null) {
      return
    }
    const maxHeight = Number.parseFloat(
      window.getComputedStyle(card).maxHeight,
    )
    measuredRevisionRef.current = item.revision
    if (!Number.isFinite(maxHeight)) {
      return
    }
    const previousMaxHeight = card.style.maxHeight
    card.style.maxHeight = 'none'
    const naturalHeight = card.scrollHeight
    card.style.maxHeight = previousMaxHeight
    if (naturalHeight > maxHeight + 2) {
      setOverlayCollapsed(item.id, true)
    }
  }, [item.collapsed, item.id, item.revision])

  const handleBlur = (event: FocusEvent<HTMLElement>): void => {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) {
      return
    }
    setFocused(false)
  }

  return (
    <article
      aria-live={important ? 'polite' : 'off'}
      onPointerEnter={() => {
        setHovered(true)
      }}
      onPointerLeave={() => {
        setHovered(false)
      }}
      onFocusCapture={() => {
        setFocused(true)
      }}
      onBlurCapture={handleBlur}
      className={`pointer-events-auto max-w-full ${item.collapsed ? '' : 'w-full'}`}
    >
      {item.collapsed ? (
        <div
          className={`flex max-w-full items-center gap-2 rounded-ui-pill border bg-surface-strong px-2.5 py-1.5 shadow-float backdrop-blur-light ${borderClass}`}
        >
          <Button
            variant="ghost"
            size="sm"
            justify="start"
            icon={<Icon className={`h-3.5 w-3.5 shrink-0 ${iconClass}`} strokeWidth={2} />}
            aria-label={`展开浮层：${item.title}`}
            aria-expanded={false}
            onClick={() => {
              setOverlayCollapsed(item.id, false)
            }}
            className="min-w-0 flex-1"
          >
            <span className="truncate text-caption font-medium text-main">
              {item.title}
            </span>
            <ChevronDown className="h-3 w-3 shrink-0 text-muted" strokeWidth={2} />
          </Button>
          {item.dismissible ? (
            <IconButton
              label="关闭提示"
              size="sm"
              icon={<X className="h-3 w-3" strokeWidth={2} />}
              onClick={() => {
                dismissOverlay(item.id)
              }}
              className="shrink-0"
            />
          ) : null}
        </div>
      ) : (
        <div
          ref={cardRef}
          className={`flex max-h-[clamp(96px,18vh,160px)] w-full flex-col overflow-hidden rounded-ui-lg border bg-surface-strong px-3.5 py-3 shadow-float backdrop-blur-strong ${borderClass}`}
        >
          <div className="flex shrink-0 items-center gap-2">
            <Icon className={`h-3.5 w-3.5 shrink-0 ${iconClass}`} strokeWidth={2} />
            <Button
              variant="ghost"
              size="sm"
              justify="start"
              aria-label={`收起浮层：${item.title}`}
              aria-expanded
              onClick={() => {
                setOverlayCollapsed(item.id, true)
              }}
              className="min-w-0 flex-1"
            >
              <span className="truncate text-body font-semibold text-main">{item.title}</span>
              <ChevronUp className="h-3 w-3 shrink-0 text-muted" strokeWidth={2} />
            </Button>
            {item.dismissible ? (
              <IconButton
                label="关闭提示"
                size="sm"
                icon={<X className="h-3 w-3" strokeWidth={2} />}
                onClick={() => {
                  dismissOverlay(item.id)
                }}
                className="shrink-0"
              />
            ) : null}
          </div>

          {item.detail !== undefined && item.detail.length > 0 ? (
            <div className="mt-1.5 min-h-0 flex-auto overflow-y-auto whitespace-pre-wrap break-words text-caption leading-relaxed text-muted">
              {item.detail}
            </div>
          ) : null}

          {item.actions.length > 0 ? (
            <div className="mt-2 flex shrink-0 flex-wrap justify-end gap-1.5">
              {item.actions.map((action) => (
                <Button
                  key={action.id}
                  variant={
                    action.tone === 'primary'
                      ? 'primary'
                      : action.tone === 'danger'
                        ? 'danger'
                        : 'secondary'
                  }
                  size="sm"
                  onClick={() => {
                    action.onSelect()
                  }}
                >
                  {action.label}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </article>
  )
}

/**
 * 左下角即时提示宿主：最多 2 条可见，位于现有“待机中”状态胶囊上方。
 * 不属于聊天流的提示才走这里。
 */
export default function NotificationOverlay(): ReactElement | null {
  const overlays = useOverlayQueue()
  if (overlays.length === 0) {
    return null
  }

  return (
    <section
      aria-label="即时提示"
      className="pointer-events-none fixed bottom-16 left-5 z-50 flex w-[min(340px,calc(100vw-40px))] flex-col gap-2"
    >
      {overlays.map((item) => (
        <OverlayCard key={item.id} item={item} />
      ))}
    </section>
  )
}
