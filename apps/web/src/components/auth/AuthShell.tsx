'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { Header } from '@/components/shell/Header'
import { prefetchFor } from '@/lib/navigation'

export interface AuthShellProps {
  /** Flips to true after hydration/fixture application so captures wait for the final paint. */
  ready?: boolean
  children: ReactNode
}

/**
 * Shared frame for references 03-06 (Phase 07): the 92px header with only the
 * "Home" link on the right, and the 792px stage holding one 422px column.
 * The same `.signup` classes as the signup journey are reused so type, field
 * and button pixels come from one place.
 */
export function AuthShell({ ready = false, children }: AuthShellProps) {
  return (
    <>
      <Header>
        <Link className="signup__home" href="/" prefetch={prefetchFor('/')}>
          <small>Home</small>
          <PixelIcon name="external" size={16} />
        </Link>
      </Header>
      <main className="signup" data-ready={ready ? 'true' : undefined}>
        {children}
      </main>
    </>
  )
}

export interface AuthHeadingProps {
  title: string
  subtitle: string
}

/** Heading block (h2 + one-line subtitle, 9px apart). */
export function AuthHeading({ title, subtitle }: AuthHeadingProps) {
  return (
    <div className="signup__heading">
      <h2>{title}</h2>
      <p>{subtitle}</p>
    </div>
  )
}

export interface AuthFooterProps {
  /** Quiet question before the accent link, e.g. "New here?" */
  prompt: string
  href: string
  linkLabel: string
}

/** Centred quiet line under the primary action (reference `.center` row). */
export function AuthFooter({ prompt, href, linkLabel }: AuthFooterProps) {
  return (
    <div className="auth__footer">
      {prompt}{' '}
      <Link className="auth__footer-link" href={href} prefetch={prefetchFor(href)}>
        <b>{linkLabel}</b>
      </Link>
    </div>
  )
}
