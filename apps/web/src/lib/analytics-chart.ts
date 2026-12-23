import { METRICS_OFFSET_MS, shortDayLabel, type AnalyticsPreset } from '@getconnected/contracts'

/**
 * Pure presentation helpers for the owner statistics views (Phase 21,
 * screens 32 and 35). No React, no DOM: unit-tested in analytics-chart.test.ts.
 *
 * Charts follow the reference geometry exactly: a 610 x 160 viewBox, points
 * spread by `floor(610 / (n - 1))` with the closing point pinned at 610, and a
 * "nice" axis ceiling split into four equal bands (5 gridlines).
 */

export const CHART_WIDTH = 610
export const CHART_HEIGHT = 160

/** Axis ceilings that divide cleanly into four bands (1.6k -> 400 steps). */
const NICE_FACTORS = [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 4.8, 6.4, 8, 10] as const

/** Smallest friendly ceiling >= maxValue for a 4-band axis (4 when empty). */
export function niceAxisMax(maxValue: number): number {
  if (!(maxValue > 0)) return 4
  const magnitude = 10 ** Math.floor(Math.log10(maxValue) + 1e-12)
  for (const factor of NICE_FACTORS) {
    const candidate = factor * magnitude
    if (candidate >= maxValue - 1e-9) return Math.round(candidate)
  }
  return Math.round(10 * magnitude)
}

/** Axis tick text: `1.6k`, `1.2k`, `800`, `8k`, `0`. */
export function formatAxisTick(value: number): string {
  if (value >= 1000) {
    const k = Math.round((value / 1000) * 10) / 10
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`
  }
  if (Number.isInteger(value)) return String(value)
  return String(Math.round(value * 100) / 100)
}

export interface ChartTick {
  readonly label: string
  readonly y: number
}

/** Five gridline labels (top -> bottom) at y = 0, 40, 80, 120, 160. */
export function axisTicks(axisMax: number): ChartTick[] {
  const ticks: ChartTick[] = []
  for (let band = 0; band < 5; band += 1) {
    const value = (axisMax * (4 - band)) / 4
    ticks.push({ label: formatAxisTick(value), y: band * (CHART_HEIGHT / 4) })
  }
  return ticks
}

export interface ChartPoint {
  readonly x: number
  readonly y: number
}

export interface AreaChartGeometry {
  readonly axisMax: number
  readonly ticks: readonly ChartTick[]
  readonly points: readonly ChartPoint[]
  /** `M0 124L24 135...` - the stroked line. */
  readonly linePath: string
  /** The same line closed down to the baseline - the gradient fill. */
  readonly areaPath: string
}

/**
 * Maps a numeric series onto the 610 x 160 plot. A single value is drawn as
 * a flat segment; an empty series draws a flat line on the baseline. Values
 * above the axis ceiling are clamped to the top of the plot.
 */
export function areaChartGeometry(
  values: readonly number[],
  axisMaxOverride?: number,
): AreaChartGeometry {
  const source =
    values.length >= 2
      ? values
      : values.length === 1
        ? [values[0] as number, values[0] as number]
        : [0, 0]
  const safe = source.map((value) => (Number.isFinite(value) && value > 0 ? value : 0))
  const axisMax = axisMaxOverride ?? niceAxisMax(Math.max(...safe))
  const count = safe.length
  const step = Math.floor(CHART_WIDTH / (count - 1))
  const points: ChartPoint[] = safe.map((value, index) => {
    const x = index === count - 1 ? CHART_WIDTH : index * step
    const y = Math.max(
      0,
      Math.min(CHART_HEIGHT, CHART_HEIGHT - Math.round((value / axisMax) * CHART_HEIGHT)),
    )
    return { x, y }
  })
  const linePath = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`)
    .join('')
  return {
    axisMax,
    ticks: axisTicks(axisMax),
    points,
    linePath,
    areaPath: `${linePath}V${CHART_HEIGHT}H0Z`,
  }
}

export interface AxisDayLabel {
  readonly index: number
  readonly label: string
}

/**
 * Picks up to `count` evenly spread day labels from a chart's day list
 * (`Nov 19`, `Nov 24`, ..., `Dec 18`). The first and last days always keep a
 * label; a short series labels every point.
 */
export function sampleAxisDays(days: readonly string[], count = 7): AxisDayLabel[] {
  const total = days.length
  if (total === 0) return []
  if (total <= count) return days.map((day, index) => ({ index, label: shortDayLabel(day) }))
  const picks: number[] = []
  for (let slot = 0; slot < count - 1; slot += 1) {
    picks.push(Math.min(total - 2, Math.ceil((slot * (total - 1)) / (count - 1))))
  }
  picks.push(total - 1)
  const unique = picks.filter((value, index) => picks.indexOf(value) === index)
  return unique.map((index) => ({ index, label: shortDayLabel(days[index] as string) }))
}

/** Title of the period button on /admin/analytics (`Last 30 days`). */
export function rangeButtonLabel(range: {
  readonly preset: AnalyticsPreset | 'custom'
  readonly from: string
  readonly to: string
}): string {
  if (range.preset === 'today') return 'Today'
  if (range.preset === '7d') return 'Last 7 days'
  if (range.preset === '30d') return 'Last 30 days'
  if (range.preset === '90d') return 'Last 90 days'
  return `${shortDayLabel(range.from)} \u2013 ${shortDayLabel(range.to)}`
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/** `19 Nov 2026` for a `YYYY-MM-DD` reporting day. */
export function formatDayLong(day: string): string {
  const year = day.slice(0, 4)
  const month = MONTHS[Number(day.slice(5, 7)) - 1] ?? ''
  const date = Number(day.slice(8, 10))
  return `${date} ${month} ${year}`
}

/** `18:05` on the Asia/Dhaka wall clock for a UTC instant. */
export function dhakaClock(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const shifted = new Date(ms + METRICS_OFFSET_MS)
  const hours = String(shifted.getUTCHours()).padStart(2, '0')
  const minutes = String(shifted.getUTCMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

/** `21 Dec 2026, 18:05` on the Asia/Dhaka wall clock (+06). */
export function dhakaDateTime(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  const shifted = new Date(ms + METRICS_OFFSET_MS)
  return `${shifted.getUTCDate()} ${MONTHS[shifted.getUTCMonth()] ?? ''} ${shifted.getUTCFullYear()}, ${dhakaClock(iso)}`
}

const COUNT_FORMAT = new Intl.NumberFormat('en-US')

/** `1,284` - whole counts with thousands separators. */
export function formatCount(value: number): string {
  return COUNT_FORMAT.format(Math.round(value))
}

/** `62%`, `62.5%`; an em dash when the figure is unavailable (never `0%`). */
export function formatPercent(pct: number | null): string {
  if (pct === null) return '\u2014'
  const rounded = Math.round(pct * 10) / 10
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`
}

/** `850 ms`, `4.2 s`, `1 min 05 s`; an em dash when there is no sample. */
export function formatWait(ms: number | null): string {
  if (ms === null) return '\u2014'
  const value = Math.max(0, Math.round(ms))
  if (value < 1000) return `${value} ms`
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`
  const totalSeconds = Math.round(value / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${String(seconds).padStart(2, '0')} s`
}

/** `4.2 s`-style average shown in data tables, with the raw ms in parentheses. */
export function formatWaitExact(ms: number | null): string {
  if (ms === null) return '\u2014'
  return `${formatCount(ms)} ms (${formatWait(ms)})`
}

/** `LUDO` -> `Ludo`, `CHESS` -> `Chess`; unknown types keep their text. */
export function gameTypeLabel(gameType: string): string {
  const lower = gameType.trim().toLowerCase()
  if (!lower) return 'Unknown'
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** Bar width as a clamped CSS percentage string (`64%`). */
export function barWidth(pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct))
  return `${Math.round(clamped * 10) / 10}%`
}

/** `%` labels next to bar titles keep whole numbers unless a decimal matters. */
export function formatBarPercent(pct: number): string {
  return formatPercent(pct)
}
