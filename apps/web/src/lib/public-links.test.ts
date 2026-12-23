import { describe, expect, it } from 'vitest'
import { IMPLEMENTED_ROUTES, isImplemented, prefetchFor } from './navigation'
import { POLICY_DOCUMENTS } from './public-content'
import {
  FOOTER_INFO_LINKS,
  FOOTER_ROUTE_LINKS,
  LEGAL_LINKS,
  STAGED_LINKS,
  STAGED_NOTICES,
  entryHref,
  entryStagedKey,
  type StagedKey,
} from './public-links'

/**
 * Phase 05 unit tests: the staged-link registry (P05.05), route tracking and
 * the legal-document links (P05.04). Pure logic, node environment.
 */

const STAGED_KEYS: readonly StagedKey[] = [
  'signup',
  'login',
  'guest',
  'rooms',
  'dashboard',
  'feedback',
  'chats',
  'notifications',
  'friends',
  'games',
  'blocks',
]

describe('staged public entry points', () => {
  it('lists every staged key with its owner phase and a non-empty notice', () => {
    expect(STAGED_LINKS.map((record) => record.key).sort()).toEqual([...STAGED_KEYS].sort())
    for (const record of STAGED_LINKS) {
      const notice = STAGED_NOTICES[record.key]
      expect(notice.title.length).toBeGreaterThan(0)
      expect(notice.body.length).toBeGreaterThan(0)
      // The notice must be honest about the destination not being open yet.
      expect(notice.title.toLowerCase()).toContain('not open yet')
    }
  })

  it('resolves every gated entry point to a live route (Phase 22 ledger)', () => {
    // P22.03: every entry point is live - the routes exist in the running
    // build, prefetch is allowed and no production control shows a notice.
    for (const record of STAGED_LINKS) {
      expect(record.href, record.key).not.toBeNull()
      expect(isImplemented(record.href!), `${record.key} -> ${record.href}`).toBe(true)
      expect(prefetchFor(record.href!), `${record.key} -> ${record.href}`).not.toBe(false)
    }
    // The unused `play` key (never a route) was retired from the ledger.
    expect(STAGED_LINKS.some((record) => (record.key as string) === 'play')).toBe(false)
  })

  it('routes guests and anonymous visitors through /guest and members straight to /rooms', () => {
    expect(entryHref('anonymous')).toBe('/guest')
    expect(entryHref('guest')).toBe('/guest')
    expect(entryHref('member')).toBe('/rooms')
    expect(entryStagedKey('anonymous')).toBe('guest')
    expect(entryStagedKey('guest')).toBe('guest')
    expect(entryStagedKey('member')).toBe('rooms')
    const guest = STAGED_LINKS.find((record) => record.key === 'guest')
    const rooms = STAGED_LINKS.find((record) => record.key === 'rooms')
    expect(guest?.href).toBe(entryHref('guest'))
    expect(rooms?.href).toBe(entryHref('member'))
    expect(guest?.owner).toBe('07')
    expect(rooms?.owner).toBe('12')
  })

  it('pins the owner phases for the remaining staged entries', () => {
    const owners = Object.fromEntries(STAGED_LINKS.map((record) => [record.key, record.owner]))
    expect(owners).toEqual({
      signup: '06',
      login: '07',
      guest: '07',
      rooms: '12',
      dashboard: '13',
      feedback: '15',
      chats: '16',
      notifications: '16',
      friends: '10',
      games: '17',
      blocks: '10',
    })
  })
})

describe('route tracking and legal links', () => {
  it('serves the landing page, signup, auth routes, the offline screen and the four legal documents', () => {
    expect([...IMPLEMENTED_ROUTES].sort()).toEqual(
      [
        '/',
        '/account',
        // Phase 20: separate owner sign-in and the owner-only console routes;
        // Phase 21 adds the owner analytics route.
        '/admin',
        '/admin/analytics',
        '/admin/feedback',
        '/admin/login',
        '/admin/penalties',
        '/admin/reports',
        '/admin/users',
        '/dashboard',
        '/feedback',
        '/forgot-password',
        '/friends',
        '/friends/requests',
        '/games',
        '/guidelines',
        '/guest',
        '/login',
        '/messages',
        '/notifications',
        '/offline',
        '/penalty',
        '/privacy',
        '/matchmaking',
        '/profile',
        '/reset-password',
        '/rooms',
        '/safety',
        '/settings/account',
        '/settings/appearance',
        '/settings/interests',
        '/settings/privacy',
        '/settings/profile',
        '/settings/security',
        '/signup',
        '/terms',
      ].sort(),
    )
    for (const href of [
      '/',
      '/guidelines',
      '/privacy',
      '/terms',
      '/safety',
      '/offline',
      '/signup',
      '/login',
      '/forgot-password',
      '/reset-password',
      '/guest',
      '/account',
      '/dashboard',
      '/friends',
      '/friends/requests',
      '/profile',
      '/rooms',
      '/games',
      '/matchmaking',
      '/messages',
      '/notifications',
      '/settings/profile',
      '/settings/interests',
      '/settings/appearance',
      '/settings/account',
      '/settings/privacy',
      '/settings/security',
      '/feedback',
    ]) {
      expect(isImplemented(href)).toBe(true)
      expect(prefetchFor(href)).toBeUndefined()
    }
  })

  it('treats unknown and later-phase routes as not implemented and opts out of prefetch', () => {
    for (const href of ['/chats', '/play', '/loginx', '/missing']) {
      expect(isImplemented(href)).toBe(false)
      expect(prefetchFor(href)).toBe(false)
    }
    // Query strings and fragments do not change the route decision.
    expect(isImplemented('/privacy?from=footer#top')).toBe(true)
    expect(prefetchFor('/terms#safety')).toBeUndefined()
  })

  it('does not treat a prefix as the same route', () => {
    expect(isImplemented('/privacy-extra')).toBe(false)
    expect(isImplemented('/guidelines/old')).toBe(true) // child routes are active states
  })

  it('keeps footer controls in the reference order with Feedback as a live route (Phase 15)', () => {
    expect(FOOTER_INFO_LINKS.map((item) => item.label)).toEqual([
      'How it works',
      'Games',
      'Guidelines',
    ])
    expect(FOOTER_ROUTE_LINKS).toEqual([{ key: 'feedback', label: 'Feedback', href: '/feedback' }])
  })

  it('lists every legal document (and /safety) with a summary and an implemented route', () => {
    expect(LEGAL_LINKS.map((link) => link.href)).toEqual([
      '/guidelines',
      '/safety',
      '/privacy',
      '/terms',
    ])
    for (const link of LEGAL_LINKS) {
      expect(link.label.length).toBeGreaterThan(0)
      expect(link.summary.length).toBeGreaterThan(0)
      expect(isImplemented(link.href)).toBe(true)
    }
    const documented = new Set(POLICY_DOCUMENTS.map((doc) => doc.path))
    for (const doc of POLICY_DOCUMENTS) {
      expect(documented.has(doc.path)).toBe(true)
      expect(LEGAL_LINKS.some((link) => link.href === doc.path)).toBe(true)
    }
  })
})
