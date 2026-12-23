import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface EmptyStateProps {
  icon?: IconName
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  headingLevel?: 2 | 3
  className?: string
}

/**
 * Empty state (Phase 04, P04.04): a tile glyph, a short title, one line of
 * explanation and an optional next step. Used when lists, search results or
 * conversations have nothing to show yet.
 */
export function EmptyState({
  icon = 'search',
  title,
  description,
  action,
  headingLevel = 2,
  className,
}: EmptyStateProps) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2'
  return (
    <div className={cn('empty', className)}>
      <span className="tile tile--md" aria-hidden="true">
        <PixelIcon name={icon} size={30} />
      </span>
      <Heading>{title}</Heading>
      {description ? <p>{description}</p> : null}
      {action ? <div className="status__actions">{action}</div> : null}
    </div>
  )
}
