import { describe, expect, it } from 'vitest'
import {
  GUEST_SESSION_HARD_CAP_SECONDS,
  LIVE_TTL_SECONDS,
  RESET_SESSION_SECONDS,
  SESSION_COOKIE,
  liveKeys,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import type { LiveState } from '../live-state.js'
import { MemoryLiveState } from '../live-state.js'
import { parseCookies, serializeCookie } from './cookies.js'
import { createAuthService, RESET_EXPIRED_MESSAGE, type AuthService } from './service.js'
import { sha256Hex } from './tokens.js'

/**
 * Unit tests for time-based auth behaviour (Phase 07).
 *
 * A fake clock drives the service while live state is the real in-process
 * adapter, so guest expiry, sliding renewal, the hard cap and reset-session
 * expiry can be exercised deterministically without waiting.
 */

interface Harness {
  auth: AuthService
  live: MemoryLiveState
  setNow: (date: Date) => void
}

function harness(options: { secureCookies?: boolean } = {}): Harness {
  const live = new MemoryLiveState()
  let current = new Date('2026-12-19T08:00:00.000Z')
  // Any database access fails loudly: none of these paths should need one.
  const noDatabase = new Proxy(
    {},
    {
      get() {
        throw new Error('Unexpected database access in a live-state-only auth path')
      },
    },
  ) as PrismaClient
  const auth = createAuthService({
    prisma: noDatabase,
    liveState: live,
    now: () => current,
    appSecret: 'local-test-secret-that-is-long-enough-1234',
    secureCookies: options.secureCookies ?? false,
  })
  return {
    auth,
    live,
    setNow: (date: Date) => {
      current = date
    },
  }
}

const at = (base: Date, seconds: number) => new Date(base.getTime() + seconds * 1000)

describe('cookie helpers (P07.01)', () => {
  it('parses a Cookie header and ignores malformed pairs', () => {
    expect(parseCookies('gc_session=abc; gc_guest=def; broken; =noname; a=%E0%A4%A')).toEqual({
      gc_session: 'abc',
      gc_guest: 'def',
      a: '%E0%A4%A',
    })
    expect(parseCookies(undefined)).toEqual({})
  })

  it('serialises HttpOnly SameSite cookies with optional Max-Age and Secure', () => {
    expect(serializeCookie('gc_session', 'tok')).toBe(
      'gc_session=tok; Path=/; HttpOnly; SameSite=Lax',
    )
    expect(
      serializeCookie('gc_session', 'tok', {
        sameSite: 'Strict',
        path: '/api/auth',
        maxAgeSeconds: 60,
        secure: true,
      }),
    ).toBe('gc_session=tok; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=60; Secure')
  })
})

describe('one-time guest sessions (P07.04)', () => {
  it('creates a random live-state guest with a browser-session cookie', async () => {
    const { auth, live } = harness()
    const created = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    expect(created.guest.nickname).toBe('NightOwl')
    expect(created.cookie).toEqual({ name: 'gc_guest', value: expect.any(String) })
    // No Max-Age: the cookie disappears when the browser closes.
    expect(created.cookie.maxAgeSeconds).toBeUndefined()
    expect(created.cookie.value).toMatch(/^[A-Za-z0-9_-]{32}$/)

    const raw = await live.get(liveKeys.guestSession(created.cookie.value))
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw ?? '{}')).toMatchObject({ nickname: 'NightOwl' })
    expect(await live.ttl(liveKeys.guestSession(created.cookie.value))).toBeLessThanOrEqual(
      LIVE_TTL_SECONDS.guestSession,
    )

    const other = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    expect(other.cookie.value).not.toBe(created.cookie.value)
  })

  it('expires an abandoned guest session and clears the stale cookie', async () => {
    const { auth, live, setNow } = harness()
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const created = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    const guestId = created.cookie.value

    // Still alive just before the sliding window ends (this visit renews it).
    setNow(at(t0, LIVE_TTL_SECONDS.guestSession - 1))
    const alive = await auth.resolve({ gc_guest: guestId })
    expect(alive.principal.kind).toBe('guest')
    expect(alive.cookies).toEqual([])

    // No further activity: one second past the renewed window the abandoned
    // session is gone, its key deleted and the stale cookie cleared.
    setNow(at(t0, LIVE_TTL_SECONDS.guestSession - 1 + LIVE_TTL_SECONDS.guestSession + 1))
    const expired = await auth.resolve({ gc_guest: guestId })
    expect(expired.principal).toEqual({ kind: 'anonymous' })
    expect(expired.cookies).toEqual([
      { name: 'gc_guest', value: '', maxAgeSeconds: 0, path: '/', sameSite: 'Lax' },
    ])
    expect(await live.get(liveKeys.guestSession(guestId))).toBeNull()
  })

  it('slides the expiry while a guest is active but never beyond the hard cap', async () => {
    const { auth, live, setNow } = harness()
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const created = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    const guestId = created.cookie.value
    const key = liveKeys.guestSession(guestId)

    // Activity one hour in renews the sliding 2h window (now ends at 3h).
    setNow(at(t0, 3600))
    const first = await auth.resolve({ gc_guest: guestId })
    expect(first.principal.kind).toBe('guest')
    if (first.principal.kind === 'guest') {
      expect(first.principal.expiresAt.getTime()).toBe(
        at(t0, 3600 + LIVE_TTL_SECONDS.guestSession).getTime(),
      )
    }
    const afterRenew = JSON.parse((await live.get(key)) ?? '{}') as { lastSeenAt: number }
    expect(afterRenew.lastSeenAt).toBe(at(t0, 3600).getTime())
    expect(await live.ttl(key)).toBeGreaterThan(LIVE_TTL_SECONDS.guestSession - 60)

    // Abandoned after the renewal: 2h later (t0 + 3h + 1s) it is gone.
    setNow(at(t0, 3600 + LIVE_TTL_SECONDS.guestSession + 1))
    const abandonedAgain = await auth.resolve({ gc_guest: guestId })
    expect(abandonedAgain.principal).toEqual({ kind: 'anonymous' })
    expect(await live.get(key)).toBeNull()
  })

  it('never extends an active guest past the hard cap from creation', async () => {
    const { auth, live, setNow } = harness()
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const created = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    const guestId = created.cookie.value
    const key = liveKeys.guestSession(guestId)

    // Activity every hour keeps the sliding window alive...
    for (const hour of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      setNow(at(t0, hour * 3600))
      const active = await auth.resolve({ gc_guest: guestId })
      expect(active.principal.kind, `hour ${hour}`).toBe('guest')
    }

    // ...but at 11h the deadline is the 12h hard cap, not 13h.
    setNow(at(t0, 11 * 3600))
    const late = await auth.resolve({ gc_guest: guestId })
    expect(late.principal.kind).toBe('guest')
    if (late.principal.kind === 'guest') {
      expect(late.principal.expiresAt.getTime()).toBe(
        at(t0, GUEST_SESSION_HARD_CAP_SECONDS).getTime(),
      )
    }
    // One second past the hard cap the guest is gone even with activity.
    setNow(at(t0, GUEST_SESSION_HARD_CAP_SECONDS + 1))
    const capped = await auth.resolve({ gc_guest: guestId })
    expect(capped.principal).toEqual({ kind: 'anonymous' })
    expect(await live.get(key)).toBeNull()
  })

  it('end session removes only the guest identity, keeping penalty enforcement records', async () => {
    const { auth, live, setNow } = harness()
    const created = await auth.createGuest({ nickname: 'NightOwl', address: '203.0.113.9' })
    const guestId = created.cookie.value

    // Separate, browser-keyed temporary enforcement records (Phase 16+).
    const browserRef = 'browser-ref-example'
    const penaltyKey = liveKeys.guestPenalty(browserRef)
    const enforcementKey = liveKeys.guestEnforcement(browserRef)
    const blockKey = liveKeys.guestBlock(browserRef)
    await live.set(penaltyKey, JSON.stringify({ until: at(new Date(), 600).getTime() }), 600)
    await live.set(enforcementKey, JSON.stringify({ strikes: 1 }), 86_400)
    await live.set(blockKey, '1', 86_400)

    await auth.endGuest(guestId)

    expect(await live.get(liveKeys.guestSession(guestId))).toBeNull()
    expect(await live.get(penaltyKey)).toBeTruthy()
    expect(await live.get(enforcementKey)).toBeTruthy()
    expect(await live.get(blockKey)).toBe('1')
    expect((await auth.resolve({ gc_guest: guestId })).principal).toEqual({ kind: 'anonymous' })

    // A penalty record alone never becomes an identity.
    setNow(new Date())
    expect(await auth.resolve({ gc_guest: browserRef })).toMatchObject({
      principal: { kind: 'anonymous' },
    })
  })

  it('treats a tampered or unknown guest id as anonymous', async () => {
    const { auth } = harness()
    expect((await auth.resolve({ gc_guest: 'not-a-real-guest-id' })).principal).toEqual({
      kind: 'anonymous',
    })
  })
})

describe('reset session lifetime (P07.03)', () => {
  async function seedResetSession(
    live: LiveState,
    token: string,
    record: { userId: string; epoch: string; expiresAt: string },
  ): Promise<string> {
    const key = liveKeys.resetSession(sha256Hex(token))
    await live.set(key, JSON.stringify({ ...record, createdAt: new Date().toISOString() }), 600)
    return key
  }

  it('rejects an expired reset session on the server clock and deletes it', async () => {
    const { auth, live, setNow } = harness()
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const token = 'reset-token-expired-example'
    const key = await seedResetSession(live, token, {
      userId: 'user-1',
      epoch: '0',
      expiresAt: at(t0, RESET_SESSION_SECONDS).toISOString(),
    })

    setNow(at(t0, RESET_SESSION_SECONDS + 1))
    await expect(
      auth.resetPassword({
        resetToken: token,
        code: 'ABCDEFGHJKLM',
        password: 'NewPassw0rd',
        address: '203.0.113.9',
      }),
    ).rejects.toMatchObject({ status: 401, message: RESET_EXPIRED_MESSAGE })
    expect(await live.get(key)).toBeNull()
  })

  it('rejects a reset session whose account epoch was bumped by another reset', async () => {
    const { auth, live, setNow } = harness()
    const t0 = new Date('2026-12-19T08:00:00.000Z')
    const token = 'reset-token-stale-epoch-example'
    const key = await seedResetSession(live, token, {
      userId: 'user-2',
      epoch: '0',
      expiresAt: at(t0, RESET_SESSION_SECONDS).toISOString(),
    })
    await live.incr(liveKeys.resetEpoch('user-2'), LIVE_TTL_SECONDS.resetEpoch)

    setNow(at(t0, 30))
    await expect(
      auth.resetPassword({
        resetToken: token,
        code: 'ABCDEFGHJKLM',
        password: 'NewPassw0rd',
        address: '203.0.113.10',
      }),
    ).rejects.toMatchObject({ status: 401, message: RESET_EXPIRED_MESSAGE })
    expect(await live.get(key)).toBeNull()
  })

  it('requires a reset session cookie at all', async () => {
    const { auth } = harness()
    await expect(
      auth.resetPassword({
        resetToken: undefined,
        code: 'ABCDEFGHJKLM',
        password: 'NewPassw0rd',
        address: '203.0.113.11',
      }),
    ).rejects.toMatchObject({ status: 401, message: RESET_EXPIRED_MESSAGE })
  })
})

describe('cookie hardening (P07.01)', () => {
  it('marks cookies Secure when configured for production', () => {
    const { auth } = harness({ secureCookies: true })
    const line = auth.serialize(auth.clearCookie(SESSION_COOKIE))
    expect(line).toContain('Secure')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('Max-Age=0')
  })

  it('omits Secure and Max-Age for a standard session cookie in non-production', () => {
    const { auth } = harness({ secureCookies: false })
    const line = auth.serialize({ name: SESSION_COOKIE, value: 'abc' })
    expect(line).toBe('gc_session=abc; Path=/; HttpOnly; SameSite=Lax')
  })
})
