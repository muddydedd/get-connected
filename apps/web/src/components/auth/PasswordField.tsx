'use client'

import { useState } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { TextField, type TextFieldProps } from '@/components/ui/Field'

export interface PasswordFieldProps extends Omit<
  TextFieldProps,
  'type' | 'leadingIcon' | 'trailing'
> {
  /** Noun used in the visibility toggle's accessible name ("Show password"). */
  toggleLabel?: string
}

/**
 * Password input with the reference lock glyph and the trailing eye toggle
 * (references 02, 03, 05). The toggle is a real button with `aria-pressed`;
 * the field keeps `type="password"` until the visitor asks to see it.
 */
export function PasswordField({ toggleLabel = 'password', ...props }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  return (
    <TextField
      {...props}
      type={visible ? 'text' : 'password'}
      leadingIcon="lock"
      trailing={
        <button
          type="button"
          className="signup__eye"
          aria-label={`${visible ? 'Hide' : 'Show'} ${toggleLabel}`}
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          <PixelIcon name={visible ? 'eye' : 'eyeOff'} size={19} />
        </button>
      }
    />
  )
}
