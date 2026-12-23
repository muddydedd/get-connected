'use client'

import { useConnectionStore, type ConnectionStatus } from './connection'

/**
 * Connection readiness helper (Phase 23, D23-03).
 *
 * The realtime provider starts in the root layout and moves
 * `idle -> connecting -> connected` (or `reconnecting` after a drop). A screen
 * that emits a socket request the moment it renders can race the handshake:
 * `emitQueueJoin` (and friends) refuse immediately with `UNAVAILABLE` when the
 * socket is not connected yet, so a real click during those first milliseconds
 * would be lost and reported as a service failure.
 *
 * `waitForConnection` lets a caller wait for the channel instead:
 *   - resolves `true` at once when the status is already `connected`;
 *   - resolves `true` as soon as the channel reaches `connected`;
 *   - resolves `false` when it becomes `unavailable` (screen 50 takes over) or
 *     `revoked` (the session is being re-authenticated), or when the caller's
 *     signal aborts (for example the component unmounted before the click
 *     could be sent).
 * It never emits anything and never invents a state; the store remains the
 * only source of truth for the actual join acknowledgement.
 */
const STOP: ReadonlySet<ConnectionStatus> = new Set(['unavailable', 'revoked'])

export function waitForConnection(signal?: AbortSignal): Promise<boolean> {
  const current = useConnectionStore.getState().status
  if (current === 'connected') return Promise.resolve(true)
  if (STOP.has(current) || signal?.aborted) return Promise.resolve(false)

  return new Promise<boolean>((resolve) => {
    let settled = false
    let unsubscribe = () => {}
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => finish(false)
    unsubscribe = useConnectionStore.subscribe((state) => {
      if (state.status === 'connected') finish(true)
      else if (STOP.has(state.status)) finish(false)
    })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
