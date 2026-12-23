/**
 * Display formatting for Phase 08 (profile, dashboard and account settings).
 * Pure functions so they can be unit-tested and reused by every view. All
 * date arithmetic is done on real timestamps; nothing here invents data.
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

export const GENDER_LABEL: Readonly<Record<'MALE' | 'FEMALE', string>> = {
  MALE: 'Male',
  FEMALE: 'Female',
}

/** Parses a `YYYY-MM-DD` calendar date as UTC noon (no timezone drift). */
function parseDateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day, 12))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return date
}

/** `2003-08-14` → `14 August 2003` (reference 22). */
export function formatDateOfBirth(value: string): string {
  const date = parseDateOnly(value)
  if (!date) return value
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

/** Whole years between a `YYYY-MM-DD` date of birth and `now`. */
export function ageFromDateOfBirth(value: string, now: Date = new Date()): number | null {
  const date = parseDateOnly(value)
  if (!date) return null
  let age = now.getUTCFullYear() - date.getUTCFullYear()
  const month = now.getUTCMonth() - date.getUTCMonth()
  if (month < 0 || (month === 0 && now.getUTCDate() < date.getUTCDate())) age -= 1
  return age >= 0 && age <= 130 ? age : null
}

/** `2003-08-14` + now → `14 August 2003 · 23 years old`. */
export function formatDateOfBirthWithAge(value: string, now: Date = new Date()): string {
  const age = ageFromDateOfBirth(value, now)
  const birth = formatDateOfBirth(value)
  return age === null ? birth : `${birth}  ·  ${age} ${age === 1 ? 'year' : 'years'} old`
}

/** ISO timestamp → `12 August 2024`. */
export function formatLongDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`
}

/** ISO timestamp → `August 2024` (used for join dates). */
export function formatMonthYear(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${MONTHS[date.getMonth()]} ${date.getFullYear()}`
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Compact recent-chat timestamp in the reference style: `12m`, `1h`,
 * `Yesterday`, `3d`, then a short date (`12 Dec`). Future timestamps (clock
 * skew) read as `Now` rather than a negative number.
 */
export function formatChatTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const diff = now.getTime() - date.getTime()
  if (diff < MINUTE) return 'Now'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`
  if (diff < 2 * DAY) return 'Yesterday'
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)}d`
  return `${date.getDate()} ${MONTHS[date.getMonth()]!.slice(0, 3)}`
}

/** Lower-case relative day phrase: `today`, `yesterday`, `3 days ago`, or a date. */
export function formatRelativeDay(iso: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const diff = now.getTime() - date.getTime()
  if (diff < HOUR) return 'just now'
  if (diff < DAY) return `${Math.floor(diff / HOUR)} hours ago`
  if (diff < 2 * DAY) return 'yesterday'
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} days ago`
  return formatLongDate(iso)
}

/** `Last changed 22 days ago` (reference 24); honest when never changed. */
export function describePasswordAge(
  passwordChangedAt: string | null,
  now: Date = new Date(),
): string {
  if (!passwordChangedAt) return 'Not changed since you joined'
  const date = new Date(passwordChangedAt)
  if (Number.isNaN(date.getTime())) return 'Not changed since you joined'
  const days = Math.floor((now.getTime() - date.getTime()) / DAY)
  if (days <= 0) return 'Last changed today'
  if (days === 1) return 'Last changed yesterday'
  return `Last changed ${days} days ago`
}

/** Sub-line for a session row: never invents a location. */
export function describeSessionTime(
  session: { isCurrent: boolean; createdAt: string; lastUsedAt: string | null },
  now: Date = new Date(),
): string {
  if (session.isCurrent) return 'Current session'
  const reference = session.lastUsedAt ?? session.createdAt
  const phrase = formatRelativeDay(reference, now)
  return phrase ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : 'Earlier session'
}

/**
 * Second line of a session row (reference 24): location and last use, e.g.
 * "Dhaka, Bangladesh · Yesterday". The location is shown only when the server
 * recorded one for the session; it is never guessed from an IP address here.
 */
export function describeSessionLine(
  session: {
    isCurrent: boolean
    createdAt: string
    lastUsedAt: string | null
    locationLabel?: string | null
  },
  now: Date = new Date(),
): string {
  const when = describeSessionTime(session, now)
  const location = session.locationLabel?.trim()
  return location ? `${location} \u00b7 ${when}` : when
}

/** Interest slug → label fallback when only the slug is at hand. */
export function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}
