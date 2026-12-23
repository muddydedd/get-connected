import type { IconName } from '@/components/PixelIcon'

/**
 * Navigation models shared by the shells and their tests (Phase 04; ledger
 * completed in Phase 22, P22.03).
 * Every href in these models points at a live product route listed in
 * `IMPLEMENTED_ROUTES`; a route outside that list renders the custom 404 and
 * is never linked as a working destination (`StagedLink` shows a notice).
 */

export type RailKey = 'rooms' | 'games' | 'friends' | 'chats' | 'notifications'

export interface RailItem {
  readonly key: RailKey
  readonly href: string
  readonly label: string
  readonly icon: IconName
}

/** Member rail in the reference order (rooms, games, friends, chats, alerts). */
export const RAIL_ITEMS: readonly RailItem[] = [
  { key: 'rooms', href: '/rooms', label: 'Rooms', icon: 'rooms' },
  { key: 'games', href: '/games', label: 'Games', icon: 'games' },
  { key: 'friends', href: '/friends', label: 'Friends', icon: 'friends' },
  { key: 'chats', href: '/messages', label: 'Chats', icon: 'chats' },
  { key: 'notifications', href: '/notifications', label: 'Notifications', icon: 'bell' },
]

export type SettingsTabKey =
  'profile' | 'interests' | 'appearance' | 'account' | 'privacy' | 'security'

export interface SettingsTab {
  readonly key: SettingsTabKey
  readonly href: string
  readonly label: string
  readonly icon: IconName
}

/** Settings sections in the reference order (reference 21). */
export const SETTINGS_TABS: readonly SettingsTab[] = [
  { key: 'profile', href: '/settings/profile', label: 'Edit profile', icon: 'settingsProfile' },
  {
    key: 'interests',
    href: '/settings/interests',
    label: 'Interests & hobbies',
    icon: 'interests',
  },
  { key: 'appearance', href: '/settings/appearance', label: 'Appearance', icon: 'appearance' },
  { key: 'account', href: '/settings/account', label: 'Account', icon: 'account' },
  { key: 'privacy', href: '/settings/privacy', label: 'Privacy', icon: 'privacy' },
  { key: 'security', href: '/settings/security', label: 'Security', icon: 'lock' },
]

export type AdminTabKey = 'overview' | 'users' | 'reports' | 'analytics' | 'feedback' | 'penalties'

export interface AdminTab {
  readonly key: AdminTabKey
  readonly href: string
  readonly label: string
  readonly icon: IconName
}

/** Admin sections in the reference order (reference 32). */
export const ADMIN_TABS: readonly AdminTab[] = [
  { key: 'overview', href: '/admin', label: 'Overview', icon: 'adminOverview' },
  { key: 'users', href: '/admin/users', label: 'Users', icon: 'adminUsers' },
  { key: 'reports', href: '/admin/reports', label: 'Reports', icon: 'adminReports' },
  { key: 'analytics', href: '/admin/analytics', label: 'Analytics', icon: 'adminAnalytics' },
  { key: 'feedback', href: '/admin/feedback', label: 'Feedback', icon: 'feedback' },
  { key: 'penalties', href: '/admin/penalties', label: 'Penalties', icon: 'shield' },
]

/** True when `pathname` is the item's page or one of its descendants. */
export function isNavItemActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false
  if (href === '/') return pathname === '/'
  return pathname === href || pathname.startsWith(`${href}/`)
}

/**
 * Routes that exist in the current build. Phase 05 shipped the public pages
 * (`/`, `/guidelines`, `/privacy`, `/terms`, `/safety`) on top of `/offline`;
 * Phase 06 `/signup`; Phase 07 `/login`, `/forgot-password`,
 * `/reset-password`, `/guest` and `/account`; Phase 08 `/dashboard`,
 * `/profile/[id]` (the `/profile` branch) and the six `/settings/*`
 * sections; Phases 10-21 added friends, rooms/matchmaking, games, penalty,
 * feedback, messages, notifications and the owner console.
 *
 * Phase 22 (P22.03) ledger: every navigation target in this build is listed
 * here. A control pointing at a route that is NOT listed renders as an honest
 * "not open yet" notice through `StagedLink` instead of a 404; no current
 * control reaches that path (see docs/FEATURE-GATES.md).
 */
export const IMPLEMENTED_ROUTES: readonly string[] = [
  '/',
  '/offline',
  '/guidelines',
  '/privacy',
  '/terms',
  '/safety',
  '/signup',
  '/login',
  '/forgot-password',
  '/reset-password',
  '/guest',
  '/account',
  '/dashboard',
  '/profile',
  '/friends',
  '/friends/requests',
  '/rooms',
  '/games',
  '/matchmaking',
  '/penalty',
  '/feedback',
  '/messages',
  '/notifications',
  '/settings/profile',
  '/settings/interests',
  '/settings/appearance',
  '/settings/account',
  '/settings/privacy',
  '/settings/security',
  // Phase 20: owner console. Phase 21 adds the dashboard totals on `/admin`
  // and the owner analytics route.
  '/admin',
  '/admin/login',
  '/admin/users',
  '/admin/reports',
  '/admin/feedback',
  '/admin/penalties',
  '/admin/analytics',
]

/**
 * Destinations exposed by the member navigation (rail, mobile menu, avatar
 * menu), prepared in Phase 08 (P08.05). Every routable destination is live
 * since Phase 21; `statistics` has no standalone route (it is the own-profile
 * "More about" section) and is never rendered as a link. Each entry is
 * rendered through `StagedLink`, which becomes a real link as soon as its
 * route is in IMPLEMENTED_ROUTES.
 */
export interface MemberDestination {
  readonly key: 'rooms' | 'games' | 'friends' | 'chats' | 'notifications' | 'blocks' | 'statistics'
  readonly href: string | null
  readonly label: string
  readonly owner: string
  readonly where: string
}

export const MEMBER_DESTINATIONS: readonly MemberDestination[] = [
  {
    key: 'rooms',
    href: '/rooms',
    label: 'Find a room / rooms',
    owner: '12',
    where: 'dashboard banner, member rail',
  },
  { key: 'games', href: '/games', label: 'Games', owner: '17', where: 'member rail, avatar menu' },
  {
    key: 'friends',
    href: '/friends',
    label: 'Friends & requests',
    owner: '10',
    where: 'member rail, avatar menu',
  },
  {
    key: 'chats',
    href: '/messages',
    label: 'Messages (View all)',
    owner: '16',
    where: 'dashboard "View all", member rail',
  },
  {
    key: 'notifications',
    href: '/notifications',
    label: 'Notifications',
    owner: '16',
    where: 'member rail, avatar menu',
  },
  {
    key: 'blocks',
    href: '/friends?tab=blocked',
    label: 'Blocked users',
    owner: '10',
    where: 'settings/privacy "Manage"',
  },
  {
    key: 'statistics',
    href: null,
    label: 'Statistics',
    owner: '08',
    where: 'avatar menu → own profile "More about" (#more-about)',
  },
]

/** True when `href` is a route the running build actually serves. */
export function isImplemented(href: string): boolean {
  const path = href.split(/[?#]/, 1)[0] ?? href
  return IMPLEMENTED_ROUTES.some((route) => isNavItemActive(path, route))
}

/**
 * Prefetch switch for `<Link>`.
 *
 * Next.js prefetches links that are visible in the viewport. For a route that
 * has not been built yet that request answers 404 and the browser logs it as
 * a console error on every page carrying the link. Passing this helper as
 * `prefetch` keeps the default (automatic) behaviour for built routes and
 * opts out for routes owned by later phases. Add the route to
 * IMPLEMENTED_ROUTES in the phase that builds it.
 */
export function prefetchFor(href: string): boolean | undefined {
  const path = href.split(/[?#]/, 1)[0] ?? href
  return IMPLEMENTED_ROUTES.some((route) => isNavItemActive(path, route)) ? undefined : false
}
