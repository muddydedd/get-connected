import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Student-email verification ticket helper for browser E2E specs
 * (post-handoff owner feature).
 *
 * Several specs (`phase14` onwards) create real members by posting directly to
 * the running API's `POST /api/auth/register`. That route now requires a
 * short-lived verification ticket signed with the shared `APP_SECRET` (issued
 * by `POST /api/auth/google` after a real Google ID-token check). The spec
 * process cannot obtain a real Google token, so this helper mints tickets with
 * the same HMAC scheme and the same `APP_SECRET` the E2E API child process
 * loads from the repository `.env` - exactly what
 * `tests/integration/helpers/verification.ts` does for integration tests.
 *
 * Only the browser signup journey (`phase06-signup.spec.ts`) is affected by
 * the Google button itself; it stubs the Google script and `/api/auth/google`
 * in the browser (`tests/e2e/helpers/google.ts`).
 */

const TICKET_KEY_CONTEXT = 'getconnected:student-verification-ticket:v1'
const TICKET_TTL_SECONDS = 1800

function findRepoRoot(): string {
  let dir = process.cwd()
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`Could not find the getconnected repository root from ${process.cwd()}`)
}

const REPO_ROOT = findRepoRoot()

/** Reads one key from the repository `.env` without overriding process.env. */
function readDotEnvValue(key: string): string | undefined {
  const file = resolve(REPO_ROOT, '.env')
  if (!existsSync(file)) return undefined
  for (const rawLine of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match || match[1] !== key) continue
    let value = (match[2] ?? '').trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    return value
  }
  return undefined
}

let cachedSecret: string | undefined

function appSecret(): string {
  if (cachedSecret) return cachedSecret
  const secret = process.env['APP_SECRET'] ?? readDotEnvValue('APP_SECRET')
  if (!secret) {
    throw new Error(
      'APP_SECRET is required to mint E2E verification tickets (set it or provide the root .env)',
    )
  }
  cachedSecret = secret
  return secret
}

interface DomainCatalog {
  universities: Record<string, string[]>
}

let cachedDomains: DomainCatalog | undefined

function domainsFor(universitySlug: string): string[] {
  cachedDomains ??= JSON.parse(
    readFileSync(resolve(REPO_ROOT, 'packages', 'db', 'catalog', 'email-domains.json'), 'utf8'),
  ) as DomainCatalog
  const domains = cachedDomains.universities[universitySlug]
  if (!domains || domains.length === 0) {
    throw new Error(`No allow-listed student-email domain for ${universitySlug}`)
  }
  return domains
}

/**
 * Mints a fresh verification ticket for a unique student email at
 * `universitySlug` (same HMAC format as the API's ticket issuer).
 */
export function e2eVerificationTicket(universitySlug: string): string {
  const domain = domainsFor(universitySlug)[0]
  const suffix = randomBytes(5).toString('hex')
  const email = `student.${suffix}@${domain}`
  const issuedAt = Math.floor(Date.now() / 1000)
  const payloadPart = Buffer.from(
    JSON.stringify({
      v: 1,
      email,
      sub: `google-sub-${suffix}`,
      uni: universitySlug,
      iat: issuedAt,
      exp: issuedAt + TICKET_TTL_SECONDS,
    }),
    'utf8',
  ).toString('base64url')
  const key = createHmac('sha256', appSecret()).update(TICKET_KEY_CONTEXT).digest()
  const signature = createHmac('sha256', key).update(payloadPart).digest('base64url')
  return `${payloadPart}.${signature}`
}
