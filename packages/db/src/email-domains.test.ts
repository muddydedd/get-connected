import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  allUniversityEmailDomains,
  emailMatchesUniversity,
  findUniversityByEmailDomain,
  universityEmailDomains,
} from './email-domains.js'
import { isStudentIdentityConstraint } from './repositories/registration.js'

/**
 * Student-email domain allow-list (post-handoff owner feature).
 *
 * The generated catalog file must cover exactly the universities in
 * universities.json, every domain must be a plain lower-case host name owned
 * by one university, and lookups must never accept a lookalike domain.
 */

interface CatalogUniversity {
  slug: string
  shortName: string
}

const catalog = JSON.parse(
  readFileSync(new URL('../catalog/universities.json', import.meta.url), 'utf8'),
) as { universities: CatalogUniversity[] }

const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

describe('university email-domain catalog', () => {
  it('lists exactly the catalog universities, with plain unique host names', () => {
    const map = allUniversityEmailDomains()
    const catalogSlugs = catalog.universities.map((entry) => entry.slug).sort()
    expect([...map.keys()].sort()).toEqual(catalogSlugs)

    const owners = new Map<string, string>()
    let withDomain = 0
    for (const [slug, domains] of map) {
      if (domains.length > 0) withDomain += 1
      for (const domain of domains) {
        expect(domain, `${slug} -> ${domain}`).toMatch(HOST_PATTERN)
        expect(domain.startsWith('www.'), `${slug} -> ${domain}`).toBe(false)
        expect(owners.get(domain), `${domain} is listed twice`).toBeUndefined()
        owners.set(domain, slug)
      }
    }
    // The generated file covers the large majority of the catalog; entries
    // without a confirmed domain stay empty and cannot be verified.
    expect(withDomain).toBeGreaterThanOrEqual(150)
    expect(universityEmailDomains('no-such-university')).toEqual([])
  })

  it('includes the curated domains for well-known universities', () => {
    expect(universityEmailDomains('independent-university-bangladesh')).toEqual(['iub.edu.bd'])
    expect(universityEmailDomains('north-south-university')).toEqual(['northsouth.edu'])
    expect(universityEmailDomains('american-international-university-bangladesh')).toEqual([
      'aiub.ac.bd',
      'aiub.edu',
    ])
    expect(universityEmailDomains('brac-university')).toEqual(['bracu.ac.bd', 'g.bracu.ac.bd'])
    expect(universityEmailDomains('university-of-dhaka')).toContain('du.ac.bd')
    expect(universityEmailDomains('bangladesh-university-of-engineering-technology')).toContain(
      'buet.ac.bd',
    )
  })

  it('matches an email only on its university domain or a subdomain of it', () => {
    expect(emailMatchesUniversity('Student@IUB.EDU.BD', 'independent-university-bangladesh')).toBe(
      true,
    )
    expect(emailMatchesUniversity('student@g.bracu.ac.bd', 'brac-university')).toBe(true)
    expect(emailMatchesUniversity('student@mail.bracu.ac.bd', 'brac-university')).toBe(true)
    // Wrong university, personal mailbox, lookalike domain and invalid input.
    expect(
      emailMatchesUniversity('student@northsouth.edu', 'independent-university-bangladesh'),
    ).toBe(false)
    expect(emailMatchesUniversity('student@gmail.com', 'independent-university-bangladesh')).toBe(
      false,
    )
    expect(
      emailMatchesUniversity('student@notiub.edu.bd', 'independent-university-bangladesh'),
    ).toBe(false)
    expect(
      emailMatchesUniversity(
        'student@iub.edu.bd.evil.example',
        'independent-university-bangladesh',
      ),
    ).toBe(false)
    expect(emailMatchesUniversity('not-an-email', 'independent-university-bangladesh')).toBe(false)
    // A university with no confirmed domain cannot verify anyone.
    expect(
      emailMatchesUniversity('student@example.edu', 'brahmaputra-international-university'),
    ).toBe(false)
  })

  it('resolves a domain to its owning university and returns null otherwise', () => {
    expect(findUniversityByEmailDomain('iub.edu.bd')).toEqual({
      slug: 'independent-university-bangladesh',
      domain: 'iub.edu.bd',
    })
    // The most specific (longest) allow-listed domain wins.
    expect(findUniversityByEmailDomain('g.bracu.ac.bd')).toEqual({
      slug: 'brac-university',
      domain: 'g.bracu.ac.bd',
    })
    expect(findUniversityByEmailDomain('G.BRACU.AC.BD')).toEqual({
      slug: 'brac-university',
      domain: 'g.bracu.ac.bd',
    })
    expect(findUniversityByEmailDomain('cse.du.ac.bd')).toMatchObject({
      slug: 'university-of-dhaka',
      domain: 'du.ac.bd',
    })
    expect(findUniversityByEmailDomain('gmail.com')).toBeNull()
    expect(findUniversityByEmailDomain('notiub.edu.bd')).toBeNull()
    expect(findUniversityByEmailDomain('')).toBeNull()
  })
})

describe('student identity unique-constraint detection', () => {
  it('recognises only the email and Google-subject indexes (never the retried tag index)', () => {
    for (const constraint of [
      'users_email_key',
      'public.users_email_key',
      'email',
      'users_google_subject_id_key',
      'public.users_google_subject_id_key',
      'google_subject_id',
      'googleSubjectId',
    ]) {
      expect(isStudentIdentityConstraint(constraint), constraint).toBe(true)
    }
    for (const constraint of [
      undefined,
      '',
      'users_tag_key',
      'tag',
      'users_public_ref_key',
      'users_owner_slot_key',
    ]) {
      expect(isStudentIdentityConstraint(constraint), String(constraint)).toBe(false)
    }
  })
})
