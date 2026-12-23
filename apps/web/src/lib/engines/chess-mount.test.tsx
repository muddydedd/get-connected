// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHESS_START_FEN,
  type ChessMoveView,
  type ChessSnapshot,
  type ChessPromotion,
} from '@getconnected/contracts'
import type { GameEngineHandle, GameEngineMountOptions } from '@/lib/game-engines'

/**
 * Phase 19 Three.js move layer (P19.04), exercised with lightweight fakes for
 * the `three` classes the engine imports. The real WebGL renderer is checked
 * on the capture host; here we pin what must never regress:
 *
 *  - the overlay is a transparent scene under a single fixed overhead camera
 *    and draws nothing at rest;
 *  - one accepted move (move count +1) sends one raised slab from the origin
 *    square to the destination, with a capture material for a capture;
 *  - when the motion ends the transient mesh, edges, geometry and materials
 *    are released and the loop stops;
 *  - a first snapshot, a reconnect replay (+2 moves) and reduced motion stay
 *    still; reduced motion and missing WebGL create no renderer at all;
 *  - a lost context calls `onUnavailable`, disposal is idempotent and clears
 *    the canvas + active overlay.
 */

const t = vi.hoisted(() => {
  const state = {
    scenes: [] as FakeScene[],
    renderers: [] as FakeRenderer[],
    geometries: [] as FakeGeometry[],
    lines: [] as FakeLines[],
    meshes: [] as FakeMesh[],
    materials: [] as FakeMaterial[],
    cameras: [] as FakeCamera[],
  }
  class FakeVec {
    x = 0
    y = 0
    z = 0
    constructor(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
    }
    set(x: number, y: number, z: number) {
      this.x = x
      this.y = y
      this.z = z
    }
  }
  class FakeScene {
    children: FakeMesh[] = []
    constructor() {
      state.scenes.push(this)
    }
    add(child: FakeMesh) {
      child.parent = this
      this.children.push(child)
    }
    remove(child: FakeMesh) {
      this.children = this.children.filter((entry) => entry !== child)
      child.parent = null
    }
  }
  class FakeCamera {
    aspect = 1
    position = new FakeVec()
    lookAt = vi.fn()
    updateProjectionMatrix = vi.fn()
    constructor(_fov: number, _aspect: number, _near: number, _far: number) {
      state.cameras.push(this)
    }
  }
  class FakeRenderer {
    disposed = 0
    cleared = 0
    rendered = 0
    pixelRatio = 0
    size = { w: 0, h: 0 }
    constructor(public params: { canvas: HTMLCanvasElement; alpha?: boolean }) {
      state.renderers.push(this)
    }
    setClearColor = vi.fn()
    setPixelRatio(value: number) {
      this.pixelRatio = value
    }
    setSize(w: number, h: number) {
      this.size = { w, h }
    }
    render() {
      this.rendered += 1
    }
    clear() {
      this.cleared += 1
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeGeometry {
    kind: string
    disposed = 0
    constructor(kind: string) {
      this.kind = kind
      state.geometries.push(this)
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeMaterial {
    kind: string
    disposed = 0
    constructor(_params?: unknown, kind = 'standard') {
      this.kind = kind
      state.materials.push(this)
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeEdgeMaterial {
    kind = 'edge'
    disposed = 0
    dispose() {
      this.disposed += 1
    }
  }
  class FakeLines {
    parent: FakeMesh | null = null
    disposed = 0
    constructor(public geometry: FakeGeometry) {
      state.lines.push(this)
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeMesh {
    position = new FakeVec()
    rotation = { x: 0, y: 0, z: 0 }
    parent: FakeScene | null = null
    children: FakeLines[] = []
    constructor(
      public geometry: FakeGeometry,
      public material: FakeMaterial,
    ) {
      state.meshes.push(this)
    }
    add(child: FakeLines) {
      child.parent = this
      this.children.push(child)
    }
    remove(child: FakeLines) {
      this.children = this.children.filter((entry) => entry !== child)
      child.parent = null
    }
  }
  class FakeLight {
    position = new FakeVec()
    constructor(_color?: number, _intensity?: number) {}
  }
  function reset() {
    state.scenes.length = 0
    state.renderers.length = 0
    state.geometries.length = 0
    state.lines.length = 0
    state.meshes.length = 0
    state.materials.length = 0
    state.cameras.length = 0
  }
  return {
    state,
    reset,
    FakeVec,
    FakeScene,
    FakeCamera,
    FakeRenderer,
    FakeGeometry,
    FakeMaterial,
    FakeEdgeMaterial,
    FakeLines,
    FakeMesh,
    FakeLight,
  }
})

vi.mock('three', () => {
  // Local aliases keep the fake base classes usable in `extends` clauses
  // (a hoisted-object member such as `t.FakeGeometry` is not a class name).
  const BaseGeometry = t.FakeGeometry
  const BaseMaterial = t.FakeMaterial
  const BaseLines = t.FakeLines
  const BaseMesh = t.FakeMesh
  class FakeBoxGeometry extends BaseGeometry {
    constructor() {
      super('box')
    }
  }
  class FakeEdgesGeometry extends BaseGeometry {
    constructor() {
      super('edges')
    }
  }
  class FakeStandardMaterial extends BaseMaterial {
    constructor(params?: unknown) {
      super(params, 'standard')
    }
  }
  class FakeLineSegments extends BaseLines {
    constructor(geometry: InstanceType<typeof BaseGeometry>) {
      super(geometry)
    }
  }
  class FakeMeshClass extends BaseMesh {
    constructor(
      geometry: InstanceType<typeof BaseGeometry>,
      material: InstanceType<typeof BaseMaterial>,
    ) {
      super(geometry, material)
    }
  }
  return {
    Scene: t.FakeScene,
    PerspectiveCamera: t.FakeCamera,
    WebGLRenderer: t.FakeRenderer,
    AmbientLight: t.FakeLight,
    DirectionalLight: t.FakeLight,
    BoxGeometry: FakeBoxGeometry,
    EdgesGeometry: FakeEdgesGeometry,
    MeshStandardMaterial: FakeStandardMaterial,
    LineBasicMaterial: t.FakeEdgeMaterial,
    LineSegments: FakeLineSegments,
    Mesh: FakeMeshClass,
  }
})

import {
  CHESS_BOARD_PX,
  CHESS_MOTION_MS,
  chessSquareCentre,
  isWebglAvailable,
  mount,
  planChessMotion,
  update,
} from '@/lib/engines/chess'

// ---------------------------------------------------------------- fixtures

function move(
  ply: number,
  colour: 'w' | 'b',
  from: string,
  to: string,
  extra: Partial<ChessMoveView> = {},
): ChessMoveView {
  return {
    ply,
    san: `${from}${to}`,
    from,
    to,
    colour,
    piece: 'p',
    captured: null,
    promotion: null,
    check: false,
    checkmate: false,
    ...extra,
  }
}

function snapshot(over: Partial<ChessSnapshot> = {}): ChessSnapshot {
  return {
    variant: 'chess',
    fen: CHESS_START_FEN,
    turn: 'w',
    turnSeat: 0,
    check: false,
    phase: 'playing',
    moves: [],
    lastMove: null,
    captured: { w: [], b: [] },
    clock: null,
    drawOfferBy: null,
    finished: null,
    ...over,
  }
}

function raw(snap: ChessSnapshot): Record<string, unknown> {
  return { ...snap } as unknown as Record<string, unknown>
}

const E4 = move(1, 'w', 'e2', 'e4')
const E5 = move(2, 'b', 'e7', 'e5')
const CAPTURE = move(3, 'w', 'e4', 'd5', { piece: 'p', captured: 'p' })

function options(over: Partial<GameEngineMountOptions> = {}): GameEngineMountOptions {
  return {
    gameType: 'CHESS',
    gameId: 'game-1',
    seat: 0,
    reducedMotion: false,
    onIntent: vi.fn(),
    onUnavailable: vi.fn(),
    ...over,
  }
}

let container: HTMLDivElement
let frames: Map<number, FrameRequestCallback>
let nextFrame: number
let now: number

function runFrame(at: number) {
  now = at
  const pending = Array.from(frames.entries())
  frames.clear()
  for (const [, callback] of pending) callback(at)
}

beforeEach(() => {
  t.reset()
  container = document.createElement('div')
  document.body.appendChild(container)
  frames = new Map()
  nextFrame = 1
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  container.remove()
})

function giveWebgl() {
  return vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({} as unknown as RenderingContext)
}

// ------------------------------------------------------------------- tests

describe('planning and geometry', () => {
  it('places square centres on the 576px board (a8 top-left, h1 bottom-right)', () => {
    expect(chessSquareCentre('a8')).toEqual({ x: 36, y: 36 })
    expect(chessSquareCentre('h1')).toEqual({ x: 540, y: 540 })
    expect(chessSquareCentre('e4')).toEqual({ x: 324, y: 324 })
    expect(chessSquareCentre('e2')).toEqual({ x: 324, y: 468 })
    expect(chessSquareCentre('z9')).toBeNull()
    expect(chessSquareCentre('e')).toBeNull()
    expect(CHESS_BOARD_PX).toBe(576)
  })

  it('plans motion only for exactly one new accepted move', () => {
    const start = snapshot()
    const one = snapshot({
      moves: [E4],
      lastMove: { from: 'e2', to: 'e4' },
      turn: 'b',
      turnSeat: 1,
    })
    const two = snapshot({
      moves: [E4, E5],
      lastMove: { from: 'e7', to: 'e5' },
      turn: 'w',
      turnSeat: 0,
    })
    expect(planChessMotion(null, one)).toBeNull()
    expect(planChessMotion(start, start)).toBeNull()
    expect(planChessMotion(start, one)).toEqual({
      from: 'e2',
      to: 'e4',
      colour: 'w',
      captured: false,
      promotion: null,
    })
    // Reconnect replay / jump of more than one move stays still.
    expect(planChessMotion(start, two)).toBeNull()
    expect(planChessMotion(one, two)).toMatchObject({ from: 'e7', to: 'e5', colour: 'b' })
    // A tick with an unchanged move list stays still.
    expect(planChessMotion(one, { ...one, drawOfferBy: 1 })).toBeNull()
  })

  it('refuses WebGL when no context can be created', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect(isWebglAvailable()).toBe(false)
    giveWebgl()
    expect(isWebglAvailable()).toBe(true)
  })
})

describe('mounting', () => {
  it('rejects another game type and reports the engine unavailable', async () => {
    const onUnavailable = vi.fn()
    const handle = await mount(container, options({ gameType: 'LUDO', onUnavailable }))
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    expect(t.state.renderers).toHaveLength(0)
    handle.dispose()
    expect(container.querySelector('canvas')).toBeNull()
  })

  it('creates no renderer under reduced motion and stays inert', async () => {
    giveWebgl()
    const onUnavailable = vi.fn()
    const handle = await mount(container, options({ reducedMotion: true, onUnavailable }))
    expect(t.state.renderers).toHaveLength(0)
    expect(container.querySelector('canvas')).toBeNull()
    expect(onUnavailable).not.toHaveBeenCalled()
    handle.dispose()
  })

  it('calls onUnavailable when the host has no WebGL', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const onUnavailable = vi.fn()
    const handle = await mount(container, options({ onUnavailable }))
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    expect(t.state.renderers).toHaveLength(0)
    expect(container.querySelector('canvas')).toBeNull()
    handle.dispose()
  })

  it('mounts a transparent canvas under a fixed overhead camera looking at the board centre', async () => {
    giveWebgl()
    const handle = await mount(container, options())
    const canvas = container.querySelector('canvas')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect((canvas as HTMLElement).style.pointerEvents).toBe('none')
    expect(t.state.renderers).toHaveLength(1)
    const renderer = t.state.renderers[0] as (typeof t.state.renderers)[number]
    expect(renderer.params.alpha).toBe(true)
    expect(renderer.setClearColor).toHaveBeenCalledWith(0, 0)
    const camera = t.state.cameras[0] as (typeof t.state.cameras)[number]
    expect(camera.position.x).toBe(288)
    expect(camera.position.y).toBe(288)
    expect(camera.position.z).toBeGreaterThan(576)
    expect(camera.lookAt).toHaveBeenCalledWith(288, 288, 0)
    // Nothing is drawn at rest.
    expect(t.state.meshes).toHaveLength(0)
    expect(frames.size).toBe(0)
    handle.dispose()
  })
})

describe('motion', () => {
  async function mounted(): Promise<GameEngineHandle> {
    giveWebgl()
    const handle = await mount(container, options())
    return handle
  }

  it('draws nothing for the first snapshot and one slab for the next accepted move', async () => {
    const handle = await mounted()
    const start = snapshot()
    const one = snapshot({
      moves: [E4],
      lastMove: { from: 'e2', to: 'e4' },
      turn: 'b',
      turnSeat: 1,
    })
    update(raw(start))
    expect(t.state.meshes).toHaveLength(0)
    expect(frames.size).toBe(0)

    update(raw(one))
    expect(t.state.meshes).toHaveLength(1)
    const mesh = t.state.meshes[0] as (typeof t.state.meshes)[number]
    // White non-capture slab starts on e2 (x 324, y 468 -> world y 576-468 = 108).
    expect(mesh.position.x).toBe(324)
    expect(mesh.position.y).toBe(108)
    expect(mesh.position.z).toBe(6)
    expect(mesh.material.disposed).toBe(0)
    expect(mesh.children).toHaveLength(1)
    expect(frames.size).toBe(1)

    // Halfway: the slab travels toward e4 (324,324 -> world y 252) and lifts.
    runFrame(now + CHESS_MOTION_MS / 2)
    expect(mesh.position.x).toBeCloseTo(324, 5)
    expect(mesh.position.y).toBeGreaterThan(108)
    expect(mesh.position.y).toBeLessThan(252)
    expect(mesh.position.z).toBeGreaterThan(6)
    expect(mesh.children[0]?.disposed).toBe(0)
    expect(t.state.renderers[0]?.rendered).toBeGreaterThan(0)

    // After the motion: the slab is detached, its per-move edge geometry is
    // released and the loop stops; the canvas is cleared for the resting DOM
    // board. The shared box geometry and slab materials stay alive for later
    // moves and are freed only on dispose.
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(mesh.parent).toBeNull()
    expect(mesh.children).toHaveLength(0)
    expect(t.state.lines[0]?.parent).toBeNull()
    expect(t.state.lines[0]?.geometry.disposed).toBe(1)
    expect(t.state.geometries[0]?.disposed).toBe(0)
    expect(mesh.material.disposed).toBe(0)
    expect(frames.size).toBe(0)
    expect(t.state.renderers[0]?.cleared).toBeGreaterThanOrEqual(1)
    handle.dispose()
  })

  it('pauses the render loop while the tab is hidden and resumes the move on return (Phase 22)', async () => {
    let hidden = false
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    try {
      const handle = await mounted()
      update(raw(snapshot()))
      update(
        raw(
          snapshot({
            moves: [E4],
            lastMove: { from: 'e2', to: 'e4' },
            turn: 'b',
            turnSeat: 1,
          }),
        ),
      )
      expect(frames.size).toBe(1)

      // A fifth of the way through, the tab becomes hidden: the loop stops.
      runFrame(now + CHESS_MOTION_MS / 5)
      expect(frames.size).toBe(1)
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
      expect(frames.size).toBe(0)
      expect(t.state.renderers[0]?.rendered).toBeGreaterThan(0)

      // Five seconds pass while hidden: nothing renders and the move resumes
      // where it stopped instead of jumping to its end.
      now += 5000
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      expect(frames.size).toBe(1)
      const mesh = t.state.meshes[0] as (typeof t.state.meshes)[number]
      runFrame(now + CHESS_MOTION_MS / 5)
      expect(mesh.parent).not.toBeNull()
      expect(frames.size).toBe(1)

      // The remaining two fifths finish the move and stop the loop again.
      runFrame(now + CHESS_MOTION_MS)
      expect(mesh.parent).toBeNull()
      expect(frames.size).toBe(0)
      handle.dispose()
    } finally {
      hiddenSpy.mockRestore()
    }
  })

  it('uses the capture material for a capture and the black material for Black', async () => {
    const handle = await mounted()
    const two = snapshot({ moves: [E4, E5], lastMove: { from: 'e7', to: 'e5' } })
    const three = snapshot({
      moves: [E4, E5, CAPTURE],
      lastMove: { from: 'e4', to: 'd5' },
      captured: { w: [], b: ['p'] },
    })
    const one = snapshot({
      moves: [E4],
      lastMove: { from: 'e2', to: 'e4' },
      turn: 'b',
      turnSeat: 1,
    })
    update(raw(snapshot()))
    update(raw(one))
    update(raw(two))
    expect(t.state.meshes).toHaveLength(2)
    // The travel from e2 to e4 settled silently; the Black slab replaces it.
    expect(t.state.meshes[0]?.parent).toBeNull()
    const blackSlab = t.state.meshes[1] as (typeof t.state.meshes)[number]
    expect(blackSlab.material.kind).toBe('standard')
    const blackMaterial = blackSlab.material
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(blackSlab.parent).toBeNull()
    expect(blackMaterial.disposed).toBe(0)

    update(raw(three))
    expect(t.state.meshes).toHaveLength(3)
    const captureSlab = t.state.meshes[2] as (typeof t.state.meshes)[number]
    expect(captureSlab.material).not.toBe(blackMaterial)
    expect(captureSlab.material.disposed).toBe(0)
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(captureSlab.parent).toBeNull()
    // The shared capture material stays alive until the overlay is disposed.
    expect(captureSlab.material.disposed).toBe(0)
    handle.dispose()
    expect(blackMaterial.disposed).toBe(1)
    expect(captureSlab.material.disposed).toBe(1)
  })

  it('ignores malformed snapshots, replays and multi-move jumps', async () => {
    const handle = await mounted()
    update({ nonsense: true })
    expect(t.state.meshes).toHaveLength(0)
    const two = snapshot({
      moves: [E4, E5],
      lastMove: { from: 'e7', to: 'e5' },
      turn: 'w',
      turnSeat: 0,
    })
    update(raw(two))
    expect(t.state.meshes).toHaveLength(0)
    // Same move count again: a clock tick draws nothing.
    update(
      raw({
        ...two,
        clock: {
          initialMs: 300_000,
          incrementMs: 0,
          whiteMs: 290_000,
          blackMs: 300_000,
          runningSince: 1,
        },
      }),
    )
    expect(t.state.meshes).toHaveLength(0)
    expect(frames.size).toBe(0)
    handle.dispose()
  })

  it('replaces a slab still travelling when the next move is accepted', async () => {
    const handle = await mounted()
    const start = snapshot()
    const one = snapshot({
      moves: [E4],
      lastMove: { from: 'e2', to: 'e4' },
      turn: 'b',
      turnSeat: 1,
    })
    const two = snapshot({
      moves: [E4, E5],
      lastMove: { from: 'e7', to: 'e5' },
      turn: 'w',
      turnSeat: 0,
    })
    update(raw(start))
    update(raw(one))
    runFrame(now + 40)
    const first = t.state.meshes[0] as (typeof t.state.meshes)[number]
    update(raw(two))
    expect(first.parent).toBeNull()
    expect(t.state.lines[0]?.parent).toBeNull()
    expect(t.state.lines[0]?.geometry.disposed).toBe(1)
    // The shared box geometry survives for the new slab.
    expect(first.geometry.disposed).toBe(0)
    expect(t.state.meshes).toHaveLength(2)
    const second = t.state.meshes[1] as (typeof t.state.meshes)[number]
    expect(second.geometry).toBe(first.geometry)
    expect(second.parent).not.toBeNull()
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(frames.size).toBe(0)
    handle.dispose()
  })

  it('promotion moves still plan from the pawn origin to the last-rank square', () => {
    const two = snapshot({ moves: [E4, E5], lastMove: { from: 'e7', to: 'e5' } })
    const promo = move(3, 'w', 'a7', 'a8', {
      piece: 'p',
      promotion: 'n' as ChessPromotion,
    })
    const three = snapshot({ moves: [E4, E5, promo], lastMove: { from: 'a7', to: 'a8' } })
    expect(planChessMotion(two, three)).toEqual({
      from: 'a7',
      to: 'a8',
      colour: 'w',
      captured: false,
      promotion: 'n',
    })
  })

  it('callbacks are never used to send moves: the layer is display only', async () => {
    const onIntent = vi.fn()
    giveWebgl()
    const handle = await mount(container, options({ onIntent }))
    update(raw(snapshot()))
    update(raw(snapshot({ moves: [E4], lastMove: { from: 'e2', to: 'e4' } })))
    expect(t.state.meshes).toHaveLength(1)
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(onIntent).not.toHaveBeenCalled()
    handle.dispose()
  })
})

describe('context loss and disposal', () => {
  it('settles and reports unavailable when the WebGL context is lost', async () => {
    giveWebgl()
    const onUnavailable = vi.fn()
    const handle = await mount(container, options({ onUnavailable }))
    update(raw(snapshot()))
    update(raw(snapshot({ moves: [E4], lastMove: { from: 'e2', to: 'e4' } })))
    expect(t.state.meshes).toHaveLength(1)
    const mesh = t.state.meshes[0] as (typeof t.state.meshes)[number]
    expect(mesh.parent).not.toBeNull()
    const canvas = container.querySelector('canvas') as HTMLCanvasElement
    const event = new Event('webglcontextlost', { cancelable: true })
    canvas.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    expect(mesh.parent).toBeNull()
    expect(t.state.lines[0]?.parent).toBeNull()
    expect(t.state.lines[0]?.geometry.disposed).toBe(1)
    expect(frames.size).toBe(0)
    // Later updates are ignored on the lost context.
    update(raw(snapshot({ moves: [E4, E5], lastMove: { from: 'e7', to: 'e5' } })))
    expect(t.state.meshes).toHaveLength(1)
    expect(t.state.lines[1]).toBeUndefined()
    handle.dispose()
  })

  it('disposes idempotently: canvas removed, renderer and shared resources freed once', async () => {
    giveWebgl()
    const handle = await mount(container, options())
    update(raw(snapshot()))
    update(raw(snapshot({ moves: [E4], lastMove: { from: 'e2', to: 'e4' } })))
    runFrame(now + CHESS_MOTION_MS + 1)
    expect(t.state.lines[0]?.geometry.disposed).toBe(1)
    const renderer = t.state.renderers[0] as (typeof t.state.renderers)[number]
    handle.dispose()
    handle.dispose()
    expect(renderer.disposed).toBe(1)
    expect(container.querySelector('canvas')).toBeNull()
    // Box + Edges geometry and the four shared materials are released.
    expect(t.state.geometries.map((geometry) => geometry.disposed)).toEqual([1, 1])
    expect(t.state.materials.every((material) => material.disposed === 1)).toBe(true)
    // Global update after disposal is a no-op.
    expect(() =>
      update(raw(snapshot({ moves: [E4, E5], lastMove: { from: 'e7', to: 'e5' } }))),
    ).not.toThrow()
    expect(t.state.meshes).toHaveLength(1)
  })

  it('clears the active overlay on dispose so a second mount starts clean', async () => {
    giveWebgl()
    const first = await mount(container, options())
    update(raw(snapshot()))
    update(raw(snapshot({ moves: [E4], lastMove: { from: 'e2', to: 'e4' } })))
    expect(t.state.meshes).toHaveLength(1)
    first.dispose()
    runFrame(now + CHESS_MOTION_MS + 1)
    // No stray frames were scheduled by the disposed overlay.
    expect(frames.size).toBe(0)
    // A new overlay can mount in the same container.
    const second = await mount(container, options())
    expect(container.querySelectorAll('canvas')).toHaveLength(1)
    update(raw(snapshot()))
    update(raw(snapshot({ moves: [E4], lastMove: { from: 'e2', to: 'e4' } })))
    // The new overlay is live: its second snapshot animates one slab.
    expect(t.state.meshes).toHaveLength(2)
    second.dispose()
    expect(container.querySelectorAll('canvas')).toHaveLength(0)
  })
})
