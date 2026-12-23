import type { GameActionBody, GameType } from '@getconnected/contracts'

/**
 * Lazy board-engine contract (Phase 17, P17.05).
 *
 * The two real board engines are deliberately NOT imported anywhere at module
 * load:
 *
 *   - Ludo (Phase 18, screen 11): Babylon.js orthographic layer;
 *   - Chess (Phase 19, screen 12): Three.js depth and motion.
 *
 * The owner phases register a dynamic-import loader with `registerGameEngine`
 * (`registerGameEngine('LUDO', () => import('./engines/ludo'))`), so the
 * bundler emits one chunk per engine and neither the landing page nor a plain
 * chat room ever downloads Babylon.js or Three.js. Until then `loadGameEngine`
 * resolves to `null` and the room shows the honest text board instead of
 * pretending an engine exists.
 *
 * Every mounted engine resolves to one `GameEngineHandle`. `disposeGameEngine`
 * is the single shared dispose path: it runs exactly once per handle, whatever
 * the reason (unmount, game id change, room ended, engine replaced), and a
 * throwing dispose never breaks the room.
 */

export type GameEngineName = 'babylon' | 'three'

export interface GameEnginePlanEntry {
  readonly engine: GameEngineName
  readonly library: string
  readonly screen: string
}

/** The engine each game will use once its owner phase ships the board. */
export const GAME_ENGINE_PLAN: Readonly<Record<GameType, GameEnginePlanEntry>> = {
  LUDO: { engine: 'babylon', library: 'babylonjs', screen: '11' },
  CHESS: { engine: 'three', library: 'three', screen: '12' },
}

export interface GameEngineMountOptions {
  readonly gameType: GameType
  readonly gameId: string
  /** The viewer's own seat, or null for a spectator. */
  readonly seat: number | null
  /** True when the visitor prefers reduced motion; the engine must not animate. */
  readonly reducedMotion: boolean
  /** Client intentions only: the engine never computes results or state. */
  readonly onIntent: (action: GameActionBody) => void
  /** Called when the engine cannot render (no WebGL, context lost): show the text board. */
  readonly onUnavailable: () => void
}

export interface GameEngineHandle {
  /** Releases GPU/WebGL resources and removes listeners. Must be idempotent. */
  dispose(): void
}

export interface GameEngineModule {
  /** Builds the scene inside `container` from the current snapshot and resolves with its handle. */
  mount(container: HTMLElement, options: GameEngineMountOptions): Promise<GameEngineHandle>
  /** Pushes a newer public snapshot into the running scene without remounting. */
  update?(snapshot: Record<string, unknown>): void
}

export type GameEngineLoader = () => Promise<GameEngineModule>

const loaders: Partial<Record<GameType, GameEngineLoader>> = {}

/** Registers the lazy loader for a game (called by the engine's owner phase). */
export function registerGameEngine(gameType: GameType, loader: GameEngineLoader): void {
  loaders[gameType] = loader
}

/** True when a real board engine loader is registered for this game. */
export function hasGameEngine(gameType: GameType): boolean {
  return loaders[gameType] !== undefined
}

/**
 * Resolves the engine module for a game. Returns null while no engine ships or
 * when the chunk fails to load (offline), so the caller can fall back to the
 * accessible text board.
 */
export async function loadGameEngine(gameType: GameType): Promise<GameEngineModule | null> {
  const loader = loaders[gameType]
  if (!loader) return null
  try {
    const module = await loader()
    return module && typeof module.mount === 'function' ? module : null
  } catch {
    return null
  }
}

const disposed = new WeakSet<GameEngineHandle>()

/** Shared dispose contract: every handle is disposed exactly once, never throws. */
export function disposeGameEngine(handle: GameEngineHandle | null | undefined): void {
  if (!handle || disposed.has(handle)) return
  disposed.add(handle)
  try {
    handle.dispose()
  } catch {
    // A failing dispose never breaks the room.
  }
}

/** Test seam: drops every registered loader. */
export function __resetGameEnginesForTests(): void {
  for (const key of Object.keys(loaders) as GameType[]) delete loaders[key]
}
