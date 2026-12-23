/**
 * Chess board engine (Phase 19, P19.04): the lazy Three.js depth and motion
 * layer for screen 12.
 *
 * This module is ONLY loaded through `registerGameEngine('CHESS', () =>
 * import('./engines/chess'))` from the live Chess screens, so neither the
 * landing page, a plain chat room nor the Ludo route ever downloads Three.js.
 * It never decides a rule: the position, turn, clocks and result all come from
 * the authoritative public snapshot (`chessSnapshotSchema`).
 *
 * What it draws on top of the flat approved DOM board (components/chess/
 * ChessBoard.tsx):
 *
 *  - one short, raised "move slab" that travels from the origin square to the
 *    destination square of an actual accepted move (the move count grew by
 *    exactly one), lifting toward the fixed overhead camera and settling on
 *    the destination with a small depth fade for a capture;
 *  - nothing at rest. Once the motion ends the mesh, geometry, materials and
 *    the render loop are released and the canvas stays fully transparent, so
 *    the approved flat board is again the only thing on screen.
 *
 * With `prefers-reduced-motion: reduce` nothing animates and no WebGL context
 * is created. When WebGL is missing or the context is lost, `onUnavailable`
 * tells the screen to keep the DOM board from the same snapshot - play never
 * depends on WebGL; pointer, drag and keyboard all work on the DOM board.
 */

import {
  AmbientLight,
  BoxGeometry,
  DirectionalLight,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  type BufferGeometry,
} from 'three'
import type { ChessColour, ChessPromotion, ChessSnapshot } from '@getconnected/contracts'
import type { GameEngineHandle, GameEngineModule, GameEngineMountOptions } from '@/lib/game-engines'
import { CHESS_FILES, isChessPromotion, readChessSnapshot } from '@/lib/chess'

/** Board metrics (screen 12): 8 cells of 72px = 576px. */
export const CHESS_CELL = 72
export const CHESS_BOARD_PX = 576

/** How long the move slab takes to travel between two squares. */
export const CHESS_MOTION_MS = 280

/** Camera field of view; the distance is solved so the 576px board fits height. */
const CAMERA_FOV = 30

/** Slab palette: warm rose tones that sit on the approved board (#bd8277 last move). */
const SLAB_COLOUR: Readonly<Record<ChessColour, number>> = { w: 0xeed9bd, b: 0x6f4e52 }
const CAPTURE_COLOUR = 0xa34956

export interface ChessPoint {
  /** Board pixel x, 0..576 (a-file side is 0 when White is at the bottom). */
  readonly x: number
  /** Board pixel y, 0..576 (rank 8 side is 0). */
  readonly y: number
}

/** Pixel centre of a square on the unrotated board (`a8` = 36,36 ... `h1` = 540,540). */
export function chessSquareCentre(square: string): ChessPoint | null {
  if (square.length !== 2) return null
  const file = CHESS_FILES.indexOf(square[0] as (typeof CHESS_FILES)[number])
  const rank = Number(square[1])
  if (file < 0 || !Number.isInteger(rank) || rank < 1 || rank > 8) return null
  return {
    x: file * CHESS_CELL + CHESS_CELL / 2,
    y: (8 - rank) * CHESS_CELL + CHESS_CELL / 2,
  }
}

export interface ChessMotionPlan {
  readonly from: string
  readonly to: string
  readonly colour: ChessColour
  readonly captured: boolean
  readonly promotion: ChessPromotion | null
}

export const EMPTY_CHESS_PLAN: ChessMotionPlan | null = null

/**
 * Decides whether one accepted move happened between two snapshots. Only a
 * single new move (move count +1, same ply as the new last move) triggers
 * motion, so a first snapshot, a reconnect replay, a finished snapshot or a
 * clock tick stays still.
 */
export function planChessMotion(
  prev: ChessSnapshot | null,
  next: ChessSnapshot,
): ChessMotionPlan | null {
  if (!prev) return EMPTY_CHESS_PLAN
  if (next.moves.length !== prev.moves.length + 1) return EMPTY_CHESS_PLAN
  const last = next.moves[next.moves.length - 1]
  if (!last || last.ply !== next.moves.length) return EMPTY_CHESS_PLAN
  if (!chessSquareCentre(last.from) || !chessSquareCentre(last.to)) return EMPTY_CHESS_PLAN
  return {
    from: last.from,
    to: last.to,
    colour: last.colour,
    captured: last.captured !== null,
    promotion: isChessPromotion(last.promotion) ? last.promotion : null,
  }
}

/** True when this browser can give us a WebGL context for the overlay. */
export function isWebglAvailable(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl')
    return gl !== null && gl !== undefined
  } catch {
    return false
  }
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
}

/**
 * Releases one transient slab. The slab mesh borrows the shared box geometry
 * and the shared w/b/capture materials (they are disposed once, in
 * `ChessOverlay.dispose`), so settling only frees the per-move edge geometry
 * and detaches the mesh from the scene. That keeps a later move's slab fully
 * usable after an earlier one has settled.
 */
function releaseSlab(mesh: Mesh, edges: LineSegments | null): void {
  if (edges) {
    mesh.remove(edges)
    ;(edges.geometry as BufferGeometry | undefined)?.dispose()
  }
  mesh.parent?.remove(mesh)
}

/**
 * Adaptive quality (Phase 22, P22.05): the drawing-buffer multiplier applied
 * on top of the capped device pixel ratio. It starts at 1 (full quality) and
 * only steps down when frames really run slow, so a capable machine always
 * renders at the full capped ratio.
 */
const PIXEL_SCALES = [1, 0.75, 0.5] as const
let qualityStep = 0

function qualityScale(): number {
  return PIXEL_SCALES[qualityStep] ?? 1
}

/** Slow-frame threshold in milliseconds (~30 fps) before quality steps down. */
const SLOW_FRAME_MS = 34
/** Consecutive slow frames required before the pixel ratio is reduced. */
const SLOW_FRAME_LIMIT = 10

class ChessOverlay {
  private readonly container: HTMLElement
  private readonly canvas: HTMLCanvasElement
  private readonly renderer: WebGLRenderer
  private readonly scene: Scene
  private readonly camera: PerspectiveCamera
  private readonly materials: {
    readonly w: MeshStandardMaterial
    readonly b: MeshStandardMaterial
    readonly capture: MeshStandardMaterial
    readonly edge: LineBasicMaterial
  }
  private readonly geometry: BoxGeometry
  private readonly resizeObserver: ResizeObserver | null = null
  private mesh: Mesh | null = null
  private edges: LineSegments | null = null
  private raf = 0
  private loopRunning = false
  private disposed = false
  /** Set once the WebGL context is lost: no further frames or meshes are drawn. */
  private lost = false
  private last: ChessSnapshot | null = null
  private motion: { readonly plan: ChessMotionPlan; start: number } | null = null
  private lastTick = 0
  private slowFrames = 0
  private pausedAt = 0
  private readonly onVisibility = (): void => this.syncVisibility()

  constructor(
    container: HTMLElement,
    private readonly onUnavailable: () => void,
  ) {
    this.container = container
    this.canvas = document.createElement('canvas')
    this.canvas.className = 'chess-engine-canvas'
    this.canvas.setAttribute('aria-hidden', 'true')
    this.canvas.style.position = 'absolute'
    this.canvas.style.inset = '0'
    this.canvas.style.width = '100%'
    this.canvas.style.height = '100%'
    this.canvas.style.pointerEvents = 'none'
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost)

    this.renderer = new WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true })
    this.renderer.setClearColor(0x000000, 0)

    this.scene = new Scene()
    this.camera = new PerspectiveCamera(CAMERA_FOV, 1, 10, 4000)
    this.scene.add(new AmbientLight(0xffffff, 1.05))
    const light = new DirectionalLight(0xffffff, 1.9)
    light.position.set(140, 620, 760)
    this.scene.add(light)

    this.geometry = new BoxGeometry(CHESS_CELL - 20, CHESS_CELL - 20, 12)
    this.materials = {
      w: new MeshStandardMaterial({ color: SLAB_COLOUR.w, roughness: 0.55, metalness: 0.05 }),
      b: new MeshStandardMaterial({ color: SLAB_COLOUR.b, roughness: 0.55, metalness: 0.05 }),
      capture: new MeshStandardMaterial({
        color: CAPTURE_COLOUR,
        roughness: 0.5,
        metalness: 0.08,
      }),
      edge: new LineBasicMaterial({ color: 0xfff8ec, transparent: true, opacity: 0.55 }),
    }

    container.appendChild(this.canvas)
    this.resize()
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(container)
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility)
    }
  }

  /**
   * A hidden tab renders nothing (Phase 22, P22.05). The loop stops while the
   * tab is hidden and the running move resumes from where it stopped.
   */
  private syncVisibility(): void {
    if (this.disposed) return
    if (document.hidden) {
      if (this.loopRunning) {
        this.pausedAt = performance.now()
        this.stopLoop()
      }
      return
    }
    if (this.pausedAt > 0 && this.motion) {
      this.motion.start += performance.now() - this.pausedAt
    }
    this.pausedAt = 0
    this.lastTick = 0
    if (this.motion) this.startLoop()
  }

  /** Steps the pixel ratio down when frames keep running slow (adaptive quality). */
  private noteFrame(now: number): void {
    if (this.lastTick > 0) {
      const delta = now - this.lastTick
      if (delta > SLOW_FRAME_MS) this.slowFrames += 1
      else this.slowFrames = Math.max(0, this.slowFrames - 1)
      if (this.slowFrames >= SLOW_FRAME_LIMIT && qualityStep < PIXEL_SCALES.length - 1) {
        qualityStep += 1
        this.slowFrames = 0
        this.resize()
      }
    }
    this.lastTick = now
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault()
    if (this.disposed || this.lost) return
    this.lost = true
    this.settle()
    this.onUnavailable()
  }

  /** Keeps the drawing buffer matched to the board box (square, 576 logical px). */
  resize(): void {
    if (this.disposed) return
    const width = this.container.clientWidth || CHESS_BOARD_PX
    const height = this.container.clientHeight || CHESS_BOARD_PX
    const capped = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
    this.renderer.setPixelRatio(capped * qualityScale())
    this.renderer.setSize(width, height, false)
    const aspect = width / height
    this.camera.aspect = aspect
    // Fit the 576px board vertically; the camera looks straight down (fixed).
    const distance = CHESS_BOARD_PX / (2 * Math.tan(((CAMERA_FOV / 2) * Math.PI) / 180))
    this.camera.position.set(CHESS_BOARD_PX / 2, CHESS_BOARD_PX / 2, distance)
    this.camera.lookAt(CHESS_BOARD_PX / 2, CHESS_BOARD_PX / 2, 0)
    this.camera.updateProjectionMatrix()
    if (this.motion) this.renderFrame(performance.now())
  }

  update(snapshot: Record<string, unknown>): void {
    if (this.disposed || this.lost) return
    const next = readChessSnapshot(snapshot)
    if (!next) return
    const prev = this.last
    this.last = next
    const plan = planChessMotion(prev, next)
    if (!plan) return
    // A newer accepted move replaces any slab still travelling.
    this.settle()
    const colour = plan.captured ? this.materials.capture : this.materials[plan.colour]
    const mesh = new Mesh(this.geometry, colour)
    const edges = new LineSegments(new EdgesGeometry(this.geometry), this.materials.edge)
    mesh.add(edges)
    this.scene.add(mesh)
    this.mesh = mesh
    this.edges = edges
    this.motion = { plan, start: performance.now() }
    this.place(mesh, plan.from, 0, 0)
    this.startLoop()
  }

  /** Board point + lift -> world position (board y grows downward, world y upward). */
  private place(mesh: Mesh, square: string, lift: number, progress: number): void {
    const centre = chessSquareCentre(square)
    if (!centre) return
    const from = this.motion ? chessSquareCentre(this.motion.plan.from) : null
    const to = centre
    const a = from ?? to
    const x = a.x + (to.x - a.x) * progress
    const y = a.y + (to.y - a.y) * progress
    mesh.position.set(x, CHESS_BOARD_PX - y, 6 + lift)
    mesh.rotation.x = Math.sin(Math.PI * progress) * 0.42
    mesh.rotation.y = Math.sin(Math.PI * progress) * -0.18
  }

  private startLoop(): void {
    if (this.loopRunning || this.disposed) return
    this.loopRunning = true
    this.lastTick = 0
    const tick = (): void => {
      this.raf = requestAnimationFrame(tick)
      const now = performance.now()
      this.renderFrame(now)
      if (this.motion) this.noteFrame(now)
    }
    this.raf = requestAnimationFrame(tick)
  }

  private stopLoop(): void {
    if (!this.loopRunning) return
    this.loopRunning = false
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  private renderFrame(now: number): void {
    if (this.disposed) return
    const motion = this.motion
    const mesh = this.mesh
    if (!motion || !mesh) {
      this.settle()
      return
    }
    const total = CHESS_MOTION_MS
    const elapsed = now - motion.start
    if (elapsed >= total) {
      this.settle()
      return
    }
    const t = Math.max(0, elapsed / total)
    const progress = easeInOutQuad(t)
    const lift = Math.sin(Math.PI * t) * 64
    this.place(mesh, motion.plan.to, lift, progress)
    this.renderer.render(this.scene, this.camera)
  }

  /** Releases the transient slab and leaves the canvas transparent at rest. */
  private settle(): void {
    this.stopLoop()
    if (this.mesh) {
      releaseSlab(this.mesh, this.edges)
      this.mesh = null
      this.edges = null
    }
    this.motion = null
    if (!this.disposed) {
      try {
        this.renderer.clear()
      } catch {
        // A lost context cannot be cleared; nothing is on screen anyway.
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.settle()
    this.disposed = true
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility)
    }
    this.resizeObserver?.disconnect()
    this.geometry.dispose()
    this.materials.w.dispose()
    this.materials.b.dispose()
    this.materials.capture.dispose()
    this.materials.edge.dispose()
    try {
      this.renderer.dispose()
    } catch {
      // Teardown of a broken context never blocks the rest.
    }
    if (this.canvas.parentElement === this.container) this.container.removeChild(this.canvas)
    if (active === this) active = null
  }
}

let active: ChessOverlay | null = null

async function mount(
  container: HTMLElement,
  options: GameEngineMountOptions,
): Promise<GameEngineHandle> {
  if (options.gameType !== 'CHESS') {
    options.onUnavailable()
    return { dispose: () => undefined }
  }
  // Reduced motion (or a host without WebGL) keeps the flat DOM board only:
  // no context is created and the board stays fully playable.
  if (options.reducedMotion) return { dispose: () => undefined }
  if (!isWebglAvailable()) {
    options.onUnavailable()
    return { dispose: () => undefined }
  }
  let overlay: ChessOverlay
  try {
    overlay = new ChessOverlay(container, options.onUnavailable)
  } catch {
    options.onUnavailable()
    return { dispose: () => undefined }
  }
  active = overlay
  return {
    dispose: () => {
      overlay.dispose()
    },
  }
}

function update(snapshot: Record<string, unknown>): void {
  active?.update(snapshot)
}

const chessEngineModule: GameEngineModule = { mount, update }

export { mount, update }
export default chessEngineModule
