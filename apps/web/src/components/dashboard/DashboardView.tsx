'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { DashboardResponse } from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { ProfileScenePreview } from '@/components/profile/scene/ProfileScenePreview'
import { sceneForCollection } from '@/components/profile/scene/registry'
import { StagedLink } from '@/components/public/StagedLink'
import { MemberPageStatus } from '@/components/settings/MemberPageStatus'
import { useMemberPage } from '@/components/settings/use-member-page'
import { MemberShell } from '@/components/shell/MemberShell'
import { Avatar } from '@/components/ui/Avatar'
import { FriendAvatar } from '@/components/ui/LiveAvatar'
import { prefetchFor } from '@/lib/navigation'
import { fetchDashboard } from '@/lib/profile-api'
import { formatChatTime } from '@/lib/profile-format'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useSelfOnline } from '@/stores/connection'
import { useProfileStore } from '@/stores/profile'

/** `NSU  ·  CSE`: university abbreviation and department abbreviation. */
function metaLine(data: DashboardResponse): string {
  const { profile } = data
  const department = profile.academic?.department?.shortName ?? profile.departmentName
  return [profile.universityShortName, department]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join('  \u00b7  ')
}

/** Signed-in home (reference 13): own header, room banner and real recent chats. */
function DashboardContent({ data }: { data: DashboardResponse }) {
  const { profile, recentChats } = data
  const meta = metaLine(data)
  // Own dot follows the live snapshot (`self.online`) when the realtime
  // channel is connected; otherwise the server-loaded presence is shown.
  const selfLive = useSelfOnline(profile.presence === 'ONLINE')
  // Lightweight preview of the member's chosen collection (P09.04): static
  // artwork in the banner, never a live canvas.
  const banner = sceneForCollection(profile.profileCollection)
  const bannerBackground = `linear-gradient(90deg, #141316 0%, #141316ed 30%, #14131615 80%), url("${banner.cover}") 100% center / 74% auto no-repeat`
  return (
    <div className="u-col dash" data-ready="true" style={{ gap: 42 }}>
      <div className="u-between dash__head">
        <div className="u-row" style={{ gap: 18 }}>
          <Avatar
            avatarKey={profile.avatarKey}
            size={58}
            live={selfLive}
            label={`${profile.nickname}\u2019s avatar`}
          />
          <div className="u-col" style={{ gap: 2 }}>
            <h3>{profile.nickname}</h3>
            {meta ? <small>{meta}</small> : null}
          </div>
        </div>
        <Link
          className="dash__edit"
          href="/settings/profile"
          prefetch={prefetchFor('/settings/profile')}
        >
          <PixelIcon name="edit" size={17} />
          Edit profile
        </Link>
      </div>

      <div className="plate dash__plate" style={{ borderRadius: 9, background: '#141316' }}>
        <ProfileScenePreview
          cover={banner.cover}
          slug={banner.slug}
          scanlines={false}
          background={bannerBackground}
          className="dash__plate-art"
        />
        <div className="u-col dash__plate-body" style={{ gap: 28 }}>
          <h2>
            Meet someone <i>new.</i>
          </h2>
          <StagedLink className="btn main" href="/rooms" staged="rooms">
            Find a room
            <PixelIcon name="arrowRight" size={18} />
          </StagedLink>
        </div>
      </div>

      <section className="u-col dash__chats" style={{ gap: 17 }} aria-labelledby="recent-chats">
        <div className="u-between">
          <h3 id="recent-chats">Recent chats</h3>
          <StagedLink className="dash__viewall" href="/messages" staged="chats">
            <small>View all</small>
          </StagedLink>
        </div>
        {recentChats.length > 0 ? (
          recentChats.map((chat) => {
            const other = chat.other
            const time = formatChatTime(chat.lastMessageAt)
            return (
              <StagedLink
                key={chat.conversationRef}
                className="u-between dash__chat"
                href={`/messages/${chat.conversationRef}`}
                staged="chats"
              >
                <span className="u-row" style={{ gap: 16 }}>
                  <FriendAvatar
                    publicRef={other.publicRef}
                    avatarKey={other.avatarKey}
                    size={40}
                    live={other.presence === 'ONLINE'}
                  />
                  <b>{other.nickname}</b>
                  {other.universityShortName ? <small>{other.universityShortName}</small> : null}
                </span>
                {time ? <small>{time}</small> : null}
              </StagedLink>
            )
          })
        ) : (
          <p className="dash__empty">
            No chats yet. Your three newest conversations will show up here as soon as you start
            talking in a room.
          </p>
        )}
      </section>
    </div>
  )
}

/**
 * Member dashboard (`/dashboard`, P08.01; reference 13).
 *
 * Real data only: `GET /api/dashboard` returns the signed-in member's own
 * profile, up to three real recent conversations (never sample people) and
 * the real friends count. With no conversations the recent-chats section
 * shows an honest empty line. Destinations owned by later phases (rooms,
 * messages) are staged links with their notices.
 */
export function DashboardView() {
  const page = useMemberPage('your dashboard')
  const applyProfile = useProfileStore((state) => state.applyProfile)
  const [data, setData] = useState<DashboardResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (page.stage !== 'ready') return
    const qa = readVisualQaFixture()
    if (qa) {
      const fixture = qa.member?.dashboard
      if (fixture) setData(fixture)
      else setError('No dashboard fixture.')
      return
    }
    const controller = new AbortController()
    void (async () => {
      try {
        const body = await fetchDashboard(controller.signal)
        if (controller.signal.aborted) return
        setData(body)
        setError(null)
        applyProfile(body.profile)
      } catch (caught) {
        if (controller.signal.aborted) return
        setError(
          caught instanceof ApiRequestError && caught.status === 0
            ? 'We couldn\u2019t reach the server. Check your connection and try again.'
            : 'We couldn\u2019t load your dashboard right now. Please try again.',
        )
      }
    })()
    return () => controller.abort()
  }, [page.stage, nonce, applyProfile])

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="your dashboard" />
  }

  return (
    <MemberShell width={840} active="rooms">
      {data ? (
        <DashboardContent data={data} />
      ) : error ? (
        <div className="u-col settings-error" role="alert" data-ready="true">
          <p>{error}</p>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setNonce((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : (
        <p role="status" className="mut">
          {'Loading your dashboard\u2026'}
        </p>
      )}
    </MemberShell>
  )
}
