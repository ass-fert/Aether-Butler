import type { ReactElement } from 'react'

export interface SkeletonProps {
  className?: string
  count?: number
}

/** 骨架占位块：真正的加载状态由容器负责 role=status / aria-busy。 */
export default function Skeleton({
  className = '',
  count = 1,
}: SkeletonProps): ReactElement {
  const items = Array.from({ length: Math.max(1, Math.trunc(count)) })
  return (
    <>
      {items.map((_, index) => (
        <div
          key={index}
          aria-hidden
          className={`motion-safe:animate-pulse rounded-ui-md bg-surface-muted ${className}`.trim()}
        />
      ))}
    </>
  )
}
