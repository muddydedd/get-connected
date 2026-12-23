import type { CSSProperties } from 'react'
import { cn } from '@/lib/cn'

export interface SkeletonProps {
  /** CSS width; defaults to 100%. */
  width?: number | string
  /** CSS height; defaults to 14px. */
  height?: number | string
  circle?: boolean
  className?: string
  style?: CSSProperties
}

/**
 * Loading placeholder (Phase 04). Purely decorative: hidden from assistive
 * tech, which should receive a separate status message from the caller.
 * The shimmer only runs when the visitor has not asked for reduced motion.
 */
export function Skeleton({
  width = '100%',
  height = 14,
  circle = false,
  className,
  style,
}: SkeletonProps) {
  return (
    <span
      className={cn('skeleton', circle && 'skeleton--circle', className)}
      style={{ width, height, ...style }}
      aria-hidden="true"
    />
  )
}

export interface SkeletonTextProps {
  lines?: number
  className?: string
}

export function SkeletonText({ lines = 3, className }: SkeletonTextProps) {
  return (
    <span
      className={cn('u-stack', className)}
      style={{ gap: 8 }}
      role="status"
      aria-label="Loading"
    >
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className="skeleton--text"
          width={index === lines - 1 && lines > 1 ? '62%' : '100%'}
        />
      ))}
    </span>
  )
}
