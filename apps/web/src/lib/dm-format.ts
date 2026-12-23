import {
  GAME_LABELS,
  inviteRoomLabel,
  type DmConversationSummary,
  type DmParticipant,
  type GameType,
  type InviteSeatStatus,
  type RoomInviteView,
} from '@getconnected/contracts'

/**
 * Display helpers for private messages, notifications and friend-room invites
 * (Phase 16, UI16; references 18 and 19). Pure functions so the conversation
 * meta line, day dividers, relative timestamps and invite wording can be
 * unit-tested without a DOM.
 */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const GENDER_SHORT = { MALE: 'M', FEMALE: 'F' } as const

/**
 * Compact second line under a conversation name: `BRACU  ·  F` (reference
 * 18, two spaces around the dot). A member without a university shows only
 * the gender shorthand.
 */
export function dmMetaLine(
  other: Pick<DmParticipant, 'universityShortName' | 'gender'> | null | undefined,
): string {
  if (!other) return ''
  const gender = GENDER_SHORT[other.gender]
  return other.universityShortName ? `${other.universityShortName}  \u00b7  ${gender}` : gender
}

/** `8:41 PM` in the viewer's own timezone. */
export function formatClockTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Whole local calendar days between `iso` and `now` (0 = today, 1 = yesterday). */
export function localDayOffset(iso: string, now: Date = new Date()): number | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return Math.round((startOfLocalDay(now) - startOfLocalDay(date)) / DAY)
}

/** `Today`, `Yesterday` or `12 December` (with the year when it differs). */
export function formatDayOnly(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const offset = localDayOffset(iso, now)
  if (offset === 0) return 'Today'
  if (offset === 1) return 'Yesterday'
  const month = MONTHS[date.getMonth()] ?? ''
  const year = date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`
  return `${date.getDate()} ${month}${year}`
}

/**
 * Centred divider above the first message of a day: `Today, 8:41 PM`
 * (reference 18) / `Yesterday, 8:41 PM` / `12 December, 8:41 PM`.
 */
export function formatDmDayLabel(iso: string, now: Date = new Date()): string {
  const day = formatDayOnly(iso, now)
  const time = formatClockTime(iso)
  if (!day) return ''
  if (day === 'Today' || day === 'Yesterday') return `${day}, ${time}`
  return `${day}, ${time}`
}

/**
 * Relative timestamp under a notification row (reference 19):
 * `8m ago`, `15m ago`, `1h ago`, `2h ago`, `Yesterday`, then `12 Dec`.
 */
export function formatNotificationTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const diff = now.getTime() - date.getTime()
  if (diff < MINUTE) return 'Just now'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m ago`
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h ago`
  if (diff < 2 * DAY) return 'Yesterday'
  const month = MONTHS[date.getMonth()] ?? ''
  return `${date.getDate()} ${month.slice(0, 3)}`
}

/** `45s` / `1m 20s` / `2m` for the invitation countdown. */
export function formatInviteCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`
}

/** Heading of an invitation: `Duo room`, `Squad room`, `Ludo`, `Chess`. */
export function inviteKindLabel(
  invite: Pick<RoomInviteView, 'intent' | 'roomType' | 'gameType'>,
): string {
  if (invite.intent === 'GAME') return GAME_LABELS[invite.gameType ?? 'LUDO']
  return inviteRoomLabel(invite.roomType)
}

/** What the invitation is for, as a sentence object: `a Duo room` / `a game of Ludo`. */
export function inviteThing(
  invite: Pick<RoomInviteView, 'intent' | 'roomType' | 'gameType'>,
): string {
  if (invite.intent === 'GAME') return `a game of ${GAME_LABELS[invite.gameType ?? 'LUDO']}`
  return `a ${inviteRoomLabel(invite.roomType)}`
}

/** Seat status wording shown under each invited friend. */
export function inviteSeatLabel(status: InviteSeatStatus): string {
  if (status === 'ACCEPTED') return 'Accepted'
  if (status === 'DECLINED') return 'Declined'
  return 'Waiting'
}

/** Inbox row ordering: newest activity first (server also returns this order). */
export function sortConversations(
  conversations: readonly DmConversationSummary[],
): DmConversationSummary[] {
  return [...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

/** Kind options offered by the invite builder, mapped onto the shared contract. */
export type InviteKind = 'duo' | 'squad' | 'ludo' | 'chess'

export interface InviteKindOption {
  readonly key: InviteKind
  readonly label: string
  readonly roomType: 'duo' | 'squad'
  readonly intent: 'ROOM' | 'GAME'
  readonly gameType: GameType | null
  /** Friends that must accept for the room to form (Duo = 1, Squad = 3). */
  readonly seats: 1 | 3
}

export const INVITE_KIND_OPTIONS: readonly InviteKindOption[] = [
  { key: 'duo', label: 'Duo room', roomType: 'duo', intent: 'ROOM', gameType: null, seats: 1 },
  {
    key: 'chess',
    label: 'Play Chess',
    roomType: 'duo',
    intent: 'GAME',
    gameType: 'CHESS',
    seats: 1,
  },
  {
    key: 'squad',
    label: 'Squad room',
    roomType: 'squad',
    intent: 'ROOM',
    gameType: null,
    seats: 3,
  },
  {
    key: 'ludo',
    label: 'Play Ludo',
    roomType: 'squad',
    intent: 'GAME',
    gameType: 'LUDO',
    seats: 3,
  },
]

export function inviteKindOption(kind: InviteKind): InviteKindOption {
  return INVITE_KIND_OPTIONS.find((option) => option.key === kind) ?? INVITE_KIND_OPTIONS[0]!
}
