// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameEngineHandle, GameEngineMountOptions } from '@/lib/game-engines'
import type { LudoSnapshot } from '@/lib/ludo'

/**
 * Phase 18 Babylon.js layer lifecycle (P18.04), exercised with lightweight
 * fakes for the `@babylonjs/core` modules the engine imports. The real
 * WebGL renderer is checked in tests/e2e/phase18-ludo.spec.ts; here we pin the
 * parts that must never regress:
 *
 *  - the overlay is an orthographic, transparent scene over the DOM board;
 *  - an actual ROLL animates a die and an actual MOVE walks a token (and any
 *    captured rivals) along the board, hiding the matching DOM tokens meanwhile;
 *  - after the animation settles every transient mesh/material and the render
 *    loop are released and the DOM tokens are visible again;
 *  - reduced motion plans no motion at all, a reconnect replay stays still;
 *  - disposal is idempotent, removes the canvas and disposes scene + engine,
 *    and a lost context or missing WebGL calls `onUnavailable` so the same
 *    snapshot stays playable on the DOM board.
 */

const b = vi.hoisted(() => {
  type Callback = () => void
  class FakeObservable {
    callbacks: Callback[] = []
    cleared = 0
    add(cb: Callback) {
      this.callbacks.push(cb)
      return { remove: () => undefined }
    }
    clear() {
      this.cleared += 1
      this.callbacks = []
    }
    fire() {
      for (const cb of this.callbacks.slice()) cb()
    }
  }
  class FakeColor3 {
    r: number
    g: number
    b: number
    constructor(r = 0, g = 0, b = 0) {
      this.r = r
      this.g = g
      this.b = b
    }
    scale(s: number) {
      return new FakeColor3(this.r * s, this.g * s, this.b * s)
    }
    static FromHexString(hex: string) {
      const n = Number.parseInt(hex.replace('#', ''), 16)
      return new FakeColor3(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
    }
  }
  class FakeColor4 {
    r: number
    g: number
    b: number
    a: number
    constructor(r = 0, g = 0, b = 0, a = 1) {
      this.r = r
      this.g = g
      this.b = b
      this.a = a
    }
  }
  class FakeVector3 {
    x: number
    y: number
    z: number
    constructor(x = 0, y = 0, z = 0) {
      this.x = x
      this.y = y
      this.z = z
    }
    static Zero() {
      return new FakeVector3(0, 0, 0)
    }
  }
  class FakeMaterial {
    name: string
    diffuseColor: unknown = null
    emissiveColor: unknown = null
    specularColor: unknown = null
    specularPower = 0
    backFaceCulling = true
    disposed = 0
    constructor(name: string) {
      this.name = name
      state.materials.push(this)
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeMesh {
    name: string
    position = new FakeVector3()
    rotation = new FakeVector3()
    scaling = new FakeVector3(1, 1, 1)
    parent: FakeMesh | null = null
    material: FakeMaterial | null = null
    disposed = 0
    constructor(name: string) {
      this.name = name
    }
    dispose() {
      this.disposed += 1
    }
    isDisposed() {
      return this.disposed > 0
    }
  }
  class FakeCamera {
    name: string
    position: FakeVector3
    mode = 0
    minZ = 0
    maxZ = 0
    orthoLeft = 0
    orthoRight = 0
    orthoTop = 0
    orthoBottom = 0
    target: unknown = null
    constructor(name: string, position: FakeVector3) {
      this.name = name
      this.position = position
      state.cameras.push(this)
    }
    setTarget(target: unknown) {
      this.target = target
    }
  }
  class FakeLight {
    name: string
    intensity = 1
    groundColor: unknown = null
    constructor(name: string) {
      this.name = name
      state.lights.push(this)
    }
  }
  class FakeEngine {
    onContextLostObservable = new FakeObservable()
    canvas: HTMLCanvasElement
    loop: Callback | null = null
    loopsStarted = 0
    loopsStopped = 0
    sizes: Array<[number, number]> = []
    disposed = 0
    constructor(canvas: HTMLCanvasElement) {
      this.canvas = canvas
      state.engines.push(this)
    }
    runRenderLoop(cb: Callback) {
      this.loop = cb
      this.loopsStarted += 1
    }
    stopRenderLoop() {
      this.loop = null
      this.loopsStopped += 1
    }
    setSize(width: number, height: number) {
      this.sizes.push([width, height])
    }
    dispose() {
      this.disposed += 1
    }
  }
  class FakeScene {
    onBeforeRenderObservable = new FakeObservable()
    clearColor: FakeColor4 | null = null
    disposed = 0
    constructor() {
      state.scenes.push(this)
    }
    render() {
      this.onBeforeRenderObservable.fire()
    }
    dispose() {
      this.disposed += 1
      // Like Babylon's scene.dispose(): every mesh and material goes with it.
      for (const mesh of state.meshes) if (mesh.disposed === 0) mesh.dispose()
      for (const mat of state.materials) if (mat.disposed === 0) mat.dispose()
    }
  }
  class FakeResizeObserver {
    cb: () => void
    observed: Element[] = []
    disconnected = 0
    constructor(cb: () => void) {
      this.cb = cb
      state.resizeObservers.push(this)
    }
    observe(el: Element) {
      this.observed.push(el)
    }
    unobserve() {
      return undefined
    }
    disconnect() {
      this.disconnected += 1
    }
    fire() {
      this.cb()
    }
  }
  const state = {
    engines: [] as FakeEngine[],
    scenes: [] as FakeScene[],
    meshes: [] as FakeMesh[],
    materials: [] as FakeMaterial[],
    cameras: [] as FakeCamera[],
    lights: [] as FakeLight[],
    resizeObservers: [] as FakeResizeObserver[],
  }
  return {
    state,
    FakeEngine,
    FakeScene,
    FakeColor3,
    FakeColor4,
    FakeVector3,
    FakeMaterial,
    FakeMesh,
    FakeCamera,
    FakeLight,
    FakeResizeObserver,
    createBox: (name: string) => {
      const mesh = new FakeMesh(name)
      state.meshes.push(mesh)
      return mesh
    },
    createSphere: (name: string) => {
      const mesh = new FakeMesh(name)
      state.meshes.push(mesh)
      return mesh
    },
  }
})

vi.mock('@babylonjs/core/Cameras/camera', () => ({ Camera: { ORTHOGRAPHIC_CAMERA: 1 } }))
vi.mock('@babylonjs/core/Cameras/freeCamera', () => ({ FreeCamera: b.FakeCamera }))
vi.mock('@babylonjs/core/Engines/engine', () => ({ Engine: b.FakeEngine }))
vi.mock('@babylonjs/core/Lights/hemisphericLight', () => ({ HemisphericLight: b.FakeLight }))
vi.mock('@babylonjs/core/Materials/standardMaterial', () => ({ StandardMaterial: b.FakeMaterial }))
vi.mock('@babylonjs/core/Maths/math.color', () => ({ Color3: b.FakeColor3, Color4: b.FakeColor4 }))
vi.mock('@babylonjs/core/Maths/math.vector', () => ({ Vector3: b.FakeVector3 }))
vi.mock('@babylonjs/core/Meshes/Builders/boxBuilder', () => ({ CreateBox: b.createBox }))
vi.mock('@babylonjs/core/Meshes/Builders/sphereBuilder', () => ({ CreateSphere: b.createSphere }))
vi.mock('@babylonjs/core/scene', () => ({ Scene: b.FakeScene }))

import { mount, update } from './ludo'

const EMPTY_TOKENS = [
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
  [-1, -1, -1, -1],
]

const BASE_SNAPSHOT: LudoSnapshot = {
  variant: 'ludo',
  seats: 4,
  colours: ['red', 'green', 'blue', 'yellow'],
  tokens: EMPTY_TOKENS,
  turnSeat: 0,
  phase: 'awaiting_roll',
  die: null,
  sixStreak: 0,
  ranked: [],
  moveCount: 0,
  rollCount: 0,
  lastAction: null,
}

function raw(snapshot: LudoSnapshot): Record<string, unknown> {
  return { ...snapshot }
}

interface Harness {
  board: HTMLElement
  host: HTMLElement
  handle: GameEngineHandle
  options: GameEngineMountOptions
  unavailable: ReturnType<typeof vi.fn>
  tokenNodes: HTMLElement[]
}

async function mountOverlay(overrides: Partial<GameEngineMountOptions> = {}): Promise<Harness> {
  const board = document.createElement('div')
  board.setAttribute('data-ludo-board', 'true')
  for (const [seat, token] of [
    [0, 2],
    [2, 1],
  ] as const) {
    const node = document.createElement('div')
    node.setAttribute('data-seat', String(seat))
    node.setAttribute('data-token', String(token))
    board.appendChild(node)
  }
  const host = document.createElement('div')
  host.className = 'ludo-engine-host'
  board.appendChild(host)
  document.body.appendChild(board)
  const unavailable = vi.fn()
  const options: GameEngineMountOptions = {
    gameType: 'LUDO',
    gameId: 'game-0001',
    seat: 0,
    reducedMotion: false,
    onIntent: vi.fn(),
    onUnavailable: unavailable,
    ...overrides,
  }
  const handle = await mount(host, options)
  return {
    board,
    host,
    handle,
    options,
    unavailable,
    tokenNodes: Array.from(board.querySelectorAll<HTMLElement>('[data-seat][data-token]')),
  }
}

let now = 1000

beforeEach(() => {
  now = 1000
  b.state.engines.length = 0
  b.state.scenes.length = 0
  b.state.meshes.length = 0
  b.state.materials.length = 0
  b.state.cameras.length = 0
  b.state.lights.length = 0
  b.state.resizeObservers.length = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never)
  vi.stubGlobal('ResizeObserver', b.FakeResizeObserver)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('Ludo Babylon.js overlay mount', () => {
  it('refuses anything but Ludo and reports the engine unavailable', async () => {
    const options: GameEngineMountOptions = {
      gameType: 'CHESS',
      gameId: 'game-0001',
      seat: 0,
      reducedMotion: false,
      onIntent: vi.fn(),
      onUnavailable: vi.fn(),
    }
    const handle = await mount(document.createElement('div'), options)
    expect(options.onUnavailable).toHaveBeenCalledTimes(1)
    expect(() => handle.dispose()).not.toThrow()
    expect(b.state.engines).toHaveLength(0)
  })

  it('reports the engine unavailable when WebGL is missing, and dispose is a safe no-op', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const onUnavailable = vi.fn()
    const handle = await mount(host, {
      gameType: 'LUDO',
      gameId: 'game-0001',
      seat: 0,
      reducedMotion: false,
      onIntent: vi.fn(),
      onUnavailable,
    })
    expect(onUnavailable).toHaveBeenCalledTimes(1)
    expect(b.state.engines).toHaveLength(0)
    expect(host.querySelector('canvas')).toBeNull()
    expect(() => handle.dispose()).not.toThrow()
  })

  it('mounts a transparent orthographic scene into the board overlay slot', async () => {
    const h = await mountOverlay()
    try {
      expect(h.unavailable).not.toHaveBeenCalled()
      expect(b.state.engines).toHaveLength(1)
      expect(b.state.scenes).toHaveLength(1)
      const engine = b.state.engines[0]
      const scene = b.state.scenes[0]
      const camera = b.state.cameras[0]
      if (!engine || !scene || !camera) throw new Error('scene not created')
      expect(engine.canvas.parentElement).toBe(h.host)
      expect(engine.canvas.getAttribute('data-ludo-engine-canvas')).toBe('true')
      expect(engine.canvas.getAttribute('aria-hidden')).toBe('true')
      expect(scene.clearColor).toEqual({ r: 0, g: 0, b: 0, a: 0 })
      expect(camera.mode).toBe(1)
      expect(camera.position).toMatchObject({ x: 0, y: 0, z: -100 })
      expect(camera.minZ).toBe(1)
      expect(camera.maxZ).toBe(400)
      // The overlay starts at the board's 570px square (the jsdom host has no layout size).
      expect(engine.sizes).toEqual([[570, 570]])
      expect([camera.orthoLeft, camera.orthoRight, camera.orthoTop, camera.orthoBottom]).toEqual([
        -285, 285, 285, -285,
      ])
      expect(b.state.lights).toHaveLength(1)
      // At rest nothing animates: no meshes, no render loop.
      expect(b.state.meshes).toHaveLength(0)
      expect(engine.loop).toBeNull()
      expect(b.state.resizeObservers[0]?.observed).toEqual([h.host])
    } finally {
      h.handle.dispose()
    }
  })

  it('follows the board size when the overlay is resized', async () => {
    const h = await mountOverlay()
    try {
      const engine = b.state.engines[0]
      const camera = b.state.cameras[0]
      if (!engine || !camera) throw new Error('scene not created')
      Object.defineProperty(h.host, 'clientWidth', { value: 466, configurable: true })
      Object.defineProperty(h.host, 'clientHeight', { value: 466, configurable: true })
      b.state.resizeObservers[0]?.fire()
      expect(engine.sizes.at(-1)).toEqual([466, 466])
      expect([camera.orthoLeft, camera.orthoRight, camera.orthoTop, camera.orthoBottom]).toEqual([
        -233, 233, 233, -233,
      ])
    } finally {
      h.handle.dispose()
    }
  })
})

describe('Ludo overlay motion', () => {
  it('tumbles a die for an actual roll, then releases every mesh, material and the loop', async () => {
    const h = await mountOverlay()
    try {
      const engine = b.state.engines[0]
      const scene = b.state.scenes[0]
      if (!engine || !scene) throw new Error('scene not created')
      update(raw(BASE_SNAPSHOT))
      expect(b.state.meshes).toHaveLength(0)

      now = 1000
      update(
        raw({
          ...BASE_SNAPSHOT,
          phase: 'awaiting_move',
          die: 3,
          rollCount: 1,
          lastAction: { type: 'ROLL', seat: 1, die: 3, forfeited: false, endedTurn: true },
        }),
      )
      // One die box + three pips, two materials, and the render loop runs.
      expect(b.state.meshes).toHaveLength(4)
      expect(b.state.materials).toHaveLength(2)
      expect(engine.loopsStarted).toBe(1)
      expect(engine.loop).not.toBeNull()

      scene.onBeforeRenderObservable.fire()
      now = 1300
      scene.onBeforeRenderObservable.fire()
      // Half way through: the die is still tumbling and nothing is released yet.
      expect(b.state.meshes.every((mesh) => mesh.disposed === 0)).toBe(true)
      expect(engine.loop).not.toBeNull()

      now = 1700
      scene.onBeforeRenderObservable.fire()
      expect(b.state.meshes.every((mesh) => mesh.disposed === 1)).toBe(true)
      expect(b.state.materials.every((mat) => mat.disposed === 1)).toBe(true)
      expect(engine.loopsStopped).toBe(1)
      expect(engine.loop).toBeNull()

      // The resting board renders nothing more.
      scene.onBeforeRenderObservable.fire()
      expect(engine.loopsStopped).toBe(1)
    } finally {
      h.handle.dispose()
    }
  })

  it('pauses the render loop while the tab is hidden and resumes the tumble on return (Phase 22)', async () => {
    let hidden = false
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    const h = await mountOverlay()
    try {
      const engine = b.state.engines[0]
      const scene = b.state.scenes[0]
      if (!engine || !scene) throw new Error('scene not created')
      update(raw(BASE_SNAPSHOT))
      expect(engine.loop).toBeNull()

      now = 1000
      update(
        raw({
          ...BASE_SNAPSHOT,
          phase: 'awaiting_move',
          die: 3,
          rollCount: 1,
          lastAction: { type: 'ROLL', seat: 1, die: 3, forfeited: false, endedTurn: true },
        }),
      )
      expect(engine.loopsStarted).toBe(1)
      expect(engine.loop).not.toBeNull()

      scene.onBeforeRenderObservable.fire()
      now = 1300
      scene.onBeforeRenderObservable.fire()
      expect(engine.loop).not.toBeNull()

      // Hidden tab: the loop stops and nothing is released.
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
      expect(engine.loop).toBeNull()
      expect(engine.loopsStopped).toBe(1)
      expect(b.state.meshes.every((mesh) => mesh.disposed === 0)).toBe(true)

      // Five seconds later the tab returns: the tumble resumes mid-way, not
      // at its end, and finishes on schedule relative to the paused clock.
      now = 6300
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      expect(engine.loop).not.toBeNull()
      expect(engine.loopsStarted).toBe(2)
      scene.onBeforeRenderObservable.fire()
      expect(engine.loop).not.toBeNull()
      expect(b.state.meshes.some((mesh) => mesh.disposed === 0)).toBe(true)

      now = 6700
      scene.onBeforeRenderObservable.fire()
      expect(b.state.meshes.every((mesh) => mesh.disposed === 1)).toBe(true)
      expect(engine.loop).toBeNull()
    } finally {
      hiddenSpy.mockRestore()
      h.handle.dispose()
    }
  })

  it('walks a mover and a captured rival to their cells, hiding their DOM tokens meanwhile', async () => {
    const h = await mountOverlay()
    try {
      const engine = b.state.engines[0]
      const scene = b.state.scenes[0]
      if (!engine || !scene) throw new Error('scene not created')
      const before: LudoSnapshot = {
        ...BASE_SNAPSHOT,
        tokens: [
          [-1, 0, 23, -1],
          [0, 0, 0, 0],
          [-1, 13, -1, -1],
          [0, 0, 0, 0],
        ],
        moveCount: 7,
        rollCount: 9,
      }
      const after: LudoSnapshot = {
        ...before,
        tokens: [
          [-1, 0, 26, -1],
          [0, 0, 0, 0],
          [-1, -1, -1, -1],
          [0, 0, 0, 0],
        ],
        moveCount: 8,
        lastAction: {
          type: 'MOVE',
          seat: 0,
          token: 2,
          from: 23,
          to: 26,
          captured: true,
          capturedSeats: [2],
          capturedTokens: [1],
          extraRoll: true,
        },
      }
      update(raw(before))
      expect(b.state.meshes).toHaveLength(0)

      now = 1000
      update(raw(after))
      // Mover (body + ring) and captured token (body + ring).
      expect(b.state.meshes).toHaveLength(4)
      expect(b.state.materials).toHaveLength(4)
      expect(engine.loop).not.toBeNull()
      // Both DOM tokens are hidden while Babylon draws them.
      for (const node of h.tokenNodes) expect(node.style.visibility).toBe('hidden')

      // The mover walks 3 steps (315ms); the captured token follows from 140ms for 560ms.
      now = 1320
      scene.onBeforeRenderObservable.fire()
      expect(h.tokenNodes.every((node) => node.style.visibility === 'hidden')).toBe(true)
      expect(engine.loop).not.toBeNull()

      now = 1700
      scene.onBeforeRenderObservable.fire()
      expect(h.tokenNodes.map((node) => node.style.visibility)).toEqual(['', ''])
      expect(b.state.meshes.every((mesh) => mesh.disposed === 1)).toBe(true)
      expect(b.state.materials.every((mat) => mat.disposed === 1)).toBe(true)
      expect(engine.loop).toBeNull()

      // The mover mesh started on the old cell (progress 23 -> route[23] = (7,15)).
      const mover = b.state.meshes.find((mesh) => mesh.name === 'ludo-move-0-2')
      expect(mover?.disposed).toBe(1)
    } finally {
      h.handle.dispose()
    }
  })

  it('keeps the approved resting board with reduced motion: nothing is created or looped', async () => {
    const h = await mountOverlay({ reducedMotion: true })
    try {
      const engine = b.state.engines[0]
      if (!engine) throw new Error('engine not created')
      update(raw(BASE_SNAPSHOT))
      now = 1000
      update(
        raw({
          ...BASE_SNAPSHOT,
          tokens: [
            [-1, -1, 8, -1],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
          moveCount: 1,
          rollCount: 1,
          phase: 'awaiting_move',
          die: 6,
          lastAction: { type: 'MOVE', seat: 0, token: 2, from: 2, to: 8 },
        }),
      )
      expect(b.state.meshes).toHaveLength(0)
      expect(b.state.materials).toHaveLength(0)
      expect(engine.loopsStarted).toBe(0)
      expect(engine.loop).toBeNull()
      for (const node of h.tokenNodes) expect(node.style.visibility).toBe('')
    } finally {
      h.handle.dispose()
    }
  })

  it('stays still for a replayed snapshot after reconnect', async () => {
    const h = await mountOverlay()
    try {
      const first: LudoSnapshot = {
        ...BASE_SNAPSHOT,
        tokens: [
          [-1, -1, 2, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        moveCount: 5,
        rollCount: 6,
      }
      const moved: LudoSnapshot = {
        ...first,
        tokens: [
          [-1, -1, 8, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        moveCount: 6,
        lastAction: { type: 'MOVE', seat: 0, token: 2, from: 2, to: 8, extraRoll: false },
      }
      update(raw(first))
      update(raw(moved))
      expect(b.state.meshes.length).toBeGreaterThan(0)
      // Settle, then replay the very same snapshot (reconnect / re-fetch).
      now = 3000
      b.state.scenes[0]?.onBeforeRenderObservable.fire()
      const created = b.state.meshes.length
      update(raw(moved))
      expect(b.state.meshes).toHaveLength(created)
      expect(b.state.engines[0]?.loop).toBeNull()
    } finally {
      h.handle.dispose()
    }
  })
})

describe('Ludo overlay teardown and fallback', () => {
  it('reports a lost WebGL context so the screen can fall back to the DOM board', async () => {
    const h = await mountOverlay()
    try {
      const engine = b.state.engines[0]
      if (!engine) throw new Error('engine not created')
      expect(h.unavailable).not.toHaveBeenCalled()
      engine.onContextLostObservable.fire()
      expect(h.unavailable).toHaveBeenCalledTimes(1)
    } finally {
      h.handle.dispose()
    }
  })

  it('dispose releases scene, engine, canvas, observers and is idempotent', async () => {
    const h = await mountOverlay()
    const engine = b.state.engines[0]
    const scene = b.state.scenes[0]
    if (!engine || !scene) throw new Error('scene not created')
    update(raw(BASE_SNAPSHOT))
    now = 1000
    update(raw({ ...BASE_SNAPSHOT, rollCount: 1, lastAction: { type: 'ROLL', seat: 0, die: 6 } }))
    expect(engine.loop).not.toBeNull()

    h.handle.dispose()
    expect(scene.disposed).toBe(1)
    expect(engine.disposed).toBe(1)
    expect(engine.loop).toBeNull()
    expect(engine.loopsStopped).toBe(1)
    expect(scene.onBeforeRenderObservable.cleared).toBe(1)
    expect(engine.onContextLostObservable.cleared).toBe(1)
    expect(b.state.resizeObservers[0]?.disconnected).toBe(1)
    expect(h.host.querySelector('canvas')).toBeNull()
    // Transient meshes and materials go with the scene.
    expect(b.state.meshes.every((mesh) => mesh.disposed >= 1)).toBe(true)
    expect(b.state.materials.every((mat) => mat.disposed >= 1)).toBe(true)
    for (const node of h.tokenNodes) expect(node.style.visibility).toBe('')

    // A second dispose (shared dispose path) changes nothing and never throws.
    expect(() => h.handle.dispose()).not.toThrow()
    expect(scene.disposed).toBe(1)
    expect(engine.disposed).toBe(1)

    // Late snapshots after dispose are ignored.
    const meshesBefore = b.state.meshes.length
    expect(() =>
      update(
        raw({ ...BASE_SNAPSHOT, rollCount: 2, lastAction: { type: 'ROLL', seat: 0, die: 5 } }),
      ),
    ).not.toThrow()
    expect(b.state.meshes).toHaveLength(meshesBefore)
    document.body.innerHTML = ''
  })
})
