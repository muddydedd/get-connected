// Student-email verification ticket minting for local measurement tools
// (post-handoff owner feature).
//
// `POST /api/auth/register` now requires a short-lived verification ticket
// signed with the shared APP_SECRET. Tools that create members through the
// public HTTP API on isolated infrastructure (measure-perf, measure-load) mint
// the same HMAC ticket that `POST /api/auth/google` issues after checking a
// real Google ID token. Nothing here weakens the API: the ticket is only valid
// for a unique address on an allow-listed university domain.
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TICKET_KEY_CONTEXT = 'getconnected:student-verification-ticket:v1'
const TICKET_TTL_SECONDS = 30 * 60

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const domainsFile = resolve(repoRoot, 'packages', 'db', 'catalog', 'email-domains.json')

let catalog
function domainsFor(universitySlug) {
  catalog ??= JSON.parse(readFileSync(domainsFile, 'utf8'))
  const domains = catalog.universities?.[universitySlug]
  if (!Array.isArray(domains) || domains.length === 0) {
    throw new Error(`No allow-listed student-email domain for ${universitySlug}`)
  }
  return domains
}

/**
 * Mints a fresh verification ticket for a unique student email at
 * `universitySlug`. `appSecret` is the API's APP_SECRET.
 */
export function mintVerificationTicket({ universitySlug, appSecret, now = new Date() }) {
  if (!appSecret) throw new Error('APP_SECRET is required to mint a verification ticket')
  const domain = domainsFor(universitySlug)[0]
  const suffix = randomBytes(5).toString('hex')
  const email = `student.${suffix}@${domain}`
  const issuedAt = Math.floor(now.getTime() / 1000)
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
  const key = createHmac('sha256', appSecret).update(TICKET_KEY_CONTEXT).digest()
  const signature = createHmac('sha256', key).update(payloadPart).digest('base64url')
  return `${payloadPart}.${signature}`
}
