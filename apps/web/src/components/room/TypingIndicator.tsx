'use client'

import { useConnectionStore } from '@/stores/connection'

/**
 * Typing indicator (Phase 11, UI11).
 *
 * Consumes the validated `typing:update` events held in the connection store
 * for one conversation reference. The store entry expires at `expiresAt`, so
 * the indicator can never stick after a sender stops or disconnects. Only
 * nicknames are ever shown. Chat phases (16/17) mount this inside their
 * authorized conversation view and emit the corresponding events server-side.
 */
export function typingLabel(typers: readonly string[]): string {
  if (typers.length === 0) return ''
  if (typers.length === 1) return `${typers[0]} is typing…`
  if (typers.length === 2) return `${typers[0]} and ${typers[1]} are typing…`
  return 'Several people are typing…'
}

export interface TypingIndicatorProps {
  conversationRef: string
  className?: string
}

export function TypingIndicator({ conversationRef, className }: TypingIndicatorProps) {
  const typers = useConnectionStore((state) => state.typing[conversationRef]?.typers)
  if (!typers || typers.length === 0) return null
  return (
    <small className={className ?? 'typing'} role="status" aria-live="polite">
      {typingLabel(typers)}
    </small>
  )
}
