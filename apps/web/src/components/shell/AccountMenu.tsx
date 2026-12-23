'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { profileRouteSegment } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { StagedLink } from '@/components/public/StagedLink'
import { Avatar } from '@/components/ui/Avatar'
import { prefetchFor } from '@/lib/navigation'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useToast } from '@/stores/toast'

/**
 * Avatar menu for the member rail (Phase 08, UI08).
 *
 * "Profile/avatar navigation exposes settings, friends, statistics,
 * notifications, privacy, games and logout without new cards": the 32px
 * avatar in the rail is the menu trigger and opens a compact popover with
 * those destinations. Nothing new is added to the resting page, so the
 * dashboard capture (reference 13) stays exactly the reference layout.
 * Destinations owned by later phases are StagedLinks: they open an honest
 * "not open yet" notice and become live links automatically when their route
 * ships. Keyboard: Tab moves through the items, Escape closes the popover and
 * returns focus to the avatar, a click outside closes it.
 */
export function AccountMenu({
  fallbackAvatarKey,
  variant = 'rail',
}: {
  /** Avatar shown when neither the profile store nor the session has one (UI galleries). */
  fallbackAvatarKey?: string | null
  /**
   * `rail`: 32px avatar inside the member rail (references 13, 15, 20-24, 54).
   * `profile`: 33px avatar in the profile header's bell + avatar row
   * (references 14, 45-47); the hit area stays 44px through negative margins.
   */
  variant?: 'rail' | 'profile'
} = {}) {
  const router = useRouter()
  const pathname = usePathname()
  const { push } = useToast()
  const self = useProfileStore((state) => state.self)
  const session = useSessionStore((state) => state.session)
  const signOut = useSessionStore((state) => state.signOut)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const member = session.role === 'member' ? session.user : null
  const avatarKey = self?.avatarKey ?? member?.avatarKey ?? fallbackAvatarKey ?? 'av-01'
  const publicRef = self?.publicRef ?? member?.publicRef ?? ''
  const nickname = self?.nickname ?? member?.nickname ?? ''
  const handle = member?.handle ?? (self ? `${self.nickname}#${self.tag}` : '')
  const profileHref = publicRef ? `/profile/${profileRouteSegment(publicRef)}` : '/profile'

  // Close on navigation and on a pointer press outside the menu.
  useEffect(() => {
    setOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  async function handleSignOut() {
    if (busy) return
    setBusy(true)
    try {
      await signOut()
      setOpen(false)
      router.replace('/login?logged-out=1')
    } catch {
      setBusy(false)
      push('We couldn\u2019t log you out. Check your connection and try again.', { tone: 'danger' })
    }
  }

  const close = () => setOpen(false)

  return (
    <div
      className={variant === 'profile' ? 'rail__account rail__account--profile' : 'rail__account'}
      ref={rootRef}
    >
      <button
        ref={triggerRef}
        type="button"
        className="rail__avatar"
        aria-label="Account menu"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? 'account-menu' : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar avatarKey={avatarKey} size={variant === 'profile' ? 33 : 32} />
      </button>
      {open ? (
        <div id="account-menu" className="account-menu" role="region" aria-label="Account">
          <div className="account-menu__who">
            <Avatar avatarKey={avatarKey} size={38} />
            <div className="u-stack" style={{ gap: 2 }}>
              <b>{nickname}</b>
              <small>{handle}</small>
            </div>
          </div>
          <div className="account-menu__group">
            <Link
              className="account-menu__item"
              href={profileHref}
              prefetch={prefetchFor(profileHref)}
              onClick={close}
            >
              <PixelIcon name="person" size={17} />
              Your profile
            </Link>
            <Link
              className="account-menu__item"
              href="/dashboard"
              prefetch={prefetchFor('/dashboard')}
              onClick={close}
            >
              <PixelIcon name="home" size={17} />
              Dashboard
            </Link>
            <Link
              className="account-menu__item"
              href="/settings/profile"
              prefetch={prefetchFor('/settings/profile')}
              onClick={close}
            >
              <PixelIcon name="settingsProfile" size={17} />
              Settings
            </Link>
            <Link
              className="account-menu__item"
              href="/settings/privacy"
              prefetch={prefetchFor('/settings/privacy')}
              onClick={close}
            >
              <PixelIcon name="privacy" size={17} />
              Privacy
            </Link>
          </div>
          <div className="account-menu__group">
            <StagedLink
              className="account-menu__item"
              href="/friends"
              staged="friends"
              onNavigate={close}
            >
              <PixelIcon name="friends" size={17} />
              Friends
            </StagedLink>
            <StagedLink
              className="account-menu__item"
              href="/notifications"
              staged="notifications"
              onNavigate={close}
            >
              <PixelIcon name="bell" size={17} />
              Notifications
            </StagedLink>
            <StagedLink
              className="account-menu__item"
              href="/games"
              staged="games"
              onNavigate={close}
            >
              <PixelIcon name="games" size={17} />
              Games
            </StagedLink>
            <Link
              className="account-menu__item"
              href={`${profileHref}#more-about`}
              prefetch={false}
              onClick={close}
            >
              <PixelIcon name="adminAnalytics" size={17} />
              Statistics
            </Link>
          </div>
          <div className="account-menu__group">
            <button
              type="button"
              className="account-menu__item"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => {
                void handleSignOut()
              }}
            >
              <PixelIcon name="logout" size={17} />
              {busy ? 'Logging out\u2026' : 'Log out'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
