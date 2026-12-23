'use client'

import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react'
import { useId } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'

interface FieldBaseProps {
  label: ReactNode
  /** Visually hide the label (it stays available to screen readers). */
  hideLabel?: boolean
  hint?: ReactNode
  error?: string
  containerClassName?: string
}

export interface TextFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'id'>, FieldBaseProps {
  id?: string
  leadingIcon?: IconName
  trailing?: ReactNode
  inputClassName?: string
}

/**
 * Labelled text input (Phase 04, P04.01/P04.04). The 51px bordered box is the
 * reference `.input`; label, hint and error are wired with `htmlFor`,
 * `aria-describedby` and `aria-invalid` so assistive tech reads them.
 */
export function TextField({
  label,
  hideLabel = false,
  hint,
  error,
  containerClassName,
  id,
  leadingIcon,
  trailing,
  inputClassName,
  ...rest
}: TextFieldProps) {
  const generatedId = useId()
  const inputId = id ?? `${generatedId}-input`
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const describedBy =
    [hint && !error ? hintId : null, error ? errorId : null, rest['aria-describedby']]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className={cn('field', containerClassName)}>
      <label className={cn('field__label', hideLabel && 'sr-only')} htmlFor={inputId}>
        {label}
      </label>
      <div
        className="input"
        data-invalid={error ? 'true' : undefined}
        data-disabled={rest.disabled ? 'true' : undefined}
      >
        {leadingIcon ? <PixelIcon name={leadingIcon} size={19} /> : null}
        <input
          id={inputId}
          className={cn('input__field', inputClassName)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          {...rest}
        />
        {trailing}
      </div>
      {hint && !error ? (
        <span id={hintId} className="field__hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} className="field__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  )
}

export interface TextAreaFieldProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className' | 'id'>, FieldBaseProps {
  id?: string
  textareaClassName?: string
}

/** Multi-line sibling of TextField using the reference `.textarea`. */
export function TextAreaField({
  label,
  hideLabel = false,
  hint,
  error,
  containerClassName,
  id,
  textareaClassName,
  ...rest
}: TextAreaFieldProps) {
  const generatedId = useId()
  const inputId = id ?? `${generatedId}-textarea`
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const describedBy =
    [hint && !error ? hintId : null, error ? errorId : null, rest['aria-describedby']]
      .filter(Boolean)
      .join(' ') || undefined

  return (
    <div className={cn('field', containerClassName)}>
      <label className={cn('field__label', hideLabel && 'sr-only')} htmlFor={inputId}>
        {label}
      </label>
      <textarea
        id={inputId}
        className={cn('textarea', textareaClassName)}
        data-invalid={error ? 'true' : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...rest}
      />
      {hint && !error ? (
        <span id={hintId} className="field__hint">
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={errorId} className="field__error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  )
}
