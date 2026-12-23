import { gamesOverviewSchema, type GamesOverview } from '@getconnected/contracts'
import { ApiRequestError } from '@/lib/signup-api'

/**
 * Public Games catalogue client (Phase 17, P17.03): `GET /api/games`.
 *
 * The response is parsed with the shared contract schema before anything is
 * rendered; an unknown shape or an HTTP failure surfaces as an honest error
 * state on the Games view instead of an empty or invented catalogue.
 */
export async function fetchGamesOverview(signal?: AbortSignal): Promise<GamesOverview> {
  let response: Response
  try {
    response = await fetch('/api/games', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal,
    })
  } catch {
    throw new ApiRequestError(0, 'UNAVAILABLE', 'We couldn\u2019t reach the server.')
  }
  if (!response.ok) {
    throw new ApiRequestError(
      response.status,
      'UNAVAILABLE',
      'The games list is unavailable right now.',
    )
  }
  let raw: unknown
  try {
    raw = await response.json()
  } catch {
    throw new ApiRequestError(
      response.status,
      'UNAVAILABLE',
      'The games list is unavailable right now.',
    )
  }
  const parsed = gamesOverviewSchema.safeParse(raw)
  if (!parsed.success) {
    throw new ApiRequestError(
      response.status,
      'UNAVAILABLE',
      'The games list is unavailable right now.',
    )
  }
  return parsed.data
}
