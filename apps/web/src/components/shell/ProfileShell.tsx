import Link from 'next/link'
import type { ReactNode } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { Avatar } from '@/components/ui/Avatar'
import { prefetchFor, type RailKey } from '@/lib/navigation'
import { AccountMenu } from './AccountMenu'
import { Header } from './Header'
import { MobileNav } from './MobileNav'

export interface ProfileShellProps {
  children: ReactNode
  active?: RailKey | null
  /** The signed-in viewer's avatar key (phone bottom bar; rail menus fall back to it). */
  avatarKey?: string | null
  /** Centre label of the mobile top bar (reference 52/53). */
  mobileTitle?: string
  mobileBackHref?: string
}

/**
 * Profile shell variant (Phase 04, UI04; rebuilt in Phase 09, UI09).
 *
 * Desktop keeps the 92px header with the wordmark on the left and only the
 * notification bell plus the viewer's 33px avatar menu on the right
 * (reference 14/45-47; no three-panel rail). Small screens swap the header
 * for the 72px top bar from references 52/53 (back, "Profile", menu) and gain
 * the bottom bar with rooms, games, chats and the viewer's avatar.
 */
export function ProfileShell({
  children,
  active = null,
  avatarKey,
  mobileTitle = 'Profile',
  mobileBackHref = '/dashboard',
}: ProfileShellProps) {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="profile-page">
        <Header className="profile-head">
          <div className="profile-head__side">
            <StagedLink
              className="profile-head__bell"
              href="/notifications"
              staged="notifications"
              ariaLabel="Notifications"
            >
              <PixelIcon name="bell" size={19} />
            </StagedLink>
            <AccountMenu variant="profile" />
          </div>
        </Header>
        <div className="profile-mobile-bar">
          <Link
            href={mobileBackHref}
            prefetch={prefetchFor(mobileBackHref)}
            className="icon-btn"
            aria-label="Go back"
          >
            <PixelIcon name="back" size={19} />
          </Link>
          <small className="profile-mobile-bar__spacer">{mobileTitle}</small>
          <MobileNav active={active} avatarKey={avatarKey} />
        </div>
        <main id="main" tabIndex={-1}>
          <div className="profile-main">{children}</div>
        </main>
        <div className="profile-mobile-bottom">
          <StagedLink
            className="profile-bottom__link"
            href="/rooms"
            staged="rooms"
            ariaLabel="Rooms"
          >
            <PixelIcon name="rooms" size={21} />
          </StagedLink>
          <StagedLink
            className="profile-bottom__link"
            href="/games"
            staged="games"
            ariaLabel="Games"
          >
            <PixelIcon name="games" size={21} />
          </StagedLink>
          <StagedLink
            className="profile-bottom__link"
            href="/messages"
            staged="chats"
            ariaLabel="Chats"
          >
            <PixelIcon name="chats" size={21} />
          </StagedLink>
          <Avatar avatarKey={avatarKey} size={30} />
        </div>
      </div>
    </>
  )
}
