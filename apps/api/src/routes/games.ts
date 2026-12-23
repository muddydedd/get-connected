import { Router, type Response } from 'express'
import {
  GAME_BLURBS,
  GAME_LABELS,
  GAME_TYPES,
  ROOM_CAPACITY,
  gameRoomTypes,
  gamesOverviewSchema,
  type GameCatalogEntry,
} from '@getconnected/contracts'
import type { GameAdapterRegistry } from '../games/adapter.js'

/**
 * Public Games hub catalogue (Phase 17, P17.03).
 *
 *   GET /api/games   the two board games, the room sizes each one seats and
 *                    whether a server adapter is ready to play it right now
 *
 * The list is derived from the live adapter registry, never from copy: a game
 * is `ready` only when every room size it allows has a registered adapter.
 * Until Phases 18-19 register the real Ludo and Chess adapters, production
 * honestly reports both games as not ready. Open to visitors, guests and
 * members alike; starting a game itself always happens inside a room.
 */
export interface GamesRouterOptions {
  adapters: GameAdapterRegistry
  now: () => Date
}

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store')
  res.vary('Cookie')
}

export function createGamesRouter(options: GamesRouterOptions): Router {
  const { adapters } = options
  const router = Router()

  router.get('/games', (_req, res) => {
    const games: GameCatalogEntry[] = GAME_TYPES.map((gameType) => {
      const roomTypes = gameRoomTypes(gameType)
      const capacities = roomTypes.map((roomType) => ROOM_CAPACITY[roomType])
      return {
        gameType,
        label: GAME_LABELS[gameType],
        roomTypes: [...roomTypes],
        players: { min: Math.min(...capacities), max: Math.max(...capacities) },
        blurb: GAME_BLURBS[gameType],
        // Ready only when every room size the game allows can seat it.
        ready:
          roomTypes.length > 0 && roomTypes.every((roomType) => adapters.ready(gameType, roomType)),
      }
    })
    noStore(res)
    res.status(200).json(
      gamesOverviewSchema.parse({
        games,
        serverTime: options.now().getTime(),
      }),
    )
  })

  return router
}
