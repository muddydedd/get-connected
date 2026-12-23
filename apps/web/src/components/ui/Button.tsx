import Link from 'next/link'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { prefetchFor } from '@/lib/navigation'

/**
 * Buttons (Phase 04, P04.01/P04.02).
 *
 * - primary: stepped CTA, hot fill, `.btn.main`
 * - secondary: outlined `.btn.ghost` (the header "Sign up" action)
 * - soft: filled secondary for dense surfaces
 * - quiet: text-only until hovered
 *
 * Sizes: sm (37px), md (46px), lg (52px, the reference `.big`). Icons sit on
 * either side of the label and are hidden from assistive tech; the label is
 * the accessible name.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'soft' | 'quiet'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonStyleOptions {
  variant?: ButtonVariant
  size?: ButtonSize
  wide?: boolean
  className?: string
}

export function buttonClassName({
  variant = 'secondary',
  size = 'md',
  wide = false,
  className,
}: ButtonStyleOptions = {}): string {
  return cn(
    'btn',
    variant === 'primary' && 'main',
    variant === 'secondary' && 'ghost',
    variant === 'soft' && 'soft',
    size === 'sm' && 'sm',
    size === 'lg' && 'big',
    wide && 'wide',
    className,
  )
}

export interface ButtonProps
  extends Omit<ComponentPropsWithoutRef<'button'>, 'className'>, ButtonStyleOptions {
  leadingIcon?: ReactNode
  trailingIcon?: ReactNode
  /** Shows a busy state and disables the button while a request runs. */
  loading?: boolean
}

export function Button({
  variant,
  size,
  wide,
  className,
  leadingIcon,
  trailingIcon,
  loading = false,
  disabled,
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClassName({ variant, size, wide, className })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {leadingIcon}
      {children}
      {trailingIcon}
    </button>
  )
}

export interface ButtonLinkProps
  extends Omit<ComponentPropsWithoutRef<typeof Link>, 'className'>, ButtonStyleOptions {
  leadingIcon?: ReactNode
  trailingIcon?: ReactNode
}

/** A navigation action that looks like a button (still a real link). */
export function ButtonLink({
  variant,
  size,
  wide,
  className,
  leadingIcon,
  trailingIcon,
  children,
  href,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link
      href={href}
      className={buttonClassName({ variant, size, wide, className })}
      prefetch={prefetchFor(String(href))}
      {...rest}
    >
      {leadingIcon}
      {children}
      {trailingIcon}
    </Link>
  )
}
