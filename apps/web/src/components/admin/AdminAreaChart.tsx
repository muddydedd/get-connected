'use client'

import { areaChartGeometry } from '@/lib/analytics-chart'

const GRIDLINES = [0, 40, 80, 120, 160] as const

export interface AdminAreaChartProps {
  /** Series values in display order (any length >= 1). */
  readonly values: readonly number[]
  /** Unique gradient id so two charts could share a page. */
  readonly gradientId: string
  /** Tick labels under the plot (hours for the dashboard, days for analytics). */
  readonly labels: readonly string[]
}

/**
 * Reference 32 / 35 area chart: five dashed gridlines, a #b8586c gradient
 * fill and a 2.4px #df8595 line on a 610 x 160 viewBox, with the y-axis
 * labels in a 186px column to the left. The axis ceiling comes from the
 * series, so the curve always fills the plot honestly.
 */
export function AdminAreaChart({ values, gradientId, labels }: AdminAreaChartProps) {
  const geometry = areaChartGeometry(values)
  return (
    <>
      <div className="u-row" style={{ gap: 12 }}>
        <div
          className="u-col"
          style={{ gap: 0, justifyContent: 'space-between', height: 186 }}
          aria-hidden="true"
        >
          {geometry.ticks.map((tick) => (
            <small key={tick.y}>{tick.label}</small>
          ))}
        </div>
        <svg
          viewBox="0 0 610 160"
          preserveAspectRatio="none"
          style={{ flex: 1, width: 0, height: 170 }}
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id={gradientId} x2="0%" y2="100%">
              <stop stopColor="#b8586c" stopOpacity={0.26} />
              <stop offset="1" stopColor="#b8586c" stopOpacity={0} />
            </linearGradient>
          </defs>
          {GRIDLINES.map((y) => (
            <path key={y} d={`M0 ${y}H610`} stroke="#ffffff16" strokeDasharray="4 4" />
          ))}
          <path d={geometry.areaPath} fill={`url(#${gradientId})`} />
          <path
            d={geometry.linePath}
            fill="none"
            stroke="#df8595"
            strokeWidth="2.4"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <div className="u-between" aria-hidden="true">
        {labels.map((text, index) => (
          <small key={`${index}-${text}`}>{text}</small>
        ))}
      </div>
    </>
  )
}
