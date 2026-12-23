import { describe, expect, it } from 'vitest'
import {
  ANALYTICS_MAX_RANGE_DAYS,
  METRICS_TIMEZONE,
  addDays,
  analyticsQuerySchema,
  daysBetween,
  dhakaDayEndUtc,
  dhakaDayLabel,
  dhakaDayStartUtc,
  dhakaHour,
  dhakaWeekStart,
  hourLabel,
  isValidDayLabel,
  listDays,
  percentOf,
  resolveAnalyticsRange,
  shortDayLabel,
} from './analytics.js'

// P21.01 / P21.03 - UTC instants, Asia/Dhaka reporting days and window rules.

describe('Asia/Dhaka reporting days', () => {
  it('puts the day boundary at 18:00 UTC (00:00 in Dhaka, UTC+6)', () => {
    expect(dhakaDayLabel(new Date('2026-12-21T17:59:59.999Z'))).toBe('2026-12-21')
    expect(dhakaDayLabel(new Date('2026-12-21T18:00:00.000Z'))).toBe('2026-12-22')
    expect(dhakaDayStartUtc('2026-12-22').toISOString()).toBe('2026-12-21T18:00:00.000Z')
    expect(dhakaDayEndUtc('2026-12-22').toISOString()).toBe('2026-12-22T18:00:00.000Z')
    expect(dhakaHour(new Date('2026-12-21T18:30:00.000Z'))).toBe(0)
    expect(dhakaHour(new Date('2026-12-21T17:30:00.000Z'))).toBe(23)
  })

  it('handles month, year and leap boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29')
    expect(daysBetween('2026-11-19', '2026-12-18')).toBe(29)
    expect(listDays('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
    expect(dhakaWeekStart('2026-12-21')).toBe('2026-12-21') // Monday
    expect(dhakaWeekStart('2026-12-27')).toBe('2026-12-21') // Sunday belongs to the same week
    expect(dhakaWeekStart('2026-12-28')).toBe('2026-12-28')
  })

  it('validates day labels and formats axis labels', () => {
    expect(isValidDayLabel('2026-12-22')).toBe(true)
    expect(isValidDayLabel('2026-02-30')).toBe(false)
    expect(isValidDayLabel('22-12-2026')).toBe(false)
    expect(hourLabel(0)).toBe('12 AM')
    expect(hourLabel(12)).toBe('12 PM')
    expect(hourLabel(16)).toBe('4 PM')
    expect(hourLabel(23)).toBe('11 PM')
    expect(shortDayLabel('2026-12-04')).toBe('Dec 04')
    expect(shortDayLabel('2026-11-19')).toBe('Nov 19')
    expect(percentOf(1, 4)).toBe(25)
    expect(percentOf(1, 3)).toBe(33.3)
    expect(percentOf(0, 0)).toBeNull()
  })
})

describe('resolveAnalyticsRange', () => {
  const now = new Date('2026-12-22T10:00:00.000Z') // 16:00 in Dhaka

  it('defaults to the last 30 Dhaka days ending today', () => {
    expect(resolveAnalyticsRange({}, now)).toEqual({
      preset: '30d',
      from: '2026-11-23',
      to: '2026-12-22',
      days: 30,
      timezone: METRICS_TIMEZONE,
    })
    expect(resolveAnalyticsRange({ preset: 'today' }, now)).toMatchObject({
      from: '2026-12-22',
      to: '2026-12-22',
      days: 1,
    })
    expect(resolveAnalyticsRange({ preset: '7d' }, now).from).toBe('2026-12-16')
  })

  it('uses Dhaka "today" even when UTC is still on the previous day', () => {
    // 19:00 UTC on 21 Dec is 01:00 on 22 Dec in Dhaka.
    const range = resolveAnalyticsRange({ preset: 'today' }, new Date('2026-12-21T19:00:00Z'))
    expect(range.to).toBe('2026-12-22')
  })

  it('accepts an inclusive custom range and rejects bad input', () => {
    const custom = resolveAnalyticsRange({ from: '2026-12-01', to: '2026-12-10' }, now)
    expect(custom).toMatchObject({
      preset: 'custom',
      from: '2026-12-01',
      to: '2026-12-10',
      days: 10,
    })
    expect(() => resolveAnalyticsRange({ from: '2026-12-01' }, now)).toThrow(
      /start date and an end date/,
    )
    expect(() => resolveAnalyticsRange({ from: '2026-12-11', to: '2026-12-10' }, now)).toThrow(
      /on or before/,
    )
    expect(() => resolveAnalyticsRange({ from: '2026-12-01', to: '2026-12-23' }, now)).toThrow(
      /future/,
    )
    expect(() => resolveAnalyticsRange({ from: '2026-02-30', to: '2026-03-01' }, now)).toThrow(
      /real calendar/,
    )
    expect(resolveAnalyticsRange({ from: '2026-09-01', to: '2026-12-01' }, now).days).toBe(
      ANALYTICS_MAX_RANGE_DAYS,
    )
    expect(() => resolveAnalyticsRange({ from: '2026-08-31', to: '2026-12-01' }, now)).toThrow(
      /92 days or fewer/,
    )
  })

  it('query schema accepts only the three documented keys', () => {
    expect(analyticsQuerySchema.safeParse({ preset: '7d' }).success).toBe(true)
    expect(analyticsQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02' }).success).toBe(
      true,
    )
    expect(
      analyticsQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02', q: 'x' }).success,
    ).toBe(false)
    expect(analyticsQuerySchema.safeParse({ preset: '1y' }).success).toBe(false)
  })
})
