import { expect, test, type Page, type Route } from '@playwright/test'

/**
 * Phase 08 end-to-end checks: dashboard, member profiles and the six account
 * settings sections (references 13, 15, 20-24 and 54; P08.01 - P08.05).
 *
 * Runs against the production build (`next start`) in the installed Edge.
 * Every `/api/**` request is fulfilled at the network boundary with a small
 * stateful fake (one "server" state shared between simulated devices, one
 * session role per browser context) so the spec is deterministic and never
 * touches the development database. The real HTTP contract - public vs self
 * DTOs, privacy enforcement, unauthorized edits, persistence across logins,
 * reauthentication, session revocation and the staged deletion request - lives
 * in tests/integration/profile-settings.test.ts.
 */

const VIEWPORT = { width: 1440, height: 960 }
const MOBILE = { width: 390, height: 844 }
const PASSWORD = 'MuddyPass123'
const NEW_PASSWORD = 'NewMuddyPass1'

const MEMBER_REF = '00000000-0000-4000-8000-000000000013'
const NADIA_REF = '11111111-1111-4111-8111-111111111111'
const TISHA_REF = '22222222-2222-4222-8222-222222222222'
const RAFI_REF = '33333333-3333-4333-8333-333333333333'
const UNKNOWN_REF = '99999999-9999-4999-8999-999999999999'

const SESSION_CURRENT = '00000000-0000-4000-8000-0000000000c1'
const SESSION_ANDROID = '00000000-0000-4000-8000-0000000000c2'
const SESSION_IPHONE = '00000000-0000-4000-8000-0000000000c3'

const GUEST = { nickname: 'NightOwl', expiresAt: '2026-12-20T08:00:00.000Z' }

const UNIVERSITIES = [
  {
    slug: 'north-south-university',
    name: 'North South University',
    shortName: 'NSU',
    nameBn: null,
    label: 'North South University (NSU)',
    type: 'PRIVATE',
    city: 'Dhaka',
  },
  {
    slug: 'brac-university',
    name: 'BRAC University',
    shortName: 'BRACU',
    nameBn: null,
    label: 'BRAC University (BRACU)',
    type: 'PRIVATE',
    city: 'Dhaka',
  },
]

const MAJORS = [
  {
    slug: 'cse',
    name: 'Computer Science and Engineering',
    shortName: 'CSE',
    category: 'Engineering',
    label: 'Computer Science and Engineering (CSE)',
  },
  {
    slug: 'eee',
    name: 'Electrical and Electronic Engineering',
    shortName: 'EEE',
    category: 'Engineering',
    label: 'Electrical and Electronic Engineering (EEE)',
  },
]

const PROFILE_OPTIONS = {
  interests: [
    { slug: 'gaming', label: 'Gaming' },
    { slug: 'music', label: 'Music' },
    { slug: 'anime', label: 'Anime' },
    { slug: 'books', label: 'Books' },
    { slug: 'cricket', label: 'Cricket' },
    { slug: 'travel', label: 'Travel' },
  ],
  popularHobbies: [
    { slug: 'drawing', label: 'Drawing', tag: '#Drawing' },
    { slug: 'cycling', label: 'Cycling', tag: '#Cycling' },
    { slug: 'reading', label: 'Reading', tag: '#Reading' },
  ],
}

const AVATAR_KEYS = [
  'av-01',
  'av-02',
  'av-03',
  'av-04',
  'av-05',
  'av-06',
  'av-07',
  'av-08',
  'av-09',
  'av-10',
  'av-11',
  'av-12',
  'av-13',
  'av-14',
  'av-15',
  'av-16',
]

const FRESH_CODES = [
  'NEW2-CODE-AAAA',
  'NEW2-CODE-BBBB',
  'NEW2-CODE-CCCC',
  'NEW2-CODE-DDDD',
  'NEW2-CODE-EEEE',
  'NEW2-CODE-FFFF',
  'NEW2-CODE-GGGG',
  'NEW2-CODE-HHHH',
]

// ---------------------------------------------------------------------------
// Fake server state
// ---------------------------------------------------------------------------

type Role = 'anonymous' | 'guest' | 'member'

interface SelfSettings {
  theme: string
  profileCollection: string
  effectsEnabled: boolean
  reduceMotion: boolean
  ageVisibility: string
  discoverable: boolean
  showPresence: boolean
  shareCommonInterests: boolean
}

interface SelfProfile {
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string
  bio: string | null
  gender: string
  universityShortName: string | null
  departmentName: string | null
  interests: string[]
  profileCollection: string
  effectsEnabled: boolean
  presence: string | null
  dateOfBirth: string
  status: string
  universityId: string | null
  departmentId: string | null
  academic: {
    university: { slug: string; name: string; shortName: string } | null
    department: { slug: string; name: string; shortName: string; isCustom: boolean } | null
  }
  hobbies: string[]
  joinedAt: string
  settings: SelfSettings
  deletionRequestedAt: string | null
}

interface RecentChat {
  conversationRef: string
  other: {
    publicRef: string
    nickname: string
    tag: string
    avatarKey: string
    universityShortName: string | null
    presence: string | null
  }
  preview: string | null
  lastMessageAt: string | null
}

interface ProfileDetails {
  publicRef: string
  academic: {
    university: {
      slug: string
      name: string
      shortName: string
      type: string
      city: string | null
    } | null
    department: { name: string; isCustom: boolean } | null
  }
  age: number | null
  hobbies: string[]
  joinedAt: string
  connections: number
  mutualFriends: number | null
  gamesPlayed: number
  wins: number
  commonInterests: string[] | null
}

interface ProfileViewData {
  profile: {
    publicRef: string
    nickname: string
    tag: string
    avatarKey: string
    bio: string | null
    gender: string
    universityShortName: string | null
    departmentName: string | null
    interests: string[]
    profileCollection: string
    effectsEnabled: boolean
    presence: string | null
  }
  details: ProfileDetails | null
  isSelf: boolean
  detailsVisible: boolean
}

interface SessionRow {
  id: string
  deviceLabel: string
  locationLabel: string | null
  isCurrent: boolean
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string
}

interface FakeState {
  password: string
  profile: SelfProfile
  recentChats: RecentChat[]
  others: Record<string, ProfileViewData>
  sessions: SessionRow[]
  security: {
    passwordChangedAt: string | null
    recoveryQuestion: string
    hasRecoveryAnswer: boolean
    unusedRecoveryCodes: number
  }
  deletion: { status: 'PENDING'; requestedAt: string } | null
}

type Json = Record<string, unknown>

interface Recorded {
  method: string
  path: string
  headers: Record<string, string>
  body: Json | null
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const iso = (ms: number): string => new Date(ms).toISOString()

function makeSelfProfile(): SelfProfile {
  return {
    publicRef: MEMBER_REF,
    nickname: 'Muddy',
    tag: '4Y22',
    avatarKey: 'av-01',
    bio: 'Chess after class?',
    gender: 'MALE',
    universityShortName: 'NSU',
    departmentName: 'Computer Science and Engineering',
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

function chat(
  index: number,
  nickname: string,
  tag: string,
  avatarKey: string,
  universityShortName: string | null,
  presence: string | null,
  at: string,
): RecentChat {
  return {
    conversationRef: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
    other: {
      publicRef: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, '0')}`,
      nickname,
      tag,
      avatarKey,
      universityShortName,
      presence,
    },
    preview: null,
    lastMessageAt: at,
  }
}

function makeState(): FakeState {
  const now = Date.now()
  return {
    password: PASSWORD,
    profile: makeSelfProfile(),
    recentChats: [],
    security: {
      passwordChangedAt: iso(now - 22 * DAY),
      recoveryQuestion: 'What is your favorite food?',
      hasRecoveryAnswer: true,
      unusedRecoveryCodes: 0,
    },
    sessions: [
      {
        id: SESSION_CURRENT,
        deviceLabel: 'Windows \u00b7 Edge',
        locationLabel: 'Dhaka, Bangladesh',
        isCurrent: true,
        createdAt: iso(now - 3 * DAY),
        lastUsedAt: iso(now - 60_000),
        expiresAt: iso(now + 30 * DAY),
      },
      {
        id: SESSION_ANDROID,
        deviceLabel: 'Android \u00b7 Chrome',
        locationLabel: 'Dhaka, Bangladesh',
        isCurrent: false,
        createdAt: iso(now - 2 * DAY),
        lastUsedAt: iso(now - 26 * HOUR),
        expiresAt: iso(now + 28 * DAY),
      },
      {
        id: SESSION_IPHONE,
        deviceLabel: 'iPhone \u00b7 Safari',
        // No location was recorded for this session; nothing may be invented.
        locationLabel: null,
        isCurrent: false,
        createdAt: iso(now - 3 * DAY),
        lastUsedAt: iso(now - 3 * DAY - 2 * HOUR),
        expiresAt: iso(now + 27 * DAY),
      },
    ],
    deletion: null,
    others: {
      [NADIA_REF]: {
        profile: {
          publicRef: NADIA_REF,
          nickname: 'Nadia',
          tag: 'K7Q2',
          avatarKey: 'av-02',
          bio: 'Cricket on Fridays, code the rest of the week.',
          gender: 'FEMALE',
          universityShortName: 'BRACU',
          departmentName: 'CSE',
          interests: ['Gaming', 'Music', 'Books'],
          profileCollection: 'SAKURA_CASSETTE',
          effectsEnabled: true,
          presence: 'ONLINE',
        },
        details: {
          publicRef: NADIA_REF,
          academic: {
            university: {
              slug: 'brac-university',
              name: 'BRAC University',
              shortName: 'BRACU',
              type: 'PRIVATE',
              city: 'Dhaka',
            },
            department: { name: 'Computer Science and Engineering', isCustom: false },
          },
          age: 21,
          hobbies: ['#Reading', '#Cycling'],
          joinedAt: '2025-01-10T10:00:00.000Z',
          connections: 12,
          mutualFriends: 2,
          mutualFriendAvatars: ['av-04', 'av-05'],
          gamesPlayed: 9,
          wins: 4,
          commonInterests: ['Gaming', 'Music'],
        },
        isSelf: false,
        detailsVisible: true,
        relationship: 'NONE',
      },
      [TISHA_REF]: {
        profile: {
          publicRef: TISHA_REF,
          nickname: 'Tisha',
          tag: 'B9ND',
          avatarKey: 'av-04',
          bio: null,
          gender: 'FEMALE',
          universityShortName: 'DU',
          departmentName: 'English',
          interests: [],
          profileCollection: 'SAKURA_CASSETTE',
          effectsEnabled: false,
          presence: null,
        },
        details: null,
        isSelf: false,
        detailsVisible: false,
        relationship: 'NONE',
      },
      [RAFI_REF]: {
        profile: {
          publicRef: RAFI_REF,
          nickname: 'Rafi',
          tag: 'M3XW',
          avatarKey: 'av-03',
          bio: 'New here.',
          gender: 'MALE',
          universityShortName: 'BUET',
          departmentName: 'EEE',
          interests: ['Cricket'],
          profileCollection: 'CRIMSON_SAMURAI',
          effectsEnabled: true,
          presence: 'OFFLINE',
        },
        details: {
          publicRef: RAFI_REF,
          academic: {
            university: {
              slug: 'buet',
              name: 'Bangladesh University of Engineering and Technology',
              shortName: 'BUET',
              type: 'PUBLIC',
              city: 'Dhaka',
            },
            department: { name: 'Electrical and Electronic Engineering', isCustom: false },
          },
          age: null,
          hobbies: [],
          joinedAt: '2026-12-01T10:00:00.000Z',
          connections: 0,
          mutualFriends: 0,
          mutualFriendAvatars: [],
          gamesPlayed: 0,
          wins: 0,
          commonInterests: [],
        },
        isSelf: false,
        detailsVisible: true,
        relationship: 'NONE',
      },
    },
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

function errorBody(
  code: string,
  message: string,
  issues?: Array<{ path: string; message: string }>,
) {
  return { error: { code, message, ...(issues ? { issues } : {}) } }
}

function wholeYears(dateOfBirth: string, now: Date = new Date()): number {
  const [year, month, day] = dateOfBirth.split('-').map(Number) as [number, number, number]
  let age = now.getUTCFullYear() - year
  const monthDiff = now.getUTCMonth() + 1 - month
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < day)) age -= 1
  return age
}

function selfView(state: FakeState): ProfileViewData {
  const profile = state.profile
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
        university: university ? { ...university, type: 'PRIVATE', city: 'Dhaka' } : null,
        department: department ? { name: department.name, isCustom: department.isCustom } : null,
      },
      age: profile.settings.ageVisibility === 'SHOWN' ? wholeYears(profile.dateOfBirth) : null,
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

function memberSessionUser(profile: SelfProfile) {
  return {
    publicRef: profile.publicRef,
    nickname: profile.nickname,
    tag: profile.tag,
    handle: `${profile.nickname}#${profile.tag}`,
    avatarKey: profile.avatarKey,
    role: 'member' as const,
  }
}

const THEME_KEYS = ['CRIMSON_NIGHT', 'SAKURA_PINK', 'MONOCHROME', 'PURE_LIGHT']
const COLLECTION_KEYS = ['CRIMSON_SAMURAI', 'SAKURA_CASSETTE']

interface FakeOptions {
  /** Session of this browser context ("cookie jar"). Defaults to a signed-in member. */
  role?: Role
  /** Shared server state; pass the same state to a second context to model another device. */
  state?: FakeState
}

/**
 * Stateful fake of the Phase 08 member API. `role` lives in the closure (one
 * session per browser context); `state` is the shared "database".
 */
async function routeMemberApi(page: Page, options: FakeOptions = {}) {
  const state = options.state ?? makeState()
  let role: Role = options.role ?? 'member'
  const calls: Recorded[] = []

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
    calls.push({ method, path, headers: request.headers(), body })
    const payload: Json = body ?? {}

    // ------------------------------------------------------------- auth
    if (path === '/api/auth/session' && method === 'GET') {
      if (role === 'member')
        return json(route, 200, { role, user: memberSessionUser(state.profile) })
      if (role === 'guest') return json(route, 200, { role, guest: GUEST })
      return json(route, 200, { role: 'anonymous' })
    }
    if (path === '/api/auth/login' && method === 'POST') {
      const handle = String(payload['handle'] ?? '').toLowerCase()
      const expected = `${state.profile.nickname}#${state.profile.tag}`.toLowerCase()
      if (handle !== expected || payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Incorrect Account ID or password.'))
      }
      role = 'member'
      return json(route, 200, {
        user: memberSessionUser(state.profile),
        expiresAt: '2027-01-18T06:00:00.000Z',
        rememberMe: payload['rememberMe'] === true,
      })
    }
    if (path === '/api/auth/logout' && method === 'POST') {
      role = 'anonymous'
      return json(route, 200, { ok: true })
    }
    if (path === '/api/auth/recovery-codes/regenerate' && method === 'POST') {
      if (role !== 'member') {
        return json(
          route,
          403,
          errorBody('SIGNUP_REQUIRED', 'Create an account to use this feature.'),
        )
      }
      if (payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      return json(route, 200, { recoveryCodes: FRESH_CODES })
    }
    if (path.startsWith('/api/auth/'))
      return json(route, 404, errorBody('NOT_FOUND', 'Unknown endpoint'))

    // Everything below is member-only, exactly like the server guards.
    if (role !== 'member') {
      return json(
        route,
        403,
        errorBody('SIGNUP_REQUIRED', 'Create an account to use this feature.'),
      )
    }

    // ------------------------------------------------------------- catalog
    if (path === '/api/catalog/universities' && method === 'GET') {
      const q = (new URL(request.url()).searchParams.get('q') ?? '').trim().toLowerCase()
      const items = UNIVERSITIES.filter(
        (item) => !q || item.name.toLowerCase().includes(q) || item.shortName.toLowerCase() === q,
      )
      return json(route, 200, { items, nextCursor: null })
    }
    if (path === '/api/catalog/majors' && method === 'GET') {
      const q = (new URL(request.url()).searchParams.get('q') ?? '').trim().toLowerCase()
      const items = MAJORS.filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.shortName.toLowerCase() === q ||
          item.slug === q,
      )
      return json(route, 200, { items, nextCursor: null })
    }

    // ------------------------------------------------------------- dashboard + own profile
    if (path === '/api/dashboard' && method === 'GET') {
      return json(route, 200, {
        profile: state.profile,
        recentChats: state.recentChats,
        stats: { friends: 0 },
      })
    }
    if (path === '/api/profile/options' && method === 'GET') {
      return json(route, 200, PROFILE_OPTIONS)
    }
    if (path === '/api/profile' && method === 'GET') {
      return json(route, 200, { profile: state.profile })
    }
    if (path === '/api/profile' && method === 'PATCH') {
      // Strict schema: only the allowlisted edit keys are accepted, never the tag.
      const allowed = ['nickname', 'gender', 'bio', 'universitySlug', 'major']
      const unknown = Object.keys(payload).filter((key) => !allowed.includes(key))
      if (unknown.length > 0) {
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Profile details are not valid'))
      }
      const nickname = String(payload['nickname'] ?? '').trim()
      if (nickname.length < 2 || nickname.length > 20 || nickname.includes('#')) {
        return json(
          route,
          400,
          errorBody('VALIDATION_ERROR', 'Profile details are not valid', [
            { path: 'nickname', message: 'Choose a nickname between 2 and 20 characters' },
          ]),
        )
      }
      const bioRaw = payload['bio']
      if (bioRaw !== null && typeof bioRaw !== 'string') {
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Profile details are not valid'))
      }
      const bio = typeof bioRaw === 'string' && bioRaw.trim() ? bioRaw.trim() : null
      const gender =
        payload['gender'] === 'FEMALE' ? 'FEMALE' : payload['gender'] === 'MALE' ? 'MALE' : null
      if (!gender)
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Profile details are not valid'))
      const university = UNIVERSITIES.find((item) => item.slug === payload['universitySlug'])
      if (!university) {
        return json(
          route,
          400,
          errorBody('VALIDATION_ERROR', 'Profile details are not valid', [
            { path: 'universitySlug', message: 'Choose your university' },
          ]),
        )
      }
      const major = (payload['major'] ?? {}) as Json
      let department: SelfProfile['academic']['department']
      if (major['kind'] === 'catalog') {
        const found = MAJORS.find((item) => item.slug === major['slug'])
        if (!found) {
          return json(
            route,
            400,
            errorBody('VALIDATION_ERROR', 'Profile details are not valid', [
              { path: 'major', message: 'Choose your department or major' },
            ]),
          )
        }
        department = {
          slug: found.slug,
          name: found.name,
          shortName: found.shortName,
          isCustom: false,
        }
      } else if (major['kind'] === 'custom' && typeof major['name'] === 'string') {
        const name = major['name'].trim()
        if (name.length < 2 || name.length > 80) {
          return json(
            route,
            400,
            errorBody('VALIDATION_ERROR', 'Profile details are not valid', [
              { path: 'major', message: 'Enter a department or major name' },
            ]),
          )
        }
        department = {
          slug: name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, ''),
          name,
          shortName: name.slice(0, 24),
          isCustom: true,
        }
      } else {
        return json(
          route,
          400,
          errorBody('VALIDATION_ERROR', 'Profile details are not valid', [
            { path: 'major', message: 'Choose your department or major' },
          ]),
        )
      }
      state.profile = {
        ...state.profile,
        nickname,
        gender,
        bio,
        universityShortName: university.shortName,
        departmentName: department.name,
        academic: {
          university: {
            slug: university.slug,
            name: university.name,
            shortName: university.shortName,
          },
          department,
        },
      }
      return json(route, 200, { profile: state.profile })
    }
    if (path === '/api/profile/avatar' && method === 'PUT') {
      const avatarKey = String(payload['avatarKey'] ?? '')
      if (Object.keys(payload).length !== 1 || !AVATAR_KEYS.includes(avatarKey)) {
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Choose an avatar from the gallery'))
      }
      state.profile = { ...state.profile, avatarKey }
      return json(route, 200, { profile: state.profile })
    }
    if (path === '/api/profile/interests' && method === 'PUT') {
      const slugs = Array.isArray(payload['interests']) ? (payload['interests'] as string[]) : null
      const hobbies = Array.isArray(payload['hobbies']) ? (payload['hobbies'] as string[]) : []
      const onlyKeys = Object.keys(payload).every((key) => key === 'interests' || key === 'hobbies')
      if (
        !slugs ||
        !onlyKeys ||
        slugs.length > 12 ||
        slugs.some((slug) => !PROFILE_OPTIONS.interests.some((item) => item.slug === slug)) ||
        hobbies.some((tag) => typeof tag !== 'string' || !tag.startsWith('#'))
      ) {
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Interests are not valid'))
      }
      const labels = slugs.map(
        (slug) => PROFILE_OPTIONS.interests.find((item) => item.slug === slug)?.label ?? slug,
      )
      state.profile = { ...state.profile, interests: labels, hobbies: [...hobbies] }
      return json(route, 200, { profile: state.profile })
    }

    // ------------------------------------------------------------- member profiles
    if (path.startsWith('/api/profiles/') && method === 'GET') {
      let ref = path.slice('/api/profiles/'.length)
      try {
        ref = decodeURIComponent(ref)
      } catch {
        // Keep the raw segment.
      }
      const cleaned = ref.replace(/^#/, '').toLowerCase()
      const ownHandle = `${state.profile.nickname}#${state.profile.tag}`.toLowerCase()
      if (cleaned === state.profile.publicRef.toLowerCase() || cleaned === ownHandle) {
        return json(route, 200, selfView(state))
      }
      // Either an opaque public reference or the full "Nickname#TAG" handle.
      const view =
        state.others[cleaned] ??
        state.others[ref.toLowerCase()] ??
        Object.values(state.others).find(
          (candidate) =>
            `${candidate.profile.nickname}#${candidate.profile.tag}`.toLowerCase() === cleaned,
        )
      if (!view) return json(route, 404, errorBody('NOT_FOUND', 'Profile not found'))
      return json(route, 200, view)
    }

    // ------------------------------------------------------------- settings: appearance + privacy
    if (path === '/api/settings/appearance' && method === 'PATCH') {
      const keys = Object.keys(payload)
      const valid =
        keys.length > 0 &&
        keys.every(
          (key) =>
            (key === 'theme' && THEME_KEYS.includes(String(payload[key]))) ||
            (key === 'profileCollection' && COLLECTION_KEYS.includes(String(payload[key]))) ||
            ((key === 'effectsEnabled' || key === 'reduceMotion') &&
              typeof payload[key] === 'boolean'),
        )
      if (!valid)
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Appearance settings are not valid'))
      const settings: SelfSettings = {
        ...state.profile.settings,
        ...(payload as Partial<SelfSettings>),
      }
      state.profile = {
        ...state.profile,
        settings,
        profileCollection: settings.profileCollection,
        effectsEnabled: settings.effectsEnabled,
      }
      return json(route, 200, { settings })
    }
    if (path === '/api/settings/privacy' && method === 'PATCH') {
      const keys = Object.keys(payload)
      const valid =
        keys.length > 0 &&
        keys.every(
          (key) =>
            (key === 'ageVisibility' && (payload[key] === 'SHOWN' || payload[key] === 'HIDDEN')) ||
            ((key === 'discoverable' || key === 'showPresence' || key === 'shareCommonInterests') &&
              typeof payload[key] === 'boolean'),
        )
      if (!valid)
        return json(route, 400, errorBody('VALIDATION_ERROR', 'Privacy settings are not valid'))
      const settings: SelfSettings = {
        ...state.profile.settings,
        ...(payload as Partial<SelfSettings>),
      }
      state.profile = { ...state.profile, settings }
      return json(route, 200, { settings })
    }

    // ------------------------------------------------------------- settings: security
    if (path === '/api/settings/security' && method === 'GET') {
      return json(route, 200, { security: state.security, sessions: state.sessions })
    }
    if (path === '/api/settings/password' && method === 'POST') {
      if (payload['currentPassword'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      const next = String(payload['newPassword'] ?? '')
      if (next.length < 8 || next === state.password) {
        return json(
          route,
          400,
          errorBody('VALIDATION_ERROR', 'Password details are not valid', [
            { path: 'newPassword', message: 'Choose a password you have not used here' },
          ]),
        )
      }
      const others = state.sessions.filter((session) => !session.isCurrent)
      state.sessions = state.sessions.filter((session) => session.isCurrent)
      state.security = { ...state.security, passwordChangedAt: iso(Date.now()) }
      state.password = next
      return json(route, 200, {
        changed: true,
        revokedOtherSessions: others.length,
        passwordChangedAt: state.security.passwordChangedAt,
      })
    }
    if (path === '/api/settings/recovery-answer' && method === 'POST') {
      if (payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      state.security = { ...state.security, hasRecoveryAnswer: true }
      return json(route, 200, { updated: true })
    }
    if (path === '/api/settings/date-of-birth' && method === 'POST') {
      if (payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      const dateOfBirth = String(payload['dateOfBirth'] ?? '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || dateOfBirth >= iso(Date.now()).slice(0, 10)) {
        return json(
          route,
          400,
          errorBody('VALIDATION_ERROR', 'Date of birth is not valid', [
            { path: 'dateOfBirth', message: 'Enter a valid date of birth' },
          ]),
        )
      }
      state.profile = { ...state.profile, dateOfBirth }
      return json(route, 200, { profile: state.profile })
    }
    if (path === '/api/settings/sessions/revoke-others' && method === 'POST') {
      const others = state.sessions.filter((session) => !session.isCurrent)
      state.sessions = state.sessions.filter((session) => session.isCurrent)
      return json(route, 200, { revoked: others.length, sessions: state.sessions })
    }
    if (path.startsWith('/api/settings/sessions/') && method === 'DELETE') {
      const id = path.slice('/api/settings/sessions/'.length)
      const target = state.sessions.find((session) => session.id === id)
      if (!target) return json(route, 404, errorBody('NOT_FOUND', 'Session not found'))
      if (target.isCurrent) {
        return json(route, 409, errorBody('CONFLICT', 'Use Log out to end the current session.'))
      }
      state.sessions = state.sessions.filter((session) => session.id !== id)
      return json(route, 200, { revoked: true, sessions: state.sessions })
    }

    // --------------------------------------------------- confirmed account deletion (Phase 22)
    if (path === '/api/settings/account/delete' && method === 'POST') {
      if (role !== 'member') {
        return json(
          route,
          403,
          errorBody('SIGNUP_REQUIRED', 'Create an account to use this feature.'),
        )
      }
      const expected = `${state.profile.nickname}#${state.profile.tag}`
      if (
        String(payload['confirmation'] ?? '')
          .trim()
          .toLowerCase() !== expected.toLowerCase()
      ) {
        return json(route, 400, {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Type your account ID exactly to confirm.',
            details: {
              issues: [
                {
                  path: 'confirmation',
                  message: 'Type your account ID (Name#TAG) exactly to confirm.',
                },
              ],
            },
          },
        })
      }
      if (payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      role = 'anonymous'
      state.deletion = null
      state.profile = { ...state.profile, deletionRequestedAt: null }
      return json(route, 200, { deleted: true, deletedAt: iso(Date.now()) })
    }

    // ------------------------------------------------------------- staged account deletion
    if (path === '/api/settings/account/deletion' && method === 'GET') {
      return json(route, 200, { request: state.deletion })
    }
    if (path === '/api/settings/account/deletion' && method === 'POST') {
      if (payload['password'] !== state.password) {
        return json(route, 401, errorBody('UNAUTHORIZED', 'Password is incorrect.'))
      }
      state.deletion = { status: 'PENDING', requestedAt: iso(Date.now()) }
      state.profile = { ...state.profile, deletionRequestedAt: state.deletion.requestedAt }
      return json(route, 200, { request: state.deletion })
    }
    if (path === '/api/settings/account/deletion' && method === 'DELETE') {
      state.deletion = null
      state.profile = { ...state.profile, deletionRequestedAt: null }
      return json(route, 200, { request: null })
    }

    return json(route, 404, errorBody('NOT_FOUND', 'Unknown endpoint'))
  })

  return { state, calls }
}

// ---------------------------------------------------------------------------
// Locator helpers
// ---------------------------------------------------------------------------

// Toasts stack for a few seconds, so a second save may sit beside the first.
const toast = (page: Page, text: string) => page.locator('.toasts .toast', { hasText: text }).last()

const hobbyTags = (page: Page) =>
  page.getByRole('list', { name: 'Your hobbies' }).locator('.tag > span:first-child')

const settingsSection = (page: Page) =>
  page.locator('.settings-main .settings-section[data-ready="true"]')

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A row of a settings card identified by its bold title. */
function settingsRow(page: Page, title: string) {
  return page
    .locator('.settings-item')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${escapeRegExp(title)}$`) }) })
}

test.use({ viewport: VIEWPORT })

// ---------------------------------------------------------------------------
// Dashboard (13)
// ---------------------------------------------------------------------------

test.describe('dashboard (13, P08.01 / P08.05)', () => {
  test('shows the signed-in member, honest empty chats, and live destinations', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/dashboard')
    const dash = page.locator('.dash[data-ready="true"]')
    await expect(dash).toBeVisible()

    // Own profile from the real account: no invented counters or sample people.
    const head = dash.locator('.dash__head')
    await expect(head.getByRole('heading', { name: 'Muddy', exact: true })).toBeVisible()
    await expect(head.locator('small')).toHaveText('NSU \u00b7 CSE')
    await expect(head.locator('.av')).toHaveAttribute('data-avatar', 'av-01')
    await expect(head.locator('.av')).toHaveClass(/\blive\b/)
    await expect(dash.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )

    // With no conversations the recent-chats section says so instead of inventing people.
    await expect(dash.locator('.dash__empty')).toHaveText(
      'No chats yet. Your three newest conversations will show up here as soon as you start talking in a room.',
    )
    await expect(dash.locator('.dash__chat')).toHaveCount(0)

    // Rooms shipped in Phase 12: "Find a room" is a real link to the chooser.
    const findRoom = dash.getByRole('link', { name: 'Find a room' })
    await expect(findRoom).toHaveAttribute('href', '/rooms')
    expect(await dash.getByRole('button', { name: 'Find a room' }).count()).toBe(0)
    // Messages shipped in Phase 16: "View all" is a real link to /messages.
    const viewAll = dash.getByRole('link', { name: 'View all' })
    await expect(viewAll).toHaveAttribute('href', '/messages')
    await expect(viewAll).not.toHaveAttribute('data-staged', /.+/)
    expect(await dash.getByRole('button', { name: 'View all' }).count()).toBe(0)

    expect(
      api.calls.filter((call) => call.path === '/api/dashboard' && call.method === 'GET'),
    ).toHaveLength(1)
    expect(api.calls.some((call) => call.path.startsWith('/api/profiles/'))).toBe(false)
    // No write was attempted from the dashboard.
    expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([])
  })

  test('recent chats come from the API with reference-style times and real presence', async ({
    page,
  }) => {
    const state = makeState()
    state.recentChats = [
      chat(1, 'Nadia', 'K7Q2', 'av-02', 'BRACU', 'ONLINE', iso(Date.now() - 12 * 60_000)),
      chat(2, 'Rafi', 'M3XW', 'av-03', null, 'OFFLINE', iso(Date.now() - 60 * 60_000)),
      chat(3, 'Tisha', 'B9ND', 'av-04', 'DU', null, iso(Date.now() - 26 * HOUR)),
    ]
    await routeMemberApi(page, { state })
    await page.goto('/dashboard')
    const dash = page.locator('.dash[data-ready="true"]')
    await expect(dash).toBeVisible()

    const rows = dash.locator('.dash__chat')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('Nadia')
    await expect(rows.nth(0)).toContainText('BRACU')
    await expect(rows.nth(0).locator('small').last()).toHaveText('12m')
    await expect(rows.nth(0).locator('.av')).toHaveClass(/\blive\b/)
    await expect(rows.nth(1)).toContainText('Rafi')
    await expect(rows.nth(1).locator('small').last()).toHaveText('1h')
    // Offline and hidden presence never show the live dot; a missing abbreviation is simply omitted.
    await expect(rows.nth(1).locator('.av')).not.toHaveClass(/\blive\b/)
    await expect(rows.nth(1).locator('.av')).toHaveAttribute('data-avatar', 'av-03')
    // Hidden presence (Tisha) is never rendered as online or offline.
    await expect(rows.nth(1)).not.toContainText('BUET')
    await expect(rows.nth(2)).toContainText('Tisha')
    await expect(rows.nth(2).locator('small').last()).toHaveText('Yesterday')
    await expect(rows.nth(2).locator('.av')).not.toHaveClass(/\blive\b/)
    await expect(dash.locator('.dash__empty')).toHaveCount(0)

    // Chat rows shipped in Phase 16: real links into each conversation.
    await expect(rows.nth(0)).toHaveAttribute(
      'href',
      '/messages/00000000-0000-4000-8000-000000000101',
    )
    await expect(rows.nth(1)).toHaveAttribute(
      'href',
      '/messages/00000000-0000-4000-8000-000000000102',
    )
    await expect(rows.nth(2)).toHaveAttribute(
      'href',
      '/messages/00000000-0000-4000-8000-000000000103',
    )
    for (const row of [rows.nth(0), rows.nth(1), rows.nth(2)]) {
      await expect(row).not.toHaveAttribute('data-staged', /.+/)
    }
  })
})

// ---------------------------------------------------------------------------
// Appearance (21) and cross-device sync
// ---------------------------------------------------------------------------

test.describe('appearance (21, P08.04)', () => {
  test('previews a theme at once, saves the four preferences, and they follow the member to another device', async ({
    page,
    browser,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/appearance')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
    const html = page.locator('html')
    await expect(html).toHaveAttribute('data-theme', 'CRIMSON_NIGHT')

    const tiles = page.locator('.theme-tile')
    await expect(tiles).toHaveCount(4)
    await expect(page.getByRole('button', { name: 'Crimson Night', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // Choosing a theme previews immediately and syncs the account theme.
    await page.getByRole('button', { name: 'Sakura Pink', exact: true }).click()
    await expect(html).toHaveAttribute('data-theme', 'SAKURA_PINK')
    await expect(page.getByRole('button', { name: 'Sakura Pink', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect
      .poll(() => api.calls.filter((call) => call.path === '/api/settings/appearance').length)
      .toBe(1)
    const sync = api.calls.filter((call) => call.path === '/api/settings/appearance')
    expect(sync[0]).toMatchObject({ method: 'PATCH', body: { theme: 'SAKURA_PINK' } })
    expect(sync[0]?.headers['x-gc-client']).toBe('web')

    // Profile collection, effects and reduced motion are independent preferences.
    const samurai = page.locator('.collection-panel').filter({ hasText: 'Crimson Samurai' })
    const sakura = page.locator('.collection-panel').filter({ hasText: 'Sakura Cassette' })
    await expect(
      samurai.getByRole('button', { name: 'Crimson Samurai collection' }),
    ).toHaveAttribute('aria-pressed', 'true')
    // Only the selected collection exposes the effects switch.
    await expect(samurai.getByRole('switch', { name: 'Effects' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await expect(sakura.getByRole('switch')).toHaveCount(0)

    await sakura.getByRole('button', { name: 'Sakura Cassette collection' }).click()
    await expect(
      sakura.getByRole('button', { name: 'Sakura Cassette collection' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(samurai.getByRole('switch')).toHaveCount(0)
    const effects = sakura.getByRole('switch', { name: 'Effects' })
    await expect(effects).toHaveAttribute('aria-checked', 'true')
    await effects.click()
    await expect(effects).toHaveAttribute('aria-checked', 'false')

    const reduceMotion = page.getByRole('switch', { name: 'Reduce motion' })
    await expect(reduceMotion).toHaveAttribute('aria-checked', 'false')
    await reduceMotion.click()
    await expect(reduceMotion).toHaveAttribute('aria-checked', 'true')

    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Appearance saved.')).toBeVisible()
    const saved = api.calls.filter((call) => call.path === '/api/settings/appearance')
    expect(saved).toHaveLength(2)
    expect(saved[1]?.body).toEqual({
      theme: 'SAKURA_PINK',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: true,
    })
    expect(api.state.profile.settings).toMatchObject({
      theme: 'SAKURA_PINK',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: true,
    })
    // The saved preferences outlive a reload.
    await page.reload()
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
    await expect(sakura.getByRole('switch', { name: 'Effects' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    await expect(page.getByRole('switch', { name: 'Reduce motion' })).toHaveAttribute(
      'aria-checked',
      'true',
    )

    // Second device: a fresh browser context (empty device storage) signs in with
    // the same account ID and password and receives the saved account theme.
    const origin = new URL(page.url()).origin
    const secondContext = await browser.newContext({ baseURL: origin, viewport: VIEWPORT })
    const secondPage = await secondContext.newPage()
    try {
      await routeMemberApi(secondPage, { state: api.state, role: 'anonymous' })
      await secondPage.goto('/login')
      await expect(secondPage.locator('main.signup')).toHaveAttribute('data-ready', 'true')
      expect(await secondPage.evaluate(() => localStorage.getItem('gc.theme'))).toBeNull()

      await secondPage.getByLabel('Account ID').fill('Muddy#4Y22')
      await secondPage.getByLabel('Password', { exact: true }).fill(PASSWORD)
      await secondPage.getByRole('button', { name: 'Log in' }).click()

      // Without a `next` destination the member lands on the dashboard.
      await expect(secondPage).toHaveURL(/\/dashboard$/)
      await expect(secondPage.locator('.dash[data-ready="true"]')).toBeVisible()
      await expect(secondPage.locator('html')).toHaveAttribute('data-theme', 'SAKURA_PINK')
      // The theme came from the account, not from anything stored on this device.
      expect(await secondPage.evaluate(() => localStorage.getItem('gc.theme'))).toBeNull()
    } finally {
      await secondContext.close()
    }
  })
})

// ---------------------------------------------------------------------------
// Privacy (23)
// ---------------------------------------------------------------------------

test.describe('privacy (23, P08.04)', () => {
  test('saves only changed switches, persists them, and prepares the blocked-users destination', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/privacy')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Privacy', exact: true })).toBeVisible()

    const showAge = page.getByRole('switch', { name: 'Show my age' })
    const discovery = page.getByRole('switch', { name: 'Profile discovery' })
    const presence = page.getByRole('switch', { name: 'Online status' })
    const interests = page.getByRole('switch', { name: 'Share common interests' })
    await expect(showAge).toHaveAttribute('aria-checked', 'false')
    await expect(discovery).toHaveAttribute('aria-checked', 'true')
    await expect(presence).toHaveAttribute('aria-checked', 'true')
    await expect(interests).toHaveAttribute('aria-checked', 'true')

    // Nothing changed: no request is sent and the member is told plainly.
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Nothing to change.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/privacy')).toHaveLength(0)

    // Only the differences are sent.
    await showAge.click()
    await discovery.click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Privacy settings saved.')).toBeVisible()
    const patches = api.calls.filter((call) => call.path === '/api/settings/privacy')
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      method: 'PATCH',
      body: { ageVisibility: 'SHOWN', discoverable: false },
    })
    expect(Object.keys(patches[0]?.body ?? {}).sort()).toEqual(['ageVisibility', 'discoverable'])
    expect(api.state.profile.settings).toMatchObject({
      ageVisibility: 'SHOWN',
      discoverable: false,
      showPresence: true,
      shareCommonInterests: true,
    })

    // Persisted on the account: a reload reads the stored switches back.
    await page.reload()
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('switch', { name: 'Show my age' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await expect(page.getByRole('switch', { name: 'Profile discovery' })).toHaveAttribute(
      'aria-checked',
      'false',
    )

    // Blocked users open the private Blocked tab of the Friends page now that
    // Phase 10 has shipped: a real link, no staged notice any more.
    const manage = page.getByRole('link', { name: 'Manage' })
    await expect(manage).toHaveAttribute('href', '/friends?tab=blocked')
    await expect(manage).not.toHaveAttribute('data-staged', /.+/)
    await expect(page.getByRole('button', { name: 'Manage' })).toHaveCount(0)
  })
})

// ---------------------------------------------------------------------------
// Member profiles (14, 46-47 compact/public view)
// ---------------------------------------------------------------------------

test.describe('member profiles (P08.01 / P08.02; layout rebuilt in Phase 09)', () => {
  test("shows another member's compact card with only the details the server allows", async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto(`/profile/${NADIA_REF}`)
    const card = page.locator('.profileCard[data-ready="true"]')
    await expect(card).toBeVisible()
    // Phase 09: the window declares the relationship and the member's exclusive collection.
    await expect(card).toHaveAttribute('data-relationship', 'NONE')
    await expect(card).toHaveAttribute('data-collection', 'SAKURA_CASSETTE')

    // Compact public card: retro title bar, cover, avatar with the collection badge.
    await expect(card.locator('.profile-card__bar')).toContainText('nadia.profile')
    await expect(card.locator('.profile-cover')).toHaveAttribute('data-cover', 'sakura')
    await expect(card.getByRole('heading', { name: 'Nadia', exact: true })).toBeVisible()
    const avatar = card.locator('.profileCard__avatar')
    await expect(avatar).toHaveAttribute('data-avatar', 'av-02')
    await expect(avatar).toHaveClass(/\blive\b/)
    await expect(card.locator('.profileCard__badge')).toHaveAttribute('data-badge', 'bow')
    await expect(card.locator('.profileCard__tag')).toHaveText('#K7Q2')
    await expect(card.locator('.caption')).toHaveText(
      'BRACU\u3000\u00b7\u3000CSE\u3000\u00b7\u3000F',
    )
    const copy = card.getByRole('button', { name: 'Copy account ID Nadia#K7Q2' })
    await expect(copy).toBeVisible()
    await expect(card.locator('.profile-bio')).toHaveText(
      'Cricket on Fridays, code the rest of the week.',
    )
    await expect(card.locator('[aria-label="Interests"] .profile-interest')).toHaveText([
      'Gaming',
      'Music',
      'Books',
    ])

    // Role-appropriate controls: Add friend plus chat for a non-friend, never an edit affordance.
    await expect(card.getByRole('button', { name: 'Add friend' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Chat with Nadia' })).toBeVisible()
    expect(await card.getByRole('link', { name: 'Edit profile' }).count()).toBe(0)
    expect(await page.locator('.settings-form').count()).toBe(0)

    // Details stay folded until "More about Nadia" is used.
    await expect(page.locator('#more-about')).toHaveCount(0)
    await page.getByRole('button', { name: 'More about Nadia' }).click()
    const more = page.locator('#more-about')
    await expect(more.getByRole('heading', { name: 'More about Nadia' })).toBeVisible()
    const row = (label: string) =>
      more
        .locator('.profile-more__row')
        .filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) })
    await expect(row('University').locator('dd')).toHaveText('BRAC University \u00b7 Dhaka')
    await expect(row('Department').locator('dd')).toHaveText('Computer Science and Engineering')
    await expect(row('Age').locator('dd')).toHaveText('21 years old')
    await expect(row('Hobbies').locator('dd')).toHaveText('#Reading #Cycling')
    await expect(row('Joined').locator('dd')).toHaveText(/\w+ 2025/)
    await expect(row('Connections').locator('dd')).toHaveText('12')
    await expect(row('Mutual friends').locator('dd')).toHaveText('2')
    await expect(row('Games played').locator('dd')).toHaveText('9')
    await expect(row('Wins').locator('dd')).toHaveText('4')
    await expect(more).toContainText('Interests you share')
    await expect(more.locator('.row-tags .tag')).toHaveText(['Gaming', 'Music'])

    // The URL-encoded full account ID resolves to the same member; #more-about opens the details.
    await page.goto('/profile/Nadia%23K7Q2#more-about')
    const viaHandle = page.locator('.profileCard[data-ready="true"]')
    await expect(viaHandle.getByRole('heading', { name: 'Nadia', exact: true })).toBeVisible()
    await expect(page.locator('#more-about')).toBeVisible()

    // The page only ever asked for the public profile view, never for someone's own data.
    const profileReads = api.calls.filter((call) => call.path.startsWith('/api/profiles/'))
    expect(profileReads.map((call) => call.path)).toEqual([
      `/api/profiles/${NADIA_REF}`,
      // The handle is URL-encoded on the wire and decoded by the server.
      '/api/profiles/Nadia%23K7Q2',
    ])
    expect(api.calls.some((call) => call.path === '/api/settings/security')).toBe(false)
  })

  test('respects hidden details, honest empty stats and non-discoverable members', async ({
    page,
  }) => {
    await routeMemberApi(page)

    // Tisha keeps her details private: the compact card stays, extra details are hidden.
    await page.goto(`/profile/${TISHA_REF}`)
    let card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.getByRole('heading', { name: 'Tisha', exact: true })).toBeVisible()
    await expect(card.locator('.profileCard__avatar')).not.toHaveClass(/\blive\b/)
    await expect(card.locator('.profile-bio')).toHaveCount(0)
    await expect(card.locator('[aria-label="Interests"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'More about Tisha' }).click()
    let more = page.locator('#more-about')
    await expect(more).toContainText(
      'Tisha keeps their details private. Their age and extra details are hidden by their privacy settings.',
    )
    await expect(more.locator('.profile-more__grid')).toHaveCount(0)
    await expect(card).not.toContainText('years old')

    // Rafi has no activity yet: real zeroes are shown, unknown age/hobbies are left out.
    await page.goto(`/profile/${RAFI_REF}`)
    card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.getByRole('heading', { name: 'Rafi', exact: true })).toBeVisible()
    // Presence is shared only as the live marker on the avatar; null presence shows no marker.
    await expect(card.locator('.profileCard__avatar')).not.toHaveClass(/\blive\b/)
    await page.getByRole('button', { name: 'More about Rafi' }).click()
    more = page.locator('#more-about')
    const labels = more.locator('dt')
    await expect(labels).toHaveText([
      'University',
      'Department',
      'Joined',
      'Connections',
      'Mutual friends',
      'Games played',
      'Wins',
    ])
    await expect(
      more.locator('.profile-more__row', { hasText: 'Connections' }).locator('dd'),
    ).toHaveText('0')
    await expect(
      more.locator('.profile-more__row', { hasText: 'Mutual friends' }).locator('dd'),
    ).toHaveText('0')
    await expect(
      more.locator('.profile-more__row', { hasText: 'Games played' }).locator('dd'),
    ).toHaveText('0')
    await expect(more.locator('.profile-more__row', { hasText: 'Wins' }).locator('dd')).toHaveText(
      '0',
    )
    await expect(more).not.toContainText('Interests you share')
    await expect(more).not.toContainText('years old')

    // A missing or non-discoverable profile is a single honest "not found", not a 404 page.
    await page.goto(`/profile/${UNKNOWN_REF}`)
    const missing = page.locator('.profileCard[data-ready="true"]')
    await expect(missing.getByRole('heading', { name: 'Profile not found' })).toBeVisible()
    await expect(missing).toContainText(
      "This member doesn't exist, or they've chosen not to be discoverable.",
    )
    await expect(missing.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    )
    expect(await page.locator('#more-about').count()).toBe(0)
  })

  test('own profile via public reference is marked as self and links to the edit form', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto(`/profile/${MEMBER_REF}`)
    const card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.getByRole('heading', { name: 'Muddy', exact: true })).toBeVisible()
    await expect(card).toHaveAttribute('data-relationship', 'SELF')
    await expect(card.getByRole('button', { name: 'Copy account ID Muddy#4Y22' })).toBeVisible()
    // Self-view shows one wide Edit profile action (no Add friend / chat), plus the Back footer link.
    await expect(card.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    await expect(card.getByRole('button', { name: 'Add friend' })).toHaveCount(0)
    await expect(page.locator('.profile-footer a.profile-footer__link')).toHaveAttribute(
      'href',
      '/dashboard',
    )
    await page.getByRole('button', { name: 'More about Muddy' }).click()
    const more = page.locator('#more-about')
    await expect(more.getByRole('heading', { name: 'More about Muddy' })).toBeVisible()
    // Age visibility is HIDDEN by default, so the owner's public view hides the age row.
    const labels = await more.locator('dt').allTextContents()
    expect(labels).not.toContain('Age')
    expect(labels).toEqual(
      expect.arrayContaining(['University', 'Department', 'Connections', 'Games played', 'Wins']),
    )
    // No private fields are rendered on the profile page: DOB, settings and security stay in /settings.
    await expect(card).not.toContainText('2003')
    await expect(card).not.toContainText('favorite food')
    expect(api.calls.filter((call) => call.path === `/api/profiles/${MEMBER_REF}`)).toHaveLength(1)

    await card.getByRole('link', { name: 'Edit profile' }).click()
    await expect(page).toHaveURL(/\/settings\/profile$/)
    await expect(settingsSection(page)).toBeVisible()
  })
})

// ---------------------------------------------------------------------------
// Edit profile (15) and avatar gallery (54)
// ---------------------------------------------------------------------------

test.describe('edit profile (15 / 54, P08.03)', () => {
  test('edits nickname, bio, gender and department; the unique tag is read-only and never sent', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/profile')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Edit profile', exact: true })).toBeVisible()

    const nickname = page.locator('#profile-nickname')
    const bio = page.locator('#profile-bio')
    const tag = page.locator('#profile-tag')
    await expect(nickname).toHaveValue('Muddy')
    await expect(bio).toHaveValue('Chess after class?')
    await expect(page.locator('#profile-gender')).toHaveValue('MALE')
    await expect(page.getByRole('img', { name: 'Your avatar' })).toHaveAttribute(
      'data-avatar',
      'av-01',
    )
    // The tag is shown read-only with a lock and is not editable.
    await expect(tag).toHaveValue('#4Y22')
    await expect(tag).toHaveAttribute('readonly', '')
    await expect(tag).toHaveAttribute('aria-describedby', 'profile-tag-hint')
    await expect(page.locator('#profile-tag-hint')).toHaveText(
      'Your unique tag is permanent and cannot be changed.',
    )

    // Client-side validation stops an empty nickname before any request is made.
    await nickname.fill('  ')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(
      page.locator('.settings-form').getByText('Enter a nickname or name.'),
    ).toBeVisible()
    expect(
      api.calls.filter((call) => call.path === '/api/profile' && call.method === 'PATCH'),
    ).toHaveLength(0)

    // A valid edit: nickname, bio, gender and a catalog department.
    await nickname.fill('Muddy2')
    await bio.fill('Chess and cricket after class.')
    await page.locator('#profile-gender').selectOption('FEMALE')
    const department = page.getByRole('combobox', { name: 'Department' })
    await department.click()
    await department.fill('Electrical')
    await page.getByRole('option', { name: /^Electrical and Electronic Engineering/ }).click()
    await expect(department).toHaveValue('EEE')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Profile updated.')).toBeVisible()

    const first = api.calls.filter(
      (call) => call.path === '/api/profile' && call.method === 'PATCH',
    )
    expect(first).toHaveLength(1)
    expect(first[0]?.headers['x-gc-client']).toBe('web')
    expect(first[0]?.body).toEqual({
      nickname: 'Muddy2',
      gender: 'FEMALE',
      bio: 'Chess and cricket after class.',
      universitySlug: 'north-south-university',
      major: { kind: 'catalog', slug: 'eee' },
    })
    expect(Object.keys(first[0]?.body ?? {})).not.toContain('tag')
    await expect(tag).toHaveValue('#4Y22')
    expect(api.state.profile.tag).toBe('4Y22')

    // A free-text department is added as the member's own (custom) entry.
    await department.click()
    await department.fill('Media Studies')
    await page.getByRole('option', { name: /^Media Studies/ }).click()
    await expect(department).toHaveValue('Media Studies')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Profile updated.')).toBeVisible()
    const patches = api.calls.filter(
      (call) => call.path === '/api/profile' && call.method === 'PATCH',
    )
    expect(patches).toHaveLength(2)
    expect(patches[1]?.body).toEqual({
      nickname: 'Muddy2',
      gender: 'FEMALE',
      bio: 'Chess and cricket after class.',
      universitySlug: 'north-south-university',
      major: { kind: 'custom', name: 'Media Studies' },
    })

    // The same source of truth feeds the dashboard, the profile card and the tag.
    await page.goto('/dashboard')
    const dash = page.locator('.dash[data-ready="true"]')
    await expect(dash.getByRole('heading', { name: 'Muddy2', exact: true })).toBeVisible()
    await expect(dash.locator('.dash__head small')).toContainText('NSU')
    await expect(dash.locator('.dash__head small')).toContainText('Media Studies')
    await page.goto(`/profile/${MEMBER_REF}`)
    const card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.getByRole('heading', { name: 'Muddy2', exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Copy account ID Muddy2#4Y22' })).toBeVisible()
    await page.getByRole('button', { name: 'More about Muddy2' }).click()
    await expect(page.locator('#more-about')).toContainText('Media Studies (custom)')
  })

  test('the avatar gallery offers the sixteen allowlisted avatars and saves only the chosen id', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/profile')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Change avatar' })).toBeVisible()

    await page.getByRole('button', { name: 'Change avatar' }).click()
    const gallery = page.locator('.gallery[data-ready="true"]')
    await expect(gallery).toBeVisible()
    await expect(gallery.getByRole('heading', { name: 'Choose an avatar' })).toBeVisible()
    const picks = gallery.getByRole('group', { name: 'Avatars' }).getByRole('button')
    await expect(picks).toHaveCount(16)
    // The current avatar (av-01) is the one ringed, in sprite order.
    await expect(gallery.getByRole('button', { name: 'Avatar 1', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    for (const [index, key] of AVATAR_KEYS.entries()) {
      await expect(
        gallery.getByRole('button', { name: `Avatar ${index + 1}`, exact: true }),
      ).toHaveAttribute('aria-pressed', index === 0 ? 'true' : 'false')
      await expect(gallery.locator('.gallery__pick').nth(index).locator('.av')).toHaveAttribute(
        'data-avatar',
        key,
      )
    }

    // Saving the unchanged avatar closes the gallery without a request.
    await gallery.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(gallery).toHaveCount(0)
    await expect(settingsSection(page)).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/profile/avatar')).toHaveLength(0)

    // Picking another avatar then leaving with Escape keeps the old one.
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await expect(gallery).toBeVisible()
    await gallery.getByRole('button', { name: 'Avatar 3', exact: true }).click()
    await expect(gallery.getByRole('button', { name: 'Avatar 3', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.keyboard.press('Escape')
    await expect(gallery).toHaveCount(0)
    expect(api.state.profile.avatarKey).toBe('av-01')
    expect(api.calls.filter((call) => call.path === '/api/profile/avatar')).toHaveLength(0)

    // Picking Avatar 7 and saving sends only the allowlisted avatar id.
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await expect(gallery).toBeVisible()
    await gallery.getByRole('button', { name: 'Avatar 7', exact: true }).click()
    await gallery.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(toast(page, 'Avatar updated.')).toBeVisible()
    await expect(gallery).toHaveCount(0)
    const puts = api.calls.filter((call) => call.path === '/api/profile/avatar')
    expect(puts).toHaveLength(1)
    expect(puts[0]).toMatchObject({ method: 'PUT', body: { avatarKey: 'av-07' } })
    expect(Object.keys(puts[0]?.body ?? {})).toEqual(['avatarKey'])
    expect(api.state.profile.avatarKey).toBe('av-07')
    await expect(page.getByRole('img', { name: 'Your avatar' })).toHaveAttribute(
      'data-avatar',
      'av-07',
    )

    // Reopening shows the saved choice ringed, and it is now av-07 everywhere.
    await page.getByRole('button', { name: 'Change avatar' }).click()
    await expect(gallery).toBeVisible()
    await expect(gallery.getByRole('button', { name: 'Avatar 7', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(gallery.getByRole('button', { name: 'Avatar 1', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await page.keyboard.press('Escape')
    await expect(gallery).toHaveCount(0)

    await page.goto('/dashboard')
    await expect(page.locator('.dash[data-ready="true"] .dash__head .av')).toHaveAttribute(
      'data-avatar',
      'av-07',
    )
  })
})

// ---------------------------------------------------------------------------
// Interests & hobbies (20)
// ---------------------------------------------------------------------------

test.describe('interests and hobbies (20, P08.03)', () => {
  test('saving the edited interests and hobbies replaces the matching source of truth with no private data sent', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/interests')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Interests & hobbies' })).toBeVisible()

    const chips = page.getByRole('group', { name: 'Interests' }).getByRole('button')
    await expect(chips).toHaveText(['Gaming', 'Music', 'Anime', 'Books', 'Cricket', 'Travel'])
    await expect(page.getByRole('button', { name: 'Gaming', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('button', { name: 'Books', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expect(hobbyTags(page)).toHaveText(['#Coding', '#Chess', '#Gardening'])

    // Add "Books", drop "Anime", type a new hobby and add a popular one.
    await page.getByRole('button', { name: 'Books', exact: true }).click()
    await page.getByRole('button', { name: 'Anime', exact: true }).click()
    const hobbyInput = page.getByLabel('Add a hobby')
    await hobbyInput.fill('Photography')
    await hobbyInput.press('Enter')
    await page
      .getByRole('group', { name: 'Popular hobbies' })
      .getByRole('button', { name: '#Cycling' })
      .click()
    await page.getByRole('button', { name: 'Remove #Chess' }).click()
    await expect(hobbyTags(page)).toHaveText(['#Coding', '#Gardening', '#Photography', '#Cycling'])

    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Interests and hobbies saved.')).toBeVisible()
    const puts = api.calls.filter((call) => call.path === '/api/profile/interests')
    expect(puts).toHaveLength(1)
    expect(puts[0]).toMatchObject({ method: 'PUT' })
    expect(puts[0]?.headers['x-gc-client']).toBe('web')
    expect(puts[0]?.body).toEqual({
      interests: ['gaming', 'music', 'books'],
      hobbies: ['#Coding', '#Gardening', '#Photography', '#Cycling'],
    })
    // Only the public edit fields travel: nothing about DOB, password or settings.
    expect(Object.keys(puts[0]?.body ?? {}).sort()).toEqual(['hobbies', 'interests'])

    // The profile is the single source of truth: the saved change persists for matching and the profile card.
    expect(api.state.profile.interests).toEqual(['Gaming', 'Music', 'Books'])
    expect(api.state.profile.hobbies).toEqual(['#Coding', '#Gardening', '#Photography', '#Cycling'])
    await page.reload()
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Books', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('button', { name: 'Anime', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    await expect(hobbyTags(page)).toHaveText(['#Coding', '#Gardening', '#Photography', '#Cycling'])

    await page.goto(`/profile/${MEMBER_REF}`)
    const card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.locator('[aria-label="Interests"] .profile-interest')).toHaveText([
      'Gaming',
      'Music',
      'Books',
    ])
    await page.getByRole('button', { name: 'More about Muddy' }).click()
    await expect(
      page.locator('#more-about .profile-more__row', { hasText: 'Hobbies' }).locator('dd'),
    ).toHaveText('#Coding #Gardening #Photography #Cycling')
    expect(
      api.calls.filter((call) => call.method === 'PUT' && call.path !== '/api/profile/interests'),
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Account (22)
// ---------------------------------------------------------------------------

test.describe('account (22, P08.03 / P08.04)', () => {
  test('copies the full account ID and changes the date of birth only after password re-entry', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto('/settings/account')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()

    // The account ID is the full, copyable "Nickname#TAG".
    const idRow = settingsRow(page, 'Account ID')
    await expect(idRow.locator('small')).toHaveText('Muddy#4Y22')
    await idRow.getByRole('button', { name: 'Copy ID' }).click()
    await expect(toast(page, 'Account ID copied.')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Muddy#4Y22')

    const dobRow = settingsRow(page, 'Date of birth')
    await expect(dobRow.locator('small')).toHaveText(/^14 August 2003\s+\u00b7\s+\d+ years old$/)
    await dobRow.getByRole('button', { name: 'Verify to edit' }).click()
    const dialog = page.getByRole('dialog', { name: 'Verify to edit' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('confirm your password before changing your date of birth')
    await expect(dialog.locator('.retrobar')).toContainText('account')

    // Client validation: both fields are required and the date must change.
    await dialog.getByRole('button', { name: 'Verify and save' }).click()
    await expect(dialog.getByText('Enter your password to continue.')).toBeVisible()
    await expect(dialog.getByText('Choose your date of birth.')).toBeVisible()
    await dialog.getByLabel('Your password').fill(PASSWORD)
    await dialog.getByLabel('Date of birth').fill('2003-08-14')
    await dialog.getByRole('button', { name: 'Verify and save' }).click()
    await expect(dialog.getByText('That is already your date of birth.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/date-of-birth')).toHaveLength(0)

    // The wrong password is refused by the API contract the fake mirrors: nothing changes.
    await dialog.getByLabel('Your password').fill('not-my-password')
    await dialog.getByLabel('Date of birth').fill('2004-02-29')
    await dialog.getByRole('button', { name: 'Verify and save' }).click()
    await expect(dialog.getByText('Password is incorrect.')).toBeVisible()
    expect(api.state.profile.dateOfBirth).toBe('2003-08-14')
    expect(api.state.profile.status).toBe('ACTIVE')

    // Correct password: the new date is saved and shown with its real age.
    await dialog.getByLabel('Your password').fill(PASSWORD)
    await dialog.getByRole('button', { name: 'Verify and save' }).click()
    await expect(toast(page, 'Date of birth updated.')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    const posts = api.calls.filter((call) => call.path === '/api/settings/date-of-birth')
    expect(posts).toHaveLength(2)
    expect(posts[0]?.body).toEqual({ password: 'not-my-password', dateOfBirth: '2004-02-29' })
    expect(posts[1]?.body).toEqual({ password: PASSWORD, dateOfBirth: '2004-02-29' })
    expect(api.state.profile.dateOfBirth).toBe('2004-02-29')
    await expect(dobRow.locator('small')).toHaveText(/^29 February 2004\s+\u00b7\s+\d+ years old$/)
    // The member stays signed in; no session was disturbed by the reauthentication.
    expect(api.calls.filter((call) => call.path === '/api/auth/logout')).toHaveLength(0)
  })

  test('deletes the account after password re-entry and a typed account ID, then returns home as an anonymous visitor', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/account')
    await expect(settingsSection(page)).toBeVisible()

    const deleteItem = settingsRow(page, 'Delete account')
    await expect(deleteItem.locator('small')).toHaveText(
      'Permanently remove your profile and connections.',
    )

    // Sign out from this device first: the session is revoked server-side and
    // the member pages close again.
    await page.getByRole('button', { name: 'Log out' }).click()
    await expect(page).toHaveURL(/\/login\?logged-out=1$/)
    expect(
      api.calls.filter((call) => call.path === '/api/auth/logout' && call.method === 'POST'),
    ).toHaveLength(1)
    await expect(page.locator('main.signup').getByRole('status')).toHaveText(
      'You have been logged out.',
    )
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/login$/)

    // Sign back in with the Account ID to reach account settings again.
    await page.getByLabel('Account ID').fill('Muddy#4Y22')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Log in' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await page.goto('/settings/account')
    await expect(settingsSection(page)).toBeVisible()

    await settingsRow(page, 'Delete account')
      .getByRole('button', { name: 'Delete account' })
      .click()
    const dialog = page.getByRole('dialog', { name: 'Delete account' })
    await expect(dialog).toBeVisible()
    // The dialog is explicit that deletion is permanent and immediate.
    await expect(dialog).toContainText('This cannot be undone.')

    // Nothing is sent until both the password and the typed Account ID are valid.
    await dialog.getByRole('button', { name: 'Delete account permanently' }).click()
    await expect(dialog.getByText('Enter your password to continue.')).toBeVisible()
    await expect(dialog.getByText('Type Muddy#4Y22 exactly to confirm.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/account/delete')).toHaveLength(0)

    // A half-typed confirmation is refused in the browser; no request goes out.
    await dialog.getByLabel('Your password').fill(PASSWORD)
    await dialog.getByLabel('Type Muddy#4Y22 to confirm').fill('Muddy#4')
    await dialog.getByRole('button', { name: 'Delete account permanently' }).click()
    await expect(dialog.getByText('Type Muddy#4Y22 exactly to confirm.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/account/delete')).toHaveLength(0)

    // The right Account ID with the wrong password: the server refuses and the account stays.
    await dialog.getByLabel('Your password').fill('WrongPassword1')
    await dialog.getByLabel('Type Muddy#4Y22 to confirm').fill('muddy#4y22')
    await dialog.getByLabel('Reason (optional)').fill('Taking a break')
    await dialog.getByRole('button', { name: 'Delete account permanently' }).click()
    await expect(dialog.getByText('Password is incorrect.')).toBeVisible()
    await expect(dialog).toBeVisible()
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible()

    // Correct password + typed ID (case-insensitive): one accepted request, then home.
    await dialog.getByLabel('Your password').fill(PASSWORD)
    await dialog.getByRole('button', { name: 'Delete account permanently' }).click()
    await expect(toast(page, 'Your account has been deleted.')).toBeVisible()
    await expect(page).toHaveURL((url) => url.pathname === '/')
    await expect(dialog).toHaveCount(0)

    const deleteCalls = api.calls.filter(
      (call) => call.path === '/api/settings/account/delete' && call.method === 'POST',
    )
    expect(deleteCalls).toHaveLength(2)
    expect(deleteCalls[1]?.body).toEqual({
      password: PASSWORD,
      confirmation: 'muddy#4y22',
      reason: 'Taking a break',
    })
    expect(api.state.deletion).toBeNull()
    expect(api.calls.some((call) => call.method === 'DELETE' && call.path === '/api/profile')).toBe(
      false,
    )
    // The session is gone: member pages close again.
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/login$/)
  })
})

// ---------------------------------------------------------------------------
// Security (24)
// ---------------------------------------------------------------------------

test.describe('security (24, P08.04)', () => {
  test('lists real sessions without invented locations, signs out one device, and changes the password after re-entry', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/security')
    await expect(settingsSection(page)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Security', exact: true })).toBeVisible()

    await expect(settingsRow(page, 'Password').locator('small').first()).toHaveText(
      'Last changed 22 days ago',
    )
    await expect(settingsRow(page, 'Security question').locator('small').first()).toHaveText(
      'What is your favorite food?',
    )
    await expect(settingsRow(page, 'Recovery codes').locator('small').first()).toHaveText(
      'Keep a backup in a private place.',
    )

    // Active sessions come from the server: device label, recorded location and real last use.
    await expect(page.getByRole('heading', { name: 'Active sessions' })).toBeVisible()
    const current = settingsRow(page, 'Windows \u00b7 Edge')
    await expect(current.locator('small').first()).toHaveText(
      'Dhaka, Bangladesh \u00b7 Current session',
    )
    await expect(current.locator('.badge')).toHaveText('Active')
    expect(await current.getByRole('button', { name: 'Sign out' }).count()).toBe(0)
    const android = settingsRow(page, 'Android \u00b7 Chrome')
    await expect(android.locator('small').first()).toHaveText('Dhaka, Bangladesh \u00b7 Yesterday')
    const iphone = settingsRow(page, 'iPhone \u00b7 Safari')
    // No location was recorded for this session, so only the real last-use time is shown.
    await expect(iphone.locator('small').first()).toHaveText('3 days ago')

    // Sign out one other device: a real DELETE for that session id, never a bulk revoke.
    await android.getByRole('button', { name: 'Sign out' }).click()
    await expect(toast(page, 'Android \u00b7 Chrome signed out.')).toBeVisible()
    const revokes = api.calls.filter(
      (call) => call.method === 'DELETE' && call.path.startsWith('/api/settings/sessions/'),
    )
    expect(revokes.map((call) => call.path)).toEqual([`/api/settings/sessions/${SESSION_ANDROID}`])
    expect(revokes[0]?.headers['x-gc-client']).toBe('web')
    expect(
      api.calls.filter((call) => call.path === '/api/settings/sessions/revoke-others'),
    ).toHaveLength(0)
    await expect(android).toHaveCount(0)
    await expect(current).toHaveCount(1)
    await expect(iphone).toHaveCount(1)

    // Change password: client validation first, then the API's password re-entry.
    await settingsRow(page, 'Password').getByRole('button', { name: 'Change password' }).click()
    const dialog = page.getByRole('dialog', { name: 'Change password' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Changing your password signs out every other device.')
    await dialog.getByLabel('Current password').fill(PASSWORD)
    await dialog.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await dialog.getByLabel('Confirm new password', { exact: true }).fill('DifferentPass2')
    await dialog.getByRole('button', { name: 'Change password' }).click()
    await expect(dialog.getByText('Passwords do not match.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/password')).toHaveLength(0)

    await dialog.getByLabel('Current password').fill('not-my-password')
    await dialog.getByLabel('Confirm new password', { exact: true }).fill(NEW_PASSWORD)
    await dialog.getByRole('button', { name: 'Change password' }).click()
    await expect(dialog.getByText('Password is incorrect.')).toBeVisible()
    expect(api.state.password).toBe(PASSWORD)

    await dialog.getByLabel('Current password').fill(PASSWORD)
    await dialog.getByRole('button', { name: 'Change password' }).click()
    await expect(toast(page, 'Password changed. 1 other session was signed out.')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    const changes = api.calls.filter(
      (call) => call.path === '/api/settings/password' && call.method === 'POST',
    )
    expect(changes.map((call) => call.body)).toEqual([
      { currentPassword: 'not-my-password', newPassword: NEW_PASSWORD },
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    ])
    expect(api.state.password).toBe(NEW_PASSWORD)

    // The password change signed out the remaining other device and refreshed the password meta line.
    await expect(iphone).toHaveCount(0)
    await expect(current).toHaveCount(1)
    await expect(settingsRow(page, 'Password').locator('small').first()).toHaveText(
      'Last changed today',
    )
    // The current device stays signed in and logged-out passwords never linger in the form.
    await expect(page).toHaveURL(/\/settings\/security$/)
  })

  test('updates the security answer and regenerates one-time recovery codes only after password re-entry', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/security')
    await expect(settingsSection(page)).toBeVisible()

    // Security answer.
    await settingsRow(page, 'Security question')
      .getByRole('button', { name: 'Update answer' })
      .click()
    const answerDialog = page.getByRole('dialog', { name: 'Update security answer' })
    await expect(answerDialog).toBeVisible()
    await expect(answerDialog.getByLabel('Security question')).toHaveValue(
      'What is your favorite food?',
    )
    await answerDialog.getByRole('button', { name: 'Update answer' }).click()
    await expect(answerDialog.getByText('Enter your password to continue.')).toBeVisible()
    await expect(answerDialog.getByText('Enter a new answer.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/recovery-answer')).toHaveLength(
      0,
    )

    await answerDialog.getByLabel('Your password').fill('not-my-password')
    await answerDialog.getByLabel('New answer').fill('Kacchi biryani')
    await answerDialog.getByRole('button', { name: 'Update answer' }).click()
    await expect(answerDialog.getByText('Password is incorrect.')).toBeVisible()

    await answerDialog.getByLabel('Your password').fill(PASSWORD)
    await answerDialog.getByRole('button', { name: 'Update answer' }).click()
    await expect(toast(page, 'Security answer updated.')).toBeVisible()
    await expect(answerDialog).toHaveCount(0)
    const answers = api.calls.filter(
      (call) => call.path === '/api/settings/recovery-answer' && call.method === 'POST',
    )
    expect(answers.map((call) => call.body)).toEqual([
      { password: 'not-my-password', answer: 'Kacchi biryani' },
      { password: PASSWORD, answer: 'Kacchi biryani' },
    ])

    // Recovery codes: new one-time codes are shown only after the password is confirmed.
    await settingsRow(page, 'Recovery codes')
      .getByRole('button', { name: 'Generate codes' })
      .click()
    const recoveryDialog = page.getByRole('dialog', { name: 'Generate new recovery codes' })
    await expect(recoveryDialog).toBeVisible()
    await recoveryDialog.getByRole('button', { name: 'Generate codes' }).click()
    await expect(recoveryDialog.getByText('Enter your password to continue.')).toBeVisible()
    expect(
      api.calls.filter((call) => call.path === '/api/auth/recovery-codes/regenerate'),
    ).toHaveLength(0)

    await recoveryDialog.getByLabel('Confirm your password').fill(PASSWORD)
    await recoveryDialog.getByRole('button', { name: 'Generate codes' }).click()
    await expect(toast(page, 'New recovery codes are ready.')).toBeVisible()
    const fresh = page.getByRole('dialog', { name: 'Your new recovery codes' })
    await expect(fresh).toBeVisible()
    await expect(fresh).toContainText('your previous codes no longer work')
    await expect(fresh.locator('.signup__codes-list li')).toHaveText(FRESH_CODES)
    const regenerated = api.calls.filter(
      (call) => call.path === '/api/auth/recovery-codes/regenerate' && call.method === 'POST',
    )
    expect(regenerated).toHaveLength(1)
    expect(regenerated[0]?.body).toEqual({ password: PASSWORD })
    expect(regenerated[0]?.headers['x-gc-client']).toBe('web')

    await fresh.getByRole('button', { name: 'I saved my codes' }).click()
    await expect(fresh).toHaveCount(0)
    // Nothing about the codes was written to device storage.
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).filter((key) => !['gc.theme', 'gc.motion'].includes(key)),
      ),
    ).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Member navigation and staged destinations (P08.05)
// ---------------------------------------------------------------------------

test.describe('member navigation and staged destinations (P08.05 / UI08)', () => {
  test('the rail keeps the prepared sections as staged controls and an account menu with live and prepared destinations', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/dashboard')
    await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()

    const rail = page.getByRole('navigation', { name: 'Member' })
    // Games shipped in Phase 17: its rail glyph is a real link to /games now,
    // with no staged control and no "not open yet" notice behind it.
    const railGames = rail.getByRole('link', { name: 'Games', exact: true })
    await expect(railGames).toHaveAttribute('href', '/games')
    await expect(railGames).not.toHaveAttribute('data-staged', /.+/)
    await expect(rail.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0)
    // Chats and Notifications shipped in Phase 16: both rail glyphs are real
    // links now, with no staged notice behind them.
    const railChats = rail.getByRole('link', { name: 'Chats', exact: true })
    await expect(railChats).toHaveAttribute('href', '/messages')
    await expect(railChats).not.toHaveAttribute('data-staged', /.+/)
    const railNotifications = rail.getByRole('link', { name: 'Notifications', exact: true })
    await expect(railNotifications).toHaveAttribute('href', '/notifications')
    await expect(railNotifications).not.toHaveAttribute('data-staged', /.+/)
    // Rooms shipped in Phase 12: the first rail glyph is a real link to the
    // chooser and still marks the dashboard as the current section.
    const railRooms = rail.getByRole('link', { name: 'Rooms', exact: true })
    await expect(railRooms).toHaveAttribute('href', '/rooms')
    await expect(railRooms).not.toHaveAttribute('data-staged', /.+/)
    await expect(railRooms).toHaveAttribute('aria-current', 'page')
    // Friends shipped in Phase 10: its rail glyph is a real link to /friends now.
    const railFriends = rail.getByRole('link', { name: 'Friends', exact: true })
    await expect(railFriends).toHaveAttribute('href', '/friends')
    await expect(railFriends).not.toHaveAttribute('data-staged', /.+/)

    await expect(page).toHaveURL(/\/dashboard$/)

    // The avatar is the account menu trigger and adds nothing to the resting page.
    const trigger = rail.getByRole('button', { name: 'Account menu' })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await trigger.click()
    await expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = page.getByRole('region', { name: 'Account' })
    await expect(menu.locator('.account-menu__who')).toContainText('Muddy#4Y22')

    // Built destinations are real links.
    await expect(menu.getByRole('link', { name: 'Your profile' })).toHaveAttribute(
      'href',
      `/profile/${MEMBER_REF}`,
    )
    await expect(menu.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    )
    await expect(menu.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    await expect(menu.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '/settings/privacy',
    )
    await expect(menu.getByRole('link', { name: 'Statistics' })).toHaveAttribute(
      'href',
      `/profile/${MEMBER_REF}#more-about`,
    )
    // Friends shipped in Phase 10: the menu entry is a real link now.
    await expect(menu.getByRole('link', { name: 'Friends', exact: true })).toHaveAttribute(
      'href',
      '/friends',
    )
    // Notifications shipped in Phase 16: the menu entry is a real link now.
    await expect(menu.getByRole('link', { name: 'Notifications', exact: true })).toHaveAttribute(
      'href',
      '/notifications',
    )
    await expect(menu.getByRole('button', { name: 'Notifications', exact: true })).toHaveCount(0)
    // Games shipped in Phase 17: the menu entry is a real link now.
    await expect(menu.getByRole('link', { name: 'Games', exact: true })).toHaveAttribute(
      'href',
      '/games',
    )
    await expect(menu.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0)
    await expect(menu.getByRole('button', { name: 'Log out' })).toBeVisible()
    await expect(menu.getByRole('link')).toHaveCount(8)

    // Escape closes the menu and hands focus back to the avatar.
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(trigger).toBeFocused()

    // A live destination navigates: Statistics opens the own "More about" section.
    await trigger.click()
    await page
      .getByRole('region', { name: 'Account' })
      .getByRole('link', { name: 'Statistics' })
      .click()
    await expect(page).toHaveURL(new RegExp(`/profile/${MEMBER_REF}#more-about$`))
    const more = page.locator('#more-about')
    await expect(more.getByRole('heading', { name: 'More about Muddy' })).toBeVisible()
    await expect(more).toBeInViewport()

    // Games opens from that menu straight to the public Games view. On the profile
    // page (Phase 09 ProfileShell) the account menu lives in the 92px header.
    await page.getByRole('button', { name: 'Account menu' }).click()
    const profileMenu = page.getByRole('region', { name: 'Account' })
    await expect(profileMenu.getByRole('link', { name: 'Games', exact: true })).toHaveAttribute(
      'href',
      '/games',
    )
    await expect(profileMenu.getByRole('button', { name: 'Games', exact: true })).toHaveCount(0)
    await profileMenu.getByRole('link', { name: 'Games', exact: true }).click()
    await expect(page).toHaveURL(/\/games$/)
    await expect(page.locator('.games-view[data-games-view="true"]')).toBeVisible()
    expect(api.calls.filter((call) => call.path === `/api/profiles/${MEMBER_REF}`)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Guest and anonymous restrictions
// ---------------------------------------------------------------------------

test.describe('guest and anonymous restrictions (P08.01 / P08.04)', () => {
  test('anonymous visitors are sent to /login from every member page and no member data is requested', async ({
    page,
  }) => {
    const api = await routeMemberApi(page, { role: 'anonymous' })
    for (const path of [
      '/dashboard',
      '/settings/profile',
      '/settings/privacy',
      `/profile/${NADIA_REF}`,
    ]) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.locator('main.signup')).toHaveAttribute('data-ready', 'true')
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
      await expect(page.locator('.profileCard, .dash, .settings-section')).toHaveCount(0)
    }
    // Only the session probe ran; no dashboard, profile or settings endpoint was touched.
    expect(api.calls.filter((call) => call.path !== '/api/auth/session')).toEqual([])
    expect(
      api.calls.every((call) => call.path === '/api/auth/session' && call.method === 'GET'),
    ).toBe(true)

    // Forcing a member endpoint anonymously is refused, exactly like the server guards.
    const read = await page.evaluate(async () => (await fetch('/api/dashboard')).status)
    expect(read).toBe(403)
  })

  test('guests get the signup prompt and the members-only panel, never member data; the API refuses their edits', async ({
    page,
  }) => {
    const api = await routeMemberApi(page, { role: 'guest' })

    await page.goto('/dashboard')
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
    await expect(prompt).toHaveCount(0)

    // The guest still sees no dashboard, only the honest members-only panel.
    const panel = page.locator('.member-status[data-ready="true"]')
    await expect(panel.getByRole('heading', { name: 'This page is for members' })).toBeVisible()
    await expect(panel).toContainText('Sign in to open your dashboard.')
    await expect(panel.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login')
    await expect(panel.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      '/signup',
    )
    await expect(page.locator('.dash, .settings-section')).toHaveCount(0)
    expect(
      api.calls.filter((call) => call.path === '/api/dashboard' || call.path === '/api/profile'),
    ).toEqual([])

    // Another member's profile and the settings forms stay closed to guests.
    await page.goto(`/profile/${NADIA_REF}`)
    await expect(page.getByRole('dialog', { name: 'Stay in touch' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('.member-status[data-ready="true"]')).toContainText(
      'Sign in to open member profiles.',
    )
    await expect(page.locator('.profileCard')).toHaveCount(0)
    await expect(page.getByText('Nadia')).toHaveCount(0)

    await page.goto('/settings/privacy')
    await expect(page.getByRole('dialog', { name: 'Stay in touch' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.member-status[data-ready="true"]')).toContainText(
      'Sign in to open privacy settings.',
    )
    await expect(page.getByRole('switch')).toHaveCount(0)
    expect(
      api.calls.filter(
        (call) => call.path.startsWith('/api/profiles/') || call.path.startsWith('/api/settings/'),
      ),
    ).toEqual([])

    // Forcing the member endpoints as a guest is refused and changes nothing.
    const forced = await page.evaluate(async () => {
      const read = await fetch('/api/profile', { credentials: 'same-origin' })
      const write = await fetch('/api/settings/privacy', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-gc-client': 'web' },
        credentials: 'same-origin',
        body: JSON.stringify({ discoverable: false }),
      })
      const body = (await write.json()) as { error?: { code?: string } }
      return { read: read.status, write: write.status, code: body.error?.code }
    })
    expect(forced).toEqual({ read: 403, write: 403, code: 'SIGNUP_REQUIRED' })
    expect(api.state.profile.settings.discoverable).toBe(true)
    expect(api.state.profile.settings.ageVisibility).toBe('HIDDEN')
  })
})

// ---------------------------------------------------------------------------
// Mobile layouts
// ---------------------------------------------------------------------------

test.describe('mobile (P08.01 / UI08)', () => {
  test.use({ viewport: MOBILE })

  test('the rail collapses into the header menu and the drawer reaches the live member pages', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/dashboard')
    await expect(page.locator('.dash[data-ready="true"]')).toBeVisible()

    // No rail on small screens: the header offers the theme switcher and the menu button.
    await expect(page.locator('.rail')).toBeHidden()
    const menuButton = page.getByRole('button', { name: 'Open menu' })
    await expect(menuButton).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Change theme. Current theme: Crimson Night' }),
    ).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)

    await menuButton.click()
    const drawer = page.getByRole('dialog', { name: 'Menu' })
    await expect(drawer).toBeVisible()
    // Live member pages first, then the prepared sections.
    await expect(drawer.getByRole('link', { name: 'Dashboard' })).toHaveAttribute(
      'href',
      '/dashboard',
    )
    await expect(drawer.getByRole('link', { name: 'Your profile' })).toHaveAttribute(
      'href',
      `/profile/${MEMBER_REF}`,
    )
    await expect(drawer.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings/profile',
    )
    // Rooms shipped in Phase 12: the drawer entry is a real link now.
    await expect(drawer.getByRole('link', { name: 'Rooms', exact: true })).toHaveAttribute(
      'href',
      '/rooms',
    )
    expect(await drawer.getByRole('button', { name: 'Rooms', exact: true }).count()).toBe(0)
    // Friends shipped in Phase 10: the drawer entry is a real link now.
    await expect(drawer.getByRole('link', { name: 'Friends', exact: true })).toHaveAttribute(
      'href',
      '/friends',
    )

    await drawer.getByRole('link', { name: 'Settings' }).click()
    await expect(page).toHaveURL(/\/settings\/profile$/)
    await expect(drawer).toHaveCount(0)
    await expect(settingsSection(page)).toBeVisible()

    // The drawer reaches the other live sections too.
    await page.getByRole('button', { name: 'Open menu' }).click()
    await page
      .getByRole('dialog', { name: 'Menu' })
      .getByRole('link', { name: 'Your profile' })
      .click()
    await expect(page).toHaveURL(new RegExp(`/profile/${MEMBER_REF}$`))
    await expect(
      page
        .locator('.profileCard[data-ready="true"]')
        .getByRole('heading', { name: 'Muddy', exact: true }),
    ).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/auth/logout')).toHaveLength(0)
  })

  test('settings tabs scroll horizontally and the edit form, gallery and profile card stay usable', async ({
    page,
  }) => {
    const api = await routeMemberApi(page)
    await page.goto('/settings/profile')
    await expect(settingsSection(page)).toBeVisible()

    // The six-link settings list becomes one horizontal scrollable tab row.
    const tabs = page.getByRole('navigation', { name: 'Settings sections' })
    await expect(tabs).toBeVisible()
    await expect(tabs).toHaveCSS('flex-direction', 'row')
    await expect(tabs.getByRole('link')).toHaveText([
      'Edit profile',
      'Interests & hobbies',
      'Appearance',
      'Account',
      'Privacy',
      'Security',
    ])
    await expect(tabs.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(page.locator('.rail')).toBeHidden()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)

    // Editing works at phone width: validation, save and the request payload.
    const nickname = page.locator('#profile-nickname')
    await nickname.fill('')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(
      page.locator('.settings-form').getByText('Enter a nickname or name.'),
    ).toBeVisible()
    await nickname.fill('Muddy2')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Profile updated.')).toBeVisible()
    const patches = api.calls.filter(
      (call) => call.path === '/api/profile' && call.method === 'PATCH',
    )
    expect(patches).toHaveLength(1)
    expect(patches[0]?.body).toMatchObject({ nickname: 'Muddy2' })
    expect(Object.keys(patches[0]?.body ?? {})).not.toContain('tag')

    // The avatar gallery is usable at phone width: 16 picks, choose and save.
    await page.getByRole('button', { name: 'Change avatar' }).click()
    const gallery = page.locator('.gallery[data-ready="true"]')
    await expect(gallery).toBeVisible()
    await expect(gallery.getByRole('button', { name: /^Avatar \d+$/ })).toHaveCount(16)
    await gallery.getByRole('button', { name: 'Avatar 2', exact: true }).click()
    await gallery.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(toast(page, 'Avatar updated.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/profile/avatar')).toHaveLength(1)
    expect(api.state.profile.avatarKey).toBe('av-02')

    // Appearance and privacy stay usable at phone width as well.
    await page.goto('/settings/appearance')
    await expect(settingsSection(page)).toBeVisible()
    await expect(
      page
        .locator('.collection-panel')
        .filter({ hasText: 'Crimson Samurai' })
        .getByRole('switch', { name: 'Effects' }),
    ).toBeVisible()
    await page.goto('/settings/privacy')
    await expect(settingsSection(page)).toBeVisible()
    await page.getByRole('switch', { name: 'Online status' }).click()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(toast(page, 'Privacy settings saved.')).toBeVisible()
    expect(api.calls.filter((call) => call.path === '/api/settings/privacy')[0]?.body).toEqual({
      showPresence: false,
    })

    // Own profile at phone width uses the compact top bar instead of the rail header.
    await page.goto(`/profile/${MEMBER_REF}`)
    const card = page.locator('.profileCard[data-ready="true"]')
    await expect(card.getByRole('heading', { name: 'Muddy2', exact: true })).toBeVisible()
    await expect(card.locator('.av')).toHaveAttribute('data-avatar', 'av-02')
    await expect(page.locator('.profile-head')).toBeHidden()
    const bar = page.locator('.profile-mobile-bar')
    await expect(bar).toBeVisible()
    await expect(bar.getByRole('link', { name: 'Go back' })).toHaveAttribute('href', '/dashboard')
    await expect(card.getByRole('button', { name: 'Copy account ID Muddy2#4Y22' })).toBeVisible()
    // Phone layout: the mutual-friends row and the "More about" toggle sit below the card.
    await expect(page.locator('.profile-extra')).toBeVisible()
    await page.getByRole('button', { name: 'More about Muddy2' }).click()
    await expect(page.locator('#more-about')).toBeVisible()
    // The top-bar menu opens the same member drawer.
    await bar.getByRole('button', { name: 'Open menu' }).click()
    const drawer = page.getByRole('dialog', { name: 'Menu' })
    await expect(drawer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
  })
})
