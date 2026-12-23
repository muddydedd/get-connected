'use client'

import type { ReactNode } from 'react'
import { useId } from 'react'
import { cn } from '@/lib/cn'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

/**
 * Switch (Phase 04). A real `<button role="switch">` so Space/Enter toggle it
 * and assistive tech announces the on/off state. The visual track is 43×24
 * with an extended 44px hit area from CSS.
 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  id,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      className={cn('switch', className)}
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch__knob" aria-hidden="true" />
    </button>
  )
}

export interface ToggleRowProps {
  label: ReactNode
  description?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}

/** Label + description + switch row (reference 21 "Reduce motion"). */
export function ToggleRow({
  label,
  description,
  checked,
  onChange,
  disabled = false,
  className,
}: ToggleRowProps) {
  const id = useId()
  return (
    <div className={cn('u-between', className)}>
      <div className="u-stack">
        <label className="field__label" htmlFor={id}>
          {label}
        </label>
        {description ? <small>{description}</small> : null}
      </div>
      <Switch id={id} checked={checked} onChange={onChange} disabled={disabled} />
    </div>
  )
}
