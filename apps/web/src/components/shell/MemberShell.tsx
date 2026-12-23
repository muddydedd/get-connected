import type { CSSProperties, ReactNode } from 'react'
import { MemberInboxBridge } from '@/components/status/MemberInboxBridge'
import { ThemeSwitcher } from '@/components/theme/ThemeSwitcher'
import { cn } from '@/lib/cn'
import type { RailKey } from '@/lib/navigation'
import { Header } from './Header'
import { MobileNav } from './MobileNav'
import { RailNav } from './RailNav'

export interface MemberShellProps {
  children: ReactNode
  /** Max content width in px (840 for the dashboard, 920 for settings). */
  width?: number
  /** Active rail item; omit to derive it from the pathname. */
  active?: RailKey | null
  /** Fallback avatar for the mobile menu when no member profile is loaded (UI galleries). */
  avatarKey?: string | null
  /** Replace the rail entirely (for example with game room controls). */
  headerRight?: ReactNode
  wrapClassName?: string
}

/**
 * Member shell variant (Phase 04, UI04): header with the rail, then a
 * centred content column (reference 13/20/21 use 840–920px). Below 900px the
 * rail collapses into a Drawer opened from the header menu.
 */
export function MemberShell({
  children,
  width = 840,
  active,
  avatarKey,
  headerRight,
  wrapClassName,
}: MemberShellProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header>
        {headerRight ?? (
          <>
            <div className="member-head__mobile">
              <ThemeSwitcher />
              <MobileNav active={active ?? null} avatarKey={avatarKey} />
            </div>
            <RailNav active={active} avatarKey={avatarKey} />
          </>
        )}
      </Header>
      <main id="main" tabIndex={-1}>
        <div
          className={cn('shell-wrap', wrapClassName)}
          style={{ '--shell-w': `${width}px` } as CSSProperties}
        >
          {children}
        </div>
      </main>
      <MemberInboxBridge />
    </>
  )
}
