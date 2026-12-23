'use client'

import Link from 'next/link'
import { useState } from 'react'
import { profileRouteSegment } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { Avatar } from '@/components/ui/Avatar'
import { Drawer } from '@/components/ui/Drawer'
import { IconButton } from '@/components/ui/IconButton'
import { RAIL_ITEMS, prefetchFor, type RailKey } from '@/lib/navigation'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'

export interface MobileNavProps {
  active?: RailKey | null
  /** Fallback avatar for UI galleries that render the shell without a session. */
  avatarKey?: string | null
}

/**
 * Small-screen member navigation (Phase 04, P04.04; extended in Phase 08).
 *
 * The rail is hidden below 900px; this menu button opens the same destinations
 * in a Drawer: the Phase 08 home, profile and settings pages as live links,
 * then the member rail sections. Sections owned by a later phase are
 * StagedLinks so they show an honest notice instead of a 404, and turn into
 * real links automatically once their route ships (P08.05).
 */
export function MobileNav({ active = null, avatarKey }: MobileNavProps) {
  const [open, setOpen] = useState(false)
  const self = useProfileStore((state) => state.self)
  const session = useSessionStore((state) => state.session)
  const member = session.role === 'member' ? session.user : null
  const shownAvatar = self?.avatarKey ?? member?.avatarKey ?? avatarKey ?? 'av-01'
  const publicRef = self?.publicRef ?? member?.publicRef ?? null
  const profileHref = publicRef ? `/profile/${profileRouteSegment(publicRef)}` : null
  const close = () => setOpen(false)

  return (
    <>
      <IconButton icon="menu" label="Open menu" iconSize={19} onClick={() => setOpen(true)} />
      <Drawer open={open} onClose={close} title="Menu" side="right">
        <ul className="menu-list">
          <li>
            <Link
              className="menu-list__item"
              href="/dashboard"
              prefetch={prefetchFor('/dashboard')}
              onClick={close}
            >
              <Avatar avatarKey={shownAvatar} size={24} />
              Dashboard
            </Link>
          </li>
          {profileHref ? (
            <li>
              <Link
                className="menu-list__item"
                href={profileHref}
                prefetch={prefetchFor(profileHref)}
                onClick={close}
              >
                <PixelIcon name="person" size={20} />
                Your profile
              </Link>
            </li>
          ) : null}
          <li>
            <Link
              className="menu-list__item"
              href="/settings/profile"
              prefetch={prefetchFor('/settings/profile')}
              onClick={close}
            >
              <PixelIcon name="settingsProfile" size={20} />
              Settings
            </Link>
          </li>
          {RAIL_ITEMS.map((item) => (
            <li key={item.key}>
              <StagedLink
                className="menu-list__item"
                href={item.href}
                staged={item.key}
                ariaCurrent={active === item.key ? 'page' : undefined}
                onNavigate={close}
              >
                <PixelIcon name={item.icon} size={20} />
                {item.label}
              </StagedLink>
            </li>
          ))}
        </ul>
      </Drawer>
    </>
  )
}
