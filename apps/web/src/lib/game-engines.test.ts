import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GAME_ENGINE_PLAN,
  __resetGameEnginesForTests,
  disposeGameEngine,
  hasGameEngine,
  loadGameEngine,
  registerGameEngine,
  type GameEngineHandle,
  type GameEngineModule,
} from './game-engines'

/**
 * Phase 17 lazy engine contract tests (P17.05): no engine is registered or
 * imported at module load, a registered loader is only invoked on demand, and
 * the shared dispose path runs exactly once and never throws.
 */

afterEach(() => {
  __resetGameEnginesForTests()
})

describe('lazy game engine contract', () => {
  it('plans Babylon.js for Ludo (screen 11) and Three.js for Chess (screen 12)', () => {
    expect(GAME_ENGINE_PLAN.LUDO).toEqual({ engine: 'babylon', library: 'babylonjs', screen: '11' })
    expect(GAME_ENGINE_PLAN.CHESS).toEqual({ engine: 'three', library: 'three', screen: '12' })
  })

  it('resolves to null until an owner phase registers a loader', async () => {
    expect(hasGameEngine('LUDO')).toBe(false)
    expect(hasGameEngine('CHESS')).toBe(false)
    await expect(loadGameEngine('LUDO')).resolves.toBeNull()
    await expect(loadGameEngine('CHESS')).resolves.toBeNull()
  })

  it('only invokes the registered loader when a board asks for it', async () => {
    const loader = vi.fn(async (): Promise<GameEngineModule> => ({
      mount: async () => ({ dispose: () => undefined }),
    }))
    registerGameEngine('LUDO', loader)
    expect(hasGameEngine('LUDO')).toBe(true)
    expect(hasGameEngine('CHESS')).toBe(false)
    expect(loader).not.toHaveBeenCalled()

    const module = await loadGameEngine('LUDO')
    expect(loader).toHaveBeenCalledTimes(1)
    expect(typeof module?.mount).toBe('function')
    // The other game's chunk is never touched by loading Ludo.
    expect(hasGameEngine('CHESS')).toBe(false)
  })

  it('falls back to null when the chunk fails to load', async () => {
    registerGameEngine('CHESS', async () => {
      throw new Error('offline')
    })
    await expect(loadGameEngine('CHESS')).resolves.toBeNull()
  })

  it('disposes a handle exactly once and swallows dispose errors', () => {
    const dispose = vi.fn()
    const handle: GameEngineHandle = { dispose }
    disposeGameEngine(handle)
    disposeGameEngine(handle)
    disposeGameEngine(handle)
    expect(dispose).toHaveBeenCalledTimes(1)

    const broken: GameEngineHandle = {
      dispose: () => {
        throw new Error('GPU context already lost')
      },
    }
    expect(() => disposeGameEngine(broken)).not.toThrow()
    expect(() => disposeGameEngine(null)).not.toThrow()
    expect(() => disposeGameEngine(undefined)).not.toThrow()
  })
})
