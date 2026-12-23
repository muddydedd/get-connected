import { readFileSync } from 'node:fs'
import { emailAddressDomain, emailDomainMatches } from '@getconnected/contracts'

/**
 * University student-email domains (post-handoff owner feature).
 *
 * The allow-list is the generated catalog file `catalog/email-domains.json`
 * (see tools/gen-email-domains.mjs): official website hosts plus curated
 * overrides. It is read once and cached in memory; no database table is
 * involved, so the list cannot drift between environments.
 */

interface EmailDomainManifest {
  version: number
  universities: Record<string, string[]>
}

let cached: ReadonlyMap<string, readonly string[]> | null = null

function loadDomains(): ReadonlyMap<string, readonly string[]> {
  if (cached) return cached
  const url = new URL('../catalog/email-domains.json', import.meta.url)
  const parsed = JSON.parse(readFileSync(url, 'utf8')) as EmailDomainManifest
  if (!parsed || typeof parsed !== 'object' || typeof parsed.universities !== 'object') {
    throw new Error('email-domains.json is not a valid domain manifest')
  }
  const map = new Map<string, readonly string[]>()
  for (const [slug, domains] of Object.entries(parsed.universities)) {
    if (!Array.isArray(domains)) continue
    map.set(slug, domains.map((domain) => String(domain).trim().toLowerCase()).filter(Boolean))
  }
  cached = map
  return cached
}

/** Allow-listed student-email domains for a university slug (may be empty). */
export function universityEmailDomains(universitySlug: string): readonly string[] {
  return loadDomains().get(universitySlug) ?? []
}

/** Every allow-listed domain with its university slug (for diagnostics/tests). */
export function allUniversityEmailDomains(): ReadonlyMap<string, readonly string[]> {
  return loadDomains()
}

/**
 * True when `email` belongs to one of the university's allow-listed domains
 * (exact domain or a subdomain of an allow-listed domain).
 */
export function emailMatchesUniversity(email: string, universitySlug: string): boolean {
  const domain = emailAddressDomain(email)
  if (!domain) return false
  return universityEmailDomains(universitySlug).some((allowed) =>
    emailDomainMatches(domain, allowed),
  )
}

/**
 * Resolve the university whose allow-listed domain covers `domain`. The most
 * specific (longest) matching domain wins, so `g.bracu.ac.bd` resolves to BRAC
 * University both through its own entry and through `bracu.ac.bd`. Returns
 * null when no university lists the domain.
 */
export function findUniversityByEmailDomain(
  domain: string,
): { readonly slug: string; readonly domain: string } | null {
  const candidate = domain.trim().toLowerCase()
  if (!candidate) return null
  let best: { slug: string; domain: string } | null = null
  for (const [slug, domains] of loadDomains()) {
    for (const allowed of domains) {
      if (!emailDomainMatches(candidate, allowed)) continue
      if (!best || allowed.length > best.domain.length) best = { slug, domain: allowed }
    }
  }
  return best
}
