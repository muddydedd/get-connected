import { registerGameEngine } from '@/lib/game-engines'

/**
 * Registers the lazy Chess board engine (Phase 19, P19.04).
 *
 * Only the live Chess screens call this. The loader is a dynamic import, so
 * Three.js stays in its own chunk: the landing page, plain chat rooms and
 * every Ludo route never download it. The Ludo route never imports this file,
 * so the Ludo engine chunk stays unloaded there as well.
 */
let registered = false

export function registerChessEngine(): void {
  if (registered) return
  registered = true
  registerGameEngine('CHESS', () => import('@/lib/engines/chess'))
}
