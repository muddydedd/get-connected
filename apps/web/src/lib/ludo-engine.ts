import { registerGameEngine } from '@/lib/game-engines'

/**
 * Registers the lazy Ludo board engine (Phase 18, P18.04).
 *
 * Only the live Ludo screen calls this. The loader is a dynamic import, so
 * Babylon.js stays in its own chunk: the landing page, plain chat rooms and
 * every non-Ludo route never download it.
 */
let registered = false

export function registerLudoEngine(): void {
  if (registered) return
  registered = true
  registerGameEngine('LUDO', () => import('@/lib/engines/ludo'))
}
