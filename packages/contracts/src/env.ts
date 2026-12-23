import { z } from 'zod'
import { GOOGLE_CLIENT_ID_PATTERN } from './google-verification.js'
import { PENALTY_SECONDS, PENALTY_SECONDS_MIN } from './moderation.js'
import {
  SIGNUP_MIN_AGE_CEILING,
  SIGNUP_MIN_AGE_DEFAULT,
  SIGNUP_MIN_AGE_FLOOR,
} from './registration.js'

/**
 * Validated environment contract shared by the API, gateway and web server.
 * Values are validated once at process start; invalid configuration fails fast
 * and never echoes secret values in the error output.
 */

const EXAMPLE_VALUES = new Set([
  'replace-with-at-least-32-random-characters-local-only',
  'local_dev_only_change_me',
  'local_redis_only_change_me',
])

const portNumber = z.coerce.number().int().min(1).max(65535)

const httpUrl = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'http:' || url.protocol === 'https:'
    } catch {
      return false
    }
  }, 'must be an http(s) URL')

const redisUrl = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'redis:' || url.protocol === 'rediss:'
    } catch {
      return false
    }
  }, 'must be a redis:// or rediss:// URL')

const postgresUrl = z
  .string()
  .min(1)
  .refine(
    (value) => /^postgres(ql)?:\/\//.test(value),
    'must be a postgres:// or postgresql:// URL',
  )

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    GATEWAY_PORT: portNumber.default(8080),
    WEB_PORT: portNumber.default(3000),
    API_PORT: portNumber.default(4000),
    WEB_ORIGIN: httpUrl.default('http://localhost:8080'),
    API_INTERNAL_URL: httpUrl.default('http://127.0.0.1:4000'),
    NEXT_PUBLIC_APP_ORIGIN: httpUrl.default('http://localhost:8080'),
    DATABASE_URL: postgresUrl,
    REDIS_URL: redisUrl.optional(),
    /**
     * Realtime presence tuning (Phase 11). Defaults are the contract values
     * (60 s lease, 10 s reconnect grace); integration tests use short leases.
     */
    PRESENCE_LEASE_SECONDS: z.coerce.number().int().min(2).max(600).default(60),
    PRESENCE_GRACE_SECONDS: z.coerce.number().int().min(0).max(120).default(10),
    /**
     * Matchmaking tuning (Phase 12, P12.04). After this short schedule a
     * waiting anchor widens its pool to eligible candidates below the good
     * similarity threshold; the worker runs one bounded cycle every tick.
     */
    MATCH_WIDEN_AFTER_SECONDS: z.coerce.number().int().min(1).max(120).default(6),
    MATCH_TICK_MS: z.coerce.number().int().min(100).max(5000).default(500),
    /**
     * Room reconnect timeout (Phase 14, P14.05). A room ends with reason
     * `timeout` (peers are told and offered a fresh search) when one of its
     * members has held no presence lease for this long. Shorter values exist
     * only so integration tests can observe the timeout without waiting.
     */
    ROOM_RECONNECT_GRACE_SECONDS: z.coerce.number().int().min(1).max(600).default(60),
    /**
     * Automated moderation penalty after the fifth confirmed violation (Phase
     * 13, P13.03). The product value is 600 seconds (ten minutes); shorter
     * values exist only so integration tests can observe expiry without
     * waiting ten minutes. Production keeps the default.
     */
    MODERATION_PENALTY_SECONDS: z.coerce
      .number()
      .int()
      .min(PENALTY_SECONDS_MIN)
      .max(PENALTY_SECONDS)
      .default(PENALTY_SECONDS),
    /**
     * Extra browser origins allowed to open the Socket.IO transport, comma
     * separated (for example the standalone Next preview origin in E2E).
     * The configured WEB_ORIGIN is always allowed.
     */
    SOCKET_ALLOWED_ORIGINS: z.string().optional(),
    /**
     * Test-only deterministic game adapter (Phase 17, P17.05): replaces both
     * real adapters (Ludo, Phase 18; Chess, Phase 19) with the tiny take-away
     * race so the shared lifecycle contract can be exercised on its own. It is
     * ignored unless NODE_ENV is not production and is never used by E2E,
     * integration real-game suites or the visual capture topology.
     */
    GAMES_TEST_ADAPTER: z.enum(['true', 'false']).optional(),
    /**
     * Game invitation lifetime in seconds (Phase 17). Defaults to
     * GAME_INVITE_TTL_SECONDS (60); tests shorten it to exercise expiry.
     */
    GAME_INVITE_TTL_SECONDS: z.coerce.number().int().min(1).max(600).optional(),
    APP_SECRET: z.string().min(32, 'must be at least 32 characters'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    VISUAL_BASE_URL: httpUrl.optional(),
    /**
     * Minimum age to create an account (P06.02). Default 16 is provisional:
     * the owner must confirm the legal minimum before public use.
     */
    SIGNUP_MIN_AGE_YEARS: z.coerce
      .number()
      .int()
      .min(SIGNUP_MIN_AGE_FLOOR)
      .max(SIGNUP_MIN_AGE_CEILING)
      .default(SIGNUP_MIN_AGE_DEFAULT),
    /**
     * Age policy (Phase 22, P22.02). Members below ADULT_AGE_YEARS (18) form
     * their own matching pool. Mixing the minor and adult pools in
     * matchmaking is refused unless the owner explicitly approves it here.
     */
    AGE_GROUP_MIXING_APPROVED: z.enum(['true', 'false']).default('false'),
    /**
     * Retention sweep interval in seconds (Phase 22, P22.01). The API runs one
     * bounded cleanup pass per interval (expired sessions, used recovery
     * codes, old notifications, resolved safety records, raw metric rows).
     * 0 disables the background timer; tests call the cleanup directly.
     */
    RETENTION_SWEEP_SECONDS: z.coerce.number().int().min(0).max(86_400).default(21_600),
    /**
     * Google OAuth web client ID used for student-email verification (post-
     * handoff owner feature). The same value is read by the API (ID-token
     * audience check) and by the web server (passed to the signup page for
     * Google Identity Services). When unset, verification is unavailable and
     * member registration fails closed with GOOGLE_NOT_CONFIGURED. Not a secret.
     */
    GOOGLE_CLIENT_ID: z
      .string()
      .trim()
      .regex(
        GOOGLE_CLIENT_ID_PATTERN,
        'must be a Google OAuth web client ID (*.apps.googleusercontent.com)',
      )
      .optional(),
    /**
     * Test seams for Google token verification. Ignored when NODE_ENV is
     * production: deployed builds always use Google's issuer and key set.
     */
    GOOGLE_JWKS_URL: httpUrl.optional(),
    GOOGLE_ISSUER: z.string().trim().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    const production = env.NODE_ENV === 'production'

    if (production && !env.REDIS_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['REDIS_URL'],
        message: 'Redis is required in production (live state, queues and rate limits)',
      })
    }

    if (production) {
      if (!env.WEB_ORIGIN.startsWith('https://')) {
        ctx.addIssue({
          code: 'custom',
          path: ['WEB_ORIGIN'],
          message: 'must use https in production',
        })
      }
      if (env.APP_SECRET.includes('replace-with')) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_SECRET'],
          message: 'must not use the example value in production',
        })
      }
      if (env.DATABASE_URL.includes('local_dev_only_change_me')) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'must not use the local example password in production',
        })
      }
    }

    if (env.REDIS_URL && production === false && EXAMPLE_VALUES.has(env.APP_SECRET)) {
      // Development may use the documented example secret; nothing to do.
    }
  })

export type ServerEnv = z.infer<typeof serverEnvSchema>

export interface EnvIssue {
  path: string
  message: string
}

export class EnvValidationError extends Error {
  readonly issues: EnvIssue[]

  constructor(issues: EnvIssue[]) {
    super(
      'Invalid environment configuration: ' +
        issues.map((issue) => `${issue.path || '(root)'}: ${issue.message}`).join('; '),
    )
    this.name = 'EnvValidationError'
    this.issues = issues
  }
}

function clean(source: Record<string, string | undefined>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string' && value.trim() !== '') result[key] = value.trim()
  }
  return result
}

/**
 * Managed hosts (Render sets RENDER_EXTERNAL_URL on every web service) know
 * the public https origin of the service, while the app's own variables name
 * the same value. When WEB_ORIGIN / NEXT_PUBLIC_APP_ORIGIN are not set
 * explicitly, derive both from RENDER_EXTERNAL_URL so a blueprint deploy
 * needs no manually copied URL. Explicit values always win, and hosts that do
 * not set RENDER_EXTERNAL_URL keep the http://localhost:8080 defaults.
 */
function applyPlatformOrigins(
  source: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const external = source.RENDER_EXTERNAL_URL?.trim()
  if (!external) return source
  const result = { ...source }
  if (!result.WEB_ORIGIN || result.WEB_ORIGIN.trim() === '') result.WEB_ORIGIN = external
  if (!result.NEXT_PUBLIC_APP_ORIGIN || result.NEXT_PUBLIC_APP_ORIGIN.trim() === '') {
    result.NEXT_PUBLIC_APP_ORIGIN = external
  }
  return result
}

/**
 * Parse and validate environment variables. Throws EnvValidationError with a
 * safe, value-free list of problems when the configuration is unusable.
 */
export function parseServerEnv(
  source: Record<string, string | undefined> = process.env,
): ServerEnv {
  const result = serverEnvSchema.safeParse(clean(applyPlatformOrigins(source)))
  if (!result.success) {
    const issues: EnvIssue[] = result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }))
    throw new EnvValidationError(issues)
  }
  return result.data
}

export function isEnvValidationError(error: unknown): error is EnvValidationError {
  return error instanceof EnvValidationError
}

/**
 * Load the root .env file when present (Node 20.12+). Existing process
 * variables always win, so shells, CI and Compose can override file values.
 */
export function loadRootDotEnv(path: string): boolean {
  try {
    // process.loadEnvFile keeps already-defined variables untouched.
    process.loadEnvFile(path)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return false
    throw error
  }
}
