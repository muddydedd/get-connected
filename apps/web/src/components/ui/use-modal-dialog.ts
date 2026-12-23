'use client'

import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent } from 'react'
import { useEffect, useRef } from 'react'

/** Elements that can receive focus inside a modal surface, in DOM order. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Focusable, visible controls inside the dialog, in DOM order. */
function focusableItems(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => {
    if (element.hasAttribute('disabled') || element.getAttribute('aria-hidden') === 'true') {
      return false
    }
    if (element.tabIndex < 0) return false
    // Real browsers know whether a control is rendered (an element inside a
    // display:none ancestor has no own display rule that would show it).
    if (typeof element.checkVisibility === 'function') return element.checkVisibility()
    // Environments without layout (unit-test DOMs) keep every control.
    return !element.hidden && getComputedStyle(element).display !== 'none'
  })
}

/**
 * Shared behaviour for Dialog and Drawer (Phase 04, P04.04; Phase 22, P22.04).
 *
 * Wraps the native `<dialog>` element: `showModal()` puts the surface in the
 * top layer, makes the rest of the page inert, contains Tab focus, closes on
 * Escape and restores focus to the invoking element when the dialog closes.
 * Every close path (Escape, backdrop click, close button) is reported through
 * `onClose` exactly once.
 *
 * Chromium's native modal tab order leaves the dialog for the browser chrome
 * for one Tab stop after the last control (focus falls to `document.body`
 * before the next Tab re-enters the dialog). `handleKeyDown` closes that gap
 * with an explicit wrap: Tab on the last control focuses the first one and
 * Shift+Tab on the first control focuses the last one, so focus never leaves
 * the modal surface at all.
 *
 * Environments without a native `showModal()` (older test DOMs) get the same
 * contract through the `open` attribute, explicit initial focus and explicit
 * focus restoration.
 */
export function useModalDialog(open: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)
  const openRef = useRef(open)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  onCloseRef.current = onClose
  openRef.current = open

  function restoreFocus() {
    const previous = returnFocusRef.current
    if (previous && document.contains(previous)) previous.focus()
  }

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        const active = document.activeElement
        returnFocusRef.current = active instanceof HTMLElement ? active : null
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
          // showModal() focuses the first control (the close glyph), which
          // paints a keyboard focus ring the moment a dialog opens. Focus the
          // dialog surface itself instead: assistive tech reads its labelled
          // role, and the first Tab still reaches the close glyph.
          dialog.focus({ preventScroll: true })
        } else {
          dialog.setAttribute('open', '')
          dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus()
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
  }, [open])

  // If the surface is removed from the tree while open, hand focus back
  // (mount/unmount only; restoreFocus reads the latest ref).
  useEffect(() => {
    return () => {
      restoreFocus()
    }
  }, [])

  function close() {
    const dialog = dialogRef.current
    if (!dialog) {
      onCloseRef.current()
      return
    }
    if (dialog.open) {
      if (typeof dialog.close === 'function') {
        // Native close() fires the `close` event, which calls onClose once.
        dialog.close()
      } else {
        dialog.removeAttribute('open')
        restoreFocus()
        onCloseRef.current()
      }
    } else {
      onCloseRef.current()
    }
  }

  /** Native `close` event: Escape and programmatic `close()` both land here. */
  function handleClose() {
    if (!openRef.current) return
    restoreFocus()
    onCloseRef.current()
  }

  /** A click that lands on the dialog element itself is a backdrop click. */
  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current) close()
  }

  /**
   * Explicit Tab wrap: keeps keyboard focus cycling inside the dialog instead
   * of letting the browser hand it to the browser chrome between the last and
   * the first control.
   */
  function handleKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
    const dialog = dialogRef.current
    if (!dialog) return
    const items = focusableItems(dialog)
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) {
      // Nothing to move to inside the surface: keep focus on the dialog.
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    const inside = active instanceof Node && dialog.contains(active)
    if (event.shiftKey) {
      if (!inside || active === first || active === dialog) {
        event.preventDefault()
        last.focus()
      }
    } else if (!inside || active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return { dialogRef, close, handleClose, handleBackdropClick, handleKeyDown }
}
