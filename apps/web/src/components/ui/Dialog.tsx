'use client'

import type { ReactNode } from 'react'
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/cn'
import { PixelIcon, type IconName } from '@/components/PixelIcon'
import { useModalDialog } from './use-modal-dialog'

export interface DialogProps {
  open: boolean
  onClose: () => void
  /** Heading shown as the dialog title and used as its accessible name. */
  title: ReactNode
  /** Optional supporting line under the title. */
  description?: ReactNode
  /** Text shown in the retro title bar (reference 49 uses "guest"). */
  chromeLabel?: string
  chromeIcon?: IconName
  closeLabel?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
}

/**
 * Modal dialog (Phase 04, P04.04; reference 49-guest-signup-prompt).
 *
 * Built on native `<dialog>`: focus is trapped inside while open, the page
 * behind is inert, Escape and a backdrop click close it, and focus returns
 * to the element that opened it. The retro title bar carries the reference
 * chrome; only the close glyph is interactive, with a full-size hit area.
 *
 * The surface is portalled to `document.body` after mount (Phase 05): a
 * dialog belongs to the top layer, not inside a header `<nav>` or footer, and
 * a closed dialog must not add hidden controls to the landmark that owns its
 * trigger. Nothing is rendered on the server or during hydration, so the
 * first client render matches the server markup.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  chromeLabel = 'guest',
  chromeIcon = 'chats',
  closeLabel = 'Close dialog',
  children,
  footer,
  className,
}: DialogProps) {
  const titleId = useId()
  const [host, setHost] = useState<HTMLElement | null>(null)
  // The hook only sees "open" once the portal exists: before that the ref is
  // null and showModal() would be skipped for good when mounted already open.
  const { dialogRef, close, handleClose, handleBackdropClick, handleKeyDown } = useModalDialog(
    open && host !== null,
    onClose,
  )

  useEffect(() => {
    setHost(document.body)
  }, [])

  if (!host) return null

  return createPortal(
    <dialog
      ref={dialogRef}
      className={cn('dialog', className)}
      aria-labelledby={titleId}
      tabIndex={-1}
      onClose={handleClose}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div className="dialog__frame">
        <div className="retrobar">
          <span className="dialog__chrome-icon">
            <PixelIcon name={chromeIcon} size={15} />
            {chromeLabel}
          </span>
          <span className="dialog__chrome">
            <PixelIcon name="minimize" size={14} />
            <PixelIcon name="maximize" size={13} />
            <button type="button" className="dialog__close" aria-label={closeLabel} onClick={close}>
              <PixelIcon name="close" size={14} />
            </button>
          </span>
        </div>
        <div className="dialog__body">
          <div className="u-stack">
            <h2 id={titleId}>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          {children}
          {footer ? <div className="dialog__footer">{footer}</div> : null}
        </div>
      </div>
    </dialog>,
    host,
  )
}
