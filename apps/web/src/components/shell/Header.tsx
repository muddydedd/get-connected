import type { ReactNode } from 'react'
import { Brand } from '@/components/Brand'
import { StagedLink } from '@/components/public/StagedLink'
import { ThemeSwitcher } from '@/components/theme/ThemeSwitcher'
import { cn } from '@/lib/cn'

export interface HeaderProps {
  children: ReactNode
  className?: string
}

/**
 * Shared 92px header (76px side insets on desktop, Phase 04 UI04): the pixel
 * wordmark on the left and a variant-specific slot on the right (public
 * account actions, the member rail, game room controls or the admin label).
 */
export function Header({ children, className }: HeaderProps) {
  return (
    <header className={cn('site-head', className)}>
      <div className="site-head__wrap">
        <div className="site-head__inner">
          <Brand />
          {children}
        </div>
      </div>
    </header>
  )
}

/**
 * Public header (references 01, 28-30): theme switcher, "Log in" and
 * "Sign up". Both are staged links (Phase 05, P05.05) that become real links
 * the moment their route is registered: `/signup` shipped in Phase 06 and
 * `/login` in Phase 07, so today they navigate directly and the notice path
 * only remains for any future staged destination.
 */
export function PublicHeader() {
  return (
    <Header>
      <nav className="site-head__side" aria-label="Account and appearance">
        <ThemeSwitcher />
        <StagedLink className="head-link" href="/login" staged="login">
          Log in
        </StagedLink>
        <StagedLink className="btn ghost" href="/signup" staged="signup">
          Sign up
        </StagedLink>
      </nav>
    </Header>
  )
}
