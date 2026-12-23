/**
 * Phase 06 acceptance suite: registration and unique identity
 * (P06.02, P06.04, P06.05, P06.06).
 *
 * Runs against a real PostgreSQL server in a throw-away database created by
 * helpers/test-db.ts. The API under test is the built apps/api/dist/server.js
 * started as a child process on a free loopback port with DATABASE_URL pointed
 * at the isolated database. The development database is never touched.
 *
 * Prerequisites: `pnpm build` and a reachable PostgreSQL (DATABASE_URL in the
 * root .env or environment).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DbError,
  createPrismaClient,
  registrationRepository,
  verifySecret,
  type PrismaClient,
  type RandomIndex,
} from '@getconnected/db'
import {
  ACCOUNT_TAG_ALPHABET,
  normalizeRecoveryCode,
  parseServerEnv,
  registerResponseSchema,
  type RegisterRequest,
  type RegisterResponse,
} from '@getconnected/contracts'
import {
  createIsolatedDatabase,
  repoRoot,
  type CommandResult,
  type IsolatedDatabase,
} from './helpers/test-db.js'
import { verifiedRegistrationIdentity, withVerificationTicket } from './helpers/verification.js'

const rootEnv = resolve(repoRoot, '.env')
if (!process.env['DATABASE_URL']) process.loadEnvFile(rootEnv)
const baseEnv = parseServerEnv(process.env)

let database: IsolatedDatabase
let prisma: PrismaClient
let apiProcess: ChildProcess | undefined
let baseUrl = ''
let apiOutput = ''

/** Every plaintext secret submitted through the API; none may reach a log. */
const submittedSecrets: string[] = []

interface ApiResult<T = RegisterResponse> {
  status: number
  text: string
  body: T
}

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()))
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
      await new Promise((resolveSleep) => setTimeout(resolveSleep, 150))
    }
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  return new Promise((resolveStop) => {
    if (!child || child.exitCode !== null) return resolveStop()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolveStop()
    }, 5000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveStop()
    })
    child.kill()
  })
}

async function registerViaApi(payload: unknown): Promise<ApiResult> {
  // Post-handoff owner feature: every registration needs a Google
  // student-email verification ticket for its university. A payload that
  // already carries one (misuse tests below) is sent as-is.
  const body = withVerificationTicket(payload, baseEnv.APP_SECRET)
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    // Same-origin browser headers required by the Phase 07 CSRF gate.
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:8080',
      'x-gc-client': 'web',
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  return { status: response.status, text, body: JSON.parse(text) as RegisterResponse }
}

// Deterministic randomness helpers ------------------------------------------------

/** Indices that spell the given tag/symbols on the account-tag alphabet. */
function indicesFor(text: string): number[] {
  return [...text].map((symbol) => {
    const index = ACCOUNT_TAG_ALPHABET.indexOf(symbol)
    if (index < 0) throw new Error(`Invalid tag symbol ${symbol}`)
    return index
  })
}

/** A randomness source that replays a fixed list of symbols, then fails. */
function replayTags(tags: string[]): RandomIndex {
  const indices = tags.flatMap((tag) => indicesFor(tag))
  return (maxExclusive) => {
    const next = indices.shift()
    if (next === undefined || next >= maxExclusive) throw new Error('Tag source exhausted')
    return next
  }
}

/** A randomness source that returns one fixed tag forever. */
function constantTag(tag: string): RandomIndex {
  const indices = indicesFor(tag)
  let cursor = 0
  return () => {
    const value = indices[cursor % indices.length] ?? 0
    cursor += 1
    return value
  }
}

let recoveryCursor = 0
/** Recovery codes drawn from a counter so every code differs. */
function countingRecoverySource(): RandomIndex {
  return (maxExclusive) => {
    const value = recoveryCursor % maxExclusive
    recoveryCursor += 7
    return value
  }
}

const unique = () => Math.random().toString(36).slice(2, 8).toUpperCase()

function makeRequest(overrides: Partial<RegisterRequest> = {}): RegisterRequest {
  const nickname = `Tester ${unique().slice(0, 4)}`
  return {
    nickname,
    password: 'MuddyPass1',
    gender: 'MALE',
    dateOfBirth: '2003-08-14',
    universitySlug: 'north-south-university',
    major: { kind: 'catalog', slug: 'cse' },
    interests: ['gaming', 'music', 'anime'],
    hobbies: ['#Gardening', '#Chess'],
    recoveryAnswer: 'Biryani',
    acceptedTerms: true,
    ...overrides,
  }
}

const NOW = new Date('2026-08-14T06:00:00.000Z')

beforeAll(async () => {
  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 8 })
  const migrateResult: CommandResult = database.migrate()
  if (migrateResult.status !== 0) throw new Error(`migrate deploy failed:\n${migrateResult.output}`)
  const seed = database.seedCli()
  if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)

  const apiPort = await freePort()
  apiProcess = spawn(process.execPath, ['dist/server.js'], {
    cwd: resolve(repoRoot, 'apps/api'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      // Noisy on purpose so the secret-leak scan inspects real request logs.
      LOG_LEVEL: 'trace',
      APP_SECRET: baseEnv.APP_SECRET,
      DATABASE_URL: database.url,
      REDIS_URL: '',
      API_PORT: String(apiPort),
      WEB_ORIGIN: 'http://localhost:8080',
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
// P06.04 / P06.06 - POST /api/auth/register creates the full account
// ---------------------------------------------------------------------------

describe('POST /api/auth/register (P06.04, P06.05, P06.06)', () => {
  it('creates user, profile, settings, joins and hashed recovery codes atomically', async () => {
    const password = `SecretPass1${unique()}`
    const answer = 'Biryani'
    const request = makeRequest({
      nickname: 'Muddy',
      password,
      recoveryAnswer: `  ${answer}  `,
    })
    submittedSecrets.push(password, answer)

    const result = await registerViaApi(request)
    expect(result.status, result.text).toBe(201)
    const parsed = registerResponseSchema.parse(result.body)
    submittedSecrets.push(...parsed.recoveryCodes)

    // Response DTO: public projection + one-time codes, nothing private.
    expect(parsed.account.nickname).toBe('Muddy')
    expect(parsed.account.tag).toMatch(/^[A-Z0-9]{4}$/)
    expect(parsed.account.handle).toBe(`Muddy#${parsed.account.tag}`)
    expect(parsed.account.publicRef).toMatch(/^[0-9a-f-]{36}$/)
    expect(parsed.account.university).toEqual({
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
    })
    expect(parsed.account.department).toEqual({
      slug: 'cse',
      name: 'Computer Science and Engineering',
      isCustom: false,
    })
    expect(parsed.account.interests).toEqual(['Gaming', 'Music', 'Anime'])
    expect(parsed.account.hobbies).toEqual(['#Gardening', '#Chess'])
    expect(parsed.recoveryCodes).toHaveLength(8)
    expect(new Set(parsed.recoveryCodes).size).toBe(8)
    for (const code of parsed.recoveryCodes) {
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    }
    for (const forbidden of [
      'password',
      'Hash',
      'hash',
      'argon2',
      'dateOfBirth',
      '2003-08-14',
      'role',
      'ownerSlot',
    ]) {
      expect(result.text, `response must not contain ${forbidden}`).not.toContain(forbidden)
    }
    // The internal id and date of birth are absent from the response.
    const row = await prisma.user.findUnique({ where: { publicRef: parsed.account.publicRef } })
    expect(row).not.toBeNull()
    if (!row) throw new Error('user row missing')
    expect(result.text).not.toContain(row.id)
    expect(result.text).not.toContain('"id"')

    // Server-side hashing: Argon2id, distinct salts, answer normalised.
    expect(row.nickname).toBe('Muddy')
    expect(row.tag).toBe(parsed.account.tag)
    expect(row.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(row.foodAnswerHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(row.passwordHash).not.toBe(row.foodAnswerHash)
    expect(await verifySecret(row.passwordHash, password)).toBe(true)
    expect(await verifySecret(row.passwordHash, 'wrong-password-1')).toBe(false)
    expect(await verifySecret(row.foodAnswerHash ?? '', 'biryani')).toBe(true)
    expect(await verifySecret(row.foodAnswerHash ?? '', 'Biryani')).toBe(false)
    expect(row.nicknameLookup).toBe('muddy')
    expect(row.dateOfBirth.toISOString().slice(0, 10)).toBe('2003-08-14')
    // No plaintext or confirmation copy anywhere on the user row.
    const rowText = JSON.stringify(row)
    expect(rowText).not.toContain(password)
    expect(rowText).not.toContain(answer)
    expect(rowText).not.toContain('confirmPassword')

    // Companion rows created in the same transaction.
    expect(await prisma.profile.findUnique({ where: { userId: row.id } })).toMatchObject({
      avatarKey: parsed.account.avatarKey,
    })
    const settings = await prisma.settings.findUnique({ where: { userId: row.id } })
    expect(settings).toMatchObject({ theme: 'CRIMSON_NIGHT', reduceMotion: false })
    expect(await prisma.userInterest.count({ where: { userId: row.id } })).toBe(3)
    expect(await prisma.userHobby.count({ where: { userId: row.id } })).toBe(2)

    // Recovery codes: only hashes stored, single-use (unused), each verifies.
    const codes = await prisma.recoveryCode.findMany({ where: { userId: row.id } })
    expect(codes).toHaveLength(8)
    expect(codes.every((code) => code.usedAt === null)).toBe(true)
    expect(new Set(codes.map((code) => code.codeHash)).size).toBe(8)
    const codeHashes = new Set(codes.map((code) => code.codeHash))
    for (const code of parsed.recoveryCodes) {
      expect(codeHashes.has(code)).toBe(false) // plaintext is never stored
      let matched = false
      for (const hash of codeHashes) {
        if (await verifySecret(hash, normalizeRecoveryCode(code))) matched = true
      }
      expect(matched, `recovery code ${code} should verify against one stored hash`).toBe(true)
    }
  }, 60_000)

  it('allows the same nickname twice with different tags and public ids', async () => {
    const first = await registerViaApi(makeRequest({ nickname: 'Same Name' }))
    const second = await registerViaApi(makeRequest({ nickname: 'Same Name' }))
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(first.body.account.tag).not.toBe(second.body.account.tag)
    expect(first.body.account.publicRef).not.toBe(second.body.account.publicRef)
    expect(first.body.account.handle).not.toBe(second.body.account.handle)
    for (const body of [first.body]) submittedSecrets.push(...body.recoveryCodes)
    submittedSecrets.push(...second.body.recoveryCodes)

    const rows = await prisma.user.findMany({ where: { nickname: 'Same Name' } })
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.nicknameLookup)).toEqual(['same name', 'same name'])
  }, 60_000)

  it('registers concurrent accounts sharing a brand-new department and typed hobby without a spurious conflict (Phase 23 regression)', async () => {
    // Found in the Phase 23 audit: four first-time registrations choosing the
    // same catalog major (and the same never-before-seen hobby tag) at once
    // raced on departments_university_id_slug_key / hobbies_slug_key and two
    // of them were rejected with 409 CONFLICT. The department row for
    // Dhaka University + Architecture is materialised by this test only.
    const stamp = unique()
    const hobby = `#RaceHobby${stamp}`
    const nickname = `Race${stamp}`
    const requests = [0, 1, 2, 3].map((index) =>
      makeRequest({
        nickname: `${nickname}${index}`,
        universitySlug: 'university-of-dhaka',
        major: { kind: 'catalog', slug: 'arch' },
        hobbies: [hobby, '#Chess'],
      }),
    )
    const results = await Promise.all(requests.map((request) => registerViaApi(request)))
    for (const result of results) {
      expect(result.status, result.text).toBe(201)
      const parsed = registerResponseSchema.parse(result.body)
      submittedSecrets.push(...parsed.recoveryCodes)
      expect(parsed.account.university.slug).toBe('university-of-dhaka')
      expect(parsed.account.department).toMatchObject({ slug: 'arch', isCustom: false })
      expect(parsed.account.hobbies).toEqual([hobby, '#Chess'])
    }
    const departments = await prisma.department.findMany({
      where: { university: { slug: 'university-of-dhaka' }, slug: 'arch' },
    })
    expect(departments).toHaveLength(1)
    const users = await prisma.user.findMany({ where: { nickname: { startsWith: nickname } } })
    expect(users).toHaveLength(4)
    expect(new Set(users.map((user) => user.departmentId))).toEqual(new Set([departments[0]?.id]))
    expect(new Set(users.map((user) => user.tag)).size).toBe(4)
    const hobbies = await prisma.hobby.findMany({ where: { slug: hobby.slice(1).toLowerCase() } })
    expect(hobbies).toHaveLength(1)
    expect(hobbies[0]?.label).toBe(hobby)
    expect(await prisma.userHobby.count({ where: { hobbyId: hobbies[0]?.id } })).toBe(4)
  }, 60_000)

  it('accepts skipped hobbies and interests as empty sets', async () => {
    const result = await registerViaApi(makeRequest({ interests: [], hobbies: [] }))
    expect(result.status).toBe(201)
    submittedSecrets.push(...result.body.recoveryCodes)
    expect(result.body.account.interests).toEqual([])
    expect(result.body.account.hobbies).toEqual([])
    const row = await prisma.user.findUnique({
      where: { publicRef: result.body.account.publicRef },
    })
    if (!row) throw new Error('user row missing')
    expect(await prisma.userInterest.count({ where: { userId: row.id } })).toBe(0)
    expect(await prisma.userHobby.count({ where: { userId: row.id } })).toBe(0)

    // Omitting the keys entirely also means "skip".
    const { interests: _i, hobbies: _h, ...withoutLists } = makeRequest()
    const omitted = await registerViaApi(withoutLists)
    expect(omitted.status).toBe(201)
    submittedSecrets.push(...omitted.body.recoveryCodes)
    expect(omitted.body.account.interests).toEqual([])
  }, 60_000)

  it('accepts Bangla names, hobbies, custom majors and answers and preserves display spelling', async () => {
    const answer = 'বিরিয়ানি'
    const result = await registerViaApi(
      makeRequest({
        nickname: 'মুদ্দি',
        hobbies: ['#রান্না', '#Gardening'],
        major: { kind: 'custom', name: 'রোবোটিক্স ও মেকাট্রনিক্স' },
        recoveryAnswer: ` ${answer} `,
      }),
    )
    expect(result.status).toBe(201)
    submittedSecrets.push(answer, ...result.body.recoveryCodes)
    expect(result.body.account.nickname).toBe('মুদ্দি')
    expect(result.body.account.handle).toBe(`মুদ্দি#${result.body.account.tag}`)
    expect(result.body.account.department).toMatchObject({
      name: 'রোবোটিক্স ও মেকাট্রনিক্স',
      isCustom: true,
    })
    expect(result.body.account.hobbies).toEqual(['#রান্না', '#Gardening'])

    const row = await prisma.user.findUnique({
      where: { publicRef: result.body.account.publicRef },
    })
    if (!row) throw new Error('user row missing')
    expect(row.nickname).toBe('মুদ্দি')
    expect(await verifySecret(row.foodAnswerHash ?? '', 'বিরিয়ানি')).toBe(true)
    const department = await prisma.department.findUnique({ where: { id: row.departmentId ?? '' } })
    expect(department).toMatchObject({ name: 'রোবোটিক্স ও মেকাট্রনিক্স', isCustom: true })
  }, 60_000)

  it('normalises recovery answers before hashing so spelling variants verify', async () => {
    const result = await registrationRepository.registerAccount(
      prisma,
      makeRequest({ recoveryAnswer: '  ＢＩＲＹＡＮＩ  ' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        recoverySource: countingRecoverySource(),
      },
    )
    submittedSecrets.push(...result.recoveryCodes)
    const row = await prisma.user.findUnique({ where: { publicRef: result.account.publicRef } })
    if (!row) throw new Error('user row missing')
    expect(await verifySecret(row.foodAnswerHash ?? '', 'biryani')).toBe(true)
    expect(await verifySecret(row.foodAnswerHash ?? '', '  Biryani ')).toBe(false) // verify has normalised input

    // Same answer, different account: distinct salts => distinct hashes.
    const twin = await registrationRepository.registerAccount(
      prisma,
      makeRequest({ recoveryAnswer: 'BIRYANI', password: 'MuddyPass1' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        recoverySource: countingRecoverySource(),
      },
    )
    submittedSecrets.push(...twin.recoveryCodes)
    const twinRow = await prisma.user.findUnique({
      where: { publicRef: twin.account.publicRef },
    })
    if (!twinRow) throw new Error('twin row missing')
    expect(twinRow.foodAnswerHash).not.toBe(row.foodAnswerHash)
    expect(twinRow.passwordHash).not.toBe(row.passwordHash)
  }, 60_000)

  it('rejects invalid form data through the API with field issues and writes nothing', async () => {
    const before = await prisma.user.count()
    const invalid = [
      [{ ...makeRequest(), nickname: 'Bad#Name' }, 'nickname'],
      [{ ...makeRequest(), nickname: 'Bad\u0000Name' }, 'nickname'],
      [{ ...makeRequest(), password: 'nodigits' }, 'password'],
      [{ ...makeRequest(), dateOfBirth: '2003-02-29' }, 'dateOfBirth'],
      [{ ...makeRequest(), dateOfBirth: '2015-01-01' }, 'dateOfBirth'],
      [{ ...makeRequest(), acceptedTerms: false }, 'acceptedTerms'],
      [{ ...makeRequest(), gender: 'X' }, 'gender'],
      [{ ...makeRequest(), hobbies: ['#two words'] }, 'hobbies'],
      [{ ...makeRequest(), unexpected: true }, ''],
    ] as const
    for (const [payload, path] of invalid) {
      const result = await registerViaApi(payload)
      expect(result.status, `path ${path}`).toBe(400)
      const body = result.body as unknown as {
        error: { code: string; details?: { issues?: Array<{ path: string }> } }
      }
      expect(body.error.code).toBe('VALIDATION_ERROR')
      const paths = (body.error.details?.issues ?? []).map((issue) => issue.path)
      expect(
        paths.some((candidate) => candidate === path || candidate.startsWith(`${path}.`)),
        `expected an issue for ${path}, got ${JSON.stringify(paths)}`,
      ).toBe(true)
    }
    expect(await prisma.user.count()).toBe(before)
  })

  it('rejects catalog slugs that do not exist', async () => {
    const before = await prisma.user.count()
    for (const payload of [
      { ...makeRequest(), universitySlug: 'not-a-university' },
      { ...makeRequest(), major: { kind: 'catalog', slug: 'not-a-major' } },
      { ...makeRequest(), interests: ['gaming', 'not-an-interest'] },
    ]) {
      const result = await registerViaApi(payload)
      expect(result.status).toBe(400)
      const body = result.body as unknown as { error: { code: string; message: string } }
      expect(body.error.code).toBe('VALIDATION_ERROR')
    }
    expect(await prisma.user.count()).toBe(before)
  })
})

// ---------------------------------------------------------------------------
// P06.05 - tags: deterministic values, collisions, concurrency, exhaustion
// ---------------------------------------------------------------------------

describe('account tag allocation (P06.05)', () => {
  it('stores numeric, alphabetic, mixed and leading-zero tags exactly', async () => {
    const expectations: Array<[string, string]> = [
      ['9280', 'numeric'],
      ['0007', 'leading zero'],
      ['Y2US', 'mixed'],
      ['QWER', 'alphabetic'],
      ['0000', 'all zeros'],
      ['9999', 'all nines'],
    ]
    for (const [tag] of expectations) {
      const nickname = `Tag ${unique().slice(0, 4)}`
      const result = await registrationRepository.registerAccount(
        prisma,
        makeRequest({ nickname }),
        {
          verified: verifiedRegistrationIdentity(),
          now: NOW,
          tagSource: replayTags([tag]),
          recoverySource: countingRecoverySource(),
        },
      )
      expect(result.account.tag, `${tag}`).toBe(tag)
      expect(result.account.handle).toBe(`${nickname}#${tag}`)
      const row = await prisma.user.findUnique({ where: { tag } })
      expect(row?.tag).toBe(tag) // varchar, never an integer: 0007 stays "0007"
      expect(row?.nickname).toBe(nickname)
      expect(await prisma.user.count({ where: { tag } })).toBe(1)
    }
  }, 60_000)

  it('retries only the taken tag and succeeds with the next candidate', async () => {
    const taken = await registrationRepository.registerAccount(prisma, makeRequest(), {
      verified: verifiedRegistrationIdentity(),
      now: NOW,
      tagSource: constantTag('AAAA'),
      recoverySource: countingRecoverySource(),
    })
    expect(taken.account.tag).toBe('AAAA')
    const usersBefore = await prisma.user.count()
    const codesBefore = await prisma.recoveryCode.count()

    // First candidate collides, second is free.
    const calls: string[] = []
    const source = replayTags(['AAAA', 'BBBB'])
    const result = await registrationRepository.registerAccount(prisma, makeRequest(), {
      verified: verifiedRegistrationIdentity(),
      now: NOW,
      tagSource: source,
      recoverySource: countingRecoverySource(),
    })
    expect(result.account.tag).toBe('BBBB')
    calls.push(result.account.tag)
    expect(calls).toEqual(['BBBB'])
    expect(await prisma.user.count()).toBe(usersBefore + 1)
    expect(await prisma.recoveryCode.count()).toBe(codesBefore + 8)
    // The failed attempt left no orphan rows: only one AAAA and one BBBB.
    expect(await prisma.user.count({ where: { tag: 'AAAA' } })).toBe(1)
    expect(await prisma.user.count({ where: { tag: 'BBBB' } })).toBe(1)
  }, 60_000)

  it('resolves forced concurrent collisions on the same tag', async () => {
    // Both concurrent registrations draw 'EEEE' first (the source returns 'E'
    // for the first eight draws), then later draws are distinct. One insert
    // wins the unique index; the other must retry and get a different tag.
    let draws = 0
    const sharedSource: RandomIndex = () => {
      draws += 1
      if (draws <= 8) return indicesFor('EEEE')[0] ?? 0
      return (draws * 5 + 3) % ACCOUNT_TAG_ALPHABET.length
    }
    const usersBefore = await prisma.user.count()
    const [one, two] = await Promise.all([
      registrationRepository.registerAccount(prisma, makeRequest(), {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        tagSource: sharedSource,
        recoverySource: countingRecoverySource(),
      }),
      registrationRepository.registerAccount(prisma, makeRequest(), {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        tagSource: sharedSource,
        recoverySource: countingRecoverySource(),
      }),
    ])
    const tags = [one.account.tag, two.account.tag]
    expect(new Set(tags).size).toBe(2)
    expect(tags).toContain('EEEE')
    expect(tags.filter((tag) => tag === 'EEEE')).toHaveLength(1)
    expect(await prisma.user.count()).toBe(usersBefore + 2)
    expect(await prisma.user.count({ where: { tag: 'EEEE' } })).toBe(1)
    // The loser retried: the first eight draws produced the two 'EEEE' candidates.
    expect(draws).toBeGreaterThan(8)
  }, 60_000)

  it('gives up after the bounded number of attempts and leaves nothing behind', async () => {
    const taken = await registrationRepository.registerAccount(prisma, makeRequest(), {
      verified: verifiedRegistrationIdentity(),
      now: NOW,
      tagSource: constantTag('ZZZZ'),
      recoverySource: countingRecoverySource(),
    })
    expect(taken.account.tag).toBe('ZZZZ')
    const usersBefore = await prisma.user.count()
    const codesBefore = await prisma.recoveryCode.count()
    const profilesBefore = await prisma.profile.count()

    let seen = 0
    const countingSource: RandomIndex = (_maxExclusive) => {
      seen += 1
      return indicesFor('ZZZZ')[seen % 4] ?? 0
    }
    let thrown: unknown
    try {
      await registrationRepository.registerAccount(prisma, makeRequest(), {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        tagSource: countingSource,
        recoverySource: countingRecoverySource(),
        maxTagAttempts: 3,
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(DbError)
    expect(thrown).toMatchObject({ kind: 'CONFLICT' })
    expect((thrown as DbError).message).toContain('after 3 attempts')
    expect(seen).toBe(12) // 3 attempts x 4 symbols
    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.recoveryCode.count()).toBe(codesBefore)
    expect(await prisma.profile.count()).toBe(profilesBefore)
  }, 60_000)

  it('uses the default bounded retry limit', () => {
    expect(registrationRepository.DEFAULT_MAX_TAG_ATTEMPTS).toBe(12)
  })
})

// ---------------------------------------------------------------------------
// P06.05 - transaction atomicity
// ---------------------------------------------------------------------------

describe('registration transaction atomicity (P06.05)', () => {
  it('rolls back the whole transaction when a later step fails', async () => {
    const counts = async () => ({
      users: await prisma.user.count(),
      profiles: await prisma.profile.count(),
      settings: await prisma.settings.count(),
      recoveryCodes: await prisma.recoveryCode.count(),
      interests: await prisma.userInterest.count(),
      hobbies: await prisma.userHobby.count(),
      departments: await prisma.department.count(),
    })
    const before = await counts()
    const nickname = `Rollback ${unique().slice(0, 4)}`

    await expect(
      registrationRepository.registerAccount(
        prisma,
        makeRequest({
          nickname,
          // A new custom major would also create a department row inside the transaction.
          major: { kind: 'custom', name: `Rollback Major ${unique()}` },
        }),
        {
          verified: verifiedRegistrationIdentity(),
          now: NOW,
          tagSource: replayTags(['RLLB', 'RLLC']),
          recoverySource: countingRecoverySource(),
          afterUserCreated: () => {
            throw new Error('simulated failure after user insert')
          },
        },
      ),
    ).rejects.toThrow('simulated failure after user insert')

    expect(await counts()).toEqual(before)
    expect(await prisma.user.count({ where: { nickname } })).toBe(0)
  }, 60_000)

  it('does not retry non-tag failures', async () => {
    let attempts = 0
    await expect(
      registrationRepository.registerAccount(prisma, makeRequest(), {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        tagSource: constantTag('NOPE'),
        recoverySource: countingRecoverySource(),
        afterUserCreated: () => {
          attempts += 1
          throw new Error('non-tag failure')
        },
      }),
    ).rejects.toThrow('non-tag failure')
    expect(attempts).toBe(1)
  }, 60_000)

  it('enforces the minimum age on the server clock with the Dhaka calendar', async () => {
    const before = await prisma.user.count()
    // Born 14 Aug 2010: 16 on 14 Aug 2026 in Dhaka.
    const tooYoung = registrationRepository.registerAccount(
      prisma,
      makeRequest({ dateOfBirth: '2010-08-15' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        tagSource: replayTags(['AGEY']),
        recoverySource: countingRecoverySource(),
      },
    )
    await expect(tooYoung).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })

    // 17:59 UTC on 13 Aug is still 13 Aug in Dhaka (15 years old)...
    const beforeMidnight = registrationRepository.registerAccount(
      prisma,
      makeRequest({ dateOfBirth: '2010-08-14' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: new Date('2026-08-13T17:59:59.000Z'),
        tagSource: replayTags(['AGEZ']),
        recoverySource: countingRecoverySource(),
      },
    )
    await expect(beforeMidnight).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
    expect(await prisma.user.count()).toBe(before)

    // ...18:00 UTC is 14 Aug in Dhaka: eligible.
    const eligible = await registrationRepository.registerAccount(
      prisma,
      makeRequest({ dateOfBirth: '2010-08-14' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: new Date('2026-08-13T18:00:00.000Z'),
        tagSource: replayTags(['AGEO']),
        recoverySource: countingRecoverySource(),
      },
    )
    expect(eligible.account.tag).toBe('AGEO')

    // Leap-day birthday: not yet 16 on 28 Feb 2026, 16 on 1 Mar 2026.
    const leapBefore = registrationRepository.registerAccount(
      prisma,
      makeRequest({ dateOfBirth: '2010-02-28' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: new Date('2026-02-27T12:00:00.000Z'),
        tagSource: replayTags(['LEAP']),
        recoverySource: countingRecoverySource(),
      },
    )
    await expect(leapBefore).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })

    // A configurable minimum (e.g. 18) is honoured.
    const eighteen = registrationRepository.registerAccount(
      prisma,
      makeRequest({ dateOfBirth: '2008-08-15' }),
      {
        verified: verifiedRegistrationIdentity(),
        now: NOW,
        minAgeYears: 18,
        tagSource: replayTags(['AGE8']),
        recoverySource: countingRecoverySource(),
      },
    )
    await expect(eighteen).rejects.toMatchObject({ kind: 'CHECK_VIOLATION' })
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Secret leakage in logs and responses
// ---------------------------------------------------------------------------

describe('secret handling (P06.04, P06.06)', () => {
  it('never writes passwords, recovery answers or plaintext codes to API logs', () => {
    expect(apiOutput.length).toBeGreaterThan(0)
    expect(submittedSecrets.length).toBeGreaterThan(8)
    for (const secret of submittedSecrets) {
      expect(apiOutput, `log leaked ${secret}`).not.toContain(secret)
    }
    expect(apiOutput).not.toContain('argon2id$')
    expect(apiOutput).not.toContain('foodAnswerHash')
    expect(apiOutput).not.toContain('passwordHash')
  })

  it('never stores plaintext recovery codes or secrets in the database', async () => {
    const rows = await prisma.recoveryCode.findMany({ take: 200 })
    expect(rows.length).toBeGreaterThanOrEqual(8)
    for (const row of rows) {
      expect(row.codeHash).toMatch(/^\$argon2id\$/)
      expect(row.codeHash).not.toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    }
    const users = await prisma.user.findMany({ take: 200 })
    for (const user of users) {
      expect(user.passwordHash).toMatch(/^\$argon2id\$/)
      if (user.foodAnswerHash !== null) expect(user.foodAnswerHash).toMatch(/^\$argon2id\$/)
    }
  })
})
