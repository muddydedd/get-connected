import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface TagProps {
  children: ReactNode
  /** Selected state = reference `.tag.sel`. */
  selected?: boolean
  icon?: IconName
  className?: string
}

function TagContent({ icon, children }: Pick<TagProps, 'icon' | 'children'>) {
  return (
    <>
      {icon ? <PixelIcon name={icon} size={15} /> : null}
      {children}
    </>
  )
}

/** Non-interactive interest/hobby chip (`.tag`). */
export function Tag({ children, selected = false, icon, className }: TagProps) {
  return (
    <span className={cn('tag', selected && 'sel', className)}>
      <TagContent icon={icon}>{children}</TagContent>
    </span>
  )
}

export interface TagToggleProps extends TagProps {
  onToggle: () => void
  disabled?: boolean
}

/**
 * Selectable interest/hobby chip. Uses a real button with `aria-pressed`;
 * long labels (for example Bangla names) wrap instead of being clipped when
 * the caller opts in through `className`.
 */
export function TagToggle({
  children,
  selected = false,
  icon,
  className,
  onToggle,
  disabled = false,
}: TagToggleProps) {
  return (
    <button
      type="button"
      className={cn('tag', selected && 'sel', className)}
      aria-pressed={selected}
      onClick={onToggle}
      disabled={disabled}
    >
      <TagContent icon={icon}>{children}</TagContent>
    </button>
  )
}

export interface BadgeProps {
  children: ReactNode
  tone?: 'accent' | 'muted' | 'danger'
  className?: string
}

/** Small count/status label (`.badge`). */
export function Badge({ children, tone = 'accent', className }: BadgeProps) {
  return (
    <span
      className={cn(
        'badge',
        tone === 'muted' && 'badge--muted',
        tone === 'danger' && 'badge--danger',
        className,
      )}
    >
      {children}
    </span>
  )
}
