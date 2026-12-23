'use client'

import { useEffect } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { cn } from '@/lib/cn'
import { useToastStore, type ToastItem } from '@/stores/toast'

function ToastView({ toast }: { toast: ToastItem }) {
  const dismiss = useToastStore((state) => state.dismiss)

  useEffect(() => {
    if (toast.duration <= 0) return
    const timer = window.setTimeout(() => dismiss(toast.id), toast.duration)
    return () => window.clearTimeout(timer)
  }, [toast.id, toast.duration, dismiss])

  return (
    <div
      className={cn('toast', toast.tone === 'danger' && 'toast--danger')}
      role={toast.tone === 'danger' ? 'alert' : 'status'}
    >
      <span className="toast__message">{toast.message}</span>
      <button
        type="button"
        className="icon-btn toast__close"
        aria-label="Dismiss notification"
        onClick={() => dismiss(toast.id)}
      >
        <PixelIcon name="close" size={14} />
      </button>
    </div>
  )
}

/**
 * Toast outlet (Phase 04, P04.04). Mount once in the root layout. Toasts live
 * in memory only (see stores/toast.ts); polite messages use role="status" and
 * errors use role="alert". Auto-dismiss pauses the timer when the toast is
 * removed, and reduced-motion users get no slide-in animation.
 */
export function Toaster() {
  const toasts = useToastStore((state) => state.toasts)
  return (
    <div className="toasts" role="region" aria-label="Notifications">
      {toasts.map((toast) => (
        <ToastView key={toast.id} toast={toast} />
      ))}
    </div>
  )
}
