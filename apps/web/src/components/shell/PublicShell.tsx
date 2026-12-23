import type { ReactNode } from 'react'
import { PublicFooter } from '@/components/public/PublicFooter'
import { Header, PublicHeader } from './Header'

export interface PublicShellProps {
  children: ReactNode
  /**
   * Footer under the content: `true` renders the standard public footer
   * (online count + How it works, Games, Guidelines, Feedback), a node renders
   * that footer instead, and the default `false` omits it (status screens
   * 38/39/50).
   */
  footer?: boolean | ReactNode
}

/**
 * Public shell variant (Phase 04, UI04; footer wired in Phase 05): skip link,
 * public header (theme switcher, Log in, Sign up), main landmark and an
 * optional footer.
 */
export function PublicShell({ children, footer = false }: PublicShellProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <PublicHeader />
      <main id="main" tabIndex={-1}>
        {children}
      </main>
      {footer === true ? <PublicFooter /> : footer || null}
    </>
  )
}

/** Header-only entry point for callers that compose their own landmarks. */
export { Header }
