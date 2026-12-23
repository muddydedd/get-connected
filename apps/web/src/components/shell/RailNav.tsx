'use client'

import { usePathname } from 'next/navigation'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { RAIL_ITEMS, isNavItemActive, type RailKey } from '@/lib/navigation'
import { useInboxStore } from '@/stores/inbox'
import { AccountMenu } from './AccountMenu'

export interface RailNavProps {
  /** Force the active item; otherwise it is derived from the pathname. */
  active?: RailKey | null
  /** Fallback avatar for UI galleries that render the rail without a session. */
  avatarKey?: string | null
}

/**
 * Member navigation rail (Phase 04, UI04; extended in Phase 08).
 *
 * Five 21px glyphs with 44px hit areas and the 32px avatar, exactly like the
 * reference. The current section is marked with `aria-current="page"` and the
 * accent colour. Sections owned by a later phase stay StagedLinks: the glyph
 * keeps its reference appearance and opens an honest notice until the owner
 * phase adds the route to IMPLEMENTED_ROUTES, then turns into a real link
 * unchanged (P08.05). The avatar is the account menu trigger (reference
 * navigation exposes profile, settings, friends, notifications, games,
 * statistics and logout without adding anything to the resting page).
 */
export function RailNav({ active, avatarKey }: RailNavProps) {
  const pathname = usePathname()
  // Unread markers come from server-reported counters only (Phase 16); at
  // zero nothing extra is rendered, so the resting reference pixels stay put.
  const chatUnread = useInboxStore((state) => state.messageUnread)
  const notificationsUnread = useInboxStore((state) => state.notificationsUnread)
  return (
    <nav className="rail" aria-label="Member">
      {RAIL_ITEMS.map((item) => {
        const isActive =
          active !== undefined ? active === item.key : isNavItemActive(pathname, item.href)
        const unread =
          item.key === 'chats' ? chatUnread : item.key === 'notifications' ? notificationsUnread : 0
        const label =
          unread > 0 ? `${item.label}, ${unread > 99 ? '99+' : unread} unread` : item.label
        return (
          <StagedLink
            key={item.key}
            href={item.href}
            staged={item.key}
            className="rail__link"
            ariaLabel={label}
            ariaCurrent={isActive ? 'page' : undefined}
          >
            <PixelIcon name={item.icon} size={21} />
            {unread > 0 ? (
              <span className="rail__badge" aria-hidden="true" data-unread={unread} />
            ) : null}
          </StagedLink>
        )
      })}
      <AccountMenu fallbackAvatarKey={avatarKey} />
    </nav>
  )
}
