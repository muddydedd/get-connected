// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FriendsOverview, SelfProfile } from '@getconnected/contracts'
import { useGateStore } from '@/stores/gate'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useStagedNoticeStore } from '@/stores/staged-notice'
import { useToastStore } from '@/stores/toast'
import {
  acceptFriendRequest,
  blockMemberByRef,
  cancelFriendRequest,
  declineFriendRequest,
  fetchFriendsOverview,
  lookupFriendByHandle,
  removeFriendByRef,
  sendFriendRequestByHandle,
  unblockMemberByRef,
} from '@/lib/friends-api'
import { ApiRequestError } from '@/lib/signup-api'
import { FriendHandlePanel } from './FriendHandlePanel'
import { FriendRowMenu } from './FriendRowMenu'
import { FriendsView } from './FriendsView'

/**
 * Phase 10 unit checks for the friends screens and client (references 16/17;
 * UI10, P10.01).
 *
 * The real HTTP contract lives in tests/integration/friends.test.ts and the
 * browser flow in tests/e2e/phase10-friends.spec.ts. Here `fetch` is stubbed
 * at the same-origin boundary so the client helper shapes (method, path, CSRF
 * header, body), the full-handle panel rules, the overflow menu keyboard
 * model and the Friends view's list/confirm/empty states can be asserted
 * without a server.
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/friends',
}))
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch,
    ...rest
  }: {
    href: string
    children?: ReactNode
    prefetch?: boolean
  } & Record<string, unknown>) => {
    void prefetch
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    )
  },
}))

const SELF_REF = '00000000-0000-4000-8000-000000000014'
const NADIA_REF = '00000000-0000-4000-8000-000000000161'
const RAFI_REF = '00000000-0000-4000-8000-000000000162'
const TISHA_REF = '00000000-0000-4000-8000-000000000171'
const REQUEST_ID = '00000000-0000-4000-8000-0000000001a1'
const OUTGOING_ID = '00000000-0000-4000-8000-0000000001b1'

const SELF: SelfProfile = {
  publicRef: SELF_REF,
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
  bio: null,
  gender: 'MALE',
  universityShortName: 'NSU',
  departmentName: 'CSE',
  interests: ['Gaming', 'Music', 'Anime'],
  profileCollection: 'CRIMSON_SAMURAI',
  effectsEnabled: false,
  presence: 'ONLINE',
  dateOfBirth: '2003-08-14',
  status: 'ACTIVE',
  universityId: '00000000-0000-4000-8000-0000000000a1',
  departmentId: '00000000-0000-4000-8000-0000000000b1',
  academic: {
    university: {
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    },
    department: {
      slug: 'cse',
      name: 'Computer Science and Engineering',
      shortName: 'CSE',
      isCustom: false,
    },
  },
  hobbies: [],
  joinedAt: '2024-08-12T10:00:00.000Z',
  settings: {
    theme: 'CRIMSON_NIGHT',
    profileCollection: 'CRIMSON_SAMURAI',
    effectsEnabled: false,
    reduceMotion: false,
    ageVisibility: 'HIDDEN',
    discoverable: true,
    showPresence: true,
    shareCommonInterests: true,
  },
  deletionRequestedAt: null,
}

type AvatarKey = FriendsOverview['friends'][number]['avatarKey']

const NADIA = {
  publicRef: NADIA_REF,
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02' as AvatarKey,
  gender: 'FEMALE' as const,
  universityShortName: 'BRACU',
  presence: 'ONLINE' as const,
}

const RAFI = {
  publicRef: RAFI_REF,
  nickname: 'Rafi',
  tag: 'R81X',
  avatarKey: 'av-03' as AvatarKey,
  gender: 'MALE' as const,
  universityShortName: 'BUET',
  presence: 'OFFLINE' as const,
}

const TISHA = {
  publicRef: TISHA_REF,
  nickname: 'Tisha',
  tag: '9BC2',
  avatarKey: 'av-04' as AvatarKey,
  gender: 'FEMALE' as const,
  universityShortName: 'DU',
  presence: 'OFFLINE' as const,
}

function overview(extra: Partial<FriendsOverview> = {}): FriendsOverview {
  return {
    friends: [
      { ...NADIA, friendsSince: '2025-02-14T10:00:00.000Z' },
      { ...RAFI, friendsSince: '2025-03-02T10:00:00.000Z' },
    ],
    incoming: [
      {
        ...TISHA,
        requestId: REQUEST_ID,
        sharedInterests: 3,
        createdAt: '2026-12-17T09:00:00.000Z',
      },
    ],
    outgoing: [],
    blocked: [],
    counts: { friends: 2, incoming: 1, outgoing: 0, blocked: 0 },
    ...extra,
  }
}

// Blocked entries are summaries only (no gender/university/presence).
const BLOCKED_NADIA = {
  publicRef: NADIA_REF,
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02' as AvatarKey,
  blockedAt: '2026-12-19T10:00:00.000Z',
}

const EMPTY = overview({
  friends: [],
  incoming: [],
  outgoing: [],
  blocked: [],
  counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
})

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown }

function stubFetch(reply: (call: Call) => Response) {
  const calls: Call[] = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    return reply(call)
  })
  vi.stubGlobal('fetch', mock)
  return calls
}

function memberFixture(friends: FriendsOverview) {
  window.__GC_QA__ = {
    auth: { role: 'member' },
    member: { avatarKey: SELF.avatarKey, profile: SELF, friends },
  }
}

function isDisabled(element: HTMLElement | null): boolean {
  return element instanceof HTMLButtonElement && element.disabled
}

/**
 * The shared Dialog stays portalled in the document after closing, so
 * "closed" means the native dialog no longer carries its open state.
 */
function openDialog(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog.dialog'))
  return dialogs.find((dialog) => dialog.open || dialog.hasAttribute('open')) ?? null
}

function reset() {
  cleanup()
  delete window.__GC_QA__
  useToastStore.setState({ toasts: [] })
  useGateStore.setState({ feature: null })
  useStagedNoticeStore.setState({ key: null })
  useProfileStore.setState({ self: null, status: 'idle', error: null })
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'idle' })
  router.push.mockReset()
  router.replace.mockReset()
  vi.unstubAllGlobals()
}

beforeEach(reset)
afterEach(reset)

// ---------------------------------------------------------------------------
// Client helpers
// ---------------------------------------------------------------------------

describe('friends-api client', () => {
  it('calls every friends and blocks endpoint with the right method, path, CSRF header and body', async () => {
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url === '/api/friends') {
        return json(200, overview())
      }
      if (call.url === '/api/friends/lookup') {
        return json(200, { member: NADIA, relationship: 'NONE', sharedInterests: 3 })
      }
      if (call.url === '/api/friends/requests') {
        return json(200, { outcome: 'PENDING', overview: overview() })
      }
      if (call.url.endsWith('/accept')) {
        return json(200, { action: 'ACCEPTED', overview: overview() })
      }
      if (call.url.endsWith('/decline')) {
        return json(200, { action: 'DECLINED', overview: overview() })
      }
      // cancel / remove / block / unblock: this client test only asserts the
      // request shape, so any valid friend action is enough for the parser.
      return json(200, { action: 'REMOVED', overview: overview() })
    })

    await fetchFriendsOverview()
    const lookup = await lookupFriendByHandle('Nadia#Y82A')
    expect(lookup.member.nickname).toBe('Nadia')
    expect(lookup.sharedInterests).toBe(3)
    const sent = await sendFriendRequestByHandle('Nadia#Y82A')
    expect(sent.outcome).toBe('PENDING')
    await acceptFriendRequest(REQUEST_ID)
    await declineFriendRequest(REQUEST_ID)
    await cancelFriendRequest(OUTGOING_ID)
    await removeFriendByRef(NADIA_REF)
    await blockMemberByRef(NADIA_REF)
    await unblockMemberByRef(NADIA_REF)

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/friends',
      'POST /api/friends/lookup',
      'POST /api/friends/requests',
      `POST /api/friends/requests/${REQUEST_ID}/accept`,
      `POST /api/friends/requests/${REQUEST_ID}/decline`,
      `DELETE /api/friends/requests/${OUTGOING_ID}`,
      `DELETE /api/friends/${NADIA_REF}`,
      'POST /api/blocks',
      `DELETE /api/blocks/${NADIA_REF}`,
    ])
    // Every state-changing call carries the CSRF client header; the read does not.
    expect(calls[0]?.headers['x-gc-client']).toBeUndefined()
    for (const call of calls.slice(1)) {
      expect(call.headers['x-gc-client'], `${call.method} ${call.url}`).toBe('web')
    }
    expect(calls[1]?.body).toEqual({ handle: 'Nadia#Y82A' })
    expect(calls[2]?.body).toEqual({ handle: 'Nadia#Y82A' })
    expect(calls[7]?.body).toEqual({ ref: NADIA_REF })
  })

  it('surfaces the server error message and code as an ApiRequestError', async () => {
    stubFetch(() =>
      json(404, { error: { code: 'NOT_FOUND', message: 'No member found with that account ID.' } }),
    )
    const failure = await lookupFriendByHandle('Nobody#ZZZZ').catch((caught: unknown) => caught)
    expect(failure).toBeInstanceOf(ApiRequestError)
    expect((failure as ApiRequestError).status).toBe(404)
    expect((failure as ApiRequestError).message).toBe('No member found with that account ID.')
  })
})

// ---------------------------------------------------------------------------
// Overflow menu
// ---------------------------------------------------------------------------

describe('FriendRowMenu', () => {
  it('exposes invite, remove and block, and handles keyboard focus like the profile menu', async () => {
    const user = userEvent.setup()
    const onInvite = vi.fn()
    const onRemove = vi.fn()
    const onBlock = vi.fn()
    render(
      <FriendRowMenu nickname="Nadia" onInvite={onInvite} onRemove={onRemove} onBlock={onBlock} />,
    )
    const trigger = screen.getByRole('button', { name: 'More options for Nadia' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('menu')).toBeNull()

    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: 'Options for Nadia' })
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Invite', 'Remove friend', 'Block'])
    // Focus lands on the first item; arrows move through the items.
    expect(document.activeElement).toBe(items[0])
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(items[1])
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(items[2])
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(items[0])

    // Escape closes the menu and returns focus to the trigger.
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Choosing an action runs it and closes the menu.
    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'Block' }))
    expect(onBlock).toHaveBeenCalledTimes(1)
    expect(onInvite).not.toHaveBeenCalled()
    expect(onRemove).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('disables the authorized actions while one is in flight but keeps invite available', async () => {
    const user = userEvent.setup()
    render(
      <FriendRowMenu
        nickname="Nadia"
        busy
        onInvite={vi.fn()}
        onRemove={vi.fn()}
        onBlock={vi.fn()}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    expect(isDisabled(screen.getByRole('menuitem', { name: 'Invite' }))).toBe(false)
    expect(isDisabled(screen.getByRole('menuitem', { name: 'Remove friend' }))).toBe(true)
    expect(isDisabled(screen.getByRole('menuitem', { name: 'Block' }))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Full-handle panel
// ---------------------------------------------------------------------------

describe('FriendHandlePanel', () => {
  it('add mode: rejects an incomplete handle locally and sends a full Name#TAG', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onOverview = vi.fn()
    const next = overview()
    const calls = stubFetch(() => json(200, { outcome: 'PENDING', overview: next }))
    render(<FriendHandlePanel mode="add" onClose={onClose} onOverview={onOverview} />)

    const input = screen.getByLabelText('Account ID')
    await user.type(input, 'Nadia')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect(screen.getByRole('alert').textContent).toContain(
      'Enter the full account ID, including #',
    )
    expect(calls).toHaveLength(0)
    expect(onClose).not.toHaveBeenCalled()

    await user.type(input, '#Y82A')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/api/friends/requests')
    expect(calls[0]?.body).toEqual({ handle: 'Nadia#Y82A' })
    expect(onOverview).toHaveBeenCalledWith(next)
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Friend request sent to Nadia#Y82A.',
    )
  })

  it('add mode: a crossed request comes back as an immediate friendship', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const next = overview()
    const calls = stubFetch(() => json(200, { outcome: 'ACCEPTED', overview: next }))
    render(<FriendHandlePanel mode="add" onClose={onClose} onOverview={() => undefined} />)
    await user.type(screen.getByLabelText('Account ID'), 'tisha#9bc2')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    // The panel sends exactly what was typed; the API normalises the tag.
    expect(calls[0]?.body).toEqual({ handle: 'tisha#9bc2' })
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'You\u2019re now friends \u2014 they had already sent you a request.',
    )
  })

  it('add mode: shows the neutral server message for an unknown handle and keeps the panel open', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    stubFetch(() =>
      json(404, { error: { code: 'NOT_FOUND', message: 'No member found with that account ID.' } }),
    )
    render(<FriendHandlePanel mode="add" onClose={onClose} onOverview={() => undefined} />)
    await user.type(screen.getByLabelText('Account ID'), 'Ghost#ZZZZ')
    await user.click(screen.getByRole('button', { name: 'Send request' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No member found with that account ID.',
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('search mode: previews one account with privacy-filtered fields, then sends from the preview', async () => {
    const user = userEvent.setup()
    const calls = stubFetch((call) => {
      if (call.url === '/api/friends/lookup') {
        return json(200, {
          member: { ...TISHA, presence: null },
          relationship: 'NONE',
          sharedInterests: null,
        })
      }
      return json(200, { outcome: 'PENDING', overview: overview() })
    })
    render(<FriendHandlePanel mode="search" onClose={vi.fn()} onOverview={vi.fn()} />)

    await user.type(screen.getByLabelText('Account ID'), 'Tisha#9BC2')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Tisha')
    // presence null and sharedInterests null: no online dot and no shared-interest copy.
    const previewBlock = document.querySelector('.friends-preview') as HTMLElement
    expect(previewBlock.querySelector('.av.live')).toBeNull()
    expect(previewBlock.textContent).toContain('DU  \u00b7  F')
    expect(previewBlock.textContent).not.toContain('shared interests')
    expect(within(previewBlock).getByRole('button', { name: 'Send request' })).toBeTruthy()

    await user.click(within(previewBlock).getByRole('button', { name: 'Send request' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]?.url).toBe('/api/friends/requests')
    expect(calls[1]?.body).toEqual({ handle: 'Tisha#9BC2' })
    // After sending, the preview shows the pending note instead of a second send button.
    await waitFor(() =>
      expect(
        within(document.querySelector('.friends-preview') as HTMLElement).queryByRole('button', {
          name: 'Send request',
        }),
      ).toBeNull(),
    )
    expect((document.querySelector('.friends-preview') as HTMLElement).textContent).toContain(
      'Request sent',
    )
  })
})

// ---------------------------------------------------------------------------
// Friends view (references 16 / 17 / Blocked tab)
// ---------------------------------------------------------------------------

describe('FriendsView', () => {
  async function renderReady(tab: 'friends' | 'requests' | 'blocked', data: FriendsOverview) {
    memberFixture(data)
    render(<FriendsView tab={tab} />)
    await screen.findByRole('heading', { level: 2 })
    expect(document.querySelector('.friends-view[data-ready="true"]')).not.toBeNull()
  }

  it('Friends tab: 736px list view with the reference rows, heading, tabs, search and add controls', async () => {
    const calls = stubFetch(() => json(500, { error: { code: 'INTERNAL', message: 'no call' } }))
    await renderReady('friends', overview())
    expect(screen.getByRole('heading', { level: 2, name: 'Friends' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add friend' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Search by account ID' })).toBeTruthy()

    const tabs = screen.getByRole('navigation', { name: 'Friends views' })
    const links = within(tabs).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Friends', '/friends'],
      ['Requests (1)', '/friends/requests'],
      ['Blocked', '/friends?tab=blocked'],
    ])
    expect(links[0]?.getAttribute('aria-current')).toBe('page')
    expect(links[1]?.getAttribute('aria-current')).toBeNull()

    const list = screen.getByRole('list', { name: 'Friends' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toContain('Nadia#Y82A')
    expect(rows[0]?.textContent).toContain('BRACU  \u00b7  F')
    expect(rows[1]?.textContent).toContain('Rafi#R81X')
    expect(rows[1]?.textContent).toContain('BUET  \u00b7  M')
    // Presence dot only on the online friend.
    expect(rows[0]?.querySelector('.av.live')).not.toBeNull()
    expect(rows[1]?.querySelector('.av.live')).toBeNull()
    // Each row: chat glyph + overflow menu trigger, never a card/grid.
    for (const row of rows) {
      expect(within(row).getByRole('button', { name: /^Chat with / })).toBeTruthy()
      expect(within(row).getByRole('button', { name: /^More options for / })).toBeTruthy()
    }
    // Fixture mode never touches the network on load.
    expect(calls).toHaveLength(0)
  })

  it('opens the compact add panel from Add friend and closes it again', async () => {
    const user = userEvent.setup()
    stubFetch(() => json(500, { error: { code: 'INTERNAL', message: 'no call' } }))
    await renderReady('friends', overview())
    const add = screen.getByRole('button', { name: 'Add friend' })
    expect(screen.queryByRole('region', { name: 'Add friend by account ID' })).toBeNull()
    await user.click(add)
    expect(screen.getByRole('region', { name: 'Add friend by account ID' })).toBeTruthy()
    expect(add.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByLabelText('Account ID'))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Add friend by account ID' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Search by account ID' }))
    expect(screen.getByRole('region', { name: 'Search by account ID' })).toBeTruthy()
  })

  it('remove friend: runs DELETE /api/friends/:ref and applies the refreshed overview', async () => {
    const user = userEvent.setup()
    const after = overview({
      friends: [{ ...RAFI, friendsSince: '2025-03-02T10:00:00.000Z' }],
      counts: { friends: 1, incoming: 1, outgoing: 0, blocked: 0 },
    })
    const calls = stubFetch(() => json(200, { action: 'REMOVED', overview: after }))
    await renderReady('friends', overview())
    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    await user.click(screen.getByRole('menuitem', { name: 'Remove friend' }))
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Friends' }).textContent).not.toContain('Nadia'),
    )
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `DELETE /api/friends/${NADIA_REF}`,
    ])
    expect(screen.getByRole('list', { name: 'Friends' }).textContent).toContain('Rafi')
    expect(screen.getByRole('link', { name: 'Requests (1)' })).toBeTruthy()
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Removed Nadia from your friends.',
    )
  })

  it('block: asks for confirmation first, then blocks; unblocking never restores the friendship', async () => {
    const user = userEvent.setup()
    const after = overview({
      friends: [{ ...RAFI, friendsSince: '2025-03-02T10:00:00.000Z' }],
      blocked: [{ ...BLOCKED_NADIA }],
      counts: { friends: 1, incoming: 1, outgoing: 0, blocked: 1 },
    })
    const calls = stubFetch(() => json(200, { action: 'BLOCKED', overview: after }))
    await renderReady('friends', overview())
    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    await user.click(screen.getByRole('menuitem', { name: 'Block' }))

    // Confirmation dialog explains the consequences; nothing is sent before confirming.
    const dialog = screen.getByRole('dialog', { name: 'Block Nadia?' })
    expect(dialog.textContent).toContain('will not be told that you blocked them')
    expect(calls).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(openDialog()).toBeNull()
    expect(calls).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    await user.click(screen.getByRole('menuitem', { name: 'Block' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Block Nadia?' })).getByRole('button', {
        name: 'Block',
      }),
    )

    await waitFor(() => expect(openDialog()).toBeNull())
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(['POST /api/blocks'])
    expect(calls[0]?.body).toEqual({ ref: NADIA_REF })
    expect(screen.getByRole('list', { name: 'Friends' }).textContent).not.toContain('Nadia')
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Blocked Nadia. They can no longer interact with you.',
    )
  })

  it('chat glyph starts a real conversation and Invite opens the invite builder (Phase 16)', async () => {
    const user = userEvent.setup()
    const CONV_REF = '00000000-0000-4000-8000-000000000181'
    const data = overview()
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url === '/api/friends') return json(200, data)
      // Shell chrome (unread badges) primes counters in the background.
      if (call.method === 'GET' && call.url === '/api/conversations') {
        return json(200, { conversations: [], unreadTotal: 0 })
      }
      if (call.method === 'GET' && call.url === '/api/notifications/unread') {
        return json(200, { unreadCount: 0 })
      }
      if (call.method === 'POST' && call.url === '/api/conversations') {
        return json(200, {
          conversation: {
            ref: CONV_REF,
            other: {
              publicRef: NADIA_REF,
              nickname: 'Nadia',
              tag: 'Y82A',
              avatarKey: 'av-02',
              universityShortName: 'BRACU',
              gender: 'FEMALE',
              online: true,
            },
            lastMessage: null,
            unreadCount: 0,
            canSend: true,
            updatedAt: '2026-12-21T10:00:00.000Z',
          },
        })
      }
      return json(404, { error: { code: 'NOT_FOUND', message: 'unexpected call' } })
    })

    // Signed-in member without a QA fixture: real mode with the network stubbed.
    useSessionStore.setState({
      session: {
        role: 'member',
        user: {
          publicRef: SELF_REF,
          nickname: 'Muddy',
          tag: '4Y22',
          handle: 'Muddy#4Y22',
          avatarKey: 'av-01',
          role: 'member',
        },
      },
      status: 'ready',
    })
    useProfileStore.setState({ self: SELF, status: 'ready', error: null })
    render(<FriendsView tab="friends" />)
    await screen.findByRole('heading', { level: 2, name: 'Friends' })
    await screen.findByRole('button', { name: 'Chat with Nadia' })

    await user.click(screen.getByRole('button', { name: 'Chat with Nadia' }))
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/messages/${CONV_REF}`))
    const writes = calls.filter((call) => call.method !== 'GET')
    expect(writes.map((call) => `${call.method} ${call.url}`)).toEqual(['POST /api/conversations'])
    expect(writes[0]?.body).toEqual({ memberRef: NADIA_REF })

    // Invite opens the real builder with only accepted friends on offer; it
    // sends nothing until the member confirms.
    await user.click(screen.getByRole('button', { name: 'More options for Nadia' }))
    await user.click(screen.getByRole('menuitem', { name: 'Invite' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite to a Duo room' })
    const friends = within(dialog).getByRole('group', { name: 'Accepted friends' })
    expect(
      within(friends).getByRole('button', { name: /Nadia/ }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(within(friends).getByRole('button', { name: /Rafi/ })).toBeTruthy()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('Requests tab: heading "Friend requests", incoming rows with Decline / Accept and outgoing rows with Cancel', async () => {
    const user = userEvent.setup()
    const data = overview({
      outgoing: [{ ...RAFI, requestId: OUTGOING_ID, createdAt: '2026-12-18T09:00:00.000Z' }],
      counts: { friends: 2, incoming: 1, outgoing: 1, blocked: 0 },
    })
    const afterAccept = overview({
      friends: [
        { ...TISHA, friendsSince: '2026-12-19T10:00:00.000Z' },
        { ...NADIA, friendsSince: '2025-02-14T10:00:00.000Z' },
        { ...RAFI, friendsSince: '2025-03-02T10:00:00.000Z' },
      ],
      incoming: [],
      outgoing: [],
      counts: { friends: 3, incoming: 0, outgoing: 0, blocked: 0 },
    })
    const calls = stubFetch(() => json(200, { action: 'ACCEPTED', overview: afterAccept }))
    memberFixture(data)
    render(<FriendsView tab="requests" />)
    await screen.findByRole('heading', { level: 2, name: 'Friend requests' })
    const tabs = screen.getByRole('navigation', { name: 'Friends views' })
    expect(
      within(tabs).getByRole('link', { name: 'Requests (1)' }).getAttribute('aria-current'),
    ).toBe('page')

    const incoming = screen.getByRole('list', { name: 'Incoming requests' })
    const row = within(incoming).getAllByRole('listitem')[0] as HTMLElement
    expect(row.textContent).toContain('Tisha#9BC2')
    expect(row.textContent).toContain('DU  \u00b7  F  \u00b7  3 shared interests')
    // No presence dot on request rows (reference 17).
    expect(row.querySelector('.av.live')).toBeNull()

    // Outgoing requests with Cancel live under Requests as well.
    const outgoing = screen.getByRole('list', { name: 'Sent requests' })
    expect(outgoing.textContent).toContain('Rafi#R81X')
    expect(isDisabled(within(outgoing).getByRole('button', { name: 'Cancel' }))).toBe(false)

    await user.click(within(row).getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Incoming requests' })).toBeNull(),
    )
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST /api/friends/requests/${REQUEST_ID}/accept`,
    ])
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'You and Tisha are now friends.',
    )
    expect(screen.getByRole('link', { name: 'Requests (0)' })).toBeTruthy()
  })

  it('Requests tab: Decline and Cancel send their own endpoints and empty the requests', async () => {
    const user = userEvent.setup()
    const data = overview({
      outgoing: [{ ...RAFI, requestId: OUTGOING_ID, createdAt: '2026-12-18T09:00:00.000Z' }],
      counts: { friends: 2, incoming: 1, outgoing: 1, blocked: 0 },
    })
    const outgoingOnly = [
      { ...RAFI, requestId: OUTGOING_ID, createdAt: '2026-12-18T09:00:00.000Z' },
    ]
    const calls = stubFetch((call) => {
      if (call.url.endsWith('/decline')) {
        return json(200, {
          action: 'DECLINED',
          overview: overview({
            outgoing: outgoingOnly,
            incoming: [],
            counts: { friends: 2, incoming: 0, outgoing: 1, blocked: 0 },
          }),
        })
      }
      return json(200, { action: 'CANCELLED', overview: EMPTY })
    })
    memberFixture(data)
    render(<FriendsView tab="requests" />)
    await screen.findByRole('heading', { level: 2, name: 'Friend requests' })

    await user.click(screen.getByRole('button', { name: 'Decline' }))
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Incoming requests' })).toBeNull(),
    )
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
      'Declined Tisha\u2019s friend request.',
    )

    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText(/No friend requests right now/)).not.toBeNull())
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST /api/friends/requests/${REQUEST_ID}/decline`,
      `DELETE /api/friends/requests/${OUTGOING_ID}`,
    ])
  })

  it("Blocked tab: only the caller's own blocks with an Unblock action that never restores a friendship", async () => {
    const user = userEvent.setup()
    const data = overview({
      blocked: [{ ...BLOCKED_NADIA }],
      counts: { friends: 2, incoming: 1, outgoing: 0, blocked: 1 },
    })
    const after = overview({
      blocked: [],
      counts: { friends: 2, incoming: 1, outgoing: 0, blocked: 0 },
    })
    const calls = stubFetch(() => json(200, { action: 'UNBLOCKED', overview: after }))
    memberFixture(data)
    render(<FriendsView tab="blocked" />)
    await screen.findByRole('heading', { level: 2, name: 'Friends' })
    const tabs = screen.getByRole('navigation', { name: 'Friends views' })
    expect(within(tabs).getByRole('link', { name: 'Blocked' }).getAttribute('aria-current')).toBe(
      'page',
    )

    const list = screen.getByRole('list', { name: 'Blocked members' })
    expect(list.textContent).toContain('Nadia#Y82A')
    expect(list.textContent).toContain('Blocked 19 December 2026')
    // Blocked rows never show presence or request controls.
    expect(list.querySelector('.av.live')).toBeNull()
    expect(within(list).queryByRole('button', { name: /Accept|Decline|Remove/ })).toBeNull()

    await user.click(within(list).getByRole('button', { name: 'Unblock' }))
    await waitFor(() => expect(screen.queryByText(/haven\u2019t blocked anyone/)).not.toBeNull())
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `DELETE /api/blocks/${NADIA_REF}`,
    ])
    // Unblocking did not add Nadia back to the friends list.
    expect(screen.queryByRole('list', { name: 'Friends' })).toBeNull()
  })

  it('shows an honest empty state for each tab', async () => {
    stubFetch(() => json(500, { error: { code: 'INTERNAL', message: 'no call' } }))
    await renderReady('friends', EMPTY)
    expect(screen.queryByText(/No friends yet\. Use Add friend above/)).not.toBeNull()
    cleanup()
    await renderReady('requests', EMPTY)
    expect(screen.queryByText(/No friend requests right now/)).not.toBeNull()
    cleanup()
    await renderReady('blocked', EMPTY)
    expect(screen.queryByText(/haven\u2019t blocked anyone/)).not.toBeNull()
    expect(screen.getByRole('link', { name: 'Requests (0)' })).toBeTruthy()
  })

  it('announces a failed action with the neutral server message and keeps the list intact', async () => {
    const user = userEvent.setup()
    stubFetch(() =>
      json(409, { error: { code: 'CONFLICT', message: 'Friend request is no longer pending' } }),
    )
    await renderReady('requests', overview())
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
        'Friend request is no longer pending',
      ),
    )
    expect(screen.getByRole('list', { name: 'Incoming requests' }).textContent).toContain('Tisha')
  })
})
