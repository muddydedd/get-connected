import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError } from '@/lib/signup-api'
import {
  adminFeedbackQueryString,
  adminLoginRequest,
  adminLogoutRequest,
  adminPenaltiesQueryString,
  adminReauthRequest,
  adminReportsQueryString,
  adminUserActionRequest,
  adminUsersQueryString,
  auditActionLabel,
  fetchAdminFeedback,
  fetchAdminFeedbackDetail,
  fetchAdminPenalties,
  fetchAdminPenalty,
  fetchAdminReport,
  fetchAdminReports,
  fetchAdminSession,
  fetchAdminUniversities,
  fetchAdminUser,
  fetchAdminUsers,
  formatCountdown,
  formatDateTime,
  formatFeedbackAge,
  formatJoinedDate,
  formatQueueAge,
  isAdminSessionLostError,
  liftAdminPenalty,
  penaltyReasonLabel,
  resolveAdminAppeal,
  revealAdminPersonal,
  transitionAdminFeedback,
  transitionAdminReport,
} from './admin-api'

/**
 * Owner console client (Phase 20, P20.02-P20.05).
 *
 * Pins the same-origin boundary of every `/api/admin/...` call without a
 * server: method, path, CSRF client header, credentials mode, request body
 * and response validation. The real routes, cookies, MFA and authorization
 * are exercised in tests/integration/owner-admin.test.ts.
 */

const NOW = '2026-12-21T12:00:00.000Z'
const LATER = '2026-12-21T12:30:00.000Z'
const USER_REF = '00000000-0000-4000-8000-000000000101'
const REPORT_REF = '00000000-0000-4000-8000-000000000201'
const FEEDBACK_REF = '00000000-0000-4000-8000-000000000401'
const PENALTY_REF = '00000000-0000-4000-8000-000000000301'
const APPEAL_REF = '00000000-0000-4000-8000-000000000302'
const AUDIT_REF = '00000000-0000-4000-8000-000000000501'

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

interface Call {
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

const OWNER = { handle: 'muddy', nickname: 'Muddy', tag: '4Y22', avatarKey: 'anime1' }

const SUMMARY = {
  publicRef: USER_REF,
  handle: 'nadia',
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'anime2',
  status: 'ACTIVE',
  role: 'member',
  universityShort: 'DU',
  universityName: 'University of Dhaka',
  departmentShort: 'CSE',
  departmentName: 'Computer Science and Engineering',
  createdAt: NOW,
}

const AUDIT = {
  id: AUDIT_REF,
  action: 'admin.report.transition',
  targetType: 'report',
  targetRef: REPORT_REF,
  reason: 'Owner note',
  actorLabel: 'Muddy#4Y22',
  createdAt: NOW,
}

const USER_DETAIL = {
  user: SUMMARY,
  personal: {
    dateOfBirth: { masked: '•• ••• ••••', revealed: false },
    gender: { masked: '•••', revealed: false },
  },
  bio: null,
  profileCreatedAt: null,
  interests: [{ slug: 'anime', label: 'Anime' }],
  hobbies: [{ slug: 'chess', label: 'Chess', tag: 'CHS' }],
  activePenalty: null,
  moderationHistory: [],
  reportsAgainstCount: 0,
  deletionRequest: null,
  auditTrail: [AUDIT],
  deletion: {
    available: true,
    note: 'Permanently removes the account. Reports, audit records and evidence stay without the account link.',
  },
}

const REPORT_ROW = {
  publicRef: REPORT_REF,
  status: 'PENDING',
  category: 'HARASSMENT',
  reason: 'Rude messages in chat',
  targetKind: 'member',
  targetRef: USER_REF,
  targetProfile: {
    publicRef: USER_REF,
    handle: 'nadia',
    nickname: 'Nadia',
    tag: 'Y82A',
    avatarKey: 'anime2',
    universityShort: 'DU',
    gender: 'F',
    status: 'ACTIVE',
    role: 'member',
  },
  evidenceCount: 1,
  reporterKind: 'member',
  reporterRef: USER_REF,
  createdAt: NOW,
  updatedAt: NOW,
  reviewedAt: null,
  resolvedAt: null,
}

const REPORT_DETAIL = {
  ...REPORT_ROW,
  status: 'UNDER_REVIEW',
  ownerNotes: 'Checking the chat evidence.',
  evidence: [
    { kind: 'TEXT', content: 'Reported for repeated insults.', sourceRef: null, createdAt: NOW },
    { kind: 'MESSAGE_REF', content: 'Message reference', sourceRef: 'msg-1', createdAt: NOW },
  ],
  targetSummary: SUMMARY,
  targetHistory: [],
  auditTrail: [AUDIT],
}

const FEEDBACK_ROW = {
  publicRef: FEEDBACK_REF,
  status: 'NEW',
  rating: 4,
  category: 'MATCHMAKING',
  body: 'Love how quickly I found someone who likes anime.',
  authorKind: 'member',
  authorRef: USER_REF,
  authorLabel: 'Nadia',
  authorTag: 'Y82A',
  createdAt: NOW,
  reviewedAt: null,
  archivedAt: null,
}

const FEEDBACK_DETAIL = { ...FEEDBACK_ROW, auditTrail: [AUDIT] }

const PENALTY_ROW = {
  publicRef: PENALTY_REF,
  user: SUMMARY,
  guestLabel: null,
  reason: 'Owner sanction',
  ruleCode: 'OWNER_SUSPENSION',
  kind: 'suspension',
  permanent: false,
  startsAt: NOW,
  expiresAt: LATER,
  liftedAt: null,
  liftReason: null,
  violations: 1,
  appeal: { publicRef: APPEAL_REF, status: 'OPEN', createdAt: NOW },
}

const PENALTY_DETAIL = {
  ...PENALTY_ROW,
  appeals: [
    {
      publicRef: APPEAL_REF,
      penaltyRef: PENALTY_REF,
      message: 'I was joking, please review this.',
      status: 'OPEN',
      createdAt: NOW,
      reviewedAt: null,
      resolutionNote: null,
      reviewerLabel: null,
    },
  ],
  moderationHistory: [],
  auditTrail: [AUDIT],
  canLift: true,
}

describe('owner sign-in client (P20.01, P20.02)', () => {
  it('posts account ID, password and code to the dedicated admin login with the CSRF header', async () => {
    const calls = stubFetch(() => json(200, { owner: OWNER, expiresAt: LATER }))
    const response = await adminLoginRequest({
      handle: 'muddy',
      password: 'SecretPass1',
      code: '123456',
    })
    expect(response).toEqual({ owner: OWNER, expiresAt: LATER })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      url: '/api/admin/auth/login',
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      body: { handle: 'muddy', password: 'SecretPass1', code: '123456' },
    })
    expect(calls[0]?.headers['x-gc-client']).toBe('web')
    expect(calls[0]?.headers['content-type']).toBe('application/json')
  })

  it('uses only admin auth endpoints for logout, session and reauth (never member auth routes)', async () => {
    const calls = stubFetch((call) => {
      if (call.url === '/api/admin/auth/session') {
        return json(200, {
          owner: OWNER,
          expiresAt: LATER,
          reauthenticatedUntil: null,
          recoveryCodesRemaining: 9,
        })
      }
      if (call.url === '/api/admin/auth/reauth') {
        return json(200, { reauthenticatedUntil: '2026-12-21T12:05:00.000Z' })
      }
      return json(200, { ok: true })
    })
    const session = await fetchAdminSession()
    expect(session.owner).toEqual(OWNER)
    expect(session.reauthenticatedUntil).toBeNull()
    expect(session.recoveryCodesRemaining).toBe(9)
    const reauth = await adminReauthRequest('654321')
    expect(reauth.reauthenticatedUntil).toBe('2026-12-21T12:05:00.000Z')
    expect(await adminLogoutRequest()).toEqual({ ok: true })

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/admin/auth/session',
      'POST /api/admin/auth/reauth',
      'POST /api/admin/auth/logout',
    ])
    for (const call of calls) expect(call.url).not.toContain('/api/auth/')
    expect(calls[0]?.headers['x-gc-client']).toBeUndefined()
    expect(calls[1]?.headers['x-gc-client']).toBe('web')
    expect(calls[1]?.body).toEqual({ code: '654321' })
    expect(calls[2]?.headers['x-gc-client']).toBe('web')
    expect(calls[2]?.body).toBeUndefined()
  })

  it('surfaces the generic login failure and the owner rate-limit message without retrying', async () => {
    stubFetch(() =>
      json(401, {
        error: {
          code: 'ADMIN_LOGIN_FAILURE',
          message: 'Account ID, password or authenticator code is incorrect.',
        },
      }),
    )
    await expect(
      adminLoginRequest({ handle: 'muddy', password: 'wrong', code: '000000' }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'ADMIN_LOGIN_FAILURE',
      message: 'Account ID, password or authenticator code is incorrect.',
    })

    stubFetch(() =>
      json(429, {
        error: {
          code: 'ADMIN_RATE_LIMITED',
          message: 'Too many owner sign-in attempts. Try again later.',
        },
      }),
    )
    const limited = await adminLoginRequest({
      handle: 'muddy',
      password: 'x',
      code: '000000',
    }).catch((error: unknown) => error)
    expect(limited).toBeInstanceOf(ApiRequestError)
    expect(limited).toMatchObject({ status: 429, code: 'ADMIN_RATE_LIMITED' })
  })

  it('rejects a login response that leaks unexpected fields or omits the owner', async () => {
    stubFetch(() =>
      json(200, { owner: OWNER, expiresAt: LATER, token: 'should-never-be-returned' }),
    )
    await expect(
      adminLoginRequest({ handle: 'muddy', password: 'SecretPass1', code: '123456' }),
    ).rejects.toMatchObject({ status: 502, code: 'BAD_RESPONSE' })
  })
})

describe('admin query builders (P20.03, P20.05)', () => {
  it('trims searches, drops defaults and omits empty values', () => {
    expect(adminUsersQueryString({})).toBe('')
    expect(
      adminUsersQueryString({ q: '  nadia  ', university: '', status: undefined, cursor: null }),
    ).toBe('?q=nadia')
    expect(
      adminUsersQueryString({
        q: 'nadia',
        university: 'du',
        status: 'SUSPENDED',
        cursor: 'abc',
        limit: 25,
      }),
    ).toBe('?q=nadia&university=du&status=SUSPENDED&cursor=abc&limit=25')
    expect(adminReportsQueryString({ tab: 'all' })).toBe('')
    expect(adminReportsQueryString({ tab: 'pending', q: '  spam ' })).toBe('?tab=pending&q=spam')
    expect(adminFeedbackQueryString({ tab: 'inbox' })).toBe('')
    expect(
      adminFeedbackQueryString({ tab: 'archived', rating: 4, category: 'GAMES', q: ' clock ' }),
    ).toBe('?tab=archived&category=GAMES&rating=4&q=clock')
    // Rating 0 / null is not a valid filter and is never sent.
    expect(adminFeedbackQueryString({ rating: null })).toBe('')
    expect(adminPenaltiesQueryString({ tab: 'appeals', q: '  Ayasha ' })).toBe(
      '?tab=appeals&q=Ayasha',
    )
  })
})

describe('user directory client (P20.03, P20.04)', () => {
  it('reads the directory, universities, detail and sends audited reveal/actions with the CSRF header', async () => {
    const calls = stubFetch((call) => {
      if (call.url.startsWith('/api/admin/users?')) {
        return json(200, { items: [SUMMARY], nextCursor: 'cursor-2' })
      }
      if (call.url === '/api/admin/users/universities') {
        return json(200, [{ slug: 'du', shortName: 'DU', name: 'University of Dhaka' }])
      }
      if (call.url.endsWith('/reveal'))
        return json(200, { field: 'dateOfBirth', value: '2004-03-11' })
      if (call.url.endsWith('/actions')) {
        return json(200, {
          user: { ...SUMMARY, status: 'SUSPENDED' },
          status: 'SUSPENDED',
          message: 'Member suspended.',
        })
      }
      return json(200, USER_DETAIL)
    })

    const list = await fetchAdminUsers({ q: ' nadia ', status: 'ACTIVE', limit: 20 })
    expect(list.items).toHaveLength(1)
    expect(list.nextCursor).toBe('cursor-2')
    const universities = await fetchAdminUniversities()
    expect(universities).toEqual([{ slug: 'du', shortName: 'DU', name: 'University of Dhaka' }])
    const detail = await fetchAdminUser(USER_REF)
    expect(detail.personal.dateOfBirth).toEqual({ masked: '•• ••• ••••', revealed: false })
    expect(detail.deletion.available).toBe(true)
    const revealed = await revealAdminPersonal(USER_REF, {
      field: 'dateOfBirth',
      reason: 'Verifying an age-restricted report',
      code: '123456',
    })
    expect(revealed).toEqual({ field: 'dateOfBirth', value: '2004-03-11' })
    const action = await adminUserActionRequest(USER_REF, {
      action: 'SUSPEND',
      reason: 'Repeated harassment after a warning',
      durationSeconds: 3600,
      code: '123456',
    })
    expect(action.status).toBe('SUSPENDED')

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/admin/users?q=nadia&status=ACTIVE&limit=20',
      'GET /api/admin/users/universities',
      `GET /api/admin/users/${USER_REF}`,
      `POST /api/admin/users/${USER_REF}/reveal`,
      `POST /api/admin/users/${USER_REF}/actions`,
    ])
    for (const call of calls.slice(0, 3)) {
      expect(call.headers['x-gc-client']).toBeUndefined()
      expect(call.body).toBeUndefined()
      expect(call.credentials).toBe('same-origin')
    }
    expect(calls[3]?.headers['x-gc-client']).toBe('web')
    expect(calls[3]?.body).toEqual({
      field: 'dateOfBirth',
      reason: 'Verifying an age-restricted report',
      code: '123456',
    })
    expect(calls[4]?.body).toEqual({
      action: 'SUSPEND',
      reason: 'Repeated harassment after a warning',
      durationSeconds: 3600,
      code: '123456',
    })
  })

  it('encodes the user ref in the path', async () => {
    const calls = stubFetch(() => json(200, USER_DETAIL))
    await fetchAdminUser('weird/ref?x=1')
    expect(calls[0]?.url).toBe('/api/admin/users/weird%2Fref%3Fx%3D1')
  })

  it('rejects a universities payload that is not an array of options', async () => {
    stubFetch(() => json(200, { items: [] }))
    await expect(fetchAdminUniversities()).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })
  })

  it('rejects a detail payload whose sensitive field claims to be revealed by default', async () => {
    stubFetch(() =>
      json(200, {
        ...USER_DETAIL,
        personal: {
          dateOfBirth: { masked: '2004-03-11', revealed: true },
          gender: { masked: '•••', revealed: false },
        },
      }),
    )
    await expect(fetchAdminUser(USER_REF)).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })
  })

  it('rejects a detail payload carrying an unexpected field (strict schema)', async () => {
    stubFetch(() => json(200, { ...USER_DETAIL, passwordHash: 'never' }))
    await expect(fetchAdminUser(USER_REF)).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })
  })
})

describe('report and feedback queues client (P20.05)', () => {
  it('reads and transitions reports with the CSRF header and validated responses', async () => {
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url.startsWith('/api/admin/reports?')) {
        return json(200, { items: [REPORT_ROW], nextCursor: null })
      }
      if (call.method === 'GET') return json(200, REPORT_DETAIL)
      return json(200, REPORT_DETAIL)
    })
    const list = await fetchAdminReports({ tab: 'pending', q: 'rude' })
    expect(list.items[0]?.status).toBe('PENDING')
    const detail = await fetchAdminReport(REPORT_REF)
    expect(detail.ownerNotes).toBe('Checking the chat evidence.')
    expect(detail.evidence).toHaveLength(2)
    const updated = await transitionAdminReport(REPORT_REF, {
      status: 'RESOLVED',
      ownerNotes: 'Action taken after review.',
    })
    expect(updated.status).toBe('UNDER_REVIEW')

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/admin/reports?tab=pending&q=rude',
      `GET /api/admin/reports/${REPORT_REF}`,
      `POST /api/admin/reports/${REPORT_REF}/transition`,
    ])
    expect(calls[2]?.headers['x-gc-client']).toBe('web')
    expect(calls[2]?.body).toEqual({ status: 'RESOLVED', ownerNotes: 'Action taken after review.' })
  })

  it('reads and transitions feedback (REVIEWED / ARCHIVED) with a minimal body', async () => {
    const calls = stubFetch((call) => {
      if (call.method === 'GET' && call.url.startsWith('/api/admin/feedback?')) {
        return json(200, { items: [FEEDBACK_ROW], nextCursor: 'next-feedback' })
      }
      if (call.method === 'GET') return json(200, FEEDBACK_DETAIL)
      return json(200, { ...FEEDBACK_DETAIL, status: 'ARCHIVED' })
    })
    const list = await fetchAdminFeedback({ tab: 'inbox', rating: 4, category: 'MATCHMAKING' })
    expect(list.items[0]?.rating).toBe(4)
    expect(list.nextCursor).toBe('next-feedback')
    const detail = await fetchAdminFeedbackDetail(FEEDBACK_REF)
    expect(detail.auditTrail).toEqual([AUDIT])
    const reviewed = await transitionAdminFeedback(FEEDBACK_REF, 'REVIEWED')
    expect(reviewed.status).toBe('ARCHIVED')

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/admin/feedback?category=MATCHMAKING&rating=4',
      `GET /api/admin/feedback/${FEEDBACK_REF}`,
      `POST /api/admin/feedback/${FEEDBACK_REF}/transition`,
    ])
    expect(calls[2]?.body).toEqual({ status: 'REVIEWED' })
    expect(calls[2]?.headers['x-gc-client']).toBe('web')
  })
})

describe('penalties and appeals client (P20.04, P20.05)', () => {
  it('reads penalties, lifts one and resolves an appeal with the MFA confirmation passed through', async () => {
    const calls = stubFetch((call) => {
      if (call.url.startsWith('/api/admin/penalties?')) {
        return json(200, { items: [PENALTY_ROW], nextCursor: null, appealsCount: 2 })
      }
      if (call.url.endsWith('/lift')) {
        return json(200, {
          penalty: { ...PENALTY_DETAIL, canLift: false },
          message: 'Penalty lifted.',
        })
      }
      if (call.url.endsWith('/resolve')) {
        return json(200, {
          appeal: {
            ...PENALTY_DETAIL.appeals[0],
            status: 'GRANTED',
            reviewedAt: LATER,
            resolutionNote: 'Sanction reversed on review.',
            reviewerLabel: 'Muddy#4Y22',
          },
          penalty: { ...PENALTY_ROW, liftedAt: LATER, liftReason: 'Appeal granted' },
          message: 'Appeal granted and the penalty lifted.',
        })
      }
      return json(200, PENALTY_DETAIL)
    })
    const list = await fetchAdminPenalties({ tab: 'appeals', q: 'nadia' })
    expect(list.appealsCount).toBe(2)
    const detail = await fetchAdminPenalty(PENALTY_REF)
    expect(detail.canLift).toBe(true)
    expect(detail.appeals).toHaveLength(1)
    const lifted = await liftAdminPenalty(PENALTY_REF, {
      reason: 'Issued in error, confirmed by review',
      code: '123456',
    })
    expect(lifted.message).toBe('Penalty lifted.')
    expect(lifted.penalty.canLift).toBe(false)
    const resolved = await resolveAdminAppeal(APPEAL_REF, {
      decision: 'GRANTED',
      resolutionNote: 'Sanction reversed on review.',
      code: '123456',
    })
    expect(resolved.appeal.status).toBe('GRANTED')
    expect(resolved.penalty?.liftedAt).toBe(LATER)

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/admin/penalties?tab=appeals&q=nadia',
      `GET /api/admin/penalties/${PENALTY_REF}`,
      `POST /api/admin/penalties/${PENALTY_REF}/lift`,
      `POST /api/admin/appeals/${APPEAL_REF}/resolve`,
    ])
    expect(calls[2]?.headers['x-gc-client']).toBe('web')
    expect(calls[2]?.body).toEqual({
      reason: 'Issued in error, confirmed by review',
      code: '123456',
    })
    expect(calls[3]?.headers['x-gc-client']).toBe('web')
    expect(calls[3]?.body).toEqual({
      decision: 'GRANTED',
      resolutionNote: 'Sanction reversed on review.',
      code: '123456',
    })
  })

  it('surfaces the reauthentication requirement, owner protection and cleanup gate errors verbatim', async () => {
    stubFetch(() =>
      json(403, {
        error: { code: 'REAUTH_REQUIRED', message: 'Confirm your authenticator code to continue.' },
      }),
    )
    await expect(
      liftAdminPenalty(PENALTY_REF, { reason: 'Lifting this penalty now' }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'REAUTH_REQUIRED',
      message: 'Confirm your authenticator code to continue.',
    })

    stubFetch(() =>
      json(409, {
        error: {
          code: 'OWNER_PROTECTED',
          message: 'The owner account cannot be sanctioned or deleted.',
        },
      }),
    )
    await expect(
      adminUserActionRequest(USER_REF, {
        action: 'BAN_PERMANENT',
        reason: 'Testing owner protection',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'OWNER_PROTECTED' })

    // Confirmed deletion (Phase 22): the server answers with no user and no status.
    stubFetch(() =>
      json(200, {
        user: null,
        status: null,
        message: 'Account permanently deleted.',
      }),
    )
    await expect(
      adminUserActionRequest(USER_REF, {
        action: 'DELETE',
        reason: 'Confirmed deletion request',
        code: '123456',
      }),
    ).resolves.toEqual({
      user: null,
      status: null,
      message: 'Account permanently deleted.',
    })
  })

  it('reports a malformed penalty payload as a bad response and a network failure as offline', async () => {
    stubFetch(() => json(200, { ...PENALTY_DETAIL, appealsCount: 1 }))
    await expect(fetchAdminPenalties({ tab: 'active' })).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })

    stubFetch(() => json(200, { items: [], nextCursor: null }))
    await expect(fetchAdminPenalty(PENALTY_REF)).rejects.toMatchObject({
      status: 502,
      code: 'BAD_RESPONSE',
    })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down')
      }),
    )
    const offline = await fetchAdminSession().catch((error: unknown) => error)
    expect(offline).toBeInstanceOf(ApiRequestError)
    expect(offline).toMatchObject({ status: 0, code: 'NETWORK' })
  })
})

describe('admin helper formatters (P20.05)', () => {
  it('formats countdowns as mm:ss, h:mm:ss and "Nd HH:MM"', () => {
    expect(formatCountdown(0)).toBe('00:00')
    expect(formatCountdown(-12)).toBe('00:00')
    expect(formatCountdown(582)).toBe('09:42')
    expect(formatCountdown(59.9)).toBe('00:59')
    expect(formatCountdown(3600)).toBe('1:00:00')
    expect(formatCountdown(3723)).toBe('1:02:03')
    expect(formatCountdown(86_400 + 3 * 3600 + 4 * 60 + 5)).toBe('1d 03:04')
    expect(formatCountdown(3 * 86_400 + 45)).toBe('3d 00:00')
  })

  it('formats queue ages and reference-36 feedback ages', () => {
    const now = Date.UTC(2026, 11, 21, 12, 0, 0)
    const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()
    expect(formatQueueAge('not a date', now)).toBe('')
    expect(formatQueueAge(ago(5), now)).toBe('just now')
    expect(formatQueueAge(ago(59), now)).toBe('just now')
    expect(formatQueueAge(ago(60), now)).toBe('1 min ago')
    expect(formatQueueAge(ago(59 * 60), now)).toBe('59 min ago')
    expect(formatQueueAge(ago(3600), now)).toBe('1 hr ago')
    expect(formatQueueAge(ago(23 * 3600), now)).toBe('23 hr ago')
    expect(formatQueueAge(ago(24 * 3600), now)).toBe('1 day ago')
    expect(formatQueueAge(ago(5 * 24 * 3600), now)).toBe('5 days ago')
    // Future timestamps never render negative ages.
    expect(formatQueueAge(ago(-120), now)).toBe('just now')

    expect(formatFeedbackAge('not a date', now)).toBe('')
    expect(formatFeedbackAge(ago(30), now)).toBe('just now')
    expect(formatFeedbackAge(ago(5 * 60), now)).toBe('5 minutes ago')
    expect(formatFeedbackAge(ago(3600), now)).toBe('1 hours ago')
    expect(formatFeedbackAge(ago(5 * 3600), now)).toBe('5 hours ago')
    expect(formatFeedbackAge(ago(2 * 24 * 3600), now)).toBe('2 days ago')
  })

  it('formats joined dates in UTC and full timestamps as a local date-time', () => {
    expect(formatJoinedDate('not a date')).toBe('')
    expect(formatJoinedDate('2026-12-16T23:30:00.000Z')).toBe('16 Dec 2026')
    expect(formatJoinedDate('2026-01-01T00:00:00.000Z')).toBe('1 Jan 2026')
    expect(formatDateTime('not a date')).toBe('')
    expect(formatDateTime(NOW)).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/)
  })

  it('labels audit actions and penalty reasons, falling back verbatim', () => {
    expect(auditActionLabel('admin.user.ban_permanent')).toBe('Permanent ban issued')
    expect(auditActionLabel('admin.appeal.resolve')).toBe('Appeal decided')
    expect(auditActionLabel('custom.event')).toBe('custom.event')
    expect(penaltyReasonLabel({ reason: '  Spam in lobby  ', ruleCode: 'OWNER_SUSPENSION' })).toBe(
      'Spam in lobby',
    )
    expect(penaltyReasonLabel({ reason: '   ', ruleCode: 'OWNER_BAN_TIMED' })).toBe(
      'Owner sanction',
    )
    expect(penaltyReasonLabel({ reason: '', ruleCode: 'OWNER_BAN_PERMANENT' })).toBe(
      'Owner sanction',
    )
    expect(penaltyReasonLabel({ reason: '', ruleCode: 'abusive_language' })).toBe(
      'abusive_language',
    )
    expect(penaltyReasonLabel({ reason: '', ruleCode: null })).toBe('Rule violation')
  })

  it('closes the console only for a missing/expired admin session, never for an action-level MFA failure', () => {
    // The API's session-lost answer: no, expired or revoked admin session.
    expect(
      isAdminSessionLostError(
        new ApiRequestError(401, 'UNAUTHORIZED', 'Owner sign-in is required.'),
      ),
    ).toBe(true)

    // Wrong authenticator/recovery code in a dialog: also a 401, same code,
    // different message. The session is fine; the dialog must show the error
    // and ask for a current code instead of bouncing the owner to sign-in.
    expect(
      isAdminSessionLostError(
        new ApiRequestError(401, 'UNAUTHORIZED', 'Authenticator or recovery code is incorrect.'),
      ),
    ).toBe(false)
    // The 5-minute MFA window lapsed: REAUTH_REQUIRED, dialog asks for a code.
    expect(
      isAdminSessionLostError(
        new ApiRequestError(
          403,
          'REAUTH_REQUIRED',
          'Confirm this action with a current authenticator code or recovery code.',
        ),
      ),
    ).toBe(false)
    // Role/ownership refusals and throttling keep the console open too.
    expect(
      isAdminSessionLostError(
        new ApiRequestError(409, 'OWNER_PROTECTED', 'The owner account is protected.'),
      ),
    ).toBe(false)
    expect(
      isAdminSessionLostError(new ApiRequestError(429, 'RATE_LIMITED', 'Too many requests.')),
    ).toBe(false)
    expect(
      isAdminSessionLostError(new ApiRequestError(401, 'FORBIDDEN', 'Owner sign-in is required.')),
    ).toBe(false)
    expect(isAdminSessionLostError(new Error('Owner sign-in is required.'))).toBe(false)
    expect(isAdminSessionLostError(null)).toBe(false)
  })
})
