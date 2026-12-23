'use client'

import type { ReactNode } from 'react'
import { useId } from 'react'
import { cn } from '@/lib/cn'
import { PixelIcon } from '@/components/PixelIcon'
import { useModalDialog } from './use-modal-dialog'

export type DrawerSide = 'right' | 'left' | 'bottom'

export interface DrawerProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  side?: DrawerSide
  closeLabel?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
}

/**
 * Edge sheet for navigation and secondary panels on small screens
 * (Phase 04, P04.04). Shares the modal behaviour of Dialog: top layer,
 * inert background, Escape/backdrop close, focus containment and focus
 * restoration.
 */
export function Drawer({
  open,
  onClose,
  title,
  side = 'right',
  closeLabel = 'Close panel',
  children,
  footer,
  className,
}: DrawerProps) {
  const titleId = useId()
  const { dialogRef, close, handleClose, handleBackdropClick, handleKeyDown } = useModalDialog(
    open,
    onClose,
  )

  return (
    <dialog
      ref={dialogRef}
      className={cn('drawer', `drawer--${side}`, className)}
      aria-labelledby={titleId}
      tabIndex={-1}
      onClose={handleClose}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div className="drawer__head">
        <h2 id={titleId} className="drawer__title">
          {title}
        </h2>
        <button
          type="button"
          className="icon-btn drawer__close"
          aria-label={closeLabel}
          onClick={close}
        >
          <PixelIcon name="close" size={14} />
        </button>
      </div>
      <div className="drawer__body">{children}</div>
      {footer ? <div className="drawer__foot">{footer}</div> : null}
    </dialog>
  )
}
