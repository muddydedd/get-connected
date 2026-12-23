'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type {
  ProfileRelationship,
  ProfileView as ProfileViewData,
  PublicDetails,
  PublicProfile,
} from '@getconnected/contracts'
import { PixelIcon } from '@/components/PixelIcon'
import { CollectionBadge } from '@/components/profile/CollectionBadge'
import { ProfileDotsMenu } from '@/components/profile/ProfileDotsMenu'
import { ExclusiveCover } from '@/components/profile/scene/ExclusiveCover'
import { StagedLink } from '@/components/public/StagedLink'
import { MemberPageStatus } from '@/components/settings/MemberPageStatus'
import { useMemberPage } from '@/components/settings/use-member-page'
import { ProfileShell } from '@/components/shell/ProfileShell'
import { Avatar } from '@/components/ui/Avatar'
import { copyText } from '@/lib/browser-files'
import { acceptFriendRequest, sendFriendRequestByHandle } from '@/lib/friends-api'
import { startConversation } from '@/lib/messages-api'
import { prefetchFor } from '@/lib/navigation'
import { fetchProfileView } from '@/lib/profile-api'
import { formatMonthYear } from '@/lib/profile-format'
import { INTEREST_ICONS, readVisualQaFixture } from '@/lib/qa-fixture'
import { ApiRequestError } from '@/lib/signup-api'
import { useLiveOnline, useSelfOnline } from '@/stores/connection'
import { useToast } from '@/stores/toast'

function actionErrorMessage(caught: unknown, fallback: string): string {
  if (caught instanceof ApiRequestError) {
    if (caught.status === 0) {
      return 'We couldn\u2019t reach the server. Check your connection and try again.'
    }
    if (caught.message) return caught.message
  }
  return fallback
}

const GENDER_LETTER: Record<PublicProfile['gender'], string> = { MALE: 'M', FEMALE: 'F' }

/**
 * Compact meta line under the name: `NSU - CSE - M` (reference 14/45/52/53),
 * only the known parts, separated by ideographic spaces around the middle dot (U+3000 U+00B7 U+3000).
 */
function compactMeta(profile: PublicProfile): string {
  const parts: Array<string | null> = [
    profile.universityShortName,
    profile.departmentName,
    GENDER_LETTER[profile.gender],
  ]
  return parts
    .filter((part): part is string => Boolean(part && part.trim()))
    .join('\u3000\u00b7\u3000')
}

function CopyTagButton({ accountId }: { accountId: string }) {
  const { push } = useToast()

  async function handleCopy() {
    const copied = await copyText(accountId)
    push(
      copied ? 'Account ID copied.' : 'Couldn\u2019t copy automatically. Select the tag instead.',
      copied ? undefined : { tone: 'danger' },
    )
  }

  return (
    <button
      type="button"
      className="profile-copy"
      aria-label={`Copy account ID ${accountId}`}
      title="Copy account ID"
      onClick={() => {
        void handleCopy()
      }}
    >
      <PixelIcon name="copy" size={15} />
    </button>
  )
}

/**
 * Details revealed by "More about {nickname}" (desktop footer and phone row).
 * Shows only what the server sent: hidden details never leave the API, and
 * the panel states honestly why there is nothing more to show.
 */
function ProfileDetails({
  profile,
  details,
  detailsVisible,
}: {
  profile: PublicProfile
  details: PublicDetails | null
  detailsVisible: boolean
}) {
  const nickname = profile.nickname
  const university = details?.academic.university ?? null
  const department = details?.academic.department ?? null
  const rows: Array<{ label: string; value: string } | null> = details
    ? [
        university
          ? {
              label: 'University',
              value: [university.name, university.city].filter(Boolean).join('  \u00b7  '),
            }
          : null,
        department
          ? {
              label: 'Department',
              value: department.isCustom ? `${department.name} (custom)` : department.name,
            }
          : null,
        details.age !== null ? { label: 'Age', value: `${details.age} years old` } : null,
        details.hobbies.length > 0 ? { label: 'Hobbies', value: details.hobbies.join('  ') } : null,
        details.joinedAt ? { label: 'Joined', value: formatMonthYear(details.joinedAt) } : null,
        { label: 'Connections', value: String(details.connections) },
        details.mutualFriends !== null
          ? { label: 'Mutual friends', value: String(details.mutualFriends) }
          : null,
        { label: 'Games played', value: String(details.gamesPlayed) },
        { label: 'Wins', value: String(details.wins) },
      ]
    : []
  const shown = rows.filter((row): row is { label: string; value: string } => row !== null)

  return (
    <section
      id="more-about"
      className="u-col profile-more"
      style={{ gap: 16 }}
      aria-labelledby="more-about-heading"
      tabIndex={-1}
    >
      <h3 id="more-about-heading">{`More about ${nickname}`}</h3>
      {details ? (
        <>
          <dl className="profile-more__grid">
            {shown.map((row) => (
              <div key={row.label} className="profile-more__row">
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          {details.commonInterests && details.commonInterests.length > 0 ? (
            <div className="u-col" style={{ gap: 8 }}>
              <b>Interests you share</b>
              <div className="row-tags">
                {details.commonInterests.map((label) => (
                  <span key={label} className="tag sel">
                    {label}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <p>
          {detailsVisible
            ? `There is nothing more to show about ${nickname} yet.`
            : `${nickname} keeps their details private. Their age and extra details are hidden by their privacy settings.`}
        </p>
      )}
    </section>
  )
}

/**
 * Primary and secondary profile actions (UI09).
 *
 * - Self: one wide "Edit profile" control that opens `/settings/profile`.
 * - Existing friends: "Message" plus the chat shortcut (chats arrive in
 *   Phase 16, so both open the honest staged notice today).
 * - Everyone else: "Add friend" sends a real request through
 *   `POST /api/friends/requests` (Phase 10) and flips to "Request sent", or
 *   straight to "Message" when the other member had already asked (crossed
 *   invitations become a friendship). "Respond to request" accepts the
 *   pending incoming request with the id the server sent with the profile.
 */
function ProfileActions({
  data,
  relationship,
  onRelationshipChange,
}: {
  data: ProfileViewData
  relationship: ProfileRelationship
  onRelationshipChange: (next: ProfileRelationship) => void
}) {
  const { profile } = data
  const router = useRouter()
  const { push } = useToast()
  const [busy, setBusy] = useState<'add' | 'respond' | 'chat' | null>(null)

  // Phase 16: Message opens (or reuses) the DIRECT conversation with an
  // accepted friend. For anyone else the server refuses with the neutral
  // "You can only message accepted friends." and that copy is toasted.
  async function openChat() {
    if (busy) return
    setBusy('chat')
    try {
      const result = await startConversation(profile.publicRef)
      router.push(`/messages/${encodeURIComponent(result.conversation.ref)}`)
    } catch (caught) {
      push(
        actionErrorMessage(
          caught,
          `We couldn\u2019t open a chat with ${profile.nickname} just now.`,
        ),
        { tone: 'danger' },
      )
      setBusy(null)
    }
  }

  async function addFriend() {
    if (busy) return
    setBusy('add')
    try {
      const result = await sendFriendRequestByHandle(`${profile.nickname}#${profile.tag}`)
      if (result.outcome === 'ACCEPTED') {
        onRelationshipChange('FRIENDS')
        push(`You and ${profile.nickname} are now friends.`)
      } else {
        onRelationshipChange('REQUEST_SENT')
        push(`Friend request sent to ${profile.nickname}.`)
      }
    } catch (caught) {
      push(
        actionErrorMessage(
          caught,
          'We couldn\u2019t send that request right now. Please try again.',
        ),
        { tone: 'danger' },
      )
    } finally {
      setBusy(null)
    }
  }

  async function respondToRequest() {
    if (busy) return
    const requestId = data.incomingRequestId ?? null
    if (!requestId) {
      // Older projections carry no request id: answer it under Requests.
      router.push('/friends/requests')
      return
    }
    setBusy('respond')
    try {
      await acceptFriendRequest(requestId)
      onRelationshipChange('FRIENDS')
      push(`You and ${profile.nickname} are now friends.`)
    } catch (caught) {
      push(
        actionErrorMessage(
          caught,
          'We couldn\u2019t answer that request right now. Please try again.',
        ),
        { tone: 'danger' },
      )
    } finally {
      setBusy(null)
    }
  }

  if (relationship === 'SELF') {
    return (
      <Link
        className="btn main wide profile-actions__edit"
        href="/settings/profile"
        prefetch={prefetchFor('/settings/profile')}
      >
        <PixelIcon name="edit" size={18} />
        Edit profile
      </Link>
    )
  }

  let primary: ReactNode
  if (relationship === 'FRIENDS') {
    primary = (
      <button
        type="button"
        className="btn main u-grow profile-actions__primary"
        disabled={busy !== null}
        aria-busy={busy === 'chat' || undefined}
        onClick={() => void openChat()}
      >
        <PixelIcon name="chats" size={18} />
        {busy === 'chat' ? 'Opening\u2026' : 'Message'}
      </button>
    )
  } else if (relationship === 'REQUEST_SENT') {
    primary = (
      <button type="button" className="btn main u-grow profile-actions__primary" disabled>
        <PixelIcon name="personPlus" size={18} />
        Request sent
      </button>
    )
  } else if (relationship === 'REQUEST_RECEIVED') {
    primary = (
      <button
        type="button"
        className="btn main u-grow profile-actions__primary"
        disabled={busy !== null}
        aria-busy={busy === 'respond' || undefined}
        onClick={() => {
          void respondToRequest()
        }}
      >
        <PixelIcon name="personPlus" size={18} />
        {busy === 'respond' ? 'Accepting\u2026' : 'Respond to request'}
      </button>
    )
  } else {
    primary = (
      <button
        type="button"
        className="btn main u-grow profile-actions__primary"
        disabled={busy !== null}
        aria-busy={busy === 'add' || undefined}
        onClick={() => {
          void addFriend()
        }}
      >
        <PixelIcon name="personPlus" size={18} />
        {busy === 'add' ? 'Sending\u2026' : 'Add friend'}
      </button>
    )
  }

  return (
    <div className="u-row profile-actions">
      {primary}
      <button
        type="button"
        className="btn ghost profile-actions__chat"
        aria-label={`Chat with ${profile.nickname}`}
        title="Chats"
        disabled={busy !== null}
        aria-busy={busy === 'chat' || undefined}
        onClick={() => void openChat()}
      >
        <PixelIcon name="chats" size={20} />
      </button>
    </div>
  )
}

/**
 * The profile window and everything tied to its state (references 14, 45-47,
 * 52-53): retro title bar, exclusive cover, avatar with collection badge,
 * name/tag/caption, bio and three interest icons, actions, the phone-only
 * mutual-friends block, the desktop footer and the expandable details panel.
 */
function ProfileBody({ data }: { data: ProfileViewData }) {
  const { profile, details, detailsVisible } = data
  // Live dot: own profile follows the snapshot (`self.online`), another
  // member follows the scoped friend status; server-loaded presence is the
  // fallback whenever the realtime channel has nothing for this member.
  const selfLive = useSelfOnline(data.isSelf && profile.presence === 'ONLINE')
  const friendLive = useLiveOnline(
    data.isSelf ? null : profile.publicRef,
    !data.isSelf && profile.presence === 'ONLINE',
  )
  const livePresence = data.isSelf ? selfLive : friendLive
  const [relationship, setRelationship] = useState<ProfileRelationship>(data.relationship)
  const [moreOpen, setMoreOpen] = useState(false)
  const nickname = profile.nickname
  const accountId = `${nickname}#${profile.tag}`
  const meta = compactMeta(profile)
  const interests = profile.interests.slice(0, 3)
  const mutualCount = details?.mutualFriends ?? null
  const mutualAvatars = details?.mutualFriendAvatars ?? []
  const toggleMore = () => setMoreOpen((value) => !value)

  // "/profile/x#more-about" (for example the account menu's Statistics item)
  // opens the details region straight away, including on same-page hash changes.
  useEffect(() => {
    function syncFromHash() {
      if (window.location.hash === '#more-about') setMoreOpen(true)
    }
    syncFromHash()
    window.addEventListener('hashchange', syncFromHash)
    return () => window.removeEventListener('hashchange', syncFromHash)
  }, [profile.publicRef])

  return (
    <>
      <article
        className="profileCard"
        data-ready="true"
        data-relationship={relationship}
        data-collection={profile.profileCollection ?? 'BASIC'}
      >
        <div className="retrobar profile-card__bar">
          <div className="u-row profile-card__bar-title" style={{ gap: 8 }}>
            <PixelIcon name="window" size={15} />
            {`${nickname.toLowerCase()}.profile`}
          </div>
          <div className="u-row profile-card__bar-controls" style={{ gap: 15 }} aria-hidden="true">
            <PixelIcon name="minimize" size={14} />
            <PixelIcon name="maximize" size={13} />
            <PixelIcon name="close" size={14} />
          </div>
        </div>

        <ExclusiveCover
          collection={profile.profileCollection}
          effectsEnabled={profile.effectsEnabled}
          profileRef={profile.publicRef}
        />

        <div className="u-col profileCard__body">
          <div className="u-between profileCard__top">
            <div className="u-row profileCard__identity" style={{ gap: 14 }}>
              <Avatar
                avatarKey={profile.avatarKey}
                size={111}
                live={livePresence}
                label={`${nickname}\u2019s avatar`}
                className="profileCard__avatar"
                style={{ marginTop: -55, boxShadow: '0 0 0 5px var(--box)' }}
              />
              <span
                className="profileCard__badge"
                data-badge={profile.profileCollection === 'SAKURA_CASSETTE' ? 'bow' : 'sword'}
              >
                <CollectionBadge collection={profile.profileCollection} />
              </span>
            </div>
            <ProfileDotsMenu
              accountId={accountId}
              nickname={nickname}
              moreOpen={moreOpen}
              onToggleMore={toggleMore}
            />
          </div>

          <div className="u-col profileCard__main">
            <div className="u-col profileCard__heading" style={{ gap: 5 }}>
              <div className="u-row profileCard__name" style={{ gap: 10 }}>
                <h2>{nickname}</h2>
                {/* One text node per run (not `#{tag}`), so the mono glyphs shape
                    and round exactly like the approved renders. */}
                <small className="profileCard__tag">{`#${profile.tag}`}</small>
                <CopyTagButton accountId={accountId} />
              </div>
              {meta ? <span className="caption">{meta}</span> : null}
            </div>
            {profile.bio || interests.length > 0 ? (
              <div className="u-col profileCard__about" style={{ gap: 14 }}>
                {profile.bio ? <p className="profile-bio">{profile.bio}</p> : null}
                {interests.length > 0 ? (
                  <div className="u-row profile-interests" aria-label="Interests">
                    {interests.map((label) => {
                      const icon = INTEREST_ICONS[label.trim().toLowerCase()]
                      return (
                        <span key={label} className="u-row profile-interest" style={{ gap: 9 }}>
                          {icon ? <PixelIcon name={icon} size={17} /> : null}
                          {label}
                        </span>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <ProfileActions
            data={data}
            relationship={relationship}
            onRelationshipChange={setRelationship}
          />
        </div>
      </article>

      {/* Phone-only block (references 52/53): separator, mutual friends, details toggle. */}
      <div className="profile-extra">
        <div className="line" />
        {mutualCount !== null ? (
          <StagedLink className="u-between profile-extra__row" href="/friends" staged="friends">
            <span className="u-row" style={{ gap: 12 }}>
              {mutualAvatars.length > 0 ? (
                <span className="u-row profile-mutual-avatars" style={{ gap: 0 }}>
                  {mutualAvatars.slice(0, 3).map((avatarKey, index) => (
                    <Avatar
                      key={`${avatarKey}-${index}`}
                      avatarKey={avatarKey}
                      size={32}
                      ring
                      style={index === 0 ? undefined : { marginLeft: -7.68 }}
                    />
                  ))}
                </span>
              ) : null}
              <small>{`${mutualCount} mutual ${mutualCount === 1 ? 'friend' : 'friends'}`}</small>
            </span>
            <PixelIcon name="chevronRight" size={16} />
          </StagedLink>
        ) : null}
        <button
          type="button"
          className="u-between profile-extra__row"
          aria-expanded={moreOpen}
          aria-controls="more-about"
          onClick={toggleMore}
        >
          <small>{`More about ${nickname}`}</small>
          <PixelIcon name="chevronDown" size={16} />
        </button>
      </div>

      {/* Desktop footer row (reference 14): Back and the details toggle. */}
      <div className="u-between profile-footer">
        <Link
          className="profile-footer__link"
          href="/dashboard"
          prefetch={prefetchFor('/dashboard')}
        >
          <PixelIcon name="back" size={17} />
          Back
        </Link>
        <button
          type="button"
          className="profile-footer__link"
          aria-expanded={moreOpen}
          aria-controls="more-about"
          onClick={toggleMore}
        >
          <PixelIcon name="chevronDown" size={17} />
          {`More about ${nickname}`}
        </button>
      </div>

      {moreOpen ? (
        <ProfileDetails profile={profile} details={details} detailsVisible={detailsVisible} />
      ) : null}
    </>
  )
}

/**
 * Member profile (`/profile/[id]`, P08.01/P08.02, rebuilt in Phase 09; UI09).
 *
 * The segment may be the opaque public reference or the URL-encoded full
 * handle (`Muddy%234Y22`). The API decides what the viewer may see: the
 * compact window always shows only public fields, and the "More about"
 * region shows details only when the server sends them. Private fields (date
 * of birth, recovery data, settings) are never part of this payload for
 * anyone else, and the page itself never asks for them. Guests and anonymous
 * visitors never reach this view (the page gate and the API both refuse).
 */
export function ProfileView({ refSegment }: { refSegment: string }) {
  const page = useMemberPage('member profiles')
  const qa = useMemo(() => readVisualQaFixture(), [])
  const decoded = useMemo(() => {
    try {
      return decodeURIComponent(refSegment)
    } catch {
      return refSegment
    }
  }, [refSegment])

  const fixtureView = useMemo<ProfileViewData | null>(() => {
    const views = qa?.member?.profileViews
    if (!views) return null
    return views[refSegment] ?? views[decoded] ?? views[decoded.replace(/^#/, '')] ?? null
  }, [qa, refSegment, decoded])

  const [data, setData] = useState<ProfileViewData | null>(fixtureView)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (fixtureView) {
      setData(fixtureView)
      setNotFound(false)
      return
    }
    if (page.stage !== 'ready') return
    const controller = new AbortController()
    setNotFound(false)
    setError(null)
    void (async () => {
      try {
        const body = await fetchProfileView(decoded.replace(/^#/, ''), controller.signal)
        if (controller.signal.aborted) return
        setData(body)
      } catch (caught) {
        if (controller.signal.aborted) return
        if (caught instanceof ApiRequestError && (caught.status === 404 || caught.status === 403)) {
          setNotFound(true)
        } else {
          setError(
            caught instanceof ApiRequestError && caught.status === 0
              ? 'We couldn\u2019t reach the server. Check your connection and try again.'
              : 'We couldn\u2019t load this profile right now. Please try again.',
          )
        }
      }
    })()
    return () => controller.abort()
  }, [page.stage, decoded, fixtureView, nonce])

  if (page.stage !== 'ready') {
    return <MemberPageStatus kind={page.stage} feature="member profiles" />
  }

  const viewerAvatar = page.self?.avatarKey ?? qa?.member?.profile?.avatarKey ?? 'av-01'

  return (
    <ProfileShell active={null} avatarKey={viewerAvatar}>
      <div className="u-col profile-stack">
        {data ? (
          <ProfileBody key={data.profile.publicRef} data={data} />
        ) : notFound ? (
          <div className="u-col profileCard profile-state" data-ready="true" style={{ gap: 16 }}>
            <h2>Profile not found</h2>
            <p>
              This member doesn't exist, or they've chosen not to be discoverable. Check the account
              ID and try again.
            </p>
            <div className="u-row u-wrap">
              <Link className="btn main" href="/dashboard" prefetch={prefetchFor('/dashboard')}>
                Back to dashboard
              </Link>
            </div>
          </div>
        ) : error ? (
          <div
            className="u-col profileCard profile-state"
            role="alert"
            data-ready="true"
            style={{ gap: 16 }}
          >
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
            {'Loading profile\u2026'}
          </p>
        )}
      </div>
    </ProfileShell>
  )
}
