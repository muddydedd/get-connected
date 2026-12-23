import { describe, expect, it } from 'vitest'
import {
  GENDER_LABEL,
  ageFromDateOfBirth,
  describePasswordAge,
  describeSessionLine,
  describeSessionTime,
  formatChatTime,
  formatDateOfBirth,
  formatDateOfBirthWithAge,
  formatLongDate,
  formatMonthYear,
  formatRelativeDay,
  humanizeSlug,
} from './profile-format'

/**
 * Phase 08 unit tests for the profile, dashboard and settings formatters.
 * Pure functions, node environment. Every assertion uses real timestamps.
 */

const NOW = new Date('2026-12-19T12:00:00.000Z')

describe('date of birth formatting', () => {
  it('formats a calendar date without timezone drift', () => {
    expect(formatDateOfBirth('2003-08-14')).toBe('14 August 2003')
    expect(formatDateOfBirth('2000-01-01')).toBe('1 January 2000')
    expect(formatDateOfBirth('not-a-date')).toBe('not-a-date')
  })

  it('computes whole years and turns over on the birthday', () => {
    expect(ageFromDateOfBirth('2003-08-14', new Date('2026-08-13T12:00:00.000Z'))).toBe(22)
    expect(ageFromDateOfBirth('2003-08-14', new Date('2026-08-14T12:00:00.000Z'))).toBe(23)
    expect(ageFromDateOfBirth('2003-12-31', new Date('2026-12-19T12:00:00.000Z'))).toBe(22)
    expect(ageFromDateOfBirth('2026-02-30', NOW)).toBeNull()
    expect(ageFromDateOfBirth('1800-01-01', NOW)).toBeNull()
    expect(ageFromDateOfBirth('2026-12-20', NOW)).toBeNull()
  })

  it('matches the account screen copy', () => {
    expect(formatDateOfBirthWithAge('2003-08-14', new Date('2026-08-16T12:00:00.000Z'))).toBe(
      '14 August 2003  \u00b7  23 years old',
    )
    expect(formatDateOfBirthWithAge('2003-08-14', new Date('2026-08-14T12:00:00.000Z'))).toBe(
      '14 August 2003  \u00b7  23 years old',
    )
    expect(formatDateOfBirthWithAge('2025-08-14', new Date('2026-08-14T12:00:00.000Z'))).toBe(
      '14 August 2025  \u00b7  1 year old',
    )
  })

  it('formats join dates with the month name', () => {
    const joined = new Date(2024, 7, 12, 12).toISOString()
    expect(formatMonthYear(joined)).toBe('August 2024')
    expect(formatMonthYear('nonsense')).toBe('')
  })

  it('formats a long calendar date for deletion requests', () => {
    const at = new Date(2026, 11, 19, 12).toISOString()
    expect(formatLongDate(at)).toBe('19 December 2026')
    expect(formatLongDate('nonsense')).toBe('')
  })
})

describe('chat time and relative days', () => {
  it('uses the compact reference style', () => {
    const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()
    expect(formatChatTime(minutesAgo(12), NOW)).toBe('12m')
    expect(formatChatTime(minutesAgo(60), NOW)).toBe('1h')
    expect(formatChatTime(minutesAgo(3 * 60), NOW)).toBe('3h')
    expect(formatChatTime(minutesAgo(26 * 60), NOW)).toBe('Yesterday')
    expect(formatChatTime(minutesAgo(3 * 24 * 60), NOW)).toBe('3d')
    expect(formatChatTime(NOW.toISOString(), NOW)).toBe('Now')
    expect(formatChatTime(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('Now')
    expect(formatChatTime(null, NOW)).toBe('')
    expect(formatChatTime('nonsense', NOW)).toBe('')
  })

  it('falls back to a short date beyond a week', () => {
    expect(formatChatTime(new Date(2026, 11, 1, 12).toISOString(), NOW)).toBe('1 Dec')
  })

  it('describes relative days for the session list', () => {
    const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
    expect(formatRelativeDay(hoursAgo(0.2), NOW)).toBe('just now')
    expect(formatRelativeDay(hoursAgo(5), NOW)).toBe('5 hours ago')
    expect(formatRelativeDay(hoursAgo(26), NOW)).toBe('yesterday')
    expect(formatRelativeDay(hoursAgo(72), NOW)).toBe('3 days ago')
    expect(formatRelativeDay(null, NOW)).toBe('')
  })
})

describe('security summaries', () => {
  it('describes how long ago the password changed', () => {
    const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString()
    expect(describePasswordAge(daysAgo(22), NOW)).toBe('Last changed 22 days ago')
    expect(describePasswordAge(daysAgo(1), NOW)).toBe('Last changed yesterday')
    expect(describePasswordAge(daysAgo(0), NOW)).toBe('Last changed today')
    expect(describePasswordAge(null, NOW)).toBe('Not changed since you joined')
    expect(describePasswordAge('nonsense', NOW)).toBe('Not changed since you joined')
  })

  it('never invents a location for a session row', () => {
    const createdAt = new Date(NOW.getTime() - 26 * 3_600_000).toISOString()
    expect(describeSessionTime({ isCurrent: true, createdAt, lastUsedAt: null }, NOW)).toBe(
      'Current session',
    )
    expect(describeSessionTime({ isCurrent: false, createdAt, lastUsedAt: createdAt }, NOW)).toBe(
      'Yesterday',
    )
    expect(
      describeSessionTime({ isCurrent: false, createdAt: 'nonsense', lastUsedAt: null }, NOW),
    ).toBe('Earlier session')
  })

  it('puts a recorded location in front of the session time and never invents one', () => {
    const createdAt = new Date(NOW.getTime() - 26 * 3_600_000).toISOString()
    expect(
      describeSessionLine(
        { isCurrent: false, createdAt, lastUsedAt: createdAt, locationLabel: 'Dhaka, Bangladesh' },
        NOW,
      ),
    ).toBe('Dhaka, Bangladesh \u00b7 Yesterday')
    expect(
      describeSessionLine(
        { isCurrent: true, createdAt, lastUsedAt: null, locationLabel: null },
        NOW,
      ),
    ).toBe('Current session')
    expect(describeSessionLine({ isCurrent: true, createdAt, lastUsedAt: null }, NOW)).toBe(
      'Current session',
    )
  })
})

describe('labels', () => {
  it('maps genders and humanizes interest slugs', () => {
    expect(GENDER_LABEL.MALE).toBe('Male')
    expect(GENDER_LABEL.FEMALE).toBe('Female')
    expect(humanizeSlug('video-games')).toBe('Video Games')
    expect(humanizeSlug('anime')).toBe('Anime')
  })
})
