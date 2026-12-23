'use client'

import type { ReactNode } from 'react'
import type { AnalyticsSourceStatus } from '@getconnected/contracts'
import { barWidth, dhakaClock, formatBarPercent } from '@/lib/analytics-chart'
import { AdminBadge } from './AdminUi'

/**
 * Drill-down primitives shared by the owner statistics views (Phase 21,
 * screens 32 and 35): a transparent hit layer that turns a headline panel
 * into a keyboard/touch control, section toggles, compact accessible tables,
 * the reference bar list and the data-source list.
 */

export interface DrillHitProps {
  /** Accessible name, e.g. "Open details: Messages / sec". */
  readonly label: string
  readonly onOpen: () => void
}

/**
 * Transparent button stretched over its positioned parent. It paints nothing
 * (so the reference card underneath is untouched) but is a real focusable
 * button: Tab reaches it, Enter/Space opens the drill-down, touch taps it.
 */
export function DrillHit({ label, onOpen }: DrillHitProps) {
  return (
    <button
      type="button"
      className="admin-hit"
      aria-label={label}
      aria-haspopup="dialog"
      onClick={onOpen}
    />
  )
}

export interface DrillOption {
  readonly key: string
  readonly label: string
}

export interface DrillTogglesProps<K extends string = string> {
  readonly label: string
  readonly options: readonly (DrillOption & { readonly key: K })[]
  readonly value: K | ''
  readonly onChange: (key: K) => void
}

/** A labelled group of pressed/unpressed toggle buttons (every one tabbable). */
export function DrillToggles<K extends string>({
  label,
  options,
  value,
  onChange,
}: DrillTogglesProps<K>) {
  return (
    <div className="admin-drilltabs" role="group" aria-label={label}>
      {options.map((option) => {
        const active = option.key === value
        return (
          <button
            key={option.key}
            type="button"
            className={active ? 'btn sel sm' : 'btn ghost sm'}
            aria-pressed={active}
            onClick={() => onChange(option.key)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export interface DrillTableProps {
  readonly caption: string
  readonly columns: readonly string[]
  readonly rows: readonly (readonly ReactNode[])[]
  readonly empty?: string
}

/**
 * Compact data table for drill-downs. The first column is the row header,
 * every other column is numeric and right-aligned. The scroll region is
 * focusable so keyboard users can pan a wide table on narrow screens.
 */
export function DrillTable({
  caption,
  columns,
  rows,
  empty = 'No data for this period.',
}: DrillTableProps) {
  return (
    <div className="admin-dtable-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table className="admin-dtable">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={column} scope="col" className={index > 0 ? 'is-num' : undefined}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="admin-dtable__empty">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) =>
                  cellIndex === 0 ? (
                    <th key={cellIndex} scope="row">
                      {cell}
                    </th>
                  ) : (
                    <td key={cellIndex} className="is-num">
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

export interface DrillBarItem {
  readonly key: string
  readonly label: string
  readonly pct: number
}

export interface DrillBarsProps {
  readonly items: readonly DrillBarItem[]
  readonly label?: string
  readonly empty?: string
}

/**
 * The reference 35 bar list: label + percent over a 5px track, 20px between
 * items and 8px between a label row and its track.
 */
export function DrillBars({ items, label, empty = 'No data for this period.' }: DrillBarsProps) {
  if (items.length === 0) {
    return (
      <p className="admin-note">
        <small>{empty}</small>
      </p>
    )
  }
  return (
    <div className="admin-bars" role="list" aria-label={label}>
      {items.map((item) => (
        <div className="admin-bar" role="listitem" key={item.key}>
          <div className="u-between">
            <b>{item.label}</b>
            <small>{formatBarPercent(item.pct)}</small>
          </div>
          <div className="admin-bar__track" aria-hidden="true">
            <div className="admin-bar__fill" style={{ width: barWidth(item.pct) }} />
          </div>
        </div>
      ))}
    </div>
  )
}

export interface DrillSourcesProps {
  readonly sources: readonly AnalyticsSourceStatus[]
}

/** Per-source availability so an unavailable feed is never read as zero. */
export function DrillSources({ sources }: DrillSourcesProps) {
  return (
    <ul className="admin-source-list" aria-label="Data sources">
      {sources.map((source) => (
        <li key={source.key}>
          <div className="u-between" style={{ gap: 12 }}>
            <b>{source.label}</b>
            <span className="u-row" style={{ gap: 8 }}>
              {source.updatedAt ? <small>{dhakaClock(source.updatedAt)}</small> : null}
              <AdminBadge tone={source.status === 'ok' ? 'active' : 'pending'}>
                {source.status === 'ok' ? 'OK' : 'Unavailable'}
              </AdminBadge>
            </span>
          </div>
        </li>
      ))}
    </ul>
  )
}
