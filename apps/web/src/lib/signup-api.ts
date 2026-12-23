import {
  hobbyPageSchema,
  interestPageSchema,
  majorPageSchema,
  registerResponseSchema,
  studentVerificationResponseSchema,
  universityPageSchema,
  universityRequestReceiptSchema,
  type HobbyOption,
  type InterestOption,
  type MajorOption,
  type RegisterResponse,
  type StudentVerificationResponse,
  type UniversityOption,
  type UniversityRequestReceipt,
} from '@getconnected/contracts'

/**
 * Small same-origin API client for the signup journey (Phase 06).
 *
 * Calls `/api/...` on the current origin (the gateway proxies those in the
 * standard topology; `app/api/[...path]/route.ts` forwards them when the web
 * server runs alone). Error envelopes from the API are turned into
 * `ApiRequestError`; secrets never appear in URLs, and nothing is logged.
 */

export interface ApiIssue {
  readonly path: string
  readonly message: string
}

export class ApiRequestError extends Error {
  readonly status: number
  readonly code: string
  readonly issues: readonly ApiIssue[]

  constructor(status: number, code: string, message: string, issues: readonly ApiIssue[] = []) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
    this.issues = issues
  }
}

/** Structural view of a Zod schema so this module needs no direct zod import. */
export interface SchemaParser<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false }
}

export const catalogParsers = {
  universities: universityPageSchema,
  majors: majorPageSchema,
  interests: interestPageSchema,
  hobbies: hobbyPageSchema,
} as const

export type CatalogKind = keyof typeof catalogParsers

export type CatalogItem<K extends CatalogKind> = K extends 'universities'
  ? UniversityOption
  : K extends 'majors'
    ? MajorOption
    : K extends 'interests'
      ? InterestOption
      : HobbyOption

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown
  } catch {
    return null
  }
}

function errorFromResponse(status: number, body: unknown): ApiRequestError {
  const envelope =
    body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined
  const record =
    envelope && typeof envelope === 'object' ? (envelope as Record<string, unknown>) : null
  const code = typeof record?.['code'] === 'string' ? record['code'] : 'HTTP_ERROR'
  const message =
    typeof record?.['message'] === 'string'
      ? record['message']
      : `Request failed with status ${status}`
  const details =
    record?.['details'] && typeof record['details'] === 'object'
      ? (record['details'] as Record<string, unknown>)
      : null
  const rawIssues = details && Array.isArray(details['issues']) ? details['issues'] : []
  const issues: ApiIssue[] = []
  for (const raw of rawIssues) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    issues.push({
      path: typeof item['path'] === 'string' ? item['path'] : '',
      message: typeof item['message'] === 'string' ? item['message'] : 'This value is not valid.',
    })
  }
  return new ApiRequestError(status, code, message, issues)
}

async function request<T>(
  url: string,
  init: { method: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal },
  parser: SchemaParser<T>,
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (init.body !== undefined) headers['content-type'] = 'application/json'
  // CSRF proof required by the API on every state-changing auth call
  // (Phase 07). Harmless on the catalog endpoints.
  if (init.method !== 'GET') headers['x-gc-client'] = 'web'

  let response: Response
  try {
    response = await fetch(url, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: init.signal,
    })
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new ApiRequestError(0, 'NETWORK', 'The service could not be reached.')
  }

  const body = await readJson(response)
  if (!response.ok) throw errorFromResponse(response.status, body)
  const parsed = parser.safeParse(body)
  if (!parsed.success) {
    throw new ApiRequestError(502, 'BAD_RESPONSE', 'The service sent an unexpected response.')
  }
  return parsed.data
}

/** GET a catalog page (`/api/catalog/<kind>?limit=50&q=...`) and return its items. */
export async function fetchCatalogPage<K extends CatalogKind>(
  kind: K,
  options: { query?: string; signal?: AbortSignal; limit?: number } = {},
): Promise<Array<CatalogItem<K>>> {
  const params = new URLSearchParams({ limit: String(options.limit ?? 50) })
  const query = options.query?.trim()
  if (query) params.set('q', query)
  const page = await request(
    `/api/catalog/${kind}?${params.toString()}`,
    { method: 'GET', signal: options.signal },
    catalogParsers[kind] as unknown as SchemaParser<{
      items: Array<CatalogItem<K>>
      nextCursor: string | null
    }>,
  )
  return page.items
}

/**
 * POST /api/auth/google. Sends the Google Identity Services ID token (the
 * `credential` callback value) with the university the member selected. The
 * API checks the token and the email domain and returns a short-lived
 * verification ticket that registration requires.
 */
export async function verifyStudentEmail(payload: {
  credential: string
  universitySlug: string
}): Promise<StudentVerificationResponse> {
  return request(
    '/api/auth/google',
    {
      method: 'POST',
      body: { credential: payload.credential, universitySlug: payload.universitySlug },
    },
    studentVerificationResponseSchema,
  )
}

/** POST /api/auth/register. Resolves with the public account and one-time codes. */
export async function registerAccount(payload: unknown): Promise<RegisterResponse> {
  return request('/api/auth/register', { method: 'POST', body: payload }, registerResponseSchema)
}

export interface UniversityRequestPayload {
  readonly name: string
  readonly city?: string
  readonly website?: string
  readonly note?: string
}

/** POST /api/catalog/university-requests (stored as PENDING for admin review). */
export async function requestUniversity(
  payload: UniversityRequestPayload,
): Promise<UniversityRequestReceipt> {
  return request(
    '/api/catalog/university-requests',
    { method: 'POST', body: payload },
    universityRequestReceiptSchema,
  )
}
