'use client'

import { create } from 'zustand'

/**
 * Toast store (Phase 04, P04.04). Presentation-only state: toasts live in
 * memory and disappear on reload. Never put credentials or personal data in
 * a toast message.
 */
export type ToastTone = 'default' | 'danger'

export interface ToastItem {
  readonly id: string
  readonly message: string
  readonly tone: ToastTone
  /** Auto-dismiss delay in ms; 0 keeps the toast until dismissed. */
  readonly duration: number
}

export interface ToastState {
  toasts: ToastItem[]
  push: (message: string, options?: { tone?: ToastTone; duration?: number }) => string
  dismiss: (id: string) => void
  clear: () => void
}

let sequence = 0

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (message, options) => {
    sequence += 1
    const id = `toast-${sequence}`
    const item: ToastItem = {
      id,
      message,
      tone: options?.tone ?? 'default',
      duration: options?.duration ?? 5000,
    }
    set((state) => ({ toasts: [...state.toasts.slice(-3), item] }))
    return id
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  clear: () => set({ toasts: [] }),
}))

/** Convenience hook for components that only need to raise a toast. */
export function useToast() {
  const push = useToastStore((state) => state.push)
  const dismiss = useToastStore((state) => state.dismiss)
  return { push, dismiss }
}
