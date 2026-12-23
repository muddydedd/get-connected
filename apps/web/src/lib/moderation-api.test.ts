import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODERATION_RULES_VERSION } from '@getconnected/contracts'
import { ApiRequestError } from '@/lib/signup-api'
import { fetchModerationState, submitModerationAppeal } from './moderation-api'

/**
 * Moderation client (Phase 13, P13.04/P13.05).
 *
 * The helpers are the same-origin boundary the `/penalty` page and the
 * "Room rules" section use. `fetch` is stubbed here so the method, path,
 * CSRF client header, credentials mode and response validation can be pinned
 * without a server; the real routes are exercised in
 * tests/integration/moderation.test.ts.
 */

const NOW = '2026-12-21T09:00:00.000Z'
const PENALTY_REF = '00000000-0000-4000-8000-0000000000f1'
const APPEAL_REF = '00000000-0000-4000-8000-0000000000a1'

const PENALIZED = {
  status: 'penalized',
  lifelinesRemaining: 0,
  finalWarning: true,
  penalty: {
    expiresAt: '2026-12-21T09:09:42.000Z',
    remainingSeconds: 582,
    penaltySeconds: 600,
    ruleCode: 'abusive_language',
    ruleLabel: 'Abusive language',
    penaltyRef: PENALTY_REF,
  },
  serverTime: NOW,
  ruleVersion: MODERATION_RULES_VERSION,
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type Call = {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  credentials: RequestCredentials | undefined
  cache: RequestCache | undefined
}

function stubFetch(reply: (call: Call) => Response) {
  const calls: Call[] = []
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      credentials: init?.credentials,
      cache: init?.cache,
    }
    calls.push(call)
    return reply(call)
  })
  vi.stubGlobal('fetch', mock)
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('moderation client (Phase 13)', () => {
  it('reads GET /api/moderation/state same-origin without caching and validates the payload', async () => {
    const calls = stubFetch(() => json(200, PENALIZED))
    const state = await fetchModerationState()
    expect(state.status).toBe('penalized')
    expect(state.penalty?.remainingSeconds).toBe(582)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      url: '/api/moderation/state',
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    })
    expect(calls[0]?.headers.accept).toBe('application/json')
    // Reads never carry the state-changing client header or a body.
    expect(calls[0]?.headers['x-gc-client']).toBeUndefined()
    expect(calls[0]?.body).toBeUndefined()
  })

  it('posts the appeal with the CSRF client header and only the member text', async () => {
    const calls = stubFetch(() =>
      json(201, { appeal: { publicRef: APPEAL_REF, status: 'OPEN', createdAt: NOW } }),
    )
    const response = await submitModerationAppeal('We were joking, please review this pause.')
    expect(response.appeal).toEqual({
      publicRef: APPEAL_REF,
      status: 'OPEN',
      createdAt: NOW,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      url: '/api/moderation/appeal',
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      body: { message: 'We were joking, please review this pause.' },
    })
    expect(calls[0]?.headers['x-gc-client']).toBe('web')
    expect(calls[0]?.headers['content-type']).toBe('application/json')
    // The caller is never sent in the body: the server derives it from cookies.
    expect(Object.keys(calls[0]?.body as Record<string, unknown>)).toEqual(['message'])
  })

  it('surfaces the server error message (for example the appeal rate limit) instead of a generic failure', async () => {
    stubFetch(() =>
      json(429, {
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many review requests. Try again later.',
          details: { retryAfterSeconds: 300 },
        },
      }),
    )
    await expect(
      submitModerationAppeal('Please review this pause once more.'),
    ).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many review requests. Try again later.',
    })
  })

  it('rejects a malformed moderation payload as a bad response and reports network loss', async () => {
    stubFetch(() => json(200, { status: 'penalized', lifelinesRemaining: 99 }))
    const bad = await fetchModerationState().catch((error: unknown) => error)
    expect(bad).toBeInstanceOf(ApiRequestError)
    expect(bad).toMatchObject({ status: 502, code: 'BAD_RESPONSE' })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down')
      }),
    )
    const offline = await fetchModerationState().catch((error: unknown) => error)
    expect(offline).toBeInstanceOf(ApiRequestError)
    expect(offline).toMatchObject({ status: 0, code: 'NETWORK' })
  })
})
