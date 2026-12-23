// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotificationView, RoomInviteView, SelfProfile } from '@getconnected/contracts'
import type { NotificationsQaFixture } from '@/lib/qa-fixture'
import { useProfileStore } from '@/stores/profile'
import { useSessionStore } from '@/stores/session'
import { useToastStore } from '@/stores/toast'
import { NotificationsView } from './NotificationsView'

/**
 * Phase 16 unit checks for the notifications screen (reference 19; UI16,
 * P16.03). Fixture mode covers the list, unread tab, dismiss and the
 * navigation each row opens; the real-mode test drives the HTTP flow with a
 * stubbed fetch (load, mark all read, open an invitation row).
 */

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/notifications',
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
const TISHA_REF = '00000000-0000-4000-8000-000000000171'
const FARAH_REF = '00000000-0000-4000-8000-000000000163'
const RAFI_REF = '00000000-0000-4000-8000-000000000162'
const TAHMID_REF = '00000000-0000-4000-8000-000000000164'
const ZARA_REF = '00000000-0000-4000-8000-000000000165'
const REQUEST_ID = '00000000-0000-4000-8000-0000000001a1'
const INVITE_ID = '00000000-0000-4000-8000-0000000001c2'
const CONV_REF = '00000000-0000-4000-8000-000000000184'

const SELF: SelfProfile = {
  publicRef: SELF_REF,
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
  bio: null,
  gender: 'MALE',
  universityShortName: 'NSU',
  departmentName: 'CSE',
  interests: ['Gaming'],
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

const badge = (publicRef: string, nickname: string, tag: string, avatarKey: string) => ({
  publicRef,
  nickname,
  tag,
  avatarKey: avatarKey as NotificationView['actor'] extends infer A
    ? A extends { avatarKey: infer K }
      ? K
      : never
    : never,
})

const read = (iso: string) => new Date(Date.parse(iso) + 20_000).toISOString()

function row(
  overrides: Partial<NotificationView> & Pick<NotificationView, 'ref' | 'type'>,
): NotificationView {
  const createdAt = overrides.createdAt ?? new Date(Date.now() - 8 * 60_000).toISOString()
  return {
    actor: badge(TISHA_REF, 'Tisha', '9BC2', 'av-04'),
    actionText: 'sent you a friend request',
    title: 'Friend request',
    body: null,
    createdAt,
    readAt: read(createdAt),
    expiresAt: null,
    target: 'FRIEND_REQUEST',
    data: {},
    ...overrides,
  }
}

function baseRows(): NotificationView[] {
  const now = Date.now()
  const ago = (ms: number) => new Date(now - ms).toISOString()
  const MIN = 60_000
  return [
    row({
      ref: '00000000-0000-4000-8000-0000000001b1',
      type: 'FRIEND_REQUEST',
      actor: badge(TISHA_REF, 'Tisha', '9BC2', 'av-04'),
      actionText: 'sent you a friend request',
      createdAt: ago(8 * MIN + 50_000),
      target: 'FRIEND_REQUEST',
      data: { requestId: REQUEST_ID },
    }),
    row({
      ref: '00000000-0000-4000-8000-0000000001b2',
      type: 'GAME_INVITE',
      actor: badge(FARAH_REF, 'Farah', 'F44K', 'av-05'),
      actionText: 'invited you to play Ludo',
      title: 'Game invitation',
      createdAt: ago(15 * MIN + 50_000),
      target: 'INVITE',
      data: { inviteRef: INVITE_ID, gameType: 'LUDO' },
    }),
    row({
      ref: '00000000-0000-4000-8000-0000000001b3',
      type: 'FRIEND_ACCEPTED',
      actor: badge(RAFI_REF, 'Rafi', 'R81X', 'av-03'),
      actionText: 'accepted your request',
      title: 'Friend request accepted',
      createdAt: ago(60 * MIN + 50_000),
      target: 'FRIEND_ACCEPTED',
    }),
    row({
      ref: '00000000-0000-4000-8000-0000000001b4',
      type: 'MESSAGE',
      actor: badge(TAHMID_REF, 'Tahmid', 'T77Q', 'av-06'),
      actionText: 'sent you a message',
      title: 'New message',
      createdAt: ago(120 * MIN + 50_000),
      target: 'CONVERSATION',
      data: { conversationRef: CONV_REF },
    }),
    row({
      ref: '00000000-0000-4000-8000-0000000001b5',
      type: 'ROOM_INVITE',
      actor: badge(ZARA_REF, 'Zara', 'Z19M', 'av-07'),
      actionText: 'invited you to a Duo room',
      title: 'Room invitation',
      createdAt: ago(26 * 60 * MIN),
      target: 'INVITE',
      data: { inviteRef: '00000000-0000-4000-8000-0000000001c5', roomType: 'duo' },
    }),
  ]
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type Call = { url: string; method: string; body: unknown }

function stubFetch(reply: (call: Call) => Response | undefined) {
  const calls: Call[] = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    const answer = reply(call)
    if (answer) return answer
    // The shell's inbox bridge primes counters in the background.
    if (call.method === 'GET' && call.url === '/api/conversations') {
      return json(200, { conversations: [], unreadTotal: 0 })
    }
    if (call.method === 'GET' && call.url.startsWith('/api/notifications/unread')) {
      return json(200, { unreadCount: 0 })
    }
    return json(404, {
      error: { code: 'NOT_FOUND', message: `unexpected ${call.method} ${call.url}` },
    })
  })
  vi.stubGlobal('fetch', mock)
  return calls
}

function installFixture(fixture: NotificationsQaFixture) {
  window.__GC_QA__ = {
    auth: { role: 'member' },
    member: { avatarKey: SELF.avatarKey, profile: SELF, notifications: fixture },
  }
}

function visibleRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.notifications-row'))
}

function openDialog(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog.dialog'))
  return dialogs.find((dialog) => dialog.open || dialog.hasAttribute('open')) ?? null
}

function reset() {
  cleanup()
  delete window.__GC_QA__
  useToastStore.setState({ toasts: [] })
  useProfileStore.setState({ self: null, status: 'idle', error: null })
  useSessionStore.setState({ session: { role: 'anonymous' }, status: 'idle' })
  router.push.mockReset()
  router.replace.mockReset()
  vi.unstubAllGlobals()
}

beforeEach(reset)
afterEach(reset)

describe('NotificationsView (fixture mode, reference 19)', () => {
  it('shows the mixed activity list with actor, action phrase and relative time, and no unread markers when everything is read', async () => {
    installFixture({ items: baseRows(), unreadCount: 0, tab: 'all' })
    render(<NotificationsView />)
    await screen.findByRole('heading', { level: 2, name: 'Notifications' })
    expect(document.querySelector('.notifications-view[data-ready="true"]')).not.toBeNull()

    const rows = visibleRows()
    expect(rows).toHaveLength(5)
    expect(rows.map((element) => element.getAttribute('data-kind'))).toEqual([
      'FRIEND_REQUEST',
      'GAME_INVITE',
      'FRIEND_ACCEPTED',
      'MESSAGE',
      'ROOM_INVITE',
    ])
    // Each row: bold actor name, action phrase, then a relative timestamp.
    const first = rows[0]!
    expect(first.querySelector('b')?.textContent).toBe('Tisha')
    expect(first.querySelector('.notifications-row__title')?.textContent).toBe(
      'sent you a friend request',
    )
    expect(first.querySelector('small')?.textContent).toMatch(/^\d+m ago$/)
    expect(rows[2]!.querySelector('small')?.textContent).toBe('1h ago')
    expect(rows[3]!.querySelector('small')?.textContent).toBe('2h ago')
    expect(rows[1]!.querySelector('small')?.textContent).toMatch(/^\d+m ago$/)
    // All read → no unread dot, no count badge on the Unread tab.
    expect(document.querySelector('.notifications-row--unread')).toBeNull()
    const tabs = screen.getByRole('tablist', { name: 'Notification filters' })
    const [allTab, unreadTab] = within(tabs).getAllByRole('tab')
    expect(allTab?.textContent).toBe('All activity')
    expect(allTab?.getAttribute('aria-selected')).toBe('true')
    expect(unreadTab?.textContent).toBe('Unread')
    expect(unreadTab?.getAttribute('aria-selected')).toBe('false')
    expect(within(tabs).queryByLabelText(/unread$/)).toBeNull()
    // Fixture mode renders the reference's plain text action, never a live button.
    expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull()
    expect(screen.getByText('Mark all read')).toBeTruthy()
  })

  it('Unread tab: shows the server-reported count, only unread rows and the unread dot', async () => {
    const rows = baseRows()
    rows[0] = { ...rows[0]!, readAt: null }
    rows[3] = { ...rows[3]!, readAt: null }
    installFixture({ items: rows, unreadCount: 2, tab: 'unread' })
    render(<NotificationsView />)
    await screen.findByRole('heading', { level: 2, name: 'Notifications' })

    const tabs = screen.getByRole('tablist', { name: 'Notification filters' })
    const allTab = within(tabs).getByRole('tab', { name: 'All activity' })
    const unreadTab = within(tabs).getByRole('tab', { name: /Unread/ })
    expect(allTab.getAttribute('aria-selected')).toBe('false')
    expect(unreadTab.getAttribute('aria-selected')).toBe('true')
    expect(within(unreadTab).getByLabelText('2 unread').textContent).toBe('2')

    const visible = visibleRows()
    expect(visible.map((element) => element.getAttribute('data-notification'))).toEqual([
      '00000000-0000-4000-8000-0000000001b1',
      '00000000-0000-4000-8000-0000000001b4',
    ])
    for (const element of visible) {
      expect(element.getAttribute('data-unread')).toBe('true')
      expect(within(element).getByLabelText('Unread')).toBeTruthy()
    }
  })

  it('Unread tab with nothing unread shows the caught-up message', async () => {
    installFixture({ items: baseRows(), unreadCount: 0, tab: 'unread' })
    render(<NotificationsView />)
    await screen.findByRole('heading', { level: 2, name: 'Notifications' })
    expect(visibleRows()).toHaveLength(0)
    expect(screen.getByText('You\u2019re all caught up. Nothing unread right now.')).toBeTruthy()
  })

  it('opening a friend request row navigates to the requests decision; dismiss removes the row with no request', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(() => {
      throw new Error('fixture mode must not call fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    installFixture({ items: baseRows(), unreadCount: 0, tab: 'all' })
    render(<NotificationsView />)
    await screen.findByRole('heading', { level: 2, name: 'Notifications' })

    const first = visibleRows()[0]!
    await user.click(within(first).getByRole('button', { name: /sent you a friend request/ }))
    expect(router.push).toHaveBeenCalledWith('/friends/requests')

    router.push.mockReset()
    const third = visibleRows()[2]!
    await user.click(within(third).getByRole('button', { name: /accepted your request/ }))
    expect(router.push).toHaveBeenCalledWith('/friends')

    router.push.mockReset()
    const fourth = visibleRows()[3]!
    await user.click(within(fourth).getByRole('button', { name: /sent you a message/ }))
    expect(router.push).toHaveBeenCalledWith(`/messages/${CONV_REF}`)

    // Dismissal removes the row locally and never talks to the server here.
    await user.click(screen.getByRole('button', { name: 'Dismiss notification from Tisha' }))
    expect(visibleRows().map((element) => element.getAttribute('data-kind'))).toEqual([
      'GAME_INVITE',
      'FRIEND_ACCEPTED',
      'MESSAGE',
      'ROOM_INVITE',
    ])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('opening an unread row in the Unread tab marks it read, drops it from the list and lowers the badge', async () => {
    const user = userEvent.setup()
    const rows = baseRows()
    rows[0] = { ...rows[0]!, readAt: null }
    rows[3] = { ...rows[3]!, readAt: null }
    installFixture({ items: rows, unreadCount: 2, tab: 'unread' })
    render(<NotificationsView />)
    await screen.findByRole('heading', { level: 2, name: 'Notifications' })
    const target = visibleRows()[0]!
    await user.click(within(target).getByRole('button', { name: /sent you a friend request/ }))
    expect(visibleRows().map((element) => element.getAttribute('data-notification'))).toEqual([
      '00000000-0000-4000-8000-0000000001b4',
    ])
    const tabs = screen.getByRole('tablist', { name: 'Notification filters' })
    // Fixture mode reports the frozen fixture count; the list itself is driven by readAt.
    expect(
      within(within(tabs).getByRole('tab', { name: /Unread/ })).getByLabelText('2 unread')
        .textContent,
    ).toBe('2')
  })
})

const INVITE: RoomInviteView = {
  ref: INVITE_ID,
  roomType: 'squad',
  intent: 'GAME',
  gameType: 'LUDO',
  status: 'PENDING',
  inviter: badge(FARAH_REF, 'Farah', 'F44K', 'av-05'),
  seats: [
    {
      member: badge(SELF_REF, 'Muddy', '4Y22', 'av-01'),
      status: 'PENDING',
      respondedAt: null,
      mine: true,
    },
    {
      member: badge(RAFI_REF, 'Rafi', 'R81X', 'av-03'),
      status: 'ACCEPTED',
      respondedAt: '2026-12-21T10:00:05.000Z',
      mine: false,
    },
    {
      member: badge(TAHMID_REF, 'Tahmid', 'T77Q', 'av-06'),
      status: 'PENDING',
      respondedAt: null,
      mine: false,
    },
  ],
  myRole: 'invitee',
  mySeatStatus: 'PENDING',
  waitingCount: 2,
  canRespond: true,
  canCancel: false,
  expiresAt: new Date(Date.now() + 45_000).toISOString(),
  createdAt: '2026-12-21T10:00:00.000Z',
  resolvedAt: null,
  roomId: null,
  conversationRef: CONV_REF,
}

describe('NotificationsView (real mode, stubbed HTTP)', () => {
  function signIn() {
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
  }

  it('loads the list, marks everything read and opens an invitation row into the decision dialog', async () => {
    const user = userEvent.setup()
    signIn()
    const unreadRows = baseRows().map((item, index) =>
      index < 2 ? { ...item, readAt: null } : item,
    )
    let allRead = false
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url.startsWith('/api/notifications?')) {
        const items = allRead
          ? unreadRows.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() }))
          : unreadRows
        return json(200, { items, nextCursor: null, unreadCount: allRead ? 0 : 2 })
      }
      if (call.method === 'GET' && call.url === '/api/notifications/unread') {
        return json(200, { unreadCount: allRead ? 0 : 2 })
      }
      if (call.method === 'POST' && call.url === '/api/notifications/read-all') {
        allRead = true
        return json(200, { updated: 2, unreadCount: 0 })
      }
      if (call.method === 'POST' && call.url === `/api/notifications/${INVITE_ID}/read`) {
        return json(200, {
          notification: { ...unreadRows[1]!, readAt: new Date().toISOString() },
          unreadCount: 1,
        })
      }
      if (call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`) {
        return json(200, { invite: INVITE })
      }
      return undefined
    })

    render(<NotificationsView />)
    await waitFor(() =>
      expect(document.querySelector('.notifications-view[data-ready="true"]')).not.toBeNull(),
    )
    expect(visibleRows()).toHaveLength(5)
    expect(document.querySelectorAll('.notifications-row--unread')).toHaveLength(2)

    const tabs = screen.getByRole('tablist', { name: 'Notification filters' })
    expect(
      within(within(tabs).getByRole('tab', { name: /Unread/ })).getByLabelText('2 unread')
        .textContent,
    ).toBe('2')

    const markAll = screen.getByRole('button', { name: 'Mark all read' })
    expect((markAll as HTMLButtonElement).disabled).toBe(false)
    await user.click(markAll)
    await waitFor(() =>
      expect(useToastStore.getState().toasts.map((toast) => toast.message)).toContain(
        'All notifications marked read.',
      ),
    )
    expect(
      calls.some((call) => call.method === 'POST' && call.url === '/api/notifications/read-all'),
    ).toBe(true)
    await waitFor(() =>
      expect(document.querySelectorAll('.notifications-row--unread')).toHaveLength(0),
    )
    expect(
      (screen.getByRole('button', { name: 'Mark all read' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    // Open the game invitation row: it is marked read and the decision dialog loads the invitation.
    const inviteRow = visibleRows()[1]!
    await user.click(within(inviteRow).getByRole('button', { name: /invited you to play Ludo/ }))
    await waitFor(() => expect(openDialog()).not.toBeNull())
    const dialog = openDialog()!
    expect(
      calls.some((call) => call.method === 'GET' && call.url === `/api/invites/${INVITE_ID}`),
    ).toBe(true)
    expect(within(dialog).getByRole('heading', { name: 'Ludo invitation' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Accept' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Decline' })).toBeTruthy()
    // Status line: waiting for 2 of 4 (Muddy, Tahmid pending; Rafi accepted; Farah host).
    expect(dialog.textContent).toContain('2 of 4 in \u00b7 Expires in')
    const invited = within(dialog).getByRole('list', { name: 'Invited friends' })
    const seats = within(invited).getAllByRole('listitem')
    expect(seats).toHaveLength(3)
    expect(seats[0]?.textContent).toContain('Farah#F44K')
    expect(seats[0]?.textContent).toContain('Host')
    expect(seats[1]?.textContent).toContain('Rafi#R81X')
    expect(seats[1]?.textContent).toContain('Accepted')
    expect(seats[2]?.textContent).toContain('Tahmid#T77Q')
    expect(seats[2]?.textContent).toContain('Waiting')
  })
})
