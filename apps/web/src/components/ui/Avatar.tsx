import type { CSSProperties } from 'react'
import { avatarBackgroundStyle, avatarCell } from '@getconnected/contracts'
import { cn } from '@/lib/cn'

export interface AvatarProps {
  /** Opaque avatar key (`av-01` … `av-16`). Unknown keys fall back to `av-01`. */
  avatarKey: string | null | undefined
  /** Rendered diameter in CSS pixels. */
  size?: number
  /** Shows the square presence dot (online). */
  live?: boolean
  /** Accessible name. Without it the avatar is decorative and hidden. */
  label?: string
  /** Draws the box-coloured ring used when avatars stack. */
  ring?: boolean
  className?: string
  style?: CSSProperties
}

/**
 * Avatar (Phase 04, P04.01). Uses the shared avatar contract so the sprite
 * cell for a key can never diverge from what the API validates.
 */
export function Avatar({
  avatarKey,
  size = 40,
  live = false,
  label,
  ring = false,
  className,
  style,
}: AvatarProps) {
  const cell = avatarCell(avatarKey)
  const merged: CSSProperties = {
    width: size,
    height: size,
    ...avatarBackgroundStyle(cell.key),
    ...(ring ? { boxShadow: '0 0 0 3px var(--box)' } : null),
    ...style,
  }
  return (
    <span
      className={cn('av', live && 'live', className)}
      style={merged}
      data-avatar={cell.key}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  )
}

export interface AvatarStackProps {
  items: ReadonlyArray<{ avatarKey: string | null | undefined; label?: string }>
  size?: number
  className?: string
}

/** Overlapping avatar row from the reference (24% overlap, 3px box ring). */
export function AvatarStack({ items, size = 40, className }: AvatarStackProps) {
  return (
    <div className={cn('u-row', className)} style={{ gap: 0 }}>
      {items.map((item, index) => (
        <Avatar
          key={`${item.avatarKey ?? 'default'}-${index}`}
          avatarKey={item.avatarKey}
          size={size}
          label={item.label}
          ring
          style={index === 0 ? undefined : { marginLeft: -size * 0.24 }}
        />
      ))}
    </div>
  )
}
