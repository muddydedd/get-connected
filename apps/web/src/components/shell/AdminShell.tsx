import Link from 'next/link'
import type { ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { ThemeSwitcher } from '@/components/theme/ThemeSwitcher'
import { cn } from '@/lib/cn'
import { ADMIN_TABS, isImplemented, prefetchFor, type AdminTabKey } from '@/lib/navigation'
import { Header } from './Header'

export interface AdminShellProps {
  children: ReactNode
  active: AdminTabKey
  ownerLabel?: string
  /** Open report count for the Reports badge; hidden when absent or zero. */
  reportsCount?: number
  /**
   * The owner console header (references 33, 34, 36, 37) carries only the
   * "Owner" label and the keyhole shield; the theme switcher is not part of
   * that reference frame. Other admin contexts (the development shell
   * preview) keep the switcher unless they opt out.
   */
  themeSwitcher?: boolean
}

/**
 * Admin shell variant (Phase 04, UI04; references 32-37): header with the
 * owner label and shield glyph, a 162px section column and the 1170px content
 * grid. The side column collapses into a scrollable tab row on small screens.
 */
export function AdminShell({
  children,
  active,
  ownerLabel = 'Owner',
  reportsCount,
  themeSwitcher = true,
}: AdminShellProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header>
        <div className="u-row site-head__side">
          {themeSwitcher ? <ThemeSwitcher /> : null}
          <span className="u-row" style={{ gap: 12 }}>
            <small>{ownerLabel}</small>
            <PixelIcon name="ownerShield" size={19} />
          </span>
        </div>
      </Header>
      <main id="main" tabIndex={-1}>
        <div className="admin-main">
          <div className="admin-grid">
            <aside className="admin-side">
              <h3>Admin</h3>
              <nav className="admin-side__nav" aria-label="Admin sections">
                {ADMIN_TABS.map((tab) => {
                  const isActive = tab.key === active
                  const content = (
                    <>
                      <PixelIcon name={tab.icon} size={20} />
                      {tab.label}
                      {tab.key === 'reports' && reportsCount ? (
                        <span
                          className="badge admin-side__badge"
                          style={{ background: '#e18a9216', color: '#e18a92' }}
                        >
                          {reportsCount}
                        </span>
                      ) : null}
                    </>
                  )
                  // Sections owned by a later phase (Analytics: Phase 21) keep
                  // their reference look but do not navigate to a 404.
                  if (!isImplemented(tab.href)) {
                    return (
                      <span
                        key={tab.key}
                        className={cn('tab', 'admin-tab--staged')}
                        aria-disabled="true"
                        title={`${tab.label} arrives with the owner metrics phase (Phase 21)`}
                      >
                        {content}
                      </span>
                    )
                  }
                  return (
                    <Link
                      key={tab.key}
                      href={tab.href}
                      prefetch={prefetchFor(tab.href)}
                      className={cn('tab', isActive && 'active')}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      {content}
                    </Link>
                  )
                })}
              </nav>
            </aside>
            <div className="u-col" style={{ gap: 33 }}>
              {children}
            </div>
          </div>
        </div>
      </main>
    </>
  )
}
