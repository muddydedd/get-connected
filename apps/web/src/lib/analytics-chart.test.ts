import { describe, expect, it } from 'vitest'
import {
  areaChartGeometry,
  axisTicks,
  barWidth,
  dhakaClock,
  dhakaDateTime,
  formatAxisTick,
  formatCount,
  formatDayLong,
  formatPercent,
  formatWait,
  formatWaitExact,
  gameTypeLabel,
  niceAxisMax,
  rangeButtonLabel,
  sampleAxisDays,
} from '@/lib/analytics-chart'

/**
 * Phase 21 unit tests for the pure presentation helpers behind screens 32
 * and 35: axis scaling, the reference chart geometry, timezone formatting,
 * unavailable-value rendering (a dash, never zero) and period button labels.
 */

// The 26 test points of the screen 32 "Active users" reference curve.
const OVERVIEW_SERIES = [
  360, 250, 320, 180, 160, 250, 480, 550, 720, 640, 1050, 920, 900, 770, 610, 710, 920, 820, 1130,
  1070, 1370, 1220, 1430, 1320, 1140, 1230,
]
// The 20 test points of the screen 35 "Weekly active users" reference curve.
const WEEKLY_SERIES = [
  1000, 1750, 800, 2300, 2150, 2900, 3100, 3350, 2950, 4900, 4500, 5100, 4800, 6050, 5350, 6650,
  5750, 6950, 6650, 7450,
]

describe('chart axis scaling', () => {
  it('picks a four-band ceiling at or above the series maximum', () => {
    expect(niceAxisMax(1430)).toBe(1600)
    expect(niceAxisMax(7450)).toBe(8000)
    expect(niceAxisMax(400)).toBe(400)
    expect(niceAxisMax(1)).toBe(1)
    expect(niceAxisMax(0)).toBe(4)
    expect(niceAxisMax(-3)).toBe(4)
    expect(niceAxisMax(12345)).toBe(16000)
  })

  it('writes compact tick labels', () => {
    expect(formatAxisTick(1600)).toBe('1.6k')
    expect(formatAxisTick(8000)).toBe('8k')
    expect(formatAxisTick(1200)).toBe('1.2k')
    expect(formatAxisTick(800)).toBe('800')
    expect(formatAxisTick(0)).toBe('0')
  })

  it('produces five ticks from the ceiling down to zero', () => {
    expect(axisTicks(1600)).toEqual([
      { label: '1.6k', y: 0 },
      { label: '1.2k', y: 40 },
      { label: '800', y: 80 },
      { label: '400', y: 120 },
      { label: '0', y: 160 },
    ])
    expect(axisTicks(8000).map((tick) => tick.label)).toEqual(['8k', '6k', '4k', '2k', '0'])
  })
})

describe('reference chart geometry', () => {
  it('reproduces the screen 32 active users curve and area', () => {
    const geometry = areaChartGeometry(OVERVIEW_SERIES)
    expect(geometry.axisMax).toBe(1600)
    expect(geometry.linePath).toBe(
      'M0 124L24 135L48 128L72 142L96 144L120 135L144 112L168 105L192 88L216 96L240 55L264 68' +
        'L288 70L312 83L336 99L360 89L384 68L408 78L432 47L456 53L480 23L504 38L528 17L552 28' +
        'L576 46L610 37',
    )
    expect(geometry.areaPath).toBe(`${geometry.linePath}V160H0Z`)
  })

  it('reproduces the screen 35 weekly active users curve', () => {
    const geometry = areaChartGeometry(WEEKLY_SERIES)
    expect(geometry.axisMax).toBe(8000)
    expect(geometry.linePath).toBe(
      'M0 140L32 125L64 144L96 114L128 117L160 102L192 98L224 93L256 101L288 62L320 70L352 58' +
        'L384 64L416 39L448 53L480 27L512 45L544 21L576 27L610 11',
    )
  })

  it('handles empty, single-value and all-zero series without NaN', () => {
    const empty = areaChartGeometry([])
    expect(empty.linePath).toBe('M0 160L610 160')
    expect(empty.points).toHaveLength(2)
    const single = areaChartGeometry([400])
    expect(single.points).toEqual([
      { x: 0, y: 0 },
      { x: 610, y: 0 },
    ])
    expect(single.axisMax).toBe(400)
    const zeros = areaChartGeometry([0, 0, 0])
    expect(zeros.linePath).toBe('M0 160L305 160L610 160')
    expect(zeros.areaPath.endsWith('V160H0Z')).toBe(true)
  })

  it('treats negative and non-finite values as zero and clamps above the ceiling', () => {
    const geometry = areaChartGeometry([-5, Number.NaN, 2000], 1600)
    expect(geometry.points.map((point) => point.y)).toEqual([160, 160, 0])
    expect(geometry.linePath).not.toContain('NaN')
  })
})

describe('axis day labels', () => {
  const DAYS = [
    '2026-11-19',
    '2026-11-20',
    '2026-11-21',
    '2026-11-22',
    '2026-11-24',
    '2026-11-25',
    '2026-11-27',
    '2026-11-29',
    '2026-11-30',
    '2026-12-02',
    '2026-12-04',
    '2026-12-05',
    '2026-12-07',
    '2026-12-09',
    '2026-12-11',
    '2026-12-12',
    '2026-12-14',
    '2026-12-15',
    '2026-12-17',
    '2026-12-18',
  ]

  it('samples seven evenly spread labels matching the reference ticks', () => {
    expect(sampleAxisDays(DAYS, 7).map((entry) => entry.label)).toEqual([
      'Nov 19',
      'Nov 24',
      'Nov 29',
      'Dec 04',
      'Dec 09',
      'Dec 14',
      'Dec 18',
    ])
  })

  it('labels a short series fully and skips duplicate picks at the end', () => {
    expect(sampleAxisDays(['2026-12-21'])).toEqual([{ index: 0, label: 'Dec 21' }])
    const nine = Array.from({ length: 9 }, (_, index) => {
      const day = String(1 + index).padStart(2, '0')
      return `2026-12-${day}`
    })
    const picked = sampleAxisDays(nine, 7)
    expect(picked[0]?.index).toBe(0)
    expect(picked[picked.length - 1]?.index).toBe(8)
    expect(new Set(picked.map((entry) => entry.index)).size).toBe(picked.length)
    expect(sampleAxisDays([])).toEqual([])
  })
})

describe('period labels and values', () => {
  it('names the period button from the resolved range', () => {
    expect(rangeButtonLabel({ preset: 'today', from: '2026-12-21', to: '2026-12-21' })).toBe(
      'Today',
    )
    expect(rangeButtonLabel({ preset: '7d', from: '2026-12-15', to: '2026-12-21' })).toBe(
      'Last 7 days',
    )
    expect(rangeButtonLabel({ preset: '30d', from: '2026-11-22', to: '2026-12-21' })).toBe(
      'Last 30 days',
    )
    expect(rangeButtonLabel({ preset: '90d', from: '2026-09-23', to: '2026-12-21' })).toBe(
      'Last 90 days',
    )
    expect(rangeButtonLabel({ preset: 'custom', from: '2026-11-19', to: '2026-12-04' })).toBe(
      'Nov 19 \u2013 Dec 04',
    )
  })

  it('formats counts and percentages, and shows a dash for unavailable values', () => {
    expect(formatCount(1284)).toBe('1,284')
    expect(formatCount(86)).toBe('86')
    expect(formatPercent(62)).toBe('62%')
    expect(formatPercent(62.45)).toBe('62.5%')
    expect(formatPercent(null)).toBe('\u2014')
    expect(formatPercent(0)).toBe('0%')
  })

  it('formats wait times from milliseconds and keeps null as a dash', () => {
    expect(formatWait(null)).toBe('\u2014')
    expect(formatWait(0)).toBe('0 ms')
    expect(formatWait(850)).toBe('850 ms')
    expect(formatWait(4200)).toBe('4.2 s')
    expect(formatWait(60_000)).toBe('1 min')
    expect(formatWait(65_000)).toBe('1 min 05 s')
    expect(formatWaitExact(null)).toBe('\u2014')
    expect(formatWaitExact(4200)).toBe('4,200 ms (4.2 s)')
  })

  it('formats Dhaka wall-clock times and long reporting days', () => {
    // 12:00 UTC is 18:00 in Dhaka (UTC+6).
    expect(dhakaClock('2026-12-21T12:00:00.000Z')).toBe('18:00')
    expect(dhakaClock('2026-12-21T18:30:00.000Z')).toBe('00:30')
    expect(dhakaClock('not-a-date')).toBe('')
    expect(dhakaDateTime('2026-12-21T12:00:00.000Z')).toBe('21 Dec 2026, 18:00')
    expect(formatDayLong('2026-11-22')).toBe('22 Nov 2026')
    expect(formatDayLong('2026-12-04')).toBe('4 Dec 2026')
  })

  it('writes game labels and clamps bar widths', () => {
    expect(gameTypeLabel('LUDO')).toBe('Ludo')
    expect(gameTypeLabel('CHESS')).toBe('Chess')
    expect(gameTypeLabel('')).toBe('Unknown')
    expect(barWidth(64)).toBe('64%')
    expect(barWidth(64.44)).toBe('64.4%')
    expect(barWidth(140)).toBe('100%')
    expect(barWidth(-2)).toBe('0%')
  })
})
