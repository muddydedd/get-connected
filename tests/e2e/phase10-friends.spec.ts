import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Phase 10 end-to-end checks: friends, friend requests and blocking
 * (references 16, 17; UI10, P10.01 - P10.04).
 *
 * Runs against the production build (`next start`) in the installed Edge.
 * Every `/api/**` request is fulfilled at the network boundary by a small
 * stateful fake (one friends graph per test, one session role per browser
 * context), so the spec is deterministic and never touches the development
 * database. The real HTTP contract - unique pair keys, crossed invitations,
 * third-party/duplicate refusal, block transaction, notifications, privacy
 * filtering of lookup results and guest denial - lives in
 * `tests/integration/friends.test.ts`; the pure schema/helper rules live in
 * `packages/contracts/src/friends.test.ts` and the component behaviour in
 * `apps/web/src/components/friends/friends.test.tsx`.
 *
 * What is asserted here:
 * - `/friends` is a 736px list view with six visible entries, three tabs
 *   (Friends / Requests (n) / Blocked) and rows that are list lines, never a
 *   grid of cards, with live presence only where the server shares it;
 * - Add friend and Search open compact full-handle panels: partial handles are
 *   rejected locally, complete handles are sent as typed, crossed requests
 *   become friendships immediately, duplicates/unknown/self get the server's
 *   neutral messages;
 * - search previews exactly one account with privacy-filtered fields;
 * - `/friends/requests` shows three incoming requests with Decline / Accept
 *   and outgoing requests with Cancel, and empty states are honest;
 * - the overflow menu is keyboard operable and exposes invite, remove, block;
 * - blocking asks for confirmation, the blocked list is private, and unblock
 *   never restores a friendship;
 * - invite and chat shortcuts open the honest staged notices until Phases
 *   16/17 exist;
 * - loading and error states are honest and Try again recovers;
 * - guests get the signup dialog and the members-only panel while the API
 *   refuses them; anonymous visitors are sent to `/login`;
 * - the 430x900 phone layout never overflows horizontally.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const VIEWPORT = { width: 1440, height: 960 }
const PHONE = { width: 430, height: 900 }

const SELF_REF = '00000000-0000-4000-8000-000000000014'
const GUEST = { nickname: 'NightOwl', expiresAt: '2026-12-20T08:00:00.000Z' }
const BLOCKED_AT = '2026-12-19T10:00:00.000Z'

type Presence = 'ONLINE' | 'OFFLINE' | null
type Gender = 'MALE' | 'FEMALE'
type Role = 'member' | 'guest' | 'anonymous'
type Json = Record<string, unknown>

const HANDLE_HINT =
  'Enter the full account ID, including # and the four-character tag (like Name#TAG).'
const LOOKUP_NOT_FOUND = 'No member found with that account ID.'

interface Person {
  ref: string
  nickname: string
  tag: string
  avatarKey: string
  gender: Gender
  universityShortName: string | null
  presence: Presence
  /** Shared-interest count as seen by the lookup preview (null = not shared). */
  sharedInterests: number | null
  /** When true the lookup preview withholds presence / shared interests. */
  privatePresence?: boolean
  privateInterests?: boolean
}

interface FriendMemberDto {
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string
  gender: Gender
  universityShortName: string | null
  presence: Presence
}

interface FriendConnectionDto extends FriendMemberDto {
  friendsSince: string
}

interface IncomingDto extends FriendMemberDto {
  requestId: string
  sharedInterests: number | null
  createdAt: string
}

interface OutgoingDto extends FriendMemberDto {
  requestId: string
  createdAt: string
}

interface BlockedDto {
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string
  blockedAt: string
}

interface FriendsOverviewDto {
  friends: FriendConnectionDto[]
  incoming: IncomingDto[]
  outgoing: OutgoingDto[]
  blocked: BlockedDto[]
  counts: { friends: number; incoming: number; outgoing: number; blocked: number }
}

interface RecordedCall {
  method: string
  path: string
  body: Json | null
  headers: Record<string, string>
}

interface FriendsState {
  role: Role
  people: Person[]
  friends: FriendConnectionDto[]
  incoming: IncomingDto[]
  outgoing: OutgoingDto[]
  blocked: BlockedDto[]
  calls: RecordedCall[]
  seq: number
  /** Fail this many GET /api/friends calls with a 500 before succeeding. */
  failNextOverview: number
  /** Delay every GET /api/friends answer by this many milliseconds. */
  overviewDelayMs: number
}

const SELF: Person = {
  ref: SELF_REF,
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
  gender: 'MALE',
  universityShortName: 'NSU',
  presence: 'ONLINE',
  sharedInterests: null,
}

const NADIA: Person = {
  ref: '00000000-0000-4000-8000-000000000161',
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02',
  gender: 'FEMALE',
  universityShortName: 'BRACU',
  presence: 'ONLINE',
  sharedInterests: 3,
}

const RAFI: Person = {
  ref: '00000000-0000-4000-8000-000000000162',
  nickname: 'Rafi',
  tag: 'R81X',
  avatarKey: 'av-03',
  gender: 'MALE',
  universityShortName: 'BUET',
  presence: 'OFFLINE',
  sharedInterests: 0,
}

const FARAH: Person = {
  ref: '00000000-0000-4000-8000-000000000163',
  nickname: 'Farah',
  tag: 'F4R2',
  avatarKey: 'av-06',
  gender: 'FEMALE',
  universityShortName: 'IUB',
  presence: 'ONLINE',
  sharedInterests: 2,
  privatePresence: true,
  privateInterests: true,
}

const TAHMID: Person = {
  ref: '00000000-0000-4000-8000-000000000164',
  nickname: 'Tahmid',
  tag: 'T4H1',
  avatarKey: 'av-09',
  gender: 'MALE',
  universityShortName: 'NSU',
  presence: 'ONLINE',
  sharedInterests: 1,
}

const ZARA: Person = {
  ref: '00000000-0000-4000-8000-000000000165',
  nickname: 'Zara',
  tag: 'Z4R4',
  avatarKey: 'av-10',
  gender: 'FEMALE',
  universityShortName: 'DU',
  presence: 'OFFLINE',
  sharedInterests: 0,
}

const IMRAN: Person = {
  ref: '00000000-0000-4000-8000-000000000166',
  nickname: 'Imran',
  tag: 'I4N1',
  avatarKey: 'av-11',
  gender: 'MALE',
  universityShortName: 'BRACU',
  presence: 'OFFLINE',
  sharedInterests: 1,
}

const TISHA: Person = {
  ref: '00000000-0000-4000-8000-000000000171',
  nickname: 'Tisha',
  tag: '9BC2',
  avatarKey: 'av-04',
  gender: 'FEMALE',
  universityShortName: 'DU',
  presence: 'OFFLINE',
  sharedInterests: 3,
}

const RUMI: Person = {
  ref: '00000000-0000-4000-8000-000000000172',
  nickname: 'Rumi',
  tag: 'R9M1',
  avatarKey: 'av-05',
  gender: 'MALE',
  universityShortName: 'DU',
  presence: 'ONLINE',
  sharedInterests: 2,
  privatePresence: true,
  privateInterests: true,
}

const ARIF: Person = {
  ref: '00000000-0000-4000-8000-000000000173',
  nickname: 'Arif',
  tag: 'A7R2',
  avatarKey: 'av-07',
  gender: 'MALE',
  universityShortName: 'EWU',
  presence: 'ONLINE',
  sharedInterests: 1,
}

const KARIM: Person = {
  ref: '00000000-0000-4000-8000-000000000174',
  nickname: 'Karim',
  tag: 'K4R1',
  avatarKey: 'av-08',
  gender: 'MALE',
  universityShortName: 'NSU',
  presence: 'OFFLINE',
  sharedInterests: 0,
}

const TISHA_REQUEST = '00000000-0000-4000-8000-0000000001a1'
const RUMI_REQUEST = '00000000-0000-4000-8000-0000000001a2'
const ARIF_REQUEST = '00000000-0000-4000-8000-0000000001a3'
const KARIM_REQUEST = '00000000-0000-4000-8000-0000000001b1'

function handleOf(person: Person): string {
  return `${person.nickname}#${person.tag}`.toLowerCase()
}

function memberOf(person: Person): FriendMemberDto {
  return {
    publicRef: person.ref,
    nickname: person.nickname,
    tag: person.tag,
    avatarKey: person.avatarKey,
    gender: person.gender,
    universityShortName: person.universityShortName,
    presence: person.presence,
  }
}

function connection(person: Person, friendsSince: string): FriendConnectionDto {
  return { ...memberOf(person), friendsSince }
}

function incoming(
  person: Person,
  requestId: string,
  sharedInterests: number | null,
  createdAt: string,
): IncomingDto {
  return {
    ...memberOf(person),
    // Presence is shared on request rows too, but only when the sender allows it.
    presence: person.privatePresence ? null : person.presence,
    requestId,
    sharedInterests,
    createdAt,
  }
}

function outgoing(person: Person, requestId: string, createdAt: string): OutgoingDto {
  return { ...memberOf(person), requestId, createdAt }
}

function blockedEntry(person: Person): BlockedDto {
  return {
    publicRef: person.ref,
    nickname: person.nickname,
    tag: person.tag,
    avatarKey: person.avatarKey,
    blockedAt: BLOCKED_AT,
  }
}

function makeState(): FriendsState {
  return {
    role: 'member',
    people: [SELF, NADIA, RAFI, FARAH, TAHMID, ZARA, IMRAN, TISHA, RUMI, ARIF, KARIM],
    friends: [
      connection(NADIA, '2025-02-14T10:00:00.000Z'),
      connection(RAFI, '2025-03-02T10:00:00.000Z'),
      connection(FARAH, '2025-04-11T10:00:00.000Z'),
      connection(TAHMID, '2025-05-20T10:00:00.000Z'),
      connection(ZARA, '2025-06-01T10:00:00.000Z'),
      connection(IMRAN, '2025-07-07T10:00:00.000Z'),
    ],
    incoming: [
      incoming(TISHA, TISHA_REQUEST, 3, '2026-12-17T09:00:00.000Z'),
      // Rumi keeps presence and shared interests private: the rows show
      // university and gender only.
      incoming(RUMI, RUMI_REQUEST, null, '2026-12-18T09:00:00.000Z'),
      incoming(ARIF, ARIF_REQUEST, 1, '2026-12-19T09:00:00.000Z'),
    ],
    outgoing: [],
    blocked: [],
    calls: [],
    seq: 1,
    failNextOverview: 0,
    overviewDelayMs: 0,
  }
}

function overviewOf(state: FriendsState): FriendsOverviewDto {
  return {
    friends: state.friends,
    incoming: state.incoming,
    outgoing: state.outgoing,
    blocked: state.blocked,
    counts: {
      friends: state.friends.length,
      incoming: state.incoming.length,
      outgoing: state.outgoing.length,
      blocked: state.blocked.length,
    },
  }
}

function nextRequestId(state: FriendsState): string {
  const suffix = (0x1c00 + state.seq).toString(16).padStart(12, '0')
  state.seq += 1
  return `00000000-0000-4000-8000-${suffix}`
}

function selfProfile(): Json {
  return {
    publicRef: SELF_REF,
    nickname: 'Muddy',
    tag: '4Y22',
    avatarKey: 'av-01',
    bio: 'Chess after class?',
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
}

// ---------------------------------------------------------------------------
// Fake server
// ---------------------------------------------------------------------------

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })
}

function errorBody(code: string, message: string) {
  return { error: { code, message } }
}

function lookupMember(person: Person): FriendMemberDto {
  return {
    ...memberOf(person),
    presence: person.privatePresence ? null : person.presence,
  }
}

async function routeFriendsApi(
  page: Page,
  options: { role?: Role; state?: FriendsState } = {},
): Promise<FriendsState> {
  const state = options.state ?? makeState()
  state.role = options.role ?? 'member'

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    let body: Json | null
    try {
      body = (request.postDataJSON() as Json | null) ?? null
    } catch {
      body = null
    }
    state.calls.push({ method, path, body, headers: request.headers() })

    if (path === '/api/auth/session' && method === 'GET') {
      if (state.role === 'member') {
        return json(route, 200, {
          role: 'member',
          user: {
            publicRef: SELF.ref,
            nickname: SELF.nickname,
            tag: SELF.tag,
            handle: `${SELF.nickname}#${SELF.tag}`,
            avatarKey: SELF.avatarKey,
            role: 'member',
          },
        })
      }
      if (state.role === 'guest') return json(route, 200, { role: 'guest', guest: GUEST })
      return json(route, 200, { role: 'anonymous' })
    }

    // Everything below is member-only, exactly like the server guards.
    if (state.role !== 'member') {
      return json(
        route,
        403,
        errorBody('SIGNUP_REQUIRED', 'Create an account to use this feature.'),
      )
    }

    if (path === '/api/profile' && method === 'GET') {
      return json(route, 200, { profile: selfProfile() })
    }

    if (path === '/api/friends' && method === 'GET') {
      if (state.overviewDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.overviewDelayMs))
      }
      if (state.failNextOverview > 0) {
        state.failNextOverview -= 1
        return json(route, 500, errorBody('INTERNAL_ERROR', 'Something went wrong.'))
      }
      return json(route, 200, overviewOf(state))
    }

    const personByHandle = (raw: unknown): Person | undefined => {
      const key = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
      return state.people.find((person) => handleOf(person) === key)
    }
    const personByRef = (ref: string): Person | undefined =>
      state.people.find((person) => person.ref === ref)

    // Phase 16: the shell inbox bridge primes two counters on every member page.
    if (path === '/api/conversations' && method === 'GET') {
      return json(route, 200, { conversations: [], unreadTotal: 0 })
    }
    if (path === '/api/notifications/unread' && method === 'GET') {
      return json(route, 200, { unreadCount: 0 })
    }
    // Phase 16: the chat glyph asks the server to open (or reuse) a
    // conversation; only accepted, unblocked friends get one.
    if (path === '/api/conversations' && method === 'POST') {
      const memberRef = typeof body?.memberRef === 'string' ? body.memberRef : ''
      const friend = state.friends.find((entry) => entry.publicRef === memberRef)
      const person = personByRef(memberRef)
      if (!friend || !person || state.blocked.some((entry) => entry.publicRef === memberRef)) {
        return json(route, 403, errorBody('FORBIDDEN', 'You can only message accepted friends.'))
      }
      return json(route, 200, {
        conversation: {
          // A well-formed UUID (version 4) so the web schema accepts it.
          ref: `00000000-0000-4000-8000-00000000c${person.ref.slice(-3)}`,
          other: {
            publicRef: person.ref,
            nickname: person.nickname,
            tag: person.tag,
            avatarKey: person.avatarKey,
            universityShortName: person.universityShortName,
            gender: person.gender,
            online: person.presence === 'ONLINE',
          },
          lastMessage: null,
          unreadCount: 0,
          canSend: true,
          updatedAt: '2026-12-21T10:00:00.000Z',
        },
      })
    }

    if (path === '/api/friends/lookup' && method === 'POST') {
      const person = personByHandle(body?.handle)
      // Blocked members look exactly like unknown handles: nothing reveals a block.
      if (!person || state.blocked.some((entry) => entry.publicRef === person.ref)) {
        return json(route, 404, errorBody('NOT_FOUND', LOOKUP_NOT_FOUND))
      }
      if (person.ref === SELF.ref) {
        return json(route, 200, {
          member: memberOf(SELF),
          relationship: 'SELF',
          sharedInterests: null,
        })
      }
      const relationship = state.friends.some((entry) => entry.publicRef === person.ref)
        ? 'FRIENDS'
        : state.incoming.some((entry) => entry.publicRef === person.ref)
          ? 'REQUEST_RECEIVED'
          : state.outgoing.some((entry) => entry.publicRef === person.ref)
            ? 'REQUEST_SENT'
            : 'NONE'
      return json(route, 200, {
        member: lookupMember(person),
        relationship,
        sharedInterests: person.privateInterests ? null : person.sharedInterests,
      })
    }

    if (path === '/api/friends/requests' && method === 'POST') {
      const person = personByHandle(body?.handle)
      if (!person || state.blocked.some((entry) => entry.publicRef === person.ref)) {
        return json(route, 404, errorBody('NOT_FOUND', LOOKUP_NOT_FOUND))
      }
      if (person.ref === SELF.ref) {
        return json(route, 409, errorBody('CONFLICT', 'You cannot add yourself'))
      }
      if (state.friends.some((entry) => entry.publicRef === person.ref)) {
        return json(route, 409, errorBody('CONFLICT', 'You are already friends'))
      }
      // Crossed invitations: they already asked, so this send accepts at once.
      const waiting = state.incoming.findIndex((entry) => entry.publicRef === person.ref)
      if (waiting >= 0) {
        state.incoming.splice(waiting, 1)
        state.friends.unshift(connection(person, '2026-12-19T10:00:00.000Z'))
        return json(route, 200, { outcome: 'ACCEPTED', overview: overviewOf(state) })
      }
      if (state.outgoing.some((entry) => entry.publicRef === person.ref)) {
        return json(
          route,
          409,
          errorBody('CONFLICT', 'A friend request is already pending for this pair'),
        )
      }
      state.outgoing.unshift(outgoing(person, nextRequestId(state), '2026-12-19T10:00:00.000Z'))
      return json(route, 200, { outcome: 'PENDING', overview: overviewOf(state) })
    }

    if (path.startsWith('/api/friends/requests/') && method === 'POST') {
      const rest = path.slice('/api/friends/requests/'.length)
      const [requestId = '', action = ''] = rest.split('/')
      const index = state.incoming.findIndex((entry) => entry.requestId === requestId)
      const found = index >= 0 ? state.incoming[index] : undefined
      if (!found || (action !== 'accept' && action !== 'decline')) {
        return json(route, 404, errorBody('NOT_FOUND', 'Friend request not found'))
      }
      state.incoming.splice(index, 1)
      if (action === 'accept') {
        const person = personByRef(found.publicRef)
        if (person) state.friends.unshift(connection(person, '2026-12-19T10:00:00.000Z'))
        return json(route, 200, { action: 'ACCEPTED', overview: overviewOf(state) })
      }
      return json(route, 200, { action: 'DECLINED', overview: overviewOf(state) })
    }

    if (path.startsWith('/api/friends/requests/') && method === 'DELETE') {
      const requestId = decodeURIComponent(path.slice('/api/friends/requests/'.length))
      const index = state.outgoing.findIndex((entry) => entry.requestId === requestId)
      if (index < 0) {
        return json(route, 404, errorBody('NOT_FOUND', 'Friend request not found'))
      }
      state.outgoing.splice(index, 1)
      return json(route, 200, { action: 'CANCELLED', overview: overviewOf(state) })
    }

    if (path.startsWith('/api/friends/') && method === 'DELETE') {
      const ref = decodeURIComponent(path.slice('/api/friends/'.length))
      const index = state.friends.findIndex((entry) => entry.publicRef === ref)
      if (index < 0) return json(route, 404, errorBody('NOT_FOUND', 'Friend not found'))
      state.friends.splice(index, 1)
      return json(route, 200, { action: 'REMOVED', overview: overviewOf(state) })
    }

    if (path === '/api/blocks' && method === 'POST') {
      const ref = typeof body?.ref === 'string' ? body.ref.trim() : ''
      if (ref === SELF.ref) {
        return json(route, 409, errorBody('CONFLICT', 'You cannot block yourself'))
      }
      const person = personByRef(ref)
      if (!person) return json(route, 404, errorBody('NOT_FOUND', 'Member not found'))
      // Blocking cancels pending requests both ways and removes the friendship.
      state.friends = state.friends.filter((entry) => entry.publicRef !== ref)
      state.incoming = state.incoming.filter((entry) => entry.publicRef !== ref)
      state.outgoing = state.outgoing.filter((entry) => entry.publicRef !== ref)
      if (!state.blocked.some((entry) => entry.publicRef === ref)) {
        state.blocked.unshift(blockedEntry(person))
      }
      return json(route, 200, { action: 'BLOCKED', overview: overviewOf(state) })
    }

    if (path.startsWith('/api/blocks/') && method === 'DELETE') {
      const ref = decodeURIComponent(path.slice('/api/blocks/'.length))
      const index = state.blocked.findIndex((entry) => entry.publicRef === ref)
      if (index < 0) return json(route, 404, errorBody('NOT_FOUND', 'Block not found'))
      state.blocked.splice(index, 1)
      return json(route, 200, { action: 'UNBLOCKED', overview: overviewOf(state) })
    }

    return json(route, 404, errorBody('NOT_FOUND', 'Unknown endpoint'))
  })

  return state
}

const readyView = (page: Page) => page.locator('.friends-view[data-ready="true"]')
const toast = (page: Page, text: string) => page.locator('.toasts .toast', { hasText: text }).last()
const writes = (state: FriendsState): string[] =>
  state.calls.filter((call) => call.method !== 'GET').map((call) => `${call.method} ${call.path}`)

// ---------------------------------------------------------------------------
// Desktop: Friends list (reference 16)
// ---------------------------------------------------------------------------

test.describe('friends views on desktop (UI10, P10.01 - P10.04)', () => {
  test.use({ viewport: VIEWPORT })

  test('Friends tab: six server rows in a 736px list view, tabs with counts and live presence', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    const view = readyView(page)
    await expect(view).toBeVisible()

    // Heading and the three view switches; Friends is the current tab.
    await expect(page.getByRole('heading', { level: 2, name: 'Friends' })).toBeVisible()
    const tabs = page.getByRole('navigation', { name: 'Friends views' })
    await expect(tabs.getByRole('link')).toHaveText(['Friends', 'Requests (3)', 'Blocked'])
    await expect(tabs.getByRole('link', { name: 'Friends', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(tabs.getByRole('link', { name: 'Requests (3)' })).not.toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(tabs.getByRole('link', { name: 'Blocked', exact: true })).toHaveAttribute(
      'href',
      '/friends?tab=blocked',
    )

    // 736px list view centred in the 1440px viewport.
    const viewBox = await page.locator('.friends-view').boundingBox()
    expect(Math.round(viewBox?.width ?? 0)).toBe(736)
    expect(Math.round(viewBox?.x ?? 0)).toBe(352)

    const list = page.getByRole('list', { name: 'Friends' })
    const rows = list.getByRole('listitem')
    await expect(rows).toHaveCount(6)
    await expect(rows.nth(0)).toContainText('Nadia')
    await expect(rows.nth(0).locator('.friends-row__tag')).toHaveText('#Y82A')
    await expect(rows.nth(0).locator('.friends-row__meta')).toHaveText('BRACU  \u00b7  F')
    await expect(rows.nth(1).locator('.friends-row__meta')).toHaveText('BUET  \u00b7  M')
    await expect(rows.nth(2).locator('.friends-row__meta')).toHaveText('IUB  \u00b7  F')

    // Presence dot only on friends whose presence the server shares.
    for (const index of [0, 2, 3]) {
      await expect(rows.nth(index).locator('.av.live')).toHaveCount(1)
    }
    for (const index of [1, 4, 5]) {
      await expect(rows.nth(index).locator('.av.live')).toHaveCount(0)
    }

    // Each row is a list line (chat glyph + overflow menu), never a card/grid cell.
    for (let index = 0; index < 6; index += 1) {
      await expect(rows.nth(index).getByRole('button', { name: /^Chat with / })).toBeVisible()
      await expect(
        rows.nth(index).getByRole('button', { name: /^More options for / }),
      ).toBeVisible()
      expect(await rows.nth(index).getAttribute('data-member')).toMatch(/^00000000-0000-4000-8000-/)
    }
    const boxes = await rows.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      }),
    )
    for (const box of boxes) {
      expect(box.x).toBe(352)
      expect(box.width).toBe(736)
      expect(box.height).toBeLessThan(100)
    }
    for (let index = 1; index < boxes.length; index += 1) {
      const previous = boxes[index - 1]
      const current = boxes[index]
      if (previous && current) expect(current.y).toBeGreaterThan(previous.y)
    }

    // Loaded once from the server; nothing was written.
    expect(
      state.calls.filter((call) => call.path === '/api/friends' && call.method === 'GET'),
    ).toHaveLength(1)
    expect(writes(state)).toEqual([])
  })

  test('Add friend: complete handles only, crossed requests become friendships, neutral errors for duplicates/unknown/self', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    await expect(readyView(page)).toBeVisible()
    const tabs = page.getByRole('navigation', { name: 'Friends views' })

    const openAdd = async () => {
      await page.getByRole('button', { name: 'Add friend' }).click()
      const panel = page.getByRole('region', { name: 'Add friend by account ID' })
      await expect(panel).toBeVisible()
      return panel
    }

    // A partial nickname never reaches the API.
    const panel = await openAdd()
    const input = panel.getByLabel('Account ID')
    const send = panel.getByRole('button', { name: 'Send request' })
    await input.fill('Karim')
    await send.click()
    await expect(panel.getByRole('alert')).toHaveText(HANDLE_HINT)
    expect(writes(state)).toEqual([])

    // Full handle: sent exactly as typed; request toast names the target.
    await input.fill('Karim#K4R1')
    await send.click()
    await expect(panel).toHaveCount(0)
    await expect(toast(page, 'Friend request sent to Karim#K4R1.')).toBeVisible()
    expect(state.calls.filter((call) => call.method === 'POST').at(-1)?.body).toEqual({
      handle: 'Karim#K4R1',
    })
    // Three incoming requests stay; the sent request lives under Requests.
    await expect(tabs.getByRole('link', { name: 'Requests (3)' })).toBeVisible()

    // Duplicate send: the server's neutral conflict message stays in the panel.
    const duplicate = await openAdd()
    await duplicate.getByLabel('Account ID').fill('Karim#K4R1')
    await duplicate.getByRole('button', { name: 'Send request' }).click()
    await expect(duplicate.getByRole('alert')).toHaveText(
      'A friend request is already pending for this pair',
    )
    await expect(duplicate).toBeVisible()

    // Crossed invitation: Tisha already asked, so sending accepts immediately.
    await duplicate.getByLabel('Account ID').fill('Tisha#9BC2')
    await duplicate.getByRole('button', { name: 'Send request' }).click()
    await expect(duplicate).toHaveCount(0)
    await expect(
      toast(page, 'You\u2019re now friends \u2014 they had already sent you a request.'),
    ).toBeVisible()
    await expect(tabs.getByRole('link', { name: 'Requests (2)' })).toBeVisible()
    const friendsList = page.getByRole('list', { name: 'Friends' })
    await expect(friendsList).toContainText('Tisha')
    await expect(friendsList.getByRole('listitem')).toHaveCount(7)

    // Unknown handle and own handle: generic, neutral server messages.
    const unknown = await openAdd()
    await unknown.getByLabel('Account ID').fill('Ghost#ZZZZ')
    await unknown.getByRole('button', { name: 'Send request' }).click()
    await expect(unknown.getByRole('alert')).toHaveText(LOOKUP_NOT_FOUND)
    await unknown.getByLabel('Account ID').fill('Muddy#4Y22')
    await unknown.getByRole('button', { name: 'Send request' }).click()
    await expect(unknown.getByRole('alert')).toHaveText('You cannot add yourself')
    await unknown.getByRole('button', { name: 'Close' }).click()
    await expect(unknown).toHaveCount(0)
    expect(state.outgoing.map((entry) => entry.nickname)).toEqual(['Karim'])
    await expect(friendsList).toContainText('Tisha')

    // Outgoing requests live under Requests with Cancel.
    await tabs.getByRole('link', { name: 'Requests (2)' }).click()
    await expect(page).toHaveURL(/\/friends\/requests$/)
    await expect(readyView(page)).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Friend requests' })).toBeVisible()
    const sent = page.getByRole('list', { name: 'Sent requests' })
    await expect(sent.getByRole('listitem')).toHaveCount(1)
    await expect(sent).toContainText('Karim')
    await expect(sent).toContainText('Pending')
    await expect(sent.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    const incomingList = page.getByRole('list', { name: 'Incoming requests' })
    await expect(incomingList.getByRole('listitem')).toHaveCount(2)
    await expect(incomingList).not.toContainText('Tisha')
    await expect(incomingList).not.toContainText('Karim')

    // Every state-changing call carried the CSRF client header.
    const posts = state.calls.filter((call) => call.method === 'POST')
    expect(posts.map((call) => [call.path, call.body])).toEqual([
      ['/api/friends/requests', { handle: 'Karim#K4R1' }],
      ['/api/friends/requests', { handle: 'Karim#K4R1' }],
      ['/api/friends/requests', { handle: 'Tisha#9BC2' }],
      ['/api/friends/requests', { handle: 'Ghost#ZZZZ' }],
      ['/api/friends/requests', { handle: 'Muddy#4Y22' }],
    ])
    for (const call of state.calls) {
      if (call.method !== 'GET') expect(call.headers['x-gc-client']).toBe('web')
    }
  })

  test('Search: previews one exact account with privacy-filtered fields, then sends from the preview', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    await expect(readyView(page)).toBeVisible()
    const tabs = page.getByRole('navigation', { name: 'Friends views' })

    await page.getByRole('button', { name: 'Search by account ID' }).click()
    const panel = page.getByRole('region', { name: 'Search by account ID' })
    await expect(panel).toBeVisible()
    const input = panel.getByLabel('Account ID')
    const search = panel.getByRole('button', { name: 'Search' })
    const preview = panel.locator('.friends-preview')

    // Partial handle: rejected locally, no lookup call, no preview.
    await input.fill('Rumi')
    await search.click()
    await expect(panel.getByRole('alert')).toHaveText(HANDLE_HINT)
    await expect(preview).toHaveCount(0)
    expect(writes(state)).toEqual([])

    // Rumi keeps presence and shared interests private and already asked us:
    // the preview shows no online dot, no shared-interest count and no Send button.
    await input.fill('rumi#r9m1')
    await search.click()
    await expect(preview).toBeVisible()
    await expect(preview).toContainText('Rumi')
    await expect(preview).toContainText('#R9M1')
    await expect(preview.locator('.friends-row__meta')).toHaveText('DU  \u00b7  M')
    await expect(preview.locator('.av.live')).toHaveCount(0)
    await expect(preview).not.toContainText('shared interests')
    await expect(preview.getByRole('button', { name: 'Send request' })).toHaveCount(0)
    await expect(preview).toContainText('Waiting for your answer under Requests')

    // A member who is not connected yet: Send request sends the canonical handle.
    await input.fill('Karim#K4R1')
    await search.click()
    await expect(preview).toContainText('Karim')
    await expect(preview.locator('.friends-row__meta')).toHaveText('NSU  \u00b7  M')
    await expect(preview.locator('.av.live')).toHaveCount(0)
    expect(state.calls.filter((call) => call.path === '/api/friends/lookup')).toHaveLength(2)
    await preview.getByRole('button', { name: 'Send request' }).click()
    await expect(toast(page, 'Friend request sent to Karim#K4R1.')).toBeVisible()
    await expect(preview.getByRole('button', { name: 'Send request' })).toHaveCount(0)
    await expect(preview).toContainText('Request sent')
    await expect(preview).toContainText('Request sent to Karim#K4R1.')
    expect(state.outgoing.map((entry) => entry.nickname)).toEqual(['Karim'])
    expect(state.calls.filter((call) => call.method === 'POST').at(-1)?.body).toEqual({
      handle: 'Karim#K4R1',
    })
    await expect(tabs.getByRole('link', { name: 'Requests (3)' })).toBeVisible()

    // Unknown handle: neutral message, preview cleared, nothing sent.
    await input.fill('Ghost#ZZZZ')
    await search.click()
    await expect(panel.getByRole('alert')).toHaveText(LOOKUP_NOT_FOUND)
    await expect(preview).toHaveCount(0)

    // An existing friend is reported as such and cannot be sent another request.
    await input.fill('Nadia#Y82A')
    await search.click()
    await expect(preview).toContainText('Already friends')
    await expect(preview.getByRole('button', { name: 'Send request' })).toHaveCount(0)
    expect(state.outgoing.map((entry) => entry.nickname)).toEqual(['Karim'])
  })

  test('Requests tab: three incoming requests with Decline / Accept, Cancel on sent requests, then honest empty state', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    state.outgoing.push(outgoing(KARIM, KARIM_REQUEST, '2026-12-18T09:00:00.000Z'))

    await page.goto('/friends/requests')
    await expect(readyView(page)).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Friend requests' })).toBeVisible()
    const tabs = page.getByRole('navigation', { name: 'Friends views' })
    await expect(tabs.getByRole('link', { name: 'Requests (3)' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(tabs.getByRole('link', { name: 'Friends', exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    )

    const incomingList = page.getByRole('list', { name: 'Incoming requests' })
    const rows = incomingList.getByRole('listitem')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Tisha')
    await expect(rows.nth(0).locator('.friends-row__tag')).toHaveText('#9BC2')
    await expect(rows.nth(0).locator('.friends-row__meta')).toHaveText(
      'DU  \u00b7  F  \u00b7  3 shared interests',
    )
    await expect(rows.nth(1)).toContainText('Rumi')
    await expect(rows.nth(1).locator('.friends-row__meta')).toHaveText('DU  \u00b7  M')
    await expect(rows.nth(2)).toContainText('Arif')
    await expect(rows.nth(2).locator('.friends-row__meta')).toHaveText(
      'EWU  \u00b7  M  \u00b7  1 shared interests',
    )
    // Request rows show the sender's presence only when the sender shares it
    // (Tisha is offline, Rumi keeps presence private, Arif is online).
    await expect(rows.nth(0).locator('.av.live')).toHaveCount(0)
    await expect(rows.nth(1).locator('.av.live')).toHaveCount(0)
    await expect(rows.nth(2).locator('.av.live')).toHaveCount(1)
    for (let index = 0; index < 3; index += 1) {
      await expect(rows.nth(index).getByRole('button', { name: 'Decline' })).toBeVisible()
      await expect(rows.nth(index).getByRole('button', { name: 'Accept' })).toBeVisible()
    }

    const sent = page.getByRole('list', { name: 'Sent requests' })
    await expect(sent.getByRole('listitem')).toHaveCount(1)
    await expect(sent).toContainText('Karim')
    await expect(sent).toContainText('Pending')
    await expect(sent.getByRole('button', { name: 'Cancel' })).toBeEnabled()

    // Decline Tisha.
    await rows.filter({ hasText: 'Tisha' }).getByRole('button', { name: 'Decline' }).click()
    await expect(toast(page, 'Declined Tisha\u2019s friend request.')).toBeVisible()
    await expect(incomingList).not.toContainText('Tisha')
    await expect(rows).toHaveCount(2)
    await expect(tabs.getByRole('link', { name: 'Requests (2)' })).toBeVisible()

    // Accept Arif and Rumi.
    await rows.filter({ hasText: 'Arif' }).getByRole('button', { name: 'Accept' }).click()
    await expect(toast(page, 'You and Arif are now friends.')).toBeVisible()
    await expect(incomingList).not.toContainText('Arif')
    await expect(tabs.getByRole('link', { name: 'Requests (1)' })).toBeVisible()
    await rows.filter({ hasText: 'Rumi' }).getByRole('button', { name: 'Accept' }).click()
    await expect(toast(page, 'You and Rumi are now friends.')).toBeVisible()
    await expect(incomingList).toHaveCount(0)
    await expect(tabs.getByRole('link', { name: 'Requests (0)' })).toBeVisible()

    // Cancel the sent request; the tab then shows the honest empty state.
    await sent.getByRole('button', { name: 'Cancel' }).click()
    await expect(toast(page, 'Cancelled your request to Karim.')).toBeVisible()
    await expect(page.getByText(/No friend requests right now\./)).toBeVisible()
    await expect(sent).toHaveCount(0)

    expect(writes(state)).toEqual([
      `POST /api/friends/requests/${TISHA_REQUEST}/decline`,
      `POST /api/friends/requests/${ARIF_REQUEST}/accept`,
      `POST /api/friends/requests/${RUMI_REQUEST}/accept`,
      `DELETE /api/friends/requests/${KARIM_REQUEST}`,
    ])

    // Accepted members now appear in Friends; the declined one does not.
    await tabs.getByRole('link', { name: 'Friends', exact: true }).click()
    await expect(page).toHaveURL(/\/friends$/)
    await expect(readyView(page)).toBeVisible()
    const friendsList = page.getByRole('list', { name: 'Friends' })
    await expect(friendsList.getByRole('listitem')).toHaveCount(8)
    await expect(friendsList).toContainText('Arif')
    await expect(friendsList).toContainText('Rumi')
    await expect(friendsList).not.toContainText('Tisha')
    expect(state.friends.map((entry) => entry.nickname)).toContain('Arif')
    expect(state.friends.map((entry) => entry.nickname)).not.toContain('Tisha')
  })

  test('Overflow menu: keyboard operation, remove, block with confirmation, private Blocked list and unblock that does not restore', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    await expect(readyView(page)).toBeVisible()
    const list = page.getByRole('list', { name: 'Friends' })
    const rows = list.getByRole('listitem')

    // Keyboard: Enter opens the menu with focus on the first item; arrows wrap;
    // Escape closes it and returns focus to the trigger.
    const rafiTrigger = rows.nth(1).getByRole('button', { name: 'More options for Rafi' })
    await rafiTrigger.focus()
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu', { name: 'Options for Rafi' })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem')).toHaveText(['Invite', 'Remove friend', 'Block'])
    await expect(menu.getByRole('menuitem', { name: 'Invite', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Remove friend', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Block', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem', { name: 'Invite', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(rafiTrigger).toBeFocused()
    await expect(rafiTrigger).toHaveAttribute('aria-expanded', 'false')

    // Remove Rafi through the menu.
    await rafiTrigger.click()
    await page.getByRole('menuitem', { name: 'Remove friend' }).click()
    await expect(toast(page, 'Removed Rafi from your friends.')).toBeVisible()
    await expect(rows).toHaveCount(5)
    await expect(list).not.toContainText('Rafi')
    expect(writes(state)).toEqual([`DELETE /api/friends/${RAFI.ref}`])

    // Block Farah: confirmation first; Cancel sends nothing.
    const farahMenu = () =>
      list
        .getByRole('listitem')
        .filter({ hasText: 'Farah' })
        .getByRole('button', { name: 'More options for Farah' })
    await farahMenu().click()
    await page.getByRole('menuitem', { name: 'Block', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Block Farah?' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Farah will be removed from your friends')
    await expect(dialog).toContainText('Farah will not be told that you blocked them.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    expect(writes(state)).toEqual([`DELETE /api/friends/${RAFI.ref}`])
    await expect(list).toContainText('Farah')

    // Confirm: the row leaves Friends and the private Blocked tab lists her.
    await farahMenu().click()
    await page.getByRole('menuitem', { name: 'Block', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Block Farah?' })
      .getByRole('button', { name: 'Block', exact: true })
      .click()
    await expect(toast(page, 'Blocked Farah. They can no longer interact with you.')).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(list).not.toContainText('Farah')
    await expect(rows).toHaveCount(4)
    expect(state.calls.filter((call) => call.method === 'POST').at(-1)?.body).toEqual({
      ref: FARAH.ref,
    })

    const tabs = page.getByRole('navigation', { name: 'Friends views' })
    await tabs.getByRole('link', { name: 'Blocked', exact: true }).click()
    await expect(page).toHaveURL(/\/friends\?tab=blocked$/)
    await expect(readyView(page)).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Friends' })).toBeVisible()
    await expect(tabs.getByRole('link', { name: 'Blocked', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    const blockedList = page.getByRole('list', { name: 'Blocked members' })
    await expect(blockedList.getByRole('listitem')).toHaveCount(1)
    await expect(blockedList).toContainText('Farah')
    await expect(blockedList).toContainText('#F4R2')
    await expect(blockedList).toContainText('Blocked 19 December 2026')
    await expect(blockedList.locator('.av.live')).toHaveCount(0)
    await expect(blockedList.getByRole('button', { name: /Accept|Decline|Remove/ })).toHaveCount(0)
    // Only the caller's own block list is shown; nobody is told about the block.
    expect(state.blocked.map((entry) => entry.nickname)).toEqual(['Farah'])

    // Unblock: Farah leaves the blocked list but is NOT a friend again.
    await blockedList.getByRole('button', { name: 'Unblock' }).click()
    await expect(
      toast(page, 'Unblocked Farah. Send a new friend request to reconnect.'),
    ).toBeVisible()
    await expect(page.getByText(/You haven\u2019t blocked anyone\./)).toBeVisible()
    await expect(blockedList).toHaveCount(0)
    expect(state.blocked).toEqual([])

    await tabs.getByRole('link', { name: 'Friends', exact: true }).click()
    await expect(page).toHaveURL(/\/friends$/)
    await expect(readyView(page)).toBeVisible()
    await expect(list.getByRole('listitem')).toHaveCount(4)
    await expect(list).not.toContainText('Farah')
    await expect(list).not.toContainText('Rafi')

    expect(writes(state)).toEqual([
      `DELETE /api/friends/${RAFI.ref}`,
      'POST /api/blocks',
      `DELETE /api/blocks/${FARAH.ref}`,
    ])
  })

  test('the chat glyph opens the conversation with a friend and Invite opens the prefilled room builder without writing', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    await expect(readyView(page)).toBeVisible()
    const nadia = page
      .getByRole('list', { name: 'Friends' })
      .getByRole('listitem')
      .filter({ hasText: 'Nadia' })

    // Overflow -> Invite: shipped in Phase 16. The builder opens pre-picked
    // with Nadia; nothing is sent until "Send invitation" is pressed.
    await nadia.getByRole('button', { name: 'More options for Nadia' }).click()
    await page.getByRole('menuitem', { name: 'Invite', exact: true }).click()
    const builder = page.getByRole('dialog', { name: 'Invite to a Duo room' })
    await expect(builder).toBeVisible()
    const group = builder.getByRole('group', { name: 'Accepted friends' })
    await expect(group.getByRole('button', { name: /Nadia/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(builder).toContainText('1 of 1 friend picked')
    // The other friends stay unpressed; only one seat exists in a Duo room.
    await expect(group.getByRole('button', { name: /Rafi/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expect(builder.getByRole('button', { name: 'Send invitation' })).toBeEnabled()
    await builder.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(builder).toHaveCount(0)
    await expect(page).toHaveURL(/\/friends$/)
    expect(writes(state)).toEqual([])

    // Chat glyph -> the server opens (or reuses) the DIRECT conversation and
    // the browser navigates to it. POST /api/conversations is the only write.
    await nadia.getByRole('button', { name: 'Chat with Nadia' }).click()
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/)
    expect(new URL(page.url()).pathname).toBe('/messages/00000000-0000-4000-8000-00000000c161')
    const starts = state.calls.filter(
      (call) => call.path === '/api/conversations' && call.method === 'POST',
    )
    expect(starts.map((call) => call.body)).toEqual([{ memberRef: NADIA.ref }])
    expect(writes(state)).toEqual(['POST /api/conversations'])
  })

  test('Loading and error states are honest, and Try again recovers the list', async ({ page }) => {
    // Loading: while the overview request is in flight the view announces it.
    const slow = await routeFriendsApi(page)
    slow.overviewDelayMs = 700
    await page.goto('/friends')
    await expect(page.getByRole('status')).toHaveText('Loading friends\u2026')
    await expect(page.locator('.friends-view[data-ready="false"]')).toHaveCount(0)
    await expect(readyView(page)).toBeVisible()
    await expect(page.getByRole('list', { name: 'Friends' }).getByRole('listitem')).toHaveCount(6)
    await page.unrouteAll({ behavior: 'ignoreErrors' })

    // Error: the first overview call fails; Try again fetches it successfully.
    const failing = await routeFriendsApi(page)
    failing.failNextOverview = 1
    await page.goto('/friends')
    const alert = page.locator('.friends-empty[role="alert"]')
    await expect(alert).toContainText(
      'We couldn\u2019t load your friends right now. Please try again.',
    )
    await expect(readyView(page)).toHaveCount(0)
    await expect(page.getByRole('list', { name: 'Friends' })).toHaveCount(0)
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(readyView(page)).toBeVisible()
    await expect(page.getByRole('list', { name: 'Friends' }).getByRole('listitem')).toHaveCount(6)
    expect(
      failing.calls.filter((call) => call.path === '/api/friends' && call.method === 'GET'),
    ).toHaveLength(2)
    expect(writes(failing)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Access control
// ---------------------------------------------------------------------------

test.describe('friends access control (P10.01)', () => {
  test.use({ viewport: VIEWPORT })

  test('guests get the signup dialog and the members-only panel, never member data, and the API refuses them', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page, { role: 'guest' })
    await page.goto('/friends')

    const prompt = page.getByRole('dialog', { name: 'Stay in touch' })
    await expect(prompt).toBeVisible()
    await expect(prompt).toContainText(
      'Create an account to add friends and use exclusive profile effects.',
    )
    await expect(prompt.getByRole('link', { name: 'Create account' })).toHaveAttribute(
      'href',
      '/signup',
    )
    await prompt.getByRole('button', { name: 'Continue as guest', exact: true }).click()
    await expect(prompt).toBeHidden()

    const panel = page.locator('.member-status[data-ready="true"]')
    await expect(panel.getByRole('heading', { name: 'This page is for members' })).toBeVisible()
    await expect(panel).toContainText('Sign in to open friends.')
    await expect(panel.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    await expect(panel.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    )
    // No friends view, no rows and no member names reach the guest UI.
    await expect(page.locator('.friends-view, .friends-list, .friends-row')).toHaveCount(0)
    await expect(page.getByText('Nadia')).toHaveCount(0)
    expect(
      state.calls.filter(
        (call) => call.path.startsWith('/api/friends') || call.path.startsWith('/api/blocks'),
      ),
    ).toEqual([])

    // Forcing the member endpoints from the guest context is refused server-side.
    const refused = await page.evaluate(async () => {
      const read = await fetch('/api/friends')
      const write = await fetch('/api/friends/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-gc-client': 'web' },
        body: JSON.stringify({ handle: 'Nadia#Y82A' }),
      })
      const readBody = (await read.json()) as { error?: { code?: string } }
      return { read: read.status, write: write.status, code: readBody.error?.code }
    })
    expect(refused).toEqual({ read: 403, write: 403, code: 'SIGNUP_REQUIRED' })

    // The requests and blocked views are gated the same way.
    await page.goto('/friends/requests')
    await expect(page.getByRole('dialog', { name: 'Stay in touch' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.member-status[data-ready="true"]')).toContainText(
      'Sign in to open friends.',
    )
    await expect(page.locator('.friends-view')).toHaveCount(0)
  })

  test('anonymous visitors are sent to the login page and never receive friends data', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page, { role: 'anonymous' })
    await page.goto('/friends')
    await expect(page).toHaveURL(/\/login(\?|$)/)
    await expect(page.locator('.friends-view, .friends-list, .friends-row')).toHaveCount(0)
    expect(
      state.calls.filter(
        (call) => call.path.startsWith('/api/friends') || call.path.startsWith('/api/blocks'),
      ),
    ).toEqual([])

    await page.goto('/friends/requests')
    await expect(page).toHaveURL(/\/login(\?|$)/)
    await expect(page.locator('.friends-view')).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Phone layout (430x900 CSS pixels, no device emulation)
// ---------------------------------------------------------------------------

test.describe('friends on a phone viewport (UI10)', () => {
  test.use({ viewport: PHONE })

  test('the list, tabs, add panel and request rows fit 430px without horizontal overflow', async ({
    page,
  }) => {
    const state = await routeFriendsApi(page)
    await page.goto('/friends')
    await expect(readyView(page)).toBeVisible()

    const noOverflow = async () => {
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }))
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
    }
    await noOverflow()

    const list = page.getByRole('list', { name: 'Friends' })
    const rows = list.getByRole('listitem')
    await expect(rows).toHaveCount(6)
    for (let index = 0; index < 6; index += 1) {
      const row = rows.nth(index)
      const box = await row.boundingBox()
      expect(Math.round(box?.x ?? -1)).toBeGreaterThanOrEqual(0)
      expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBeLessThanOrEqual(PHONE.width)
      await expect(row.getByRole('button', { name: /^Chat with / })).toBeVisible()
      const menu = row.getByRole('button', { name: /^More options for / })
      await expect(menu).toBeVisible()
      const menuBox = await menu.boundingBox()
      expect(Math.round((menuBox?.x ?? 0) + (menuBox?.width ?? 0))).toBeLessThanOrEqual(PHONE.width)
    }

    // Add friend panel and a search preview stay inside the viewport too.
    await page.getByRole('button', { name: 'Add friend' }).click()
    const addPanel = page.getByRole('region', { name: 'Add friend by account ID' })
    await expect(addPanel).toBeVisible()
    await addPanel.getByLabel('Account ID').fill('Karim#K4R1')
    await addPanel.getByRole('button', { name: 'Send request' }).click()
    await expect(toast(page, 'Friend request sent to Karim#K4R1.')).toBeVisible()
    await expect(addPanel).toHaveCount(0)
    await noOverflow()

    await page.getByRole('button', { name: 'Search by account ID' }).click()
    const searchPanel = page.getByRole('region', { name: 'Search by account ID' })
    await searchPanel.getByLabel('Account ID').fill('Tisha#9BC2')
    await searchPanel.getByRole('button', { name: 'Search' }).click()
    const preview = searchPanel.locator('.friends-preview')
    await expect(preview).toBeVisible()
    const previewBox = await preview.boundingBox()
    expect(Math.round((previewBox?.x ?? 0) + (previewBox?.width ?? 0))).toBeLessThanOrEqual(
      PHONE.width,
    )
    await noOverflow()
    await searchPanel.getByRole('button', { name: 'Close' }).click()

    // Requests view on the phone: Decline / Accept remain visible and usable.
    await page
      .getByRole('navigation', { name: 'Friends views' })
      .getByRole('link', { name: /^Requests/ })
      .click()
    await expect(page).toHaveURL(/\/friends\/requests$/)
    await expect(readyView(page)).toBeVisible()
    await noOverflow()
    const incomingList = page.getByRole('list', { name: 'Incoming requests' })
    const tishaRow = incomingList.getByRole('listitem').filter({ hasText: 'Tisha' })
    await expect(tishaRow.getByRole('button', { name: 'Accept' })).toBeVisible()
    const acceptBox = await tishaRow.getByRole('button', { name: 'Accept' }).boundingBox()
    expect(Math.round((acceptBox?.x ?? 0) + (acceptBox?.width ?? 0))).toBeLessThanOrEqual(
      PHONE.width,
    )
    await tishaRow.getByRole('button', { name: 'Decline' }).click()
    await expect(toast(page, 'Declined Tisha\u2019s friend request.')).toBeVisible()
    await expect(incomingList).not.toContainText('Tisha')
    await noOverflow()
    expect(state.incoming.map((entry) => entry.nickname)).not.toContain('Tisha')

    // Accepting on the phone adds the member to the Friends list with no overflow.
    await incomingList
      .getByRole('listitem')
      .filter({ hasText: 'Arif' })
      .getByRole('button', { name: 'Accept' })
      .click()
    await expect(toast(page, 'You and Arif are now friends.')).toBeVisible()
    await page
      .getByRole('navigation', { name: 'Friends views' })
      .getByRole('link', { name: 'Friends', exact: true })
      .click()
    await expect(page).toHaveURL(/\/friends$/)
    await expect(readyView(page)).toBeVisible()
    await expect(
      page.getByRole('list', { name: 'Friends' }).getByRole('listitem').filter({ hasText: 'Arif' }),
    ).toHaveCount(1)
    await noOverflow()
  })
})
