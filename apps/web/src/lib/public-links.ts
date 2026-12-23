/**
 * Public navigation and stage-tracking (Phase 05, P05.04/P05.05; resolved in
 * Phase 22, P22.03).
 *
 * Every public entry point is listed in `STAGED_LINKS` with the route it
 * opens and the phase that shipped it. A link is rendered as a real link
 * while its route is in `IMPLEMENTED_ROUTES` (see `StagedLink`); otherwise it
 * is announced as not open yet and opens a short notice instead of leading
 * to a 404.
 *
 * LEDGER STATUS (Phase 22, P22.03): every routable entry point is LIVE - all
 * eleven routes below are in `IMPLEMENTED_ROUTES`. The unused `play` entry
 * (it never had a route; games start from the gamepad inside a room) was
 * retired. The notice path stays as the gate that keeps a future
 * not-yet-built destination honest; no current control reaches it. See
 * `docs/FEATURE-GATES.md`.
 */

/** Who is looking at the public pages (written by Phase 07's session layer). */
export type SessionRole = 'anonymous' | 'guest' | 'member'

/**
 * Keys of the gated entry points: the seven public entry points (P05.05) and
 * the member destinations prepared in Phase 08 (P08.05). All of them are
 * live since Phase 21 (see the ledger status above).
 */
export type StagedKey =
  | 'signup'
  | 'login'
  | 'guest'
  | 'rooms'
  | 'dashboard'
  | 'feedback'
  | 'chats'
  | 'notifications'
  | 'friends'
  | 'games'
  | 'blocks'

export interface StagedLinkRecord {
  readonly key: StagedKey
  /** Visible label of the control while it is staged. */
  readonly label: string
  /** Route the control opens once the owner phase has shipped it (null: in-room only). */
  readonly href: string | null
  /** Phase that turns this entry point into a real destination. */
  readonly owner: string
  readonly where: string
}

/**
 * Registry of gated public entry points (P05.05). Kept in one place so the
 * ledger, tests and dialogs agree on what each control opens and which phase
 * shipped it. An entry becomes live automatically once its route is in
 * `IMPLEMENTED_ROUTES`; all eleven entries are live in the Phase 22 build.
 */
export const STAGED_LINKS: readonly StagedLinkRecord[] = [
  { key: 'signup', label: 'Sign up', href: '/signup', owner: '06', where: 'header' },
  { key: 'login', label: 'Log in', href: '/login', owner: '07', where: 'header' },
  {
    key: 'guest',
    label: 'Start talking (guest)',
    href: '/guest',
    owner: '07',
    where: 'hero call to action for guests and anonymous visitors',
  },
  {
    key: 'rooms',
    label: 'Start talking (member)',
    href: '/rooms',
    owner: '12',
    where: 'hero call to action for signed-in members',
  },
  {
    key: 'dashboard',
    label: 'Open dashboard',
    href: '/dashboard',
    owner: '13',
    where: 'signup completion step (reference 44)',
  },
  { key: 'feedback', label: 'Feedback', href: '/feedback', owner: '15', where: 'footer' },
  {
    key: 'chats',
    label: 'Messages',
    href: '/messages',
    owner: '16',
    where: 'dashboard recent chats (reference 13) and the account menu',
  },
  {
    key: 'notifications',
    label: 'Notifications',
    href: '/notifications',
    owner: '16',
    where: 'member rail (reference 13) and the account menu',
  },
  {
    key: 'friends',
    label: 'Friends',
    href: '/friends',
    owner: '10',
    where: 'member rail (reference 13) and the account menu',
  },
  {
    key: 'games',
    label: 'Games',
    href: '/games',
    owner: '17',
    where: 'member rail (reference 13) and the account menu',
  },
  {
    key: 'blocks',
    label: 'Manage blocked users',
    href: '/friends?tab=blocked',
    owner: '10',
    where: 'privacy settings, Blocked users row (reference 23)',
  },
]

export interface StagedNotice {
  readonly title: string
  readonly body: string
}

/**
 * Copy shown if a gated entry point is ever activated while its route is not
 * implemented. No current control reaches this path (every entry is live in
 * the Phase 22 build); the notices stay as the honest fallback for a future
 * destination that is registered before it is built.
 */
export const STAGED_NOTICES: Record<StagedKey, StagedNotice> = {
  signup: {
    title: 'Sign up is not open yet',
    body: 'Account creation arrives in a later update. This button will take you to sign up as soon as registration is live.',
  },
  login: {
    title: 'Log in is not open yet',
    body: 'Signing in arrives in a later update. This button will take you to log in as soon as accounts are live.',
  },
  guest: {
    title: 'Guest rooms are not open yet',
    body: 'Nickname entry arrives in a later update. Once rooms are live, guests come through nickname entry first and signed-in members go straight to room selection.',
  },
  rooms: {
    title: 'Rooms are not open yet',
    body: 'Room selection arrives in a later update. Once rooms are live, this button will take signed-in members straight there.',
  },
  dashboard: {
    title: 'Dashboard is not open yet',
    body: 'Your account is ready. The member dashboard arrives in a later update; this button will take you straight to it as soon as it is live.',
  },
  feedback: {
    title: 'Feedback is not open yet',
    body: 'The feedback form arrives in a later update. This link already sits in its final place and will open the form as soon as it is live.',
  },
  chats: {
    title: 'Messages are not open yet',
    body: 'Private messages arrive in a later update. This link already sits in its final place and will open your conversations as soon as messaging is live.',
  },
  notifications: {
    title: 'Notifications are not open yet',
    body: 'Friend requests and room invitations will show up here once friends and notifications are live. Nothing is waiting for you yet.',
  },
  friends: {
    title: 'Friends are not open yet',
    body: 'Adding friends by full account ID and answering requests arrives in a later update. This link will take you straight there as soon as it is live.',
  },
  games: {
    title: 'Games are not open yet',
    body: 'Ludo and Chess open from the gamepad inside a room once rooms and games are live. Your wins and games played will be counted from real matches only.',
  },
  blocks: {
    title: 'Blocked users are not open yet',
    body: 'Managing the accounts you have blocked arrives together with friends and blocking in a later update. Blocking already hides profiles from each other on the server.',
  },
}

/**
 * Where the hero call to action leads: guests and anonymous visitors go
 * through nickname entry (`/guest`, Phase 07); signed-in members go straight
 * to room selection (`/rooms`, Phase 12).
 */
export function entryHref(role: SessionRole): string {
  return role === 'member' ? '/rooms' : '/guest'
}

/** Staged-notice key matching `entryHref` for the same role. */
export function entryStagedKey(role: SessionRole): StagedKey {
  return role === 'member' ? 'rooms' : 'guest'
}

export interface FooterInfoItem {
  readonly key: 'how' | 'games' | 'guidelines'
  readonly label: string
}

export interface FooterRouteItem {
  readonly key: 'feedback'
  readonly label: string
  readonly href: string
}

/**
 * Footer controls in reference order after the online count. "How it works",
 * "Games" and "Guidelines" open accessible dialogs (explanations and the
 * legal-documents list); "Feedback" opens the live `/feedback` route.
 */
export const FOOTER_INFO_LINKS: readonly FooterInfoItem[] = [
  { key: 'how', label: 'How it works' },
  { key: 'games', label: 'Games' },
  { key: 'guidelines', label: 'Guidelines' },
]

export const FOOTER_ROUTE_LINKS: readonly FooterRouteItem[] = [
  { key: 'feedback', label: 'Feedback', href: '/feedback' },
]

export interface LegalLink {
  readonly href: string
  readonly label: string
  /** Short label used in dense rows such as the legal-documents dialog. */
  readonly short: string
  /** One-line summary shown under the label in the legal-documents dialog. */
  readonly summary: string
}

/** Legal and safety documents, all owned by Phase 05. */
export const LEGAL_LINKS: readonly LegalLink[] = [
  {
    href: '/guidelines',
    label: 'Community guidelines',
    short: 'Guidelines',
    summary: 'Five rules for respectful rooms and fair games.',
  },
  {
    href: '/safety',
    label: 'Safety',
    short: 'Safety',
    summary: 'Practical steps for sharing less, reporting and blocking.',
  },
  {
    href: '/privacy',
    label: 'Privacy policy',
    short: 'Privacy',
    summary: 'What others see, what is kept and the controls you have.',
  },
  {
    href: '/terms',
    label: 'Terms and conditions',
    short: 'Terms',
    summary: 'How to use getconnected, accounts, guests, chat and games.',
  },
]
