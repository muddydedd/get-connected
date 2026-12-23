import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Phase 09 end-to-end checks: the two exclusive profile collections, their
 * live React Three Fiber scenes and the rebuilt profile window (references
 * 14, 45-47, 52, 53; UI09, P09.01 - P09.04).
 *
 * Runs against the production build (`next start`) in the installed Edge,
 * where WebGL2 is available. Every `/api/**` request is fulfilled at the
 * network boundary with a small stateful fake (one "server" state per test,
 * one session role per browser context), so the spec is deterministic and
 * never touches the development database. The real HTTP contract - default
 * collections by gender, stored overrides, the server-side entitlement that
 * strips the collection for basic viewers and the derived relationship -
 * lives in `tests/integration/profile-settings.test.ts`.
 *
 * What is asserted here:
 * - desktop geometry (660px window, 40px strip, 205px cover, 111px avatar) and
 *   phone geometry (146px cover, 102px avatar at 430x900, no emulation);
 * - the live scene is one canvas exactly over the banner, mounted only when
 *   entitled + effects on + motion allowed, with the static artwork beneath;
 * - only the active collection's lazy chunk is requested on a fresh page;
 * - reduced motion (OS media query live change and the viewer's stored
 *   preference), the member's own effects switch and the basic projection all
 *   keep the untouched static cover with no canvas;
 * - WebGL context loss falls back to the static cover without crashing and
 *   the next profile gets a fresh scene;
 * - repeated client-side navigation releases every canvas and GPU resource
 *   (measured through `window.__GC_SCENE_METRICS__`);
 * - theme, collection, effects and avatar stay independent across reloads;
 * - relationship-specific actions (Add friend / Message / Request sent /
 *   Respond to request / Edit profile), staged notices, keyboard operation of
 *   the options menu, copy account ID, More about details and Back;
 * - anonymous and guest visitors are refused and never receive a profile.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const VIEWPORT = { width: 1440, height: 960 }
const PHONE = { width: 430, height: 900 }

const SELF_REF = '00000000-0000-4000-8000-000000000014'
const NADIA_REF = '00000000-0000-4000-8000-000000000045'
const RAFI_REF = '00000000-0000-4000-8000-000000000046'
const TISHA_REF = '00000000-0000-4000-8000-000000000047'
const ARIF_REF = '00000000-0000-4000-8000-000000000048'
const RUMI_REF = '00000000-0000-4000-8000-000000000049'
const ARIF_REQUEST_ID = '00000000-0000-4000-8000-0000000009a1'

const GUEST = { nickname: 'NightOwl', expiresAt: '2026-12-20T08:00:00.000Z' }

type Theme = 'CRIMSON_NIGHT' | 'SAKURA_PINK' | 'MONOCHROME' | 'PURE_LIGHT'
type Collection = 'CRIMSON_SAMURAI' | 'SAKURA_CASSETTE'
type Relationship = 'SELF' | 'FRIENDS' | 'REQUEST_SENT' | 'REQUEST_RECEIVED' | 'NONE'
type Role = 'member' | 'guest' | 'anonymous'
type Json = Record<string, unknown>

const THEMES: readonly Theme[] = ['CRIMSON_NIGHT', 'SAKURA_PINK', 'MONOCHROME', 'PURE_LIGHT']
const COLLECTIONS: readonly Collection[] = ['CRIMSON_SAMURAI', 'SAKURA_CASSETTE']

interface FakeSettings {
  theme: Theme
  profileCollection: Collection
  effectsEnabled: boolean
  reduceMotion: boolean
  ageVisibility: 'HIDDEN' | 'SHOWN'
  discoverable: boolean
  showPresence: boolean
  shareCommonInterests: boolean
}

interface SelfProfileDto {
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string
  bio: string | null
  gender: 'MALE' | 'FEMALE'
  universityShortName: string
  departmentName: string
  interests: string[]
  profileCollection: Collection
  effectsEnabled: boolean
  presence: 'ONLINE' | 'OFFLINE' | null
  dateOfBirth: string
  status: 'ACTIVE'
  universityId: string
  departmentId: string
  academic: {
    university: { slug: string; name: string; shortName: string }
    department: { slug: string; name: string; shortName: string; isCustom: boolean }
  }
  hobbies: string[]
  joinedAt: string
  settings: FakeSettings
  deletionRequestedAt: string | null
}

interface ProfileViewDto {
  profile: {
    publicRef: string
    nickname: string
    tag: string
    avatarKey: string
    bio: string | null
    gender: 'MALE' | 'FEMALE'
    universityShortName: string | null
    departmentName: string | null
    interests: string[]
    profileCollection: Collection | null
    effectsEnabled: boolean
    presence: 'ONLINE' | 'OFFLINE' | null
  }
  details: {
    publicRef: string
    academic: {
      university: {
        slug: string
        name: string
        shortName: string
        type: 'PRIVATE'
        city: string
      } | null
      department: { name: string; isCustom: boolean } | null
    }
    age: number | null
    hobbies: string[]
    joinedAt: string
    connections: number
    mutualFriends: number | null
    mutualFriendAvatars: string[]
    gamesPlayed: number
    wins: number
    commonInterests: string[] | null
  } | null
  isSelf: boolean
  detailsVisible: boolean
  relationship: Relationship
  /** Phase 10: id of the pending incoming request (REQUEST_RECEIVED only). */
  incomingRequestId?: string | null
}

/** The empty `GET /api/friends` overview the Phase 10 endpoints answer with. */
const EMPTY_FRIENDS = {
  friends: [],
  incoming: [],
  outgoing: [],
  blocked: [],
  counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
}

interface RecordedCall {
  method: string
  path: string
  body: Json | null
  headers: Record<string, string>
}

interface FakeState {
  role: Role
  self: SelfProfileDto
  views: Record<string, ProfileViewDto>
  calls: RecordedCall[]
}

interface Person {
  ref: string
  nickname: string
  tag: string
  avatarKey: string
  gender: 'MALE' | 'FEMALE'
  uniShort: string
  uniName: string
  deptShort: string
  deptName: string
  bio: string
  interests: string[]
}

const NADIA: Person = {
  ref: NADIA_REF,
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02',
  gender: 'FEMALE',
  uniShort: 'BRACU',
  uniName: 'BRAC University',
  deptShort: 'CSE',
  deptName: 'Computer Science and Engineering',
  bio: 'lo-fi, late nights & ludo \u2661',
  interests: ['Drawing', 'Singing', 'Music'],
}

const RAFI: Person = {
  ref: RAFI_REF,
  nickname: 'Rafi',
  tag: 'R111',
  avatarKey: 'av-04',
  gender: 'MALE',
  uniShort: 'BUET',
  uniName: 'Bangladesh University of Engineering and Technology',
  deptShort: 'EEE',
  deptName: 'Electrical and Electronic Engineering',
  bio: 'Circuits and chai.',
  interests: ['Gaming', 'Music'],
}

const TISHA: Person = {
  ref: TISHA_REF,
  nickname: 'Tisha',
  tag: 'T333',
  avatarKey: 'av-06',
  gender: 'FEMALE',
  uniShort: 'IUB',
  uniName: 'Independent University, Bangladesh',
  deptShort: 'BBA',
  deptName: 'Business Administration',
  bio: 'Books, badminton, biryani.',
  interests: ['Books', 'Movies'],
}

const ARIF: Person = {
  ref: ARIF_REF,
  nickname: 'Arif',
  tag: 'A555',
  avatarKey: 'av-05',
  gender: 'MALE',
  uniShort: 'NSU',
  uniName: 'North South University',
  deptShort: 'CSE',
  deptName: 'Computer Science and Engineering',
  bio: 'Football on Fridays.',
  interests: ['Football', 'Cricket'],
}

/** A basic viewer sees this projection: the server withholds the collection. */
const RUMI: Person = {
  ref: RUMI_REF,
  nickname: 'Rumi',
  tag: 'T999',
  avatarKey: 'av-03',
  gender: 'MALE',
  uniShort: 'DU',
  uniName: 'University of Dhaka',
  deptShort: 'ENG',
  deptName: 'English',
  bio: 'Poems and tea.',
  interests: ['Books', 'Anime'],
}

function makeSelfProfile(): SelfProfileDto {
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
    effectsEnabled: true,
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
    hobbies: ['#Coding', '#Chess', '#Gardening'],
    joinedAt: '2024-08-12T10:00:00.000Z',
    settings: {
      theme: 'CRIMSON_NIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      effectsEnabled: true,
      reduceMotion: false,
      ageVisibility: 'HIDDEN',
      discoverable: true,
      showPresence: true,
      shareCommonInterests: true,
    },
    deletionRequestedAt: null,
  }
}

interface ViewOptions {
  collection?: Collection | null
  effectsEnabled?: boolean
  relationship?: Relationship
  incomingRequestId?: string
  mutualFriends?: number
  mutualFriendAvatars?: string[]
  commonInterests?: string[] | null
}

function makeView(person: Person, options: ViewOptions = {}): ProfileViewDto {
  return {
    profile: {
      publicRef: person.ref,
      nickname: person.nickname,
      tag: person.tag,
      avatarKey: person.avatarKey,
      bio: person.bio,
      gender: person.gender,
      universityShortName: person.uniShort,
      departmentName: person.deptShort,
      interests: [...person.interests],
      profileCollection: options.collection === undefined ? 'SAKURA_CASSETTE' : options.collection,
      effectsEnabled: options.effectsEnabled ?? true,
      presence: 'ONLINE',
    },
    details: {
      publicRef: person.ref,
      academic: {
        university: {
          slug: `${person.uniShort.toLowerCase()}-university`,
          name: person.uniName,
          shortName: person.uniShort,
          type: 'PRIVATE',
          city: 'Dhaka',
        },
        department: { name: person.deptName, isCustom: false },
      },
      age: null,
      hobbies: [],
      joinedAt: '2024-08-12T10:00:00.000Z',
      connections: 1,
      mutualFriends: options.mutualFriends ?? 2,
      mutualFriendAvatars: options.mutualFriendAvatars ?? [],
      gamesPlayed: 0,
      wins: 0,
      commonInterests: options.commonInterests ?? null,
    },
    isSelf: false,
    detailsVisible: true,
    relationship: options.relationship ?? 'NONE',
    ...(options.incomingRequestId ? { incomingRequestId: options.incomingRequestId } : {}),
  }
}

function makeState(): FakeState {
  return {
    role: 'member',
    self: makeSelfProfile(),
    views: {
      [NADIA_REF]: makeView(NADIA, {
        collection: 'SAKURA_CASSETTE',
        relationship: 'NONE',
        mutualFriends: 3,
        mutualFriendAvatars: ['av-04', 'av-05', 'av-06'],
        commonInterests: ['Drawing', 'Singing'],
      }),
      [RAFI_REF]: makeView(RAFI, { collection: 'CRIMSON_SAMURAI', relationship: 'FRIENDS' }),
      [TISHA_REF]: makeView(TISHA, { collection: 'SAKURA_CASSETTE', relationship: 'REQUEST_SENT' }),
      [ARIF_REF]: makeView(ARIF, {
        collection: 'CRIMSON_SAMURAI',
        relationship: 'REQUEST_RECEIVED',
        incomingRequestId: ARIF_REQUEST_ID,
      }),
      // profileCollection: null is the server's basic-viewer projection.
      [RUMI_REF]: makeView(RUMI, { collection: null, relationship: 'NONE' }),
    },
    calls: [],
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

function memberSessionUser(profile: SelfProfileDto) {
  return {
    publicRef: profile.publicRef,
    nickname: profile.nickname,
    tag: profile.tag,
    handle: `${profile.nickname}#${profile.tag}`,
    avatarKey: profile.avatarKey,
    role: 'member' as const,
  }
}

function selfView(state: FakeState): ProfileViewDto {
  const profile = state.self
  const university = profile.academic.university
  const department = profile.academic.department
  return {
    profile: {
      publicRef: profile.publicRef,
      nickname: profile.nickname,
      tag: profile.tag,
      avatarKey: profile.avatarKey,
      bio: profile.bio,
      gender: profile.gender,
      universityShortName: profile.universityShortName,
      departmentName: profile.departmentName,
      interests: [...profile.interests],
      profileCollection: profile.settings.profileCollection,
      effectsEnabled: profile.settings.effectsEnabled,
      presence: profile.presence,
    },
    details: {
      publicRef: profile.publicRef,
      academic: {
        university: { ...university, type: 'PRIVATE', city: 'Dhaka' },
        department: { name: department.name, isCustom: department.isCustom },
      },
      age: profile.settings.ageVisibility === 'SHOWN' ? 23 : null,
      hobbies: [...profile.hobbies],
      joinedAt: profile.joinedAt,
      connections: 0,
      mutualFriends: null,
      mutualFriendAvatars: [],
      gamesPlayed: 0,
      wins: 0,
      commonInterests: null,
    },
    isSelf: true,
    detailsVisible: true,
    relationship: 'SELF',
  }
}

async function routeProfileApi(
  page: Page,
  options: { role?: Role; state?: FakeState } = {},
): Promise<FakeState> {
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
        return json(route, 200, { role: 'member', user: memberSessionUser(state.self) })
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
      return json(route, 200, { profile: state.self })
    }
    if (path === '/api/dashboard' && method === 'GET') {
      return json(route, 200, { profile: state.self, recentChats: [], stats: { friends: 0 } })
    }
    if (path === '/api/settings/appearance' && method === 'PATCH') {
      const payload = body ?? {}
      const keys = Object.keys(payload)
      const valid =
        keys.length > 0 &&
        keys.every(
          (key) =>
            (key === 'theme' && THEMES.includes(payload[key] as Theme)) ||
            (key === 'profileCollection' && COLLECTIONS.includes(payload[key] as Collection)) ||
            ((key === 'effectsEnabled' || key === 'reduceMotion') &&
              typeof payload[key] === 'boolean'),
        )
      if (!valid) {
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Appearance settings are not valid'))
      }
      const settings: FakeSettings = {
        ...state.self.settings,
        ...(payload as Partial<FakeSettings>),
      }
      state.self = {
        ...state.self,
        settings,
        profileCollection: settings.profileCollection,
        effectsEnabled: settings.effectsEnabled,
      }
      return json(route, 200, { settings })
    }
    // Phase 10: friends endpoints the profile actions call (real rule: a request
    // to someone who already asked you becomes a friendship immediately).
    if (path === '/api/friends' && method === 'GET') {
      return json(route, 200, EMPTY_FRIENDS)
    }
    // Phase 16: the shell inbox bridge primes two counters on every member page.
    if (path === '/api/conversations' && method === 'GET') {
      return json(route, 200, { conversations: [], unreadTotal: 0 })
    }
    if (path === '/api/notifications/unread' && method === 'GET') {
      return json(route, 200, { unreadCount: 0 })
    }
    // Phase 16: the chat shortcut opens (or reuses) a conversation with an
    // accepted friend only, exactly like the server.
    if (path === '/api/conversations' && method === 'POST') {
      const memberRef = typeof body?.memberRef === 'string' ? body.memberRef : ''
      const target = state.views[memberRef]
      if (!target) {
        return json(route, 404, errorBody('NOT_FOUND', 'Member not found'))
      }
      if (target.relationship !== 'FRIENDS') {
        return json(route, 403, errorBody('FORBIDDEN', 'You can only message accepted friends.'))
      }
      const profile = target.profile
      return json(route, 200, {
        conversation: {
          ref: '00000000-0000-4000-8000-000000000c46',
          other: {
            publicRef: profile.publicRef,
            nickname: profile.nickname,
            tag: profile.tag,
            avatarKey: profile.avatarKey,
            universityShortName: profile.universityShortName,
            gender: profile.gender,
            online: true,
          },
          lastMessage: null,
          unreadCount: 0,
          canSend: true,
          updatedAt: '2026-12-21T10:00:00.000Z',
        },
      })
    }
    if (path === '/api/friends/requests' && method === 'POST') {
      const handle = typeof body?.handle === 'string' ? body.handle.trim().toLowerCase() : ''
      const target = Object.values(state.views).find(
        (candidate) =>
          `${candidate.profile.nickname}#${candidate.profile.tag}`.toLowerCase() === handle,
      )
      if (!target) {
        return json(route, 404, errorBody('NOT_FOUND', 'No member found with that account ID.'))
      }
      if (target.relationship === 'REQUEST_RECEIVED') {
        target.relationship = 'FRIENDS'
        target.incomingRequestId = null
        return json(route, 200, { outcome: 'ACCEPTED', overview: EMPTY_FRIENDS })
      }
      if (target.relationship === 'FRIENDS') {
        return json(route, 409, errorBody('CONFLICT', 'You are already friends'))
      }
      if (target.relationship === 'REQUEST_SENT') {
        return json(
          route,
          409,
          errorBody('CONFLICT', 'A friend request is already pending for this pair'),
        )
      }
      target.relationship = 'REQUEST_SENT'
      return json(route, 200, { outcome: 'PENDING', overview: EMPTY_FRIENDS })
    }
    if (
      path.startsWith('/api/friends/requests/') &&
      path.endsWith('/accept') &&
      method === 'POST'
    ) {
      const id = path.slice('/api/friends/requests/'.length, -'/accept'.length)
      const target = Object.values(state.views).find(
        (candidate) =>
          candidate.incomingRequestId === id && candidate.relationship === 'REQUEST_RECEIVED',
      )
      if (!target) {
        return json(route, 404, errorBody('NOT_FOUND', 'Friend request not found'))
      }
      target.relationship = 'FRIENDS'
      target.incomingRequestId = null
      return json(route, 200, { action: 'ACCEPTED', overview: EMPTY_FRIENDS })
    }
    if (path.startsWith('/api/profiles/') && method === 'GET') {
      let ref = path.slice('/api/profiles/'.length)
      try {
        ref = decodeURIComponent(ref)
      } catch {
        // Keep the raw segment.
      }
      const cleaned = ref.replace(/^#/, '').toLowerCase()
      const ownHandle = `${state.self.nickname}#${state.self.tag}`.toLowerCase()
      if (cleaned === state.self.publicRef.toLowerCase() || cleaned === ownHandle) {
        return json(route, 200, selfView(state))
      }
      const view =
        state.views[cleaned] ??
        Object.values(state.views).find(
          (candidate) =>
            `${candidate.profile.nickname}#${candidate.profile.tag}`.toLowerCase() === cleaned,
        )
      if (!view) return json(route, 404, errorBody('NOT_FOUND', 'Profile not found'))
      return json(route, 200, view)
    }
    return json(route, 404, errorBody('NOT_FOUND', 'Unknown endpoint'))
  })

  return state
}

// ---------------------------------------------------------------------------
// Scene helpers
// ---------------------------------------------------------------------------

interface SceneMetricsDto {
  canvasesCreated: number
  canvasesDisposed: number
  activeCanvases: number
  contextsLost: number
  contextsRestored: number
  geometriesDisposed: number
  materialsDisposed: number
  texturesDisposed: number
}

const card = (page: Page) => page.locator('.profileCard[data-ready="true"]')
const cover = (page: Page) => card(page).locator('.profile-cover')
const settingsSection = (page: Page) => page.locator('.settings-section[data-ready="true"]')
const toast = (page: Page, text: string) => page.locator('.toasts .toast', { hasText: text }).last()

function readMetrics(page: Page): Promise<SceneMetricsDto | null> {
  return page.evaluate(() => {
    const holder = window as unknown as { __GC_SCENE_METRICS__?: SceneMetricsDto }
    return holder.__GC_SCENE_METRICS__ ?? null
  })
}

function loadedChunkNames(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    performance.getEntriesByType('resource').map((entry) => entry.name.split('/').pop() ?? ''),
  )
}

/**
 * Finds the built lazy scene chunks by their unique scene-group names
 * (`sakura-cassette-scene`, `crimson-samurai-scene`). The file names change
 * on every build, so they are discovered from the production output instead
 * of being hard-coded.
 */
function loadChunkIndex(): { sakura: Set<string>; samurai: Set<string> } {
  let dir = process.cwd()
  let chunksDir: string | null = null
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = resolve(dir, 'apps/web/.next/static/chunks')
    if (existsSync(candidate)) {
      chunksDir = candidate
      break
    }
    const parent = resolve(dir, '..')
    if (parent === dir) break
    dir = parent
  }
  if (!chunksDir) {
    throw new Error('No production build found. Run `pnpm --filter @getconnected/web build`.')
  }
  const sakura = new Set<string>()
  const samurai = new Set<string>()
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = resolve(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.js')) continue
      const text = readFileSync(full, 'utf8')
      if (text.includes('sakura-cassette-scene')) sakura.add(entry.name)
      if (text.includes('crimson-samurai-scene')) samurai.add(entry.name)
    }
  }
  walk(chunksDir)
  return { sakura, samurai }
}

async function navigateViaAccountMenu(page: Page, item: 'Dashboard' | 'Your profile' | 'Settings') {
  await page.getByRole('button', { name: 'Account menu' }).click()
  await page
    .getByRole('region', { name: 'Account' })
    .getByRole('link', { name: item, exact: true })
    .click()
}

// ---------------------------------------------------------------------------
// Desktop scenes and layout
// ---------------------------------------------------------------------------

test.describe('exclusive profile scenes on desktop (UI09, P09.01 - P09.04)', () => {
  test.use({ viewport: VIEWPORT })

  test('Sakura profile: 660px window, live cassette scene inside the banner and only the Sakura chunk loads', async ({
    page,
  }) => {
    const chunks = loadChunkIndex()
    expect(chunks.sakura.size).toBeGreaterThan(0)
    expect(chunks.samurai.size).toBeGreaterThan(0)
    await routeProfileApi(page)

    await page.goto('/profile/Nadia%23Y82A')
    const profile = card(page)
    await expect(profile).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(profile).toHaveAttribute('data-relationship', 'NONE')
    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-cover', 'sakura')
    await expect(banner).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(banner).toHaveAttribute('data-scene', 'live')
    await expect(banner).toHaveAttribute('data-context-lost', 'false')

    // Badge, avatar, tag, bio and the three interest icons.
    await expect(profile.locator('.profileCard__badge')).toHaveAttribute('data-badge', 'bow')
    await expect(profile.locator('.profileCard__badge svg[data-badge="bow"]')).toHaveCount(1)
    const avatar = profile.locator('.profileCard__avatar')
    await expect(avatar).toHaveAttribute('data-avatar', 'av-02')
    await expect(profile.locator('.profileCard__tag')).toHaveText('#Y82A')
    await expect(profile.locator('.profile-bio')).toHaveText('lo-fi, late nights & ludo \u2661')
    await expect(profile.locator('[aria-label="Interests"] .profile-interest')).toHaveText([
      'Drawing',
      'Singing',
      'Music',
    ])

    // Desktop geometry: 660px centred window, 40px title strip, 205px cover, 111px avatar.
    const cardBox = await profile.boundingBox()
    expect(Math.round(cardBox?.width ?? 0)).toBe(660)
    expect(Math.round(cardBox?.x ?? 0)).toBe(390)
    await expect(profile.locator('.profile-card__bar')).toContainText('nadia.profile')
    const stripBox = await profile.locator('.profile-card__bar').boundingBox()
    expect(Math.round(stripBox?.height ?? 0)).toBe(40)
    const bannerBox = await banner.boundingBox()
    expect(Math.round(bannerBox?.height ?? 0)).toBe(205)
    const avatarBox = await avatar.boundingBox()
    expect(Math.round(avatarBox?.width ?? 0)).toBe(111)
    expect(Math.round(avatarBox?.height ?? 0)).toBe(111)

    // The live scene: exactly one canvas, exactly over the banner, untouched tape.png beneath.
    const canvas = banner.locator('canvas')
    await expect(canvas).toHaveCount(1)
    await expect(page.locator('canvas')).toHaveCount(1)
    await expect(canvas).toHaveAttribute('data-scene-canvas', 'sakura')
    const canvasBox = await canvas.boundingBox()
    expect(Math.abs((canvasBox?.x ?? 0) - (bannerBox?.x ?? 0))).toBeLessThan(1.5)
    expect(Math.abs((canvasBox?.y ?? 0) - (bannerBox?.y ?? 0))).toBeLessThan(1.5)
    expect(Math.abs((canvasBox?.width ?? 0) - (bannerBox?.width ?? 0))).toBeLessThan(1.5)
    expect(Math.abs((canvasBox?.height ?? 0) - (bannerBox?.height ?? 0))).toBeLessThan(1.5)
    await expect(banner.locator('.profile-cover__art')).toHaveAttribute('style', /tape\.png/)

    // Non-friend controls: Add friend + chat shortcut, never an edit affordance.
    await expect(profile.getByRole('button', { name: 'Add friend' })).toBeVisible()
    await expect(profile.getByRole('button', { name: 'Chat with Nadia' })).toBeVisible()
    expect(await profile.getByRole('link', { name: 'Edit profile' }).count()).toBe(0)

    // Lazy loading: the Sakura scene chunk was fetched; the Samurai scene chunk was not.
    await expect
      .poll(
        async () => (await loadedChunkNames(page)).filter((name) => chunks.sakura.has(name)).length,
      )
      .toBeGreaterThan(0)
    const loaded = await loadedChunkNames(page)
    expect(loaded.some((name) => sakuraOnly(chunks.sakura, chunks.samurai, name))).toBe(true)
    expect(loaded.some((name) => samuraiOnly(chunks.sakura, chunks.samurai, name))).toBe(false)

    // Scene metrics: one canvas created and active.
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(1)
    expect(await readMetrics(page)).toMatchObject({
      canvasesCreated: 1,
      canvasesDisposed: 0,
      activeCanvases: 1,
      contextsLost: 0,
    })
  })

  test('a basic viewer gets a plain static profile: no collection, no canvas, no scene chunk', async ({
    page,
  }) => {
    const chunks = loadChunkIndex()
    const api = await routeProfileApi(page)
    // The fixture marks effectsEnabled true on purpose: the withheld collection alone must keep it static.
    const rumi = api.views[RUMI_REF]
    if (!rumi) throw new Error('Rumi fixture missing')
    expect(rumi.profile.profileCollection).toBeNull()
    expect(rumi.profile.effectsEnabled).toBe(true)

    await page.goto('/profile/Rumi%23T999')
    const profile = card(page)
    await expect(profile).toHaveAttribute('data-collection', 'BASIC')
    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-collection', 'BASIC')
    await expect(banner).toHaveAttribute('data-cover', 'samurai')
    await expect(banner).toHaveAttribute('data-scene', 'static')
    await expect(banner).toHaveAttribute('style', /sword\.png/)
    await expect(banner.locator('.profile-cover__art')).toHaveCount(0)
    await expect(page.locator('canvas')).toHaveCount(0)
    await page.waitForTimeout(400)
    await expect(page.locator('canvas')).toHaveCount(0)
    const loaded = await loadedChunkNames(page)
    expect(loaded.some((name) => chunks.sakura.has(name) || chunks.samurai.has(name))).toBe(false)
    expect(await readMetrics(page)).toBeNull()
  })

  test('Crimson Samurai self-view: live katana scene, only the Samurai chunk, repeated navigation releases every resource', async ({
    page,
  }) => {
    const chunks = loadChunkIndex()
    await routeProfileApi(page)
    await page.goto(`/profile/${SELF_REF}`)

    const profile = card(page)
    await expect(profile).toHaveAttribute('data-relationship', 'SELF')
    await expect(profile).toHaveAttribute('data-collection', 'CRIMSON_SAMURAI')
    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-cover', 'samurai')
    await expect(banner).toHaveAttribute('data-scene', 'live')
    await expect(profile.locator('.profileCard__badge')).toHaveAttribute('data-badge', 'sword')
    await expect(profile.locator('.profileCard__avatar')).toHaveAttribute('data-avatar', 'av-01')
    await expect(banner.locator('.profile-cover__art')).toHaveAttribute('style', /sword\.png/)
    // Self-view: one wide Edit profile link, no Add friend / Message control.
    await expect(profile.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    await expect(profile.getByRole('button', { name: 'Add friend' })).toHaveCount(0)
    await expect(profile.getByRole('button', { name: 'Message', exact: true })).toHaveCount(0)

    const canvas = banner.locator('canvas')
    await expect(canvas).toHaveCount(1)
    await expect(canvas).toHaveAttribute('data-scene-canvas', 'crimson')
    await expect
      .poll(async () => (await loadedChunkNames(page)).some((name) => chunks.samurai.has(name)))
      .toBe(true)
    const loaded = await loadedChunkNames(page)
    expect(loaded.some((name) => sakuraOnly(chunks.sakura, chunks.samurai, name))).toBe(false)
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(1)

    // Client-side navigation: leave the profile and come back three times.
    for (let round = 0; round < 3; round += 1) {
      await page.locator('.profile-footer a.profile-footer__link').click()
      await expect(page).toHaveURL(/\/dashboard$/)
      await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()
      await expect(page.locator('canvas')).toHaveCount(0)
      await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(0)
      await navigateViaAccountMenu(page, 'Your profile')
      await expect(page).toHaveURL(new RegExp(`/profile/${SELF_REF}$`))
      await expect(cover(page)).toHaveAttribute('data-scene', 'live')
      // One canvas per profile page, never one per participant or per visit.
      await expect(page.locator('canvas')).toHaveCount(1)
      await expect(page.locator('.profile-cover canvas')).toHaveAttribute(
        'data-scene-canvas',
        'crimson',
      )
      await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(1)
    }

    // Leave once more and measure what was released.
    await page.locator('.profile-footer a.profile-footer__link').click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.locator('canvas')).toHaveCount(0)
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(0)
    await expect
      .poll(async () => (await readMetrics(page))?.geometriesDisposed ?? 0)
      .toBeGreaterThan(0)
    const metrics = await readMetrics(page)
    expect(metrics?.canvasesCreated).toBe(4)
    expect(metrics?.canvasesDisposed).toBe(4)
    expect(metrics?.activeCanvases).toBe(0)
    expect(metrics?.geometriesDisposed).toBeGreaterThan(0)
    expect(metrics?.materialsDisposed).toBeGreaterThan(0)
    expect(metrics?.texturesDisposed).toBeGreaterThan(0)
    expect(metrics?.contextsLost).toBe(0)
  })

  test('WebGL context loss falls back to the untouched static cover without crashing; the next profile gets a fresh scene', async ({
    page,
  }) => {
    await routeProfileApi(page)
    await page.goto('/profile/Nadia%23Y82A')
    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-scene', 'live')
    await expect(page.locator('.profile-cover canvas')).toHaveCount(1)
    // `data-scene-canvas` is stamped in the Canvas `onCreated` callback, the same
    // place the context-loss listener is attached: wait for it before dispatching.
    await expect(page.locator('.profile-cover canvas[data-scene-canvas="sakura"]')).toHaveCount(1)
    await expect(banner).toHaveAttribute('data-context-lost', 'false')
    const tapeCanvasLoaded = (await loadedChunkNames(page)).length
    expect(tapeCanvasLoaded).toBeGreaterThan(0)

    // Simulate the browser losing the WebGL context on the live canvas.
    const prevented = await page.evaluate(() => {
      const canvas = document.querySelector('.profile-cover canvas')
      if (!canvas) return null
      const event = new Event('webglcontextlost', { cancelable: true })
      canvas.dispatchEvent(event)
      return event.defaultPrevented
    })
    expect(prevented).toBe(true)

    // The scene unmounts; the banner is the untouched static tape.png again.
    await expect(banner).toHaveAttribute('data-context-lost', 'true')
    await expect(banner).toHaveAttribute('data-scene', 'static')
    await expect(page.locator('.profile-cover canvas')).toHaveCount(0)
    await expect(banner.locator('.profile-cover__art')).toHaveCount(0)
    await expect(banner).toHaveAttribute('style', /tape\.png/)
    // The page is still alive: same URL, content intact, no error state.
    await expect(card(page).getByRole('heading', { name: 'Nadia', exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/profile\/Nadia%23Y82A$/)
    await expect(page.locator('.profileCard.profile-state')).toHaveCount(0)
    await expect.poll(async () => (await readMetrics(page))?.contextsLost).toBe(1)
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(0)
    expect(await readMetrics(page)).toMatchObject({
      canvasesCreated: 1,
      canvasesDisposed: 1,
      activeCanvases: 0,
      contextsLost: 1,
    })

    // A different profile gets its own scene attempt: the lost state is per profile.
    await page.locator('.profile-footer a.profile-footer__link').click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()
    await navigateViaAccountMenu(page, 'Your profile')
    const own = cover(page)
    await expect(own).toHaveAttribute('data-context-lost', 'false')
    await expect(own).toHaveAttribute('data-scene', 'live')
    await expect(own).toHaveAttribute('data-cover', 'samurai')
    await expect(page.locator('.profile-cover canvas')).toHaveCount(1)
    await expect(page.locator('.profile-cover canvas')).toHaveAttribute(
      'data-scene-canvas',
      'crimson',
    )
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(1)
    expect(await readMetrics(page)).toMatchObject({
      canvasesCreated: 2,
      contextsLost: 1,
      activeCanvases: 1,
    })
  })
})

/** A loaded chunk that belongs only to the Sakura scene (not to the shared shell). */
function sakuraOnly(sakura: Set<string>, samurai: Set<string>, name: string): boolean {
  return sakura.has(name) && !samurai.has(name)
}

/** A loaded chunk that belongs only to the Samurai scene (not to the shared shell). */
function samuraiOnly(sakura: Set<string>, samurai: Set<string>, name: string): boolean {
  return samurai.has(name) && !sakura.has(name)
}

// ---------------------------------------------------------------------------
// Motion, effects and stored preferences
// ---------------------------------------------------------------------------

test.describe('motion-safe fallback, effects and stored preferences (P09.01, P09.04)', () => {
  test.use({ viewport: VIEWPORT })

  test('operating-system reduced motion keeps the static cover and follows the setting live', async ({
    page,
  }) => {
    await routeProfileApi(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto('/profile/Nadia%23Y82A')

    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-cover', 'sakura')
    await expect(banner).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(banner).toHaveAttribute('data-scene', 'static')
    await expect(banner).toHaveAttribute('style', /tape\.png/)
    await expect(banner.locator('.profile-cover__art')).toHaveCount(0)
    await page.waitForTimeout(300)
    await expect(page.locator('canvas')).toHaveCount(0)
    expect(await readMetrics(page)).toBeNull()

    // Lifting the OS preference mounts the live scene without a reload.
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(banner).toHaveAttribute('data-scene', 'live')
    await expect(banner.locator('canvas')).toHaveCount(1)
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(1)

    // Asking for reduced motion again releases the canvas and returns to the static cover.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(banner).toHaveAttribute('data-scene', 'static')
    await expect(page.locator('canvas')).toHaveCount(0)
    await expect(banner).toHaveAttribute('style', /tape\.png/)
    await expect.poll(async () => (await readMetrics(page))?.activeCanvases).toBe(0)
    await expect.poll(async () => (await readMetrics(page))?.canvasesDisposed).toBe(1)
  })

  test('theme, collection, effects and avatar are independent stored preferences that survive reloads', async ({
    page,
  }) => {
    const api = await routeProfileApi(page)
    const appearanceCalls = () =>
      api.calls.filter((call) => call.path === '/api/settings/appearance')

    // Opening state: Crimson Samurai, live scene, Crimson Night, av-01.
    await page.goto(`/profile/${SELF_REF}`)
    await expect(cover(page)).toHaveAttribute('data-cover', 'samurai')
    await expect(cover(page)).toHaveAttribute('data-scene', 'live')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'CRIMSON_NIGHT')
    await expect(card(page).locator('.profileCard__avatar')).toHaveAttribute('data-avatar', 'av-01')

    // The account menu reaches Settings from the profile page (client-side navigation).
    await navigateViaAccountMenu(page, 'Settings')
    await expect(page).toHaveURL(/\/settings\/profile$/)
    await page.goto('/settings/appearance')
    await expect(settingsSection(page)).toBeVisible()

    // 1. Change only the site theme: the collection, effects and avatar do not move.
    await page.getByRole('button', { name: 'Sakura Pink', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
    await expect.poll(() => appearanceCalls().length).toBe(1)
    expect(appearanceCalls()[0]).toMatchObject({ method: 'PATCH', body: { theme: 'SAKURA_PINK' } })
    expect(api.self.avatarKey).toBe('av-01')
    expect(api.self.settings.profileCollection).toBe('CRIMSON_SAMURAI')
    expect(api.self.settings.effectsEnabled).toBe(true)

    // 2. Switch the collection to Sakura and turn effects off on that panel, then save.
    const samurai = page.locator('.collection-panel').filter({ hasText: 'Crimson Samurai' })
    const sakura = page.locator('.collection-panel').filter({ hasText: 'Sakura Cassette' })
    await sakura.getByRole('button', { name: 'Sakura Cassette collection' }).click()
    const effects = sakura.getByRole('switch', { name: 'Effects' })
    await expect(effects).toHaveAttribute('aria-checked', 'true')
    await effects.click()
    await expect(effects).toHaveAttribute('aria-checked', 'false')
    // The effects switch exists only on the selected collection panel.
    await expect(samurai.getByRole('switch')).toHaveCount(0)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Appearance saved.')).toBeVisible()
    await expect.poll(() => appearanceCalls().length).toBe(2)
    expect(appearanceCalls()[1]?.body).toEqual({
      theme: 'SAKURA_PINK',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: false,
    })
    expect(api.self.avatarKey).toBe('av-01')

    // 3. Reload the settings page: every saved value comes back from the server.
    await page.reload()
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
    await expect(
      sakura.getByRole('button', { name: 'Sakura Cassette collection' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(sakura.getByRole('switch', { name: 'Effects' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    await expect(page.getByRole('switch', { name: 'Reduce motion' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    expect(appearanceCalls()).toHaveLength(2)

    // 4. The profile after reload: Sakura cover, effects off = untouched static art, avatar unchanged.
    await page.goto(`/profile/${SELF_REF}`)
    await expect(card(page)).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(card(page)).toHaveAttribute('data-relationship', 'SELF')
    await expect(cover(page)).toHaveAttribute('data-cover', 'sakura')
    await expect(cover(page)).toHaveAttribute('data-scene', 'static')
    await expect(cover(page)).toHaveAttribute('style', /tape\.png/)
    await expect(card(page).locator('.profileCard__avatar')).toHaveAttribute('data-avatar', 'av-01')
    await expect(card(page).getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
    await page.waitForTimeout(300)
    await expect(page.locator('canvas')).toHaveCount(0)

    await page.reload()
    await expect(card(page)).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(cover(page)).toHaveAttribute('data-cover', 'sakura')
    await expect(cover(page)).toHaveAttribute('data-scene', 'static')
    await expect(card(page).locator('.profileCard__avatar')).toHaveAttribute('data-avatar', 'av-01')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')

    // 5. A third theme changes only the site colours: one PATCH with `{ theme }`.
    await page.goto('/settings/appearance')
    await expect(settingsSection(page)).toBeVisible()
    await page.getByRole('button', { name: 'Monochrome', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'MONOCHROME')
    await expect.poll(() => appearanceCalls().length).toBe(3)
    expect(appearanceCalls()[2]?.body).toEqual({ theme: 'MONOCHROME' })
    expect(api.self.settings).toMatchObject({
      theme: 'MONOCHROME',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: false,
    })

    await page.goto(`/profile/${SELF_REF}`)
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'MONOCHROME')
    await expect(card(page)).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(cover(page)).toHaveAttribute('data-cover', 'sakura')
    await expect(cover(page)).toHaveAttribute('data-scene', 'static')
    await expect(card(page).locator('.profileCard__avatar')).toHaveAttribute('data-avatar', 'av-01')
  })

  test("the member's own effects switch and the viewer's stored reduce-motion preference both keep the cover static", async ({
    page,
  }) => {
    const api = await routeProfileApi(page)
    const nadia = api.views[NADIA_REF]
    if (!nadia) throw new Error('Nadia fixture missing')

    // Nadia turned her effects off: her Sakura collection stays, the scene never mounts.
    nadia.profile.effectsEnabled = false
    await page.goto('/profile/Nadia%23Y82A')
    await expect(cover(page)).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(cover(page)).toHaveAttribute('data-cover', 'sakura')
    await expect(cover(page)).toHaveAttribute('data-scene', 'static')
    await expect(cover(page)).toHaveAttribute('style', /tape\.png/)
    await page.waitForTimeout(300)
    await expect(page.locator('canvas')).toHaveCount(0)

    // With her effects back on, the next load mounts the live scene.
    nadia.profile.effectsEnabled = true
    await page.reload()
    await expect(cover(page)).toHaveAttribute('data-scene', 'live')
    await expect(page.locator('.profile-cover canvas')).toHaveCount(1)

    // The viewer stores "Reduce motion" on their account: the live scene stays off even
    // though the viewed member left effects on, and the collection itself is unchanged.
    api.self = { ...api.self, settings: { ...api.self.settings, reduceMotion: true } }
    await page.reload()
    await expect(cover(page)).toHaveAttribute('data-scene', 'static')
    await expect(cover(page)).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')
    await expect(cover(page)).toHaveAttribute('style', /tape\.png/)
    await page.waitForTimeout(300)
    await expect(page.locator('canvas')).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Actions, relationships and keyboard controls
// ---------------------------------------------------------------------------

test.describe('profile actions, relationships and keyboard controls (UI09, P09.03)', () => {
  test.use({ viewport: VIEWPORT })

  test('actions follow the relationship: Add friend, Message, Request sent, Respond to request and Edit profile', async ({
    page,
  }) => {
    const api = await routeProfileApi(page)

    // Non-friend: Add friend sends a real request (Phase 10) by full handle and
    // the action flips to the honest disabled "Request sent" label without leaving.
    await page.goto('/profile/Nadia%23Y82A')
    const nadia = card(page)
    await expect(nadia).toHaveAttribute('data-relationship', 'NONE')
    await nadia.getByRole('button', { name: 'Add friend' }).click()
    await expect(toast(page, 'Friend request sent to Nadia.')).toBeVisible()
    await expect(nadia).toHaveAttribute('data-relationship', 'REQUEST_SENT')
    await expect(nadia.getByRole('button', { name: 'Request sent' })).toBeDisabled()
    await expect(nadia.getByRole('button', { name: 'Add friend' })).toHaveCount(0)
    await expect(page).toHaveURL(/\/profile\/Nadia%23Y82A$/)
    const sent = api.calls.filter(
      (call) => call.path === '/api/friends/requests' && call.method === 'POST',
    )
    expect(sent.map((call) => call.body)).toEqual([{ handle: 'Nadia#Y82A' }])
    // Chat shipped in Phase 16: the shortcut asks the server to open a
    // conversation, and for a non-friend the server refuses with neutral copy
    // that is toasted. Nothing is created and the page stays on the profile.
    await nadia.getByRole('button', { name: 'Chat with Nadia' }).click()
    await expect(toast(page, 'You can only message accepted friends.')).toBeVisible()
    await expect(page).toHaveURL(/\/profile\/Nadia%23Y82A$/)
    const startCalls = api.calls.filter(
      (call) => call.path === '/api/conversations' && call.method === 'POST',
    )
    expect(startCalls.map((call) => call.body)).toEqual([{ memberRef: NADIA_REF }])
    await expect(nadia.getByRole('button', { name: 'Message', exact: true })).toHaveCount(0)

    // Existing friend: Message instead of Add friend.
    await page.goto('/profile/Rafi%23R111')
    const rafi = card(page)
    await expect(rafi).toHaveAttribute('data-relationship', 'FRIENDS')
    await expect(rafi).toHaveAttribute('data-collection', 'CRIMSON_SAMURAI')
    const message = rafi.getByRole('button', { name: 'Message', exact: true })
    await expect(message).toBeVisible()
    await expect(rafi.getByRole('button', { name: 'Add friend' })).toHaveCount(0)
    await message.click()
    // Phase 16: Message opens (or reuses) the conversation and navigates to it.
    await expect(page).toHaveURL(/\/messages\/[0-9a-f-]{36}$/)
    expect(new URL(page.url()).pathname).toBe('/messages/00000000-0000-4000-8000-000000000c46')

    // Pending request sent: honest disabled label, no duplicate request control.
    await page.goto('/profile/Tisha%23T333')
    const tisha = card(page)
    await expect(tisha).toHaveAttribute('data-relationship', 'REQUEST_SENT')
    await expect(tisha.getByRole('button', { name: 'Request sent' })).toBeDisabled()
    await expect(tisha.getByRole('button', { name: 'Add friend' })).toHaveCount(0)

    // Pending request received: "Respond to request" accepts it through the
    // Phase 10 endpoint with the id the server attached to the profile, and
    // the actions become the friend actions.
    await page.goto('/profile/Arif%23A555')
    const arif = card(page)
    await expect(arif).toHaveAttribute('data-relationship', 'REQUEST_RECEIVED')
    await arif.getByRole('button', { name: 'Respond to request' }).click()
    await expect(toast(page, 'You and Arif are now friends.')).toBeVisible()
    await expect(arif).toHaveAttribute('data-relationship', 'FRIENDS')
    await expect(arif.getByRole('button', { name: 'Message', exact: true })).toBeVisible()
    await expect(arif.getByRole('button', { name: 'Respond to request' })).toHaveCount(0)
    const accepted = api.calls.filter(
      (call) =>
        call.path === `/api/friends/requests/${ARIF_REQUEST_ID}/accept` && call.method === 'POST',
    )
    expect(accepted).toHaveLength(1)

    // Self: only the Edit profile link (plus the chat shortcut), no friend controls.
    await page.goto(`/profile/${SELF_REF}`)
    const own = card(page)
    await expect(own).toHaveAttribute('data-relationship', 'SELF')
    await expect(own.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    await expect(
      own.getByRole('button', { name: /^(Add friend|Message|Request sent|Respond to request)$/ }),
    ).toHaveCount(0)

    // The only writes in this flow are the two Phase 10 friend actions plus
    // the two Phase 16 chat shortcuts (refused for non-friend Nadia, accepted
    // for friend Rafi).
    expect(
      api.calls
        .filter((call) => call.method !== 'GET')
        .map((call) => `${call.method} ${call.path}`),
    ).toEqual([
      'POST /api/friends/requests',
      'POST /api/conversations',
      'POST /api/conversations',
      `POST /api/friends/requests/${ARIF_REQUEST_ID}/accept`,
    ])
    // Five profile page loads (Nadia, Rafi, Tisha, Arif, self); accepting keeps
    // the same page and never re-fetches the profile.
    expect(api.calls.filter((call) => call.path.startsWith('/api/profiles/')).length).toBe(5)
  })

  test('keyboard: options menu, copy account ID, More about details and Back', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await routeProfileApi(page)
    await page.goto('/profile/Nadia%23Y82A')

    const trigger = page.getByRole('button', { name: 'Profile options' })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await trigger.focus()

    // Enter opens the menu and moves focus to the first item.
    await page.keyboard.press('Enter')
    const menu = page.getByRole('menu', { name: 'Profile options' })
    await expect(menu).toBeVisible()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const copyItem = page.getByRole('menuitem', { name: 'Copy account ID' })
    const moreItem = page.getByRole('menuitem', { name: 'More about Nadia' })
    await expect(copyItem).toBeFocused()

    // Arrow keys wrap between items; Home and End jump to the ends.
    await page.keyboard.press('ArrowDown')
    await expect(moreItem).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(copyItem).toBeFocused()
    await page.keyboard.press('End')
    await expect(moreItem).toBeFocused()
    await page.keyboard.press('Home')
    await expect(copyItem).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(moreItem).toBeFocused()

    // Escape closes the menu and returns focus to the trigger.
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect(trigger).toBeFocused()

    // ArrowDown on the closed trigger opens the menu too.
    await page.keyboard.press('ArrowDown')
    await expect(menu).toBeVisible()
    await expect(copyItem).toBeFocused()

    // Copy account ID: full Nickname#TAG on the clipboard, toast, menu closes, focus returns.
    await page.keyboard.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(toast(page, 'Account ID copied.')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Nadia#Y82A')
    await expect(trigger).toBeFocused()

    // Open again and choose "More about Nadia" with the keyboard.
    await page.keyboard.press('Enter')
    await expect(copyItem).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(moreItem).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(trigger).toBeFocused()

    const details = page.locator('#more-about')
    await expect(details).toBeVisible()
    await expect(details.getByRole('heading', { name: 'More about Nadia' })).toBeVisible()
    const footerToggle = page
      .locator('.profile-footer')
      .getByRole('button', { name: 'More about Nadia' })
    await expect(footerToggle).toHaveAttribute('aria-expanded', 'true')

    // Rows show only what the server sent: no invented age or hobbies.
    expect(await details.locator('dt').allTextContents()).toEqual([
      'University',
      'Department',
      'Joined',
      'Connections',
      'Mutual friends',
      'Games played',
      'Wins',
    ])
    const row = (label: string) =>
      details
        .locator('.profile-more__row')
        .filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) })
    await expect(row('University').locator('dd')).toHaveText('BRAC University · Dhaka')
    await expect(row('Department').locator('dd')).toHaveText('Computer Science and Engineering')
    await expect(row('Connections').locator('dd')).toHaveText('1')
    await expect(row('Mutual friends').locator('dd')).toHaveText('3')
    await expect(details).toContainText('Interests you share')
    await expect(details.locator('.row-tags .tag')).toHaveText(['Drawing', 'Singing'])

    // The footer toggle is keyboard operable: Enter collapses, Space expands again.
    await footerToggle.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('#more-about')).toHaveCount(0)
    await expect(footerToggle).toHaveAttribute('aria-expanded', 'false')
    await page.keyboard.press('Space')
    await expect(page.locator('#more-about')).toBeVisible()
    await expect(footerToggle).toHaveAttribute('aria-expanded', 'true')

    // With the details open the options menu offers "Hide details about Nadia".
    await trigger.click()
    const hideItem = page.getByRole('menuitem', { name: 'Hide details about Nadia' })
    await expect(hideItem).toHaveAttribute('aria-expanded', 'true')
    await expect(hideItem).toHaveAttribute('aria-controls', 'more-about')
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()

    // Back is a real link to the dashboard.
    const back = page.locator('.profile-footer a.profile-footer__link')
    await expect(back).toHaveAttribute('href', '/dashboard')
    await expect(back).toContainText('Back')
    await back.click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// Phone layout (430x900, no mobile emulation)
// ---------------------------------------------------------------------------

test.describe('phone 430x900 layout (references 52/53, UI09)', () => {
  test.use({ viewport: PHONE })

  test('Sakura profile on phone: 146px cover, 102px avatar, mutual friends row, More about and bottom bar', async ({
    page,
  }) => {
    await routeProfileApi(page)
    await page.goto('/profile/Nadia%23Y82A')
    const profile = card(page)
    const banner = cover(page)
    await expect(banner).toHaveAttribute('data-cover', 'sakura')
    await expect(banner).toHaveAttribute('data-scene', 'live')

    // Phone geometry: full-bleed window without a title strip, 146px cover, 102px avatar.
    await expect(profile.locator('.profile-card__bar')).toBeHidden()
    const bannerBox = await banner.boundingBox()
    expect(Math.round(bannerBox?.width ?? 0)).toBe(430)
    expect(Math.round(bannerBox?.height ?? 0)).toBe(146)
    const avatar = profile.locator('.profileCard__avatar')
    await expect(avatar).toHaveAttribute('data-avatar', 'av-02')
    const avatarBox = await avatar.boundingBox()
    expect(Math.round(avatarBox?.width ?? 0)).toBe(102)
    expect(Math.round(avatarBox?.height ?? 0)).toBe(102)
    await expect(profile.locator('.profileCard__badge')).toHaveAttribute('data-badge', 'bow')
    await expect(profile.locator('.profileCard__tag')).toHaveText('#Y82A')
    await expect(profile.locator('.profile-bio')).toHaveText('lo-fi, late nights & ludo \u2661')
    await expect(profile.locator('[aria-label="Interests"] .profile-interest')).toHaveText([
      'Drawing',
      'Singing',
      'Music',
    ])
    await expect(profile.getByRole('button', { name: 'Add friend' })).toBeVisible()

    // The live canvas settles to exactly the 146px banner (R3F measures its host
    // on the first frame, so the initial attribute height can still be 150).
    const canvas = banner.locator('canvas')
    await expect(canvas).toHaveCount(1)
    await expect.poll(async () => Math.round((await canvas.boundingBox())?.height ?? 0)).toBe(146)
    const canvasBox = await canvas.boundingBox()
    expect(Math.abs((canvasBox?.y ?? 0) - (bannerBox?.y ?? 0))).toBeLessThan(1.5)
    expect(Math.abs((canvasBox?.width ?? 0) - 430)).toBeLessThan(1.5)

    // Phone-only block: three mutual-friend avatars and the mutual-friends row,
    // which now opens the live Friends page (Phase 10).
    const extra = page.locator('.profile-extra')
    await expect(extra).toBeVisible()
    await expect(page.locator('.profile-footer')).toBeHidden()
    await expect(extra.locator('.profile-mutual-avatars .av')).toHaveCount(3)
    const mutual = extra.getByRole('link', { name: /3 mutual friends/ })
    await expect(mutual).toHaveAttribute('href', '/friends')
    await expect(mutual).not.toHaveAttribute('data-staged', /.+/)
    await mutual.click()
    await expect(page).toHaveURL(/\/friends$/)
    await expect(page.getByRole('heading', { name: 'Friends', exact: true })).toBeVisible()
    await expect(page.locator('.friends-view[data-ready="true"]')).toBeVisible()
    await page.goBack()
    await expect(card(page)).toHaveAttribute('data-ready', 'true')

    // "More about Nadia" row expands the details in place.
    const more = extra.getByRole('button', { name: 'More about Nadia' })
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await more.click()
    await expect(
      page.locator('#more-about').getByRole('heading', { name: 'More about Nadia' }),
    ).toBeVisible()
    await expect(more).toHaveAttribute('aria-expanded', 'true')

    // Phone chrome: top bar with back link and menu trigger, bottom bar with four destinations.
    const bar = page.locator('.profile-mobile-bar')
    await expect(bar).toBeVisible()
    await expect(bar.getByRole('link', { name: 'Go back' })).toHaveAttribute('href', '/dashboard')
    await expect(bar.locator('.profile-mobile-bar__spacer')).toHaveText('Profile')
    await expect(bar.getByRole('button', { name: 'Open menu' })).toBeVisible()
    const bottom = page.locator('.profile-mobile-bottom')
    await expect(bottom).toBeVisible()
    // Rooms shipped in Phase 12: the first bottom-bar destination is a real link now.
    await expect(bottom.getByRole('link', { name: 'Rooms' })).toHaveAttribute('href', '/rooms')
    await expect(bottom.locator('[data-staged="rooms"]')).toHaveCount(0)
    // Games shipped in Phase 17: the bottom-bar gamepad is a real link to
    // /games now, no staged control and no notice behind it.
    await expect(bottom.locator('[data-staged="games"]')).toHaveCount(0)
    await expect(bottom.getByRole('link', { name: 'Games' })).toHaveAttribute('href', '/games')
    await expect(bottom.getByRole('button', { name: 'Games' })).toHaveCount(0)
    // Chats shipped in Phase 16: the bottom-bar chat glyph is a real link to
    // /messages now, no staged control and no notice behind it.
    await expect(bottom.locator('[data-staged="chats"]')).toHaveCount(0)
    await expect(bottom.getByRole('link', { name: 'Chats' })).toHaveAttribute('href', '/messages')
    await expect(bottom.getByRole('button', { name: 'Chats' })).toHaveCount(0)

    // No horizontal overflow at 430px.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('Crimson Samurai self-view on phone: live katana scene, sword badge, Edit profile and no mutual row', async ({
    page,
  }) => {
    await routeProfileApi(page)
    await page.goto(`/profile/${SELF_REF}`)
    const profile = card(page)
    const banner = cover(page)
    await expect(profile).toHaveAttribute('data-relationship', 'SELF')
    await expect(profile).toHaveAttribute('data-collection', 'CRIMSON_SAMURAI')
    await expect(banner).toHaveAttribute('data-cover', 'samurai')
    await expect(banner).toHaveAttribute('data-scene', 'live')
    await expect(banner.locator('.profile-cover__art')).toHaveAttribute('style', /sword\.png/)
    const canvas = banner.locator('canvas')
    await expect(canvas).toHaveCount(1)
    await expect(canvas).toHaveAttribute('data-scene-canvas', 'crimson')

    await expect(profile.locator('.profile-card__bar')).toBeHidden()
    const bannerBox = await banner.boundingBox()
    expect(Math.round(bannerBox?.height ?? 0)).toBe(146)
    const avatar = profile.locator('.profileCard__avatar')
    await expect(avatar).toHaveAttribute('data-avatar', 'av-01')
    const avatarBox = await avatar.boundingBox()
    expect(Math.round(avatarBox?.width ?? 0)).toBe(102)
    expect(Math.round(avatarBox?.height ?? 0)).toBe(102)
    await expect(profile.locator('.profileCard__badge')).toHaveAttribute('data-badge', 'sword')
    await expect(profile.locator('.profileCard__badge svg')).toHaveCount(1)

    // Self actions: Edit profile link only; no friend request controls.
    const edit = profile.getByRole('link', { name: 'Edit profile' })
    await expect(edit).toBeVisible()
    await expect(edit).toHaveAttribute('href', '/settings/profile')
    await expect(profile.getByRole('button', { name: 'Add friend' })).toHaveCount(0)

    // Own profile has no mutual-friends row (the server sends null), only the More about row.
    const extra = page.locator('.profile-extra')
    await expect(extra).toBeVisible()
    await expect(extra.locator('a[href="/friends"]')).toHaveCount(0)
    await expect(extra.locator('.profile-mutual-avatars')).toHaveCount(0)
    await expect(extra.getByRole('button', { name: 'More about Muddy' })).toBeVisible()
    await expect(page.locator('.profile-footer')).toBeHidden()

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

// ---------------------------------------------------------------------------
// Guest and anonymous access denial
// ---------------------------------------------------------------------------

test.describe('guest and anonymous access denial (P09.01)', () => {
  test.use({ viewport: VIEWPORT })

  test('anonymous visitors are sent to /login and no profile or scene is requested', async ({
    page,
  }) => {
    const chunks = loadChunkIndex()
    const api = await routeProfileApi(page, { role: 'anonymous' })
    for (const path of ['/profile/Nadia%23Y82A', `/profile/${SELF_REF}`]) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.locator('main.signup')).toHaveAttribute('data-ready', 'true')
      await expect(page.locator('.profileCard, .profile-cover, canvas')).toHaveCount(0)
    }
    expect(api.calls.filter((call) => call.path !== '/api/auth/session')).toEqual([])
    const loaded = await loadedChunkNames(page)
    expect(loaded.some((name) => chunks.sakura.has(name) || chunks.samurai.has(name))).toBe(false)
  })

  test('guests never receive a profile or scene: signup prompt, members-only panel and an API 403', async ({
    page,
  }) => {
    const chunks = loadChunkIndex()
    const api = await routeProfileApi(page, { role: 'guest' })
    await page.goto('/profile/Nadia%23Y82A')

    const prompt = page.getByRole('dialog', { name: 'Stay in touch' })
    await expect(prompt).toBeVisible()
    await expect(prompt).toContainText(
      'Create an account to add friends and use exclusive profile effects.',
    )
    await page.keyboard.press('Escape')
    await expect(prompt).toHaveCount(0)

    const panel = page.locator('.member-status[data-ready="true"]')
    await expect(panel).toContainText('Sign in to open member profiles.')
    await expect(page.locator('.profileCard, .profile-cover, canvas')).toHaveCount(0)
    await expect(page.getByText('Nadia')).toHaveCount(0)
    expect(api.calls.some((call) => call.path.startsWith('/api/profiles/'))).toBe(false)
    const loaded = await loadedChunkNames(page)
    expect(loaded.some((name) => chunks.sakura.has(name) || chunks.samurai.has(name))).toBe(false)

    // Forcing the profile endpoint as a guest is refused, exactly like the server guard.
    const forced = await page.evaluate(async () => {
      const response = await fetch('/api/profiles/Nadia%23Y82A')
      const body = (await response.json()) as { error?: { code?: string } }
      return { status: response.status, code: body.error?.code ?? null }
    })
    expect(forced).toEqual({ status: 403, code: 'SIGNUP_REQUIRED' })
  })
})
