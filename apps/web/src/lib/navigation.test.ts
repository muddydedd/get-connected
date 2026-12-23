import { describe, expect, it } from 'vitest'
import {
  ADMIN_TABS,
  IMPLEMENTED_ROUTES,
  MEMBER_DESTINATIONS,
  RAIL_ITEMS,
  SETTINGS_TABS,
  isImplemented,
  isNavItemActive,
  prefetchFor,
} from './navigation'

/**
 * Phase 22 (P22.03) route ledger: the navigation models only expose live
 * routes, and anything outside the build stays behind the "not open yet" gate.
 */

describe('navigation route ledger (Phase 22, P22.03)', () => {
  it('matches a page and its descendants, never a lookalike prefix', () => {
    expect(isNavItemActive('/rooms', '/rooms')).toBe(true)
    expect(isNavItemActive('/rooms/abc', '/rooms')).toBe(true)
    expect(isNavItemActive('/rooms-archive', '/rooms')).toBe(false)
    expect(isNavItemActive('/', '/')).toBe(true)
    expect(isNavItemActive('/privacy', '/')).toBe(false)
    expect(isNavItemActive(null, '/rooms')).toBe(false)
    expect(isNavItemActive(undefined, '/rooms')).toBe(false)
  })

  it('keeps every rail, settings and owner-console destination on a live route', () => {
    for (const item of [...RAIL_ITEMS, ...SETTINGS_TABS, ...ADMIN_TABS]) {
      expect(IMPLEMENTED_ROUTES, item.href).toContain(item.href)
      expect(isImplemented(item.href), item.href).toBe(true)
      expect(prefetchFor(item.href), item.href).toBeUndefined()
    }
  })

  it('routes every member destination that has a page and marks only statistics as in-page', () => {
    for (const destination of MEMBER_DESTINATIONS) {
      if (destination.href === null) {
        expect(destination.key).toBe('statistics')
        continue
      }
      expect(isImplemented(destination.href), destination.key).toBe(true)
      expect(prefetchFor(destination.href), destination.key).toBeUndefined()
    }
    // A query string never changes the route decision (/friends?tab=blocked).
    expect(isImplemented('/friends?tab=blocked')).toBe(true)
    expect(prefetchFor('/friends?tab=blocked')).toBeUndefined()
  })

  it('keeps the not-open-yet gate for routes outside the build', () => {
    expect(isImplemented('/help')).toBe(false)
    expect(isImplemented('/lab')).toBe(false)
    expect(prefetchFor('/help')).toBe(false)
    expect(prefetchFor('/missing')).toBe(false)
    expect(isImplemented('/missing')).toBe(false)
  })

  it('lists unique routes and never lists the retired play entry', () => {
    expect(new Set(IMPLEMENTED_ROUTES).size).toBe(IMPLEMENTED_ROUTES.length)
    expect(IMPLEMENTED_ROUTES).not.toContain('/play')
    expect(IMPLEMENTED_ROUTES).not.toContain('/help')
  })
})
