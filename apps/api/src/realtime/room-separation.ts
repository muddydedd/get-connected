/**
 * In-process bridge between HTTP mutations and live rooms (Phase 14, P14.05).
 *
 * A block is recorded in PostgreSQL by `POST /api/blocks` (HTTP), while the
 * room state and the socket server live in `socket.ts`. When both run in the
 * same API process, the friends route announces the new block here and the
 * socket layer immediately separates the two members: if they share a room it
 * ends for everyone (`room:ended` with reason `blocked`), both entries are
 * cleared and the temporary chat buffer is deleted.
 *
 * The bridge is deliberately tiny and failure-isolated: a throwing listener
 * never breaks the HTTP response, and a multi-instance deployment would swap
 * the emitter for the Redis pub/sub channel without touching the listeners.
 */

export interface BlockSeparationEvent {
  readonly blocker: { readonly userId: string; readonly publicRef: string }
  readonly blocked: { readonly userId: string; readonly publicRef: string }
}

type BlockSeparationListener = (event: BlockSeparationEvent) => void

const listeners = new Set<BlockSeparationListener>()

/** Subscribes to new blocks; returns the unsubscribe function. */
export function onBlockCreated(listener: BlockSeparationListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Announces a committed block to every listener (never throws). */
export function emitBlockCreated(event: BlockSeparationEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {
      // A listener failure never affects the block that was already stored.
    }
  }
}
