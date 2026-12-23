import type { ServerEnv } from '@getconnected/contracts'
import { createGameAdapterRegistry, type GameAdapterRegistry } from './adapter.js'
import { createChessAdapter } from './chess.js'
import { createLudoAdapter } from './ludo.js'
import { registerTestGameAdapters } from './test-adapter.js'

/**
 * Production adapter registry (Phase 17 P17.05, Phase 18 P18.02/P18.03,
 * Phase 19 P19.05).
 *
 * Both authoritative adapters are registered for every applicable room in
 * every environment: Ludo for Duo and Squad, Chess for Duo only (the registry
 * itself also refuses to seat Chess in a Squad room, and the service refuses a
 * Chess invitation there with `GAME_UNAVAILABLE`).
 *
 * The deterministic test-race adapter is registered only outside production
 * and only when explicitly enabled for a test run (`GAMES_TEST_ADAPTER=true`).
 * It replaces both games and is used solely by suites that exercise the shared
 * game lifecycle in isolation (see `tests/integration/games.test.ts`); the
 * real-game suites, E2E and the visual capture topology never enable it.
 */
export function createDefaultGameAdapterRegistry(
  env: Pick<ServerEnv, 'NODE_ENV' | 'GAMES_TEST_ADAPTER'>,
): GameAdapterRegistry {
  const registry = createGameAdapterRegistry()
  registry.register(createLudoAdapter())
  registry.register(createChessAdapter())
  if (env.NODE_ENV !== 'production' && env.GAMES_TEST_ADAPTER === 'true') {
    registerTestGameAdapters(registry)
  }
  return registry
}
