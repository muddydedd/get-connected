/**
 * Phase 08 acceptance suite: dashboard, profile and account settings
 * (P08.01-P08.05).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The built apps/api/dist/server.js is started as a child
 * process on a free loopback port; the development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createPrismaClient,
  socialRepository,
  verifySecret,
  type PrismaClient,
} from '@getconnected/db'
import {
  normalizeRecoveryAnswer,
  parseServerEnv,
  registerResponseSchema,
  type RegisterResponse,
} from '@getconnected/contracts'
import { createIsolatedDatabase, repoRoot, type IsolatedDatabase } from './helpers/test-db.js'
import { withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

const WEB_ORIGIN = 'http://localhost:8080'
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
let apiOutput = ''

interface ApiResult<T = Record<string, unknown>> {
  status: number
  text: string
  body: T
  cookies: string[]
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((done) => probe.close(() => done()))
  return port
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(1500) })
    } catch (error) {
      lastError = error
      await new Promise((sleep) => setTimeout(sleep, 150))
    }
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  return new Promise((done) => {
    if (!child || child.exitCode !== null) return done()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      done()
    })
    child.kill()
  })
}

function cookiePair(cookies: string[], name: string): string | undefined {
  for (const raw of cookies) {
    const first = raw.split(';')[0] ?? ''
    if (first.startsWith(`${name}=`)) return first
  }
  return undefined
}

async function api<T = Record<string, unknown>>(
  method: string,
  path: string,
  options: { cookie?: string; body?: unknown; csrf?: boolean; userAgent?: string } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {}
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (options.cookie) headers.cookie = options.cookie
  if (options.userAgent) headers['user-agent'] = options.userAgent
  if (options.csrf !== false && method !== 'GET') {
    headers.origin = WEB_ORIGIN
    headers['x-gc-client'] = 'web'
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })
  const text = await response.text()
  let body: unknown
  try {
    body = text.length > 0 ? JSON.parse(text) : null
  } catch {
    body = null
  }
  return {
    status: response.status,
    text,
    body: body as T,
    cookies: response.headers.getSetCookie(),
  }
}

const unique = (): string => Math.random().toString(36).slice(2, 8).toUpperCase()

interface Member {
  publicRef: string
  tag: string
  handle: string
  nickname: string
  password: string
  recoveryAnswer: string
  cookie: string
  userId: string
}

async function createMember(
  nickname: string,
  overrides: Partial<{ password: string; recoveryAnswer: string; gender: 'MALE' | 'FEMALE' }> = {},
): Promise<Member> {
  const password = overrides.password ?? `MuddyPass1${unique()}`
  const recoveryAnswer = overrides.recoveryAnswer ?? 'Biryani'
  const registered = await api<RegisterResponse>('POST', '/api/auth/register', {
    body: withVerificationTicket(
      {
        nickname,
        password,
        gender: overrides.gender ?? 'MALE',
        dateOfBirth: '2003-08-14',
        universitySlug: 'north-south-university',
        major: { kind: 'catalog', slug: 'cse' },
        interests: ['gaming', 'music', 'anime'],
        hobbies: ['#Gardening', '#Chess'],
        recoveryAnswer,
        acceptedTerms: true,
      },
      baseEnv.APP_SECRET,
    ),
  })
  expect(registered.status, registered.text).toBe(201)
  const parsed = registerResponseSchema.parse(registered.body)
  const row = await prisma.user.findUniqueOrThrow({
    where: { publicRef: parsed.account.publicRef },
  })
  const login = await loginAs(parsed.account.handle, password, EDGE_UA)
  return {
    publicRef: parsed.account.publicRef,
    tag: parsed.account.tag,
    handle: parsed.account.handle,
    nickname,
    password,
    recoveryAnswer,
    cookie: login.cookie,
    userId: row.id,
  }
}

async function loginAs(
  handle: string,
  password: string,
  userAgent: string,
): Promise<{ cookie: string; status: number }> {
  const login = await api('POST', '/api/auth/login', {
    body: { handle, password, rememberMe: false },
    userAgent,
  })
  const cookie = cookiePair(login.cookies, 'gc_session') ?? ''
  return { cookie, status: login.status }
}

beforeAll(async () => {
  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 8 })
  const migrate = database.migrate()
  if (migrate.status !== 0) throw new Error(`migrate deploy failed:\n${migrate.output}`)
  const seed = database.seedCli()
  if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)

  const apiPort = await freePort()
  apiProcess = spawn(process.execPath, ['dist/server.js'], {
    cwd: resolve(repoRoot, 'apps/api'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN,
    },
    stdio: 'pipe',
  })
  apiProcess.stdout?.on('data', (chunk: Buffer) => {
    apiOutput += chunk.toString('utf8')
  })
  apiProcess.stderr?.on('data', (chunk: Buffer) => {
    apiOutput += chunk.toString('utf8')
  })
  baseUrl = `http://127.0.0.1:${apiPort}`
  const live = await waitForHttp(`${baseUrl}/api/health/live`)
  if (live.status !== 200) throw new Error(`API did not start (HTTP ${live.status})`)
}, 180_000)

afterAll(async () => {
  await stopChild(apiProcess)
  if (prisma) await prisma.$disconnect()
  if (database) await database.drop()
})

// ---------------------------------------------------------------------------

describe('profile visibility between two members (P08.01, P08.02)', () => {
  let open: Member
  let privateMember: Member
  let hiddenMember: Member

  beforeAll(async () => {
    open = await createMember(`Open ${unique()}`, { recoveryAnswer: 'Kacchi' })
    privateMember = await createMember(`Private ${unique()}`, { recoveryAnswer: 'Pizza' })
    hiddenMember = await createMember(`Hidden ${unique()}`, { recoveryAnswer: 'Sushi' })

    // privateMember: hides age, presence and common interests.
    const privacy = await api('PATCH', '/api/settings/privacy', {
      cookie: privateMember.cookie,
      body: { ageVisibility: 'HIDDEN', showPresence: false, shareCommonInterests: false },
    })
    expect(privacy.status, privacy.text).toBe(200)
    // hiddenMember: opts out of profile discovery.
    const hidden = await api('PATCH', '/api/settings/privacy', {
      cookie: hiddenMember.cookie,
      body: { discoverable: false },
    })
    expect(hidden.status, hidden.text).toBe(200)
    // open: shares age, presence and common interests.
    const shown = await api('PATCH', '/api/settings/privacy', {
      cookie: open.cookie,
      body: {
        ageVisibility: 'SHOWN',
        discoverable: true,
        showPresence: true,
        shareCommonInterests: true,
      },
    })
    expect(shown.status, shown.text).toBe(200)
  })

  it('projects different public DTOs for members with different privacy settings', async () => {
    // open views privateMember: compact profile is there, age/presence/common interests are not.
    const seen = await api<{
      profile: Record<string, unknown>
      details: Record<string, unknown> | null
      isSelf: boolean
      detailsVisible: boolean
    }>('GET', `/api/profiles/${privateMember.publicRef}`, { cookie: open.cookie })
    expect(seen.status, seen.text).toBe(200)
    expect(seen.body.isSelf).toBe(false)
    expect(seen.body.detailsVisible).toBe(true)
    expect(seen.body.profile.presence).toBeNull()
    expect(seen.body.profile.universityShortName).toBe('NSU')
    expect(seen.body.profile.departmentName).toBe('Computer Science and Engineering')
    expect(seen.body.details?.age).toBeNull()
    expect(seen.body.details?.commonInterests).toBeNull()
    expect(seen.body.details?.connections).toBe(0)
    expect(seen.body.details?.mutualFriends).toBe(0)
    for (const forbidden of [
      'dateOfBirth',
      'passwordHash',
      'foodAnswerHash',
      'recoveryCode',
      'argon2',
      '2003-08-14',
      'deletionRequestedAt',
      'passwordChangedAt',
      'userId',
      'settings',
      'theme',
      '"id"',
    ]) {
      expect(seen.text, `public view leaked ${forbidden}`).not.toContain(forbidden)
    }
    // No internal ids leak through the response.
    expect(seen.text).not.toContain(privateMember.userId)
    expect(seen.text).not.toContain(open.userId)

    // privateMember views open: presence is shared, age is shown, common interests listed.
    const reverse = await api<{
      profile: Record<string, unknown>
      details: Record<string, unknown>
    }>('GET', `/api/profiles/${open.publicRef}`, { cookie: privateMember.cookie })
    expect(reverse.status, reverse.text).toBe(200)
    expect(reverse.body.profile.presence).toBe('ONLINE')
    expect(reverse.body.details.age).toBe(23)
    expect(reverse.body.details.commonInterests).toEqual(['Gaming', 'Music', 'Anime'])

    // Self view: tagged isSelf, never carries private settings in the public profile object.
    const own = await api<{ profile: Record<string, unknown>; isSelf: boolean }>(
      'GET',
      `/api/profiles/${open.publicRef}`,
      { cookie: open.cookie },
    )
    expect(own.status, own.text).toBe(200)
    expect(own.body.isSelf).toBe(true)
    expect(own.body.profile).not.toHaveProperty('dateOfBirth')
    expect(own.body.profile).not.toHaveProperty('settings')

    // The full self DTO (with DOB and settings) is only on the owner-only endpoint.
    const self = await api<{
      profile: { dateOfBirth: string; tag: string; settings: Record<string, unknown> }
    }>('GET', '/api/profile', { cookie: open.cookie })
    expect(self.status, self.text).toBe(200)
    expect(self.body.profile.dateOfBirth).toBe('2003-08-14')
    expect(self.body.profile.tag).toBe(open.tag)
    expect(self.body.profile.settings).toMatchObject({
      ageVisibility: 'SHOWN',
      showPresence: true,
      shareCommonInterests: true,
    })
  })

  it('resolves the opaque reference and the URL-encoded handle, and hides non-discoverable profiles', async () => {
    const decoded = encodeURIComponent(privateMember.handle)
    const byHandle = await api<{
      profile: { publicRef: string; nickname: string }
      isSelf: boolean
    }>('GET', `/api/profiles/${decoded}`, { cookie: open.cookie })
    expect(byHandle.status, byHandle.text).toBe(200)
    expect(byHandle.body.profile.publicRef).toBe(privateMember.publicRef)
    expect(byHandle.body.profile.nickname).toBe(privateMember.nickname)

    // Case-insensitive handle lookup.
    const lower = await api(
      'GET',
      `/api/profiles/${encodeURIComponent(privateMember.handle.toLowerCase())}`,
      {
        cookie: open.cookie,
      },
    )
    expect(lower.status).toBe(200)

    // A stale nickname with the right tag misses.
    const stale = await api(
      'GET',
      `/api/profiles/${encodeURIComponent(`Nobody#${privateMember.tag}`)}`,
      {
        cookie: open.cookie,
      },
    )
    expect(stale.status).toBe(404)

    // Not discoverable: another member gets a plain 404, the owner still sees herself.
    const blocked = await api('GET', `/api/profiles/${hiddenMember.publicRef}`, {
      cookie: open.cookie,
    })
    expect(blocked.status).toBe(404)
    const ownHidden = await api<{ profile: { publicRef: string }; isSelf: boolean }>(
      'GET',
      `/api/profiles/${hiddenMember.publicRef}`,
      { cookie: hiddenMember.cookie },
    )
    expect(ownHidden.status, ownHidden.text).toBe(200)
    expect(ownHidden.body.isSelf).toBe(true)
  })

  it('restricts profile reads and every edit/settings endpoint to signed-in members', async () => {
    const anonymous = await api('GET', `/api/profiles/${open.publicRef}`)
    expect(anonymous.status).toBe(403)
    expect((anonymous.body as { error: { code: string } }).error.code).toBe('SIGNUP_REQUIRED')

    const guestCreate = await api('POST', '/api/auth/guest', {
      body: { nickname: `Guest${unique().slice(0, 3)}` },
    })
    expect(guestCreate.status, guestCreate.text).toBe(200)
    const guestCookie = cookiePair(guestCreate.cookies, 'gc_guest') ?? ''
    expect(guestCookie).not.toBe('')

    const guestProfile = await api('GET', `/api/profiles/${open.publicRef}`, {
      cookie: guestCookie,
    })
    expect(guestProfile.status).toBe(403)
    expect((guestProfile.body as { error: { code: string } }).error.code).toBe('SIGNUP_REQUIRED')

    for (const [method, path, body] of [
      ['GET', '/api/dashboard', undefined],
      ['GET', '/api/profile', undefined],
      [
        'PATCH',
        '/api/profile',
        {
          nickname: 'Hacker',
          gender: 'MALE',
          bio: null,
          universitySlug: 'north-south-university',
          major: { kind: 'catalog', slug: 'cse' },
        },
      ],
      ['PUT', '/api/profile/avatar', { avatarKey: 'av-02' }],
      ['PUT', '/api/profile/interests', { interests: ['gaming'], hobbies: [] }],
      ['PATCH', '/api/settings/privacy', { discoverable: true }],
      ['PATCH', '/api/settings/appearance', { theme: 'PURE_LIGHT' }],
      ['GET', '/api/settings/security', undefined],
      ['POST', '/api/settings/sessions/revoke-others', undefined],
      ['POST', '/api/settings/account/deletion', { password: 'x' }],
    ] as const) {
      const asGuest = await api(method, path, { cookie: guestCookie, body })
      expect(asGuest.status, `guest ${method} ${path}`).toBe(403)
      expect(
        (asGuest.body as { error: { code: string } }).error.code,
        `guest ${method} ${path}`,
      ).toBe('SIGNUP_REQUIRED')
      const asAnon = await api(method, path, { body })
      expect(asAnon.status, `anonymous ${method} ${path}`).toBe(403)
    }

    // State-changing calls without the CSRF header are rejected even for a member.
    const noCsrf = await api('PATCH', '/api/settings/privacy', {
      cookie: open.cookie,
      body: { discoverable: false },
      csrf: false,
    })
    expect(noCsrf.status).toBe(403)
    expect(apiOutput).not.toContain(open.password)
  })

  it('rejects attempts to edit someone else or smuggle private fields', async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: open.userId } })

    // The target is chosen by the server session, so a body can never redirect it:
    // extra ownership fields are rejected outright.
    const smuggled = await api('PATCH', '/api/profile', {
      cookie: privateMember.cookie,
      body: {
        nickname: 'Taken Over',
        gender: 'MALE',
        bio: 'mine now',
        universitySlug: 'north-south-university',
        major: { kind: 'catalog', slug: 'cse' },
        userId: open.userId,
        publicRef: open.publicRef,
      },
    })
    expect(smuggled.status).toBe(400)
    expect((smuggled.body as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR')

    // The tag is never editable through a profile update.
    const tagEdit = await api('PATCH', '/api/profile', {
      cookie: privateMember.cookie,
      body: {
        nickname: 'New Name',
        gender: 'MALE',
        bio: null,
        universitySlug: 'north-south-university',
        major: { kind: 'catalog', slug: 'cse' },
        tag: 'ZZZZ',
      },
    })
    expect(tagEdit.status).toBe(400)

    // Avatar ids outside the allowlist are refused.
    for (const avatarKey of ['av-17', 'av-00', '../sword', 'https://cdn.test/a.png']) {
      const bad = await api('PUT', '/api/profile/avatar', {
        cookie: privateMember.cookie,
        body: { avatarKey },
      })
      expect(bad.status, avatarKey).toBe(400)
    }

    // Inactive/unknown interests and malformed hobby tags are refused.
    const badInterests = await api('PUT', '/api/profile/interests', {
      cookie: privateMember.cookie,
      body: { interests: ['not-a-real-interest'], hobbies: [] },
    })
    expect(badInterests.status).toBe(400)
    const badHobbies = await api('PUT', '/api/profile/interests', {
      cookie: privateMember.cookie,
      body: { interests: ['gaming'], hobbies: ['two words'] },
    })
    expect(badHobbies.status).toBe(400)

    // A member cannot revoke a session she does not own.
    const openSession = await prisma.session.findFirstOrThrow({
      where: { userId: open.userId, revokedAt: null },
    })
    const foreign = await api('DELETE', `/api/settings/sessions/${openSession.id}`, {
      cookie: privateMember.cookie,
    })
    expect(foreign.status).toBe(404)
    expect(
      (await prisma.session.findUniqueOrThrow({ where: { id: openSession.id } })).revokedAt,
    ).toBeNull()

    // Nothing about `open` changed.
    const after = await prisma.user.findUniqueOrThrow({
      where: { id: open.userId },
      include: { profile: true },
    })
    expect(after.nickname).toBe(before.nickname)
    expect(after.tag).toBe(before.tag)
    expect(after.profile?.avatarKey).toBe('av-01')
  })
})

describe('editing the own profile, interests and appearance (P08.03, P08.04)', () => {
  let member: Member

  beforeAll(async () => {
    member = await createMember(`Editor ${unique()}`, { recoveryAnswer: 'Khichuri' })
  })

  it('updates profile fields, keeps the tag and persists across a fresh login', async () => {
    const updated = await api<{ profile: Record<string, unknown> }>('PATCH', '/api/profile', {
      cookie: member.cookie,
      body: {
        nickname: 'Muddy',
        gender: 'MALE',
        bio: '  Chess after class?\nAlways up for a game.  ',
        universitySlug: 'north-south-university',
        major: { kind: 'custom', name: 'Quantum Computing' },
      },
    })
    expect(updated.status, updated.text).toBe(200)
    expect(updated.body.profile).toMatchObject({
      nickname: 'Muddy',
      tag: member.tag,
      bio: 'Chess after class?\nAlways up for a game.',
      gender: 'MALE',
      universityShortName: 'NSU',
      departmentName: 'Quantum Computing',
    })
    expect(updated.body.profile).not.toHaveProperty('userId')
    expect(updated.body.profile).not.toHaveProperty('passwordHash')

    const avatar = await api<{ profile: { avatarKey: string; tag: string } }>(
      'PUT',
      '/api/profile/avatar',
      {
        cookie: member.cookie,
        body: { avatarKey: 'av-07' },
      },
    )
    expect(avatar.status, avatar.text).toBe(200)
    expect(avatar.body.profile.avatarKey).toBe('av-07')
    expect(avatar.body.profile.tag).toBe(member.tag)

    // A fresh login on another device (new user agent) sees the saved data.
    const newHandle = `Muddy#${member.tag}`
    const second = await loginAs(newHandle, member.password, ANDROID_UA)
    expect(second.status).toBe(200)
    const fresh = await api<{ profile: Record<string, unknown> }>('GET', '/api/profile', {
      cookie: second.cookie,
    })
    expect(fresh.status, fresh.text).toBe(200)
    expect(fresh.body.profile).toMatchObject({
      nickname: 'Muddy',
      tag: member.tag,
      avatarKey: 'av-07',
      bio: 'Chess after class?\nAlways up for a game.',
      departmentName: 'Quantum Computing',
    })
    expect(JSON.stringify(fresh.body)).not.toContain(member.password)
    // The old handle no longer signs in; the tag stayed with the account.
    const oldHandle = await api('POST', '/api/auth/login', {
      body: { handle: member.handle, password: member.password, rememberMe: false },
      userAgent: EDGE_UA,
    })
    expect(oldHandle.status).toBe(401)
  })

  it('replaces interests and hobbies as the matching source of truth', async () => {
    const options = await api<{
      interests: Array<{ slug: string; label: string }>
      popularHobbies: Array<{ slug: string; label: string; tag: string }>
    }>('GET', '/api/profile/options', { cookie: member.cookie })
    expect(options.status, options.text).toBe(200)
    expect(options.body.interests.map((row) => row.slug)).toEqual(
      expect.arrayContaining(['gaming', 'music', 'anime', 'art', 'ai', 'travel']),
    )
    expect(options.body.popularHobbies.length).toBeGreaterThan(0)
    for (const hobby of options.body.popularHobbies) {
      expect(hobby.tag.startsWith('#')).toBe(true)
    }

    const saved = await api<{ profile: { interests: string[]; hobbies: string[] } }>(
      'PUT',
      '/api/profile/interests',
      {
        cookie: member.cookie,
        body: {
          interests: ['art', 'ai', 'travel', 'art'],
          hobbies: ['#Coding', 'coding', '#Cricket net'],
        },
      },
    )
    // "Cricket net" has a space: invalid. Send a valid payload next.
    expect(saved.status).toBe(400)

    const valid = await api<{ profile: { interests: string[]; hobbies: string[] } }>(
      'PUT',
      '/api/profile/interests',
      {
        cookie: member.cookie,
        body: {
          interests: ['art', 'ai', 'travel', 'art'],
          hobbies: ['#Coding', 'coding', '#Sketching'],
        },
      },
    )
    expect(valid.status, valid.text).toBe(200)
    expect(valid.body.profile.interests).toEqual(['Art', 'AI', 'Travel'])
    expect(valid.body.profile.hobbies).toEqual(['#Coding', '#Sketching'])

    // The join tables are the single source of truth.
    const rows = await prisma.userInterest.findMany({
      where: { userId: member.userId },
      select: { interest: { select: { slug: true } } },
    })
    expect(rows.map((row) => row.interest.slug).sort()).toEqual(['ai', 'art', 'travel'])
    const hobbies = await prisma.userHobby.findMany({
      where: { userId: member.userId },
      select: { hobby: { select: { slug: true, label: true, isSuggested: true } } },
    })
    expect(hobbies.map((row) => row.hobby.label).sort()).toEqual(['#Coding', '#Sketching'])
    // Suggested catalog rows keep their catalog label; typed-only hobbies are stored with the tag.
    expect(new Set(hobbies.map((row) => row.hobby.slug)).size).toBe(2)

    // A public projection reads the new interests straight from the same rows.
    const other = await createMember(`Viewer ${unique()}`)
    const view = await api<{ profile: { interests: string[] } }>(
      'GET',
      `/api/profiles/${member.publicRef}`,
      { cookie: other.cookie },
    )
    expect(view.status, view.text).toBe(200)
    expect(view.body.profile.interests).toEqual(['Art', 'AI', 'Travel'])

    // Clearing everything is allowed and leaves no stale join rows.
    const cleared = await api<{ profile: { interests: string[]; hobbies: string[] } }>(
      'PUT',
      '/api/profile/interests',
      { cookie: member.cookie, body: { interests: [], hobbies: [] } },
    )
    expect(cleared.status, cleared.text).toBe(200)
    expect(cleared.body.profile.interests).toEqual([])
    expect(cleared.body.profile.hobbies).toEqual([])
    expect(await prisma.userInterest.count({ where: { userId: member.userId } })).toBe(0)
    expect(await prisma.userHobby.count({ where: { userId: member.userId } })).toBe(0)
  })

  it('syncs appearance and privacy settings to every device on next login', async () => {
    const appearance = await api<{ settings: Record<string, unknown> }>(
      'PATCH',
      '/api/settings/appearance',
      {
        cookie: member.cookie,
        body: {
          theme: 'PURE_LIGHT',
          profileCollection: 'CRIMSON_SAMURAI',
          reduceMotion: true,
          effectsEnabled: false,
        },
      },
    )
    expect(appearance.status, appearance.text).toBe(200)
    expect(appearance.body.settings).toMatchObject({
      theme: 'PURE_LIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      reduceMotion: true,
      effectsEnabled: false,
      ageVisibility: 'HIDDEN',
      discoverable: true,
    })

    const privacy = await api<{ settings: Record<string, unknown> }>(
      'PATCH',
      '/api/settings/privacy',
      {
        cookie: member.cookie,
        body: {
          ageVisibility: 'SHOWN',
          discoverable: false,
          showPresence: false,
          shareCommonInterests: true,
        },
      },
    )
    expect(privacy.status, privacy.text).toBe(200)
    expect(privacy.body.settings).toMatchObject({
      theme: 'PURE_LIGHT',
      ageVisibility: 'SHOWN',
      discoverable: false,
      showPresence: false,
      shareCommonInterests: true,
    })

    // Invalid patches never touch the stored settings.
    for (const body of [{}, { theme: 'NEON' }, { hovered: true }, { discoverable: 'yes' }]) {
      const bad = await api('PATCH', '/api/settings/appearance', { cookie: member.cookie, body })
      expect(bad.status, JSON.stringify(body)).toBe(400)
    }
    for (const body of [{}, { ageVisibility: 'MAYBE' }, { theme: 'PURE_LIGHT' }]) {
      const bad = await api('PATCH', '/api/settings/privacy', { cookie: member.cookie, body })
      expect(bad.status, JSON.stringify(body)).toBe(400)
    }

    // Another device logging in reads the account-stored values, not its local defaults.
    const other = await loginAs(`Muddy#${member.tag}`, member.password, ANDROID_UA)
    const fresh = await api<{
      profile: { settings: Record<string, unknown>; profileCollection: string }
    }>('GET', '/api/profile', { cookie: other.cookie })
    expect(fresh.status, fresh.text).toBe(200)
    expect(fresh.body.profile.settings).toMatchObject({
      theme: 'PURE_LIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      reduceMotion: true,
      effectsEnabled: false,
      ageVisibility: 'SHOWN',
      discoverable: false,
      showPresence: false,
      shareCommonInterests: true,
    })
    // Collection and effects are also honoured by the public projection.
    expect(fresh.body.profile.profileCollection).toBe('CRIMSON_SAMURAI')
  })
})

describe('sessions, password, recovery answer, date of birth and deletion (P08.04)', () => {
  let member: Member
  let secondCookie: string

  beforeAll(async () => {
    member = await createMember(`Secure ${unique()}`, { recoveryAnswer: 'Polao' })
    const second = await loginAs(member.handle, member.password, ANDROID_UA)
    expect(second.status).toBe(200)
    secondCookie = second.cookie
  })

  it('lists active sessions with honest device labels and revokes only owned sessions', async () => {
    const security = await api<{
      security: {
        passwordChangedAt: string | null
        recoveryQuestion: string
        hasRecoveryAnswer: boolean
        unusedRecoveryCodes: number
      }
      sessions: Array<{ id: string; deviceLabel: string; isCurrent: boolean }>
    }>('GET', '/api/settings/security', { cookie: member.cookie })
    expect(security.status, security.text).toBe(200)
    expect(security.body.security).toMatchObject({
      passwordChangedAt: null,
      recoveryQuestion: 'What is your favorite food?',
      hasRecoveryAnswer: true,
      unusedRecoveryCodes: 8,
    })
    expect(security.body.sessions).toHaveLength(2)
    const current = security.body.sessions.filter((row) => row.isCurrent)
    expect(current).toHaveLength(1)
    expect(current[0]?.deviceLabel).toBe('Windows · Edge')
    const other = security.body.sessions.find((row) => !row.isCurrent)
    expect(other?.deviceLabel).toBe('Android · Chrome')
    expect(JSON.stringify(security.body)).not.toContain('Dhaka')
    expect(security.body.sessions[0]?.isCurrent).toBe(true)

    // Revoke one specific other session; the current one keeps working.
    const one = await api<{
      revoked: boolean
      sessions: Array<{ id: string; isCurrent: boolean }>
    }>('DELETE', `/api/settings/sessions/${other?.id}`, { cookie: member.cookie })
    expect(one.status, one.text).toBe(200)
    expect(one.body.revoked).toBe(true)
    expect(one.body.sessions).toHaveLength(1)
    expect(one.body.sessions[0]?.isCurrent).toBe(true)

    const dead = await api('GET', '/api/profile', { cookie: secondCookie })
    expect(dead.status).toBe(403)
    expect((dead.body as { error: { code: string } }).error.code).toBe('SIGNUP_REQUIRED')
    const alive = await api('GET', '/api/profile', { cookie: member.cookie })
    expect(alive.status).toBe(200)

    // The current session cannot be revoked through the session endpoint.
    const selfRevoke = await api('DELETE', `/api/settings/sessions/${current[0]?.id}`, {
      cookie: member.cookie,
    })
    expect(selfRevoke.status).toBe(409)
    expect((selfRevoke.body as { error: { code: string } }).error.code).toBe('CONFLICT')

    // Unknown ids are a plain 404; malformed ids too.
    const missing = await api(
      'DELETE',
      '/api/settings/sessions/11111111-1111-4111-8111-111111111111',
      {
        cookie: member.cookie,
      },
    )
    expect(missing.status).toBe(404)
    const malformed = await api('DELETE', '/api/settings/sessions/not-a-uuid', {
      cookie: member.cookie,
    })
    expect(malformed.status).toBe(404)

    // Two devices again, then revoke-others leaves exactly the caller.
    const third = await loginAs(member.handle, member.password, ANDROID_UA)
    const fourth = await loginAs(member.handle, member.password, ANDROID_UA)
    const revoked = await api<{ revoked: number; sessions: Array<{ isCurrent: boolean }> }>(
      'POST',
      '/api/settings/sessions/revoke-others',
      { cookie: member.cookie },
    )
    expect(revoked.status, revoked.text).toBe(200)
    expect(revoked.body.revoked).toBe(2)
    expect(revoked.body.sessions).toHaveLength(1)
    expect(revoked.body.sessions[0]?.isCurrent).toBe(true)
    expect((await api('GET', '/api/profile', { cookie: third.cookie })).status).toBe(403)
    expect((await api('GET', '/api/profile', { cookie: fourth.cookie })).status).toBe(403)
  })

  it('requires the current password for sensitive changes and throttles guessing', async () => {
    // --- Date of birth -----------------------------------------------------
    const invalidDob = await api('POST', '/api/settings/date-of-birth', {
      cookie: member.cookie,
      body: { password: member.password, dateOfBirth: '2003-02-30' },
    })
    expect(invalidDob.status).toBe(400)
    const underage = await api('POST', '/api/settings/date-of-birth', {
      cookie: member.cookie,
      body: { password: member.password, dateOfBirth: '2015-01-01' },
    })
    expect(underage.status).toBe(400)
    const wrongDob = await api('POST', '/api/settings/date-of-birth', {
      cookie: member.cookie,
      body: { password: 'WrongPassw0rd', dateOfBirth: '2002-02-02' },
    })
    expect(wrongDob.status).toBe(401)
    expect((wrongDob.body as { error: { message: string } }).error.message).toBe(
      'Password is incorrect.',
    )
    const rowBefore = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } })
    expect(rowBefore.dateOfBirth.toISOString().slice(0, 10)).toBe('2003-08-14')

    const changedDob = await api<{ profile: { dateOfBirth: string; tag: string } }>(
      'POST',
      '/api/settings/date-of-birth',
      { cookie: member.cookie, body: { password: member.password, dateOfBirth: '2002-02-02' } },
    )
    expect(changedDob.status, changedDob.text).toBe(200)
    expect(changedDob.body.profile.dateOfBirth).toBe('2002-02-02')
    expect(changedDob.body.profile.tag).toBe(member.tag)
    expect(changedDob.text).not.toContain(member.password)

    // --- Recovery answer ---------------------------------------------------
    const wrongAnswer = await api('POST', '/api/settings/recovery-answer', {
      cookie: member.cookie,
      body: { password: 'WrongPassw0rd', answer: 'Tehari' },
    })
    expect(wrongAnswer.status).toBe(401)
    const newAnswer = '  Tehari  '
    const changedAnswer = await api('POST', '/api/settings/recovery-answer', {
      cookie: member.cookie,
      body: { password: member.password, answer: newAnswer },
    })
    expect(changedAnswer.status, changedAnswer.text).toBe(200)
    const rowAfterAnswer = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } })
    expect(rowAfterAnswer.foodAnswerHash).not.toBe(rowBefore.foodAnswerHash)
    expect(
      await verifySecret(rowAfterAnswer.foodAnswerHash ?? '', normalizeRecoveryAnswer(newAnswer)),
    ).toBe(true)
    expect(changedAnswer.text).not.toContain(newAnswer.trim())

    // --- Password ----------------------------------------------------------
    const device = await loginAs(member.handle, member.password, ANDROID_UA)
    const wrongPassword = await api('POST', '/api/settings/password', {
      cookie: member.cookie,
      body: { currentPassword: 'WrongPassw0rd', newPassword: 'BrandNewPass9' },
    })
    expect(wrongPassword.status).toBe(401)
    const samePassword = await api('POST', '/api/settings/password', {
      cookie: member.cookie,
      body: { currentPassword: member.password, newPassword: member.password },
    })
    expect(samePassword.status).toBe(400)
    const weakPassword = await api('POST', '/api/settings/password', {
      cookie: member.cookie,
      body: { currentPassword: member.password, newPassword: 'allletters' },
    })
    expect(weakPassword.status).toBe(400)

    const newPassword = `BrandNewPass9${unique()}`
    const changed = await api<{
      changed: boolean
      revokedOtherSessions: number
      passwordChangedAt: string
    }>('POST', '/api/settings/password', {
      cookie: member.cookie,
      body: { currentPassword: member.password, newPassword },
    })
    expect(changed.status, changed.text).toBe(200)
    expect(changed.body.changed).toBe(true)
    expect(changed.body.revokedOtherSessions).toBe(1)
    expect(changed.body.text).toBeUndefined()
    expect(changed.text).not.toContain(newPassword)

    // Other devices are signed out; the current session stays; the old password fails.
    expect((await api('GET', '/api/profile', { cookie: device.cookie })).status).toBe(403)
    expect((await api('GET', '/api/profile', { cookie: member.cookie })).status).toBe(200)
    expect((await loginAs(member.handle, member.password, ANDROID_UA)).status).toBe(401)
    const relogin = await loginAs(member.handle, newPassword, ANDROID_UA)
    expect(relogin.status).toBe(200)
    member.password = newPassword

    const security = await api<{
      security: { passwordChangedAt: string | null; unusedRecoveryCodes: number }
    }>('GET', '/api/settings/security', { cookie: relogin.cookie })
    expect(security.status, security.text).toBe(200)
    expect(security.body.security.passwordChangedAt).not.toBeNull()
    expect(security.body.security.unusedRecoveryCodes).toBe(8)

    // --- Throttling: repeated wrong passwords hit the generic rate limit ---
    let sawRateLimit = false
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const guess = await api('POST', '/api/settings/password', {
        cookie: relogin.cookie,
        body: { currentPassword: `WrongPassw0rd${attempt}`, newPassword: 'AnotherPass9x' },
      })
      if (guess.status === 429) {
        expect((guess.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED')
        sawRateLimit = true
        break
      }
      expect(guess.status).toBe(401)
    }
    expect(sawRateLimit).toBe(true)
  })

  it('records and withdraws a staged account-deletion request without deleting the account', async () => {
    const none = await api<{ request: unknown }>('GET', '/api/settings/account/deletion', {
      cookie: member.cookie,
    })
    expect(none.status).toBe(200)
    expect(none.body.request).toBeNull()

    const wrong = await api('POST', '/api/settings/account/deletion', {
      cookie: member.cookie,
      body: { password: 'WrongPassw0rd', reason: 'Moving on' },
    })
    expect(wrong.status).toBe(401)

    const created = await api<{ request: { status: string; requestedAt: string } | null }>(
      'POST',
      '/api/settings/account/deletion',
      { cookie: member.cookie, body: { password: member.password, reason: '  Moving on  ' } },
    )
    expect(created.status, created.text).toBe(200)
    expect(created.body.request?.status).toBe('PENDING')
    expect(typeof created.body.request?.requestedAt).toBe('string')

    // Idempotent: a second request returns the same pending timestamp.
    const again = await api<{ request: { requestedAt: string } | null }>(
      'POST',
      '/api/settings/account/deletion',
      { cookie: member.cookie, body: { password: member.password } },
    )
    expect(again.status).toBe(200)
    expect(again.body.request?.requestedAt).toBe(created.body.request?.requestedAt)

    const stored = await prisma.accountDeletionRequest.findMany({
      where: { userId: member.userId },
    })
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ status: 'PENDING', reason: 'Moving on' })

    const self = await api<{ profile: { deletionRequestedAt: string | null } }>(
      'GET',
      '/api/profile',
      {
        cookie: member.cookie,
      },
    )
    expect(self.body.profile.deletionRequestedAt).toBe(created.body.request?.requestedAt)

    // The account is still active and usable in Phase 08 (removal is Phase 22).
    const stillThere = await prisma.user.findUniqueOrThrow({ where: { id: member.userId } })
    expect(stillThere.status).toBe('ACTIVE')
    expect((await api('GET', '/api/profile', { cookie: member.cookie })).status).toBe(200)

    const withdrawn = await api<{ request: unknown }>('DELETE', '/api/settings/account/deletion', {
      cookie: member.cookie,
    })
    expect(withdrawn.status, withdrawn.text).toBe(200)
    expect(withdrawn.body.request).toBeNull()
    const after = await prisma.accountDeletionRequest.findMany({ where: { userId: member.userId } })
    expect(after.map((row) => row.status)).toEqual(['WITHDRAWN'])
    expect(after[0]?.resolvedAt).not.toBeNull()
  })
})

describe('dashboard (P08.01, P08.05)', () => {
  it('starts with empty stats and lists only real conversations once they exist', async () => {
    const fresh = await createMember(`Dashboard ${unique()}`)
    const empty = await api<{
      profile: { nickname: string; publicRef: string; avatarKey: string }
      recentChats: unknown[]
      stats: { friends: number }
    }>('GET', '/api/dashboard', { cookie: fresh.cookie })
    expect(empty.status, empty.text).toBe(200)
    expect(empty.body.recentChats).toEqual([])
    expect(empty.body.stats).toEqual({ friends: 0 })
    expect(empty.body.profile.publicRef).toBe(fresh.publicRef)
    // The dashboard returns the owner's own projection (never an internal id or hash).
    expect(empty.body.profile).toMatchObject({
      nickname: fresh.nickname,
      tag: fresh.tag,
      avatarKey: 'av-01',
    })
    expect(empty.body.profile).not.toHaveProperty('userId')
    expect(empty.body.profile).not.toHaveProperty('passwordHash')
    expect(empty.text).not.toContain(fresh.userId)
    expect(empty.text).not.toContain(fresh.password)

    const friend = await createMember(`Friend ${unique()}`)
    const request = await socialRepository.sendFriendRequest(prisma, {
      senderId: fresh.userId,
      receiverId: friend.userId,
    })
    await socialRepository.respondFriendRequest(prisma, {
      requestId: request.id,
      receiverId: friend.userId,
      accept: true,
    })

    // A direct conversation with one real message, inserted as fixture data.
    const [userOneId, userTwoId] = [fresh.userId, friend.userId].sort() as [string, string]
    const conversation = await prisma.conversation.create({
      data: {
        kind: 'DIRECT',
        pairKey: `${userOneId}:${userTwoId}`,
        userOneId,
        userTwoId,
        messages: {
          create: { senderId: friend.userId, kind: 'TEXT', body: 'See you at the library?' },
        },
      },
    })

    const dashboard = await api<{
      recentChats: Array<{
        conversationRef: string
        other: { publicRef: string; nickname: string; tag: string; avatarKey: string }
        preview: string | null
        lastMessageAt: string | null
      }>
      stats: { friends: number }
    }>('GET', '/api/dashboard', { cookie: fresh.cookie })
    expect(dashboard.status, dashboard.text).toBe(200)
    expect(dashboard.body.stats).toEqual({ friends: 1 })
    expect(dashboard.body.recentChats).toHaveLength(1)
    expect(dashboard.body.recentChats[0]).toMatchObject({
      conversationRef: conversation.publicRef,
      other: {
        publicRef: friend.publicRef,
        nickname: friend.nickname,
        tag: friend.tag,
        avatarKey: 'av-01',
      },
      preview: 'See you at the library?',
    })
    expect(dashboard.body.recentChats[0]?.lastMessageAt).not.toBeNull()
    // The friend's view lists the same conversation from the other side.
    const otherSide = await api<{ recentChats: Array<{ other: { publicRef: string } }> }>(
      'GET',
      '/api/dashboard',
      { cookie: friend.cookie },
    )
    expect(otherSide.body.recentChats.map((chat) => chat.other.publicRef)).toEqual([
      fresh.publicRef,
    ])
    expect(JSON.stringify(dashboard.body)).not.toContain(fresh.userId)
    expect(JSON.stringify(dashboard.body)).not.toContain(friend.userId)
  })
})

// ---------------------------------------------------------------------------

describe('exclusive profile scenes, entitlement and relationships (P09.01)', () => {
  interface AppearanceValues {
    theme: string
    profileCollection: string
    effectsEnabled: boolean
    reduceMotion: boolean
  }
  interface AppearanceSettingsBody {
    profile: { settings: AppearanceValues }
  }
  interface AppearancePatchBody {
    settings: AppearanceValues
  }

  it('defaults female accounts to Sakura and male accounts to Crimson Samurai, and stores overrides independently of the site theme', async () => {
    const male = await createMember(`Male ${unique()}`)
    const female = await createMember(`Female ${unique()}`, { gender: 'FEMALE' })

    const maleSelf = await api<AppearanceSettingsBody>('GET', '/api/profile', {
      cookie: male.cookie,
    })
    expect(maleSelf.status, maleSelf.text).toBe(200)
    expect(maleSelf.body.profile.settings).toMatchObject({
      theme: 'CRIMSON_NIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      effectsEnabled: true,
      reduceMotion: false,
    })

    const femaleSelf = await api<AppearanceSettingsBody>('GET', '/api/profile', {
      cookie: female.cookie,
    })
    expect(femaleSelf.status, femaleSelf.text).toBe(200)
    expect(femaleSelf.body.profile.settings).toMatchObject({
      theme: 'CRIMSON_NIGHT',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: true,
      reduceMotion: false,
    })

    // Changing the site theme leaves the collection, effects and motion alone.
    const theme = await api<AppearancePatchBody>('PATCH', '/api/settings/appearance', {
      cookie: male.cookie,
      body: { theme: 'SAKURA_PINK' },
    })
    expect(theme.status, theme.text).toBe(200)
    expect(theme.body.settings).toMatchObject({
      theme: 'SAKURA_PINK',
      profileCollection: 'CRIMSON_SAMURAI',
      effectsEnabled: true,
      reduceMotion: false,
    })

    // The member may switch to the other collection, turn effects off and
    // reduce motion; none of those touches the site theme.
    const override = await api<AppearancePatchBody>('PATCH', '/api/settings/appearance', {
      cookie: male.cookie,
      body: { profileCollection: 'SAKURA_CASSETTE', effectsEnabled: false, reduceMotion: true },
    })
    expect(override.status, override.text).toBe(200)
    expect(override.body.settings).toMatchObject({
      theme: 'SAKURA_PINK',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: true,
    })

    // Another member sees the stored collection and effects choice, never the theme.
    const publicView = await api<{
      profile: Record<string, unknown>
      relationship: string
    }>('GET', `/api/profiles/${male.publicRef}`, { cookie: female.cookie })
    expect(publicView.status, publicView.text).toBe(200)
    expect(publicView.body.profile).toMatchObject({
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
    })
    expect(publicView.body.profile).not.toHaveProperty('settings')
    expect(publicView.body.profile).not.toHaveProperty('theme')
    expect(publicView.text).not.toContain('SAKURA_PINK')

    // A fresh login reads the same stored choices back.
    const relogin = await loginAs(male.handle, male.password, EDGE_UA)
    expect(relogin.status).toBe(200)
    const afterReload = await api<AppearanceSettingsBody>('GET', '/api/profile', {
      cookie: relogin.cookie,
    })
    expect(afterReload.body.profile.settings).toMatchObject({
      theme: 'SAKURA_PINK',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
      reduceMotion: true,
    })

    // The self view keeps the exclusive collection for its owner, while the
    // public handle URL resolves to the same stored profile.
    const ownView = await api<{ profile: Record<string, unknown>; isSelf: boolean }>(
      'GET',
      `/api/profiles/${male.handle.replace('#', '%23')}`,
      { cookie: relogin.cookie },
    )
    expect(ownView.status, ownView.text).toBe(200)
    expect(ownView.body.isSelf).toBe(true)
    expect(ownView.body.profile).toMatchObject({
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: false,
    })

    // Invalid combinations are rejected and leave the stored row untouched.
    const bad = await api('PATCH', '/api/settings/appearance', {
      cookie: male.cookie,
      body: { profileCollection: 'GOLDEN_DRAGON' },
    })
    expect(bad.status).toBe(400)
  })

  it('derives the viewer relationship from real friend requests and friendships', async () => {
    const alice = await createMember(`Alice ${unique()}`)
    const bob = await createMember(`Bob ${unique()}`)
    const read = (viewer: Member, target: Member) =>
      api<{ relationship: string; isSelf: boolean }>('GET', `/api/profiles/${target.publicRef}`, {
        cookie: viewer.cookie,
      })

    const initial = await read(alice, bob)
    expect(initial.status, initial.text).toBe(200)
    expect(initial.body.relationship).toBe('NONE')
    expect(initial.body.isSelf).toBe(false)
    expect((await read(alice, alice)).body.relationship).toBe('SELF')

    const request = await socialRepository.sendFriendRequest(prisma, {
      senderId: alice.userId,
      receiverId: bob.userId,
    })
    expect((await read(alice, bob)).body.relationship).toBe('REQUEST_SENT')
    expect((await read(bob, alice)).body.relationship).toBe('REQUEST_RECEIVED')

    await socialRepository.respondFriendRequest(prisma, {
      requestId: request.id,
      receiverId: bob.userId,
      accept: true,
    })
    expect((await read(alice, bob)).body.relationship).toBe('FRIENDS')
    expect((await read(bob, alice)).body.relationship).toBe('FRIENDS')

    // Declining a request returns both sides to NONE.
    const carol = await createMember(`Carol ${unique()}`)
    const declined = await socialRepository.sendFriendRequest(prisma, {
      senderId: carol.userId,
      receiverId: bob.userId,
    })
    await socialRepository.respondFriendRequest(prisma, {
      requestId: declined.id,
      receiverId: bob.userId,
      accept: false,
    })
    expect((await read(carol, bob)).body.relationship).toBe('NONE')
    expect((await read(bob, carol)).body.relationship).toBe('NONE')
  })

  it('lists up to three real mutual-friend avatars as allowlisted keys only', async () => {
    const viewer = await createMember(`Viewer ${unique()}`)
    const target = await createMember(`Target ${unique()}`)

    const befriend = async (one: Member, two: Member) => {
      const request = await socialRepository.sendFriendRequest(prisma, {
        senderId: one.userId,
        receiverId: two.userId,
      })
      await socialRepository.respondFriendRequest(prisma, {
        requestId: request.id,
        receiverId: two.userId,
        accept: true,
      })
    }

    // Four shared friends plus one friend only the viewer has and one only the
    // target has: the view must count 4 and return exactly 3 avatar keys.
    const shared: Member[] = []
    for (let index = 0; index < 4; index += 1) {
      const friend = await createMember(`Shared${index} ${unique()}`)
      shared.push(friend)
      await befriend(viewer, friend)
      await befriend(target, friend)
    }
    const viewerOnly = await createMember(`ViewerOnly ${unique()}`)
    await befriend(viewer, viewerOnly)
    const targetOnly = await createMember(`TargetOnly ${unique()}`)
    await befriend(target, targetOnly)

    const view = await api<{
      details: { mutualFriends: number | null; mutualFriendAvatars: string[] } | null
    }>('GET', `/api/profiles/${target.publicRef}`, { cookie: viewer.cookie })
    expect(view.status, view.text).toBe(200)
    expect(view.body.details?.mutualFriends).toBe(4)
    expect(view.body.details?.mutualFriendAvatars).toHaveLength(3)
    for (const key of view.body.details?.mutualFriendAvatars ?? []) {
      expect(key).toMatch(/^av-(0[1-9]|1[0-6])$/)
    }
    // The projection never carries friend names, handles or internal ids.
    for (const friend of shared) {
      expect(view.text).not.toContain(friend.userId)
      expect(view.text).not.toContain(friend.nickname)
    }

    // A stranger sees that there are no mutual friends and an empty avatar row.
    const stranger = await createMember(`Stranger ${unique()}`)
    const strangerView = await api<{
      details: { mutualFriends: number | null; mutualFriendAvatars: string[] } | null
    }>('GET', `/api/profiles/${target.publicRef}`, { cookie: stranger.cookie })
    expect(strangerView.status, strangerView.text).toBe(200)
    expect(strangerView.body.details?.mutualFriends).toBe(0)
    expect(strangerView.body.details?.mutualFriendAvatars).toEqual([])
  })
})
