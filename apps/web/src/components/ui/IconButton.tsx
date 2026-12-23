import type { ComponentPropsWithoutRef } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

export interface IconButtonProps extends Omit<
  ComponentPropsWithoutRef<'button'>,
  'aria-label' | 'children' | 'className'
> {
  icon: IconName
  /** Required accessible name for the icon-only action. */
  label: string
  /** Icon size in CSS pixels; the hit area stays at least 44×44. */
  iconSize?: number
  /** `head` adds the negative margin used in the 28px-gap header row. */
  tone?: 'default' | 'head'
  className?: string
}

/**
 * Icon-only action (Phase 04). The name is mandatory so every icon button has
 * a keyboard and screen-reader label; the glyph itself is decorative.
 */
export function IconButton({
  icon,
  label,
  iconSize = 18,
  tone = 'default',
  className,
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cn('icon-btn', tone === 'head' && 'icon-btn--head', className)}
      aria-label={label}
      {...rest}
    >
      <PixelIcon name={icon} size={iconSize} />
    </button>
  )
}
