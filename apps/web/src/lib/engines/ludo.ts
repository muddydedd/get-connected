/**
 * Ludo board engine (Phase 18, P18.04): the lazy Babylon.js orthographic layer.
 *
 * This module is ONLY loaded through `registerGameEngine('LUDO', () =>
 * import('./engines/ludo'))` from the live Ludo screen, so neither the landing
 * page nor a plain chat room ever downloads Babylon.js. It never decides a
 * rule: every position, die value and capture comes from the authoritative
 * public snapshot the store pushes in.
 *
 * What it draws on top of the approved 570px DOM board (components/ludo/
 * LudoBoard.tsx):
 *
 *  - a tumbling die at the board centre when an actual ROLL happened
 *    (`rollCount` increased);
 *  - a token travelling cell by cell (hop, hop, hop) from its old cell to its
 *    new one when an actual MOVE happened (`moveCount` increased), with any
 *    captured rival tokens flying back to their base;
 *  - nothing at rest. Once the animation ends every transient mesh, material
 *    and the render loop are released, the canvas stays transparent and the
 *    approved board is again the only thing on screen.
 *
 * With `prefers-reduced-motion: reduce` nothing animates: the approved resting
 * board simply shows the new state (the store has already updated it). When
 * WebGL is missing or the context throws, `onUnavailable` tells the screen to
 * keep the DOM board from the same snapshot - play never depends on WebGL,
 * keyboard or pointer.
 */

import { Camera } from '@babylonjs/core/Cameras/camera'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Engine } from '@babylonjs/core/Engines/engine'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Scene } from '@babylonjs/core/scene'
import {
  LUDO_BASE,
  LUDO_HOME_PROGRESS,
  ludoBaseSlotCentre,
  ludoCellOf,
  type LudoColour,
} from '@getconnected/contracts'
import type { GameEngineHandle, GameEngineModule, GameEngineMountOptions } from '@/lib/game-engines'
import { LUDO_BOARD_HEX, readLudoSnapshot, type LudoSnapshot } from '@/lib/ludo'

/** Reference board metrics (screen 11): 15 cells of 38px. */
const UNIT = 38
const BOARD_PX = 570
const TOKEN_RADIUS = 13

export type LudoPoint = readonly [number, number]

/**
 * Pixel centre (board space, 0..570) of a token at `position`, or null when
 * the position is not on the play surface. Base slots use their slot centre;
 * progress 56 is the centre finish cell.
 */
export function ludoTokenPixel(
  colour: LudoColour,
  token: number,
  position: number,
): LudoPoint | null {
  if (position === LUDO_BASE) {
    const [row, col] = ludoBaseSlotCentre(colour, token)
    return [(col - 0.5) * UNIT, (row - 0.5) * UNIT]
  }
  const cell = ludoCellOf(colour, position)
  if (!cell) return null
  return [(cell[1] - 1) * UNIT + UNIT / 2, (cell[0] - 1) * UNIT + UNIT / 2]
}

/**
 * The polyline a moved token follows, in board pixels, from its old position
 * to its new one: entry from base jumps straight to the start cell; a track
 * move visits every cell (or home-lane cell) in order; an exact finish ends on
 * the centre cell. Returns [] when the move is a no-op.
 */
export function ludoPathPoints(
  colour: LudoColour,
  token: number,
  from: number,
  to: number,
): LudoPoint[] {
  if (from === to) return []
  const points: LudoPoint[] = []
  const start = ludoTokenPixel(colour, token, from)
  if (!start) return []
  points.push(start)
  if (from === LUDO_BASE) {
    const entered = ludoTokenPixel(colour, token, 0)
    if (entered) points.push(entered)
    if (to > 0) points.push(...ludoPathPoints(colour, token, 0, to).slice(1))
    return points
  }
  const last = Math.min(to, LUDO_HOME_PROGRESS)
  for (let position = from + 1; position <= last; position += 1) {
    const point = ludoTokenPixel(colour, token, position)
    if (point) points.push(point)
  }
  return points
}

export interface LudoMovePlan {
  readonly seat: number
  readonly token: number
  readonly colour: LudoColour
  readonly from: number
  readonly to: number
  readonly points: readonly LudoPoint[]
}

export interface LudoCapturePlan {
  readonly seat: number
  readonly token: number
  readonly colour: LudoColour
  readonly points: readonly LudoPoint[]
}

export interface LudoAnimationPlan {
  readonly roll: { readonly seat: number; readonly die: number } | null
  readonly moves: readonly LudoMovePlan[]
  readonly captures: readonly LudoCapturePlan[]
}

export const EMPTY_LUDO_PLAN: LudoAnimationPlan = { roll: null, moves: [], captures: [] }

/**
 * Decides what (if anything) to animate between two public snapshots. Only a
 * higher `rollCount` or `moveCount` triggers motion, so a reconnect replay or
 * a re-fetched view stays still.
 */
export function planLudoAnimation(
  prev: LudoSnapshot | null,
  next: LudoSnapshot,
): LudoAnimationPlan {
  if (!prev) return EMPTY_LUDO_PLAN
  const last = next.lastAction

  if (
    next.rollCount > prev.rollCount &&
    last &&
    last.type === 'ROLL' &&
    typeof last.die === 'number'
  ) {
    return { roll: { seat: last.seat, die: last.die }, moves: [], captures: [] }
  }

  if (next.moveCount > prev.moveCount && last && last.type === 'MOVE') {
    if (typeof last.seat !== 'number' || typeof last.token !== 'number') return EMPTY_LUDO_PLAN
    const seat = last.seat
    const colour = next.colours[seat]
    if (!colour) return EMPTY_LUDO_PLAN
    const from = typeof last.from === 'number' ? last.from : LUDO_BASE
    const to = typeof last.to === 'number' ? last.to : LUDO_HOME_PROGRESS
    const points = ludoPathPoints(colour, last.token, from, to)
    const moves: LudoMovePlan[] =
      points.length > 1 ? [{ seat, token: last.token, colour, from, to, points }] : []

    const captures: LudoCapturePlan[] = []
    const capturedSeats = last.capturedSeats ?? []
    const capturedTokens = last.capturedTokens ?? []
    const landing = ludoTokenPixel(colour, last.token, to) ?? points[points.length - 1] ?? null
    if (landing && Array.isArray(capturedSeats) && Array.isArray(capturedTokens)) {
      capturedSeats.forEach((capturedSeat, index) => {
        const capturedToken = capturedTokens[index]
        const capturedColour = next.colours[capturedSeat]
        if (capturedToken === undefined || !capturedColour) return
        const base = ludoTokenPixel(capturedColour, capturedToken, LUDO_BASE)
        if (!base) return
        captures.push({
          seat: capturedSeat,
          token: capturedToken,
          colour: capturedColour,
          points: [landing, base],
        })
      })
    }
    return { roll: null, moves, captures }
  }

  return EMPTY_LUDO_PLAN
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

function easeOutCubic(t: number): number {
  const inv = 1 - t
  return 1 - inv * inv * inv
}

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
}

function pointAlong(
  points: readonly LudoPoint[],
  t: number,
): { x: number; y: number; step: number } {
  const segments = Math.max(1, points.length - 1)
  const scaled = Math.min(0.999999, Math.max(0, t)) * segments
  const index = Math.floor(scaled)
  const local = scaled - index
  const a = points[index] ?? points[0] ?? [0, 0]
  const b = points[index + 1] ?? a
  return {
    x: a[0] + (b[0] - a[0]) * local,
    y: a[1] + (b[1] - a[1]) * local,
    step: local,
  }
}

interface ActiveAnimation {
  /** Shifted forward while the tab is hidden (Phase 22, P22.05). */
  start: number
  readonly duration: number
  tick(elapsed: number, total: number): void
}

const DIE_PIPS: Readonly<Record<number, ReadonlyArray<readonly [number, number]>>> = {
  1: [[0, 0]],
  2: [
    [-1, -1],
    [1, 1],
  ],
  3: [
    [-1, -1],
    [0, 0],
    [1, 1],
  ],
  4: [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ],
  5: [
    [-1, -1],
    [1, -1],
    [0, 0],
    [-1, 1],
    [1, 1],
  ],
  6: [
    [-1, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [1, 1],
  ],
}

/** Live Babylon scene bound to one overlay container. */
class LudoOverlay {
  private readonly engine: Engine
  private readonly scene: Scene
  private readonly camera: FreeCamera
  private readonly canvas: HTMLCanvasElement
  private readonly container: HTMLElement
  private readonly reducedMotion: boolean
  private readonly onUnavailable: () => void
  private readonly boardRoot: HTMLElement | null
  private readonly resizeObserver: ResizeObserver | null = null
  private readonly hidden = new Set<HTMLElement>()
  private readonly transientMeshes: Mesh[] = []
  private readonly transientMaterials: StandardMaterial[] = []
  private animations: ActiveAnimation[] = []
  private last: LudoSnapshot | null = null
  private disposed = false
  private loopRunning = false
  private hiddenBoardTokens: HTMLElement[] = []
  /** False while the tab is hidden (Phase 22, P22.05): the render loop pauses. */
  private visible = true
  private pausedAt = 0
  private readonly onVisibility = (): void => this.syncVisibility()

  constructor(container: HTMLElement, options: GameEngineMountOptions) {
    this.container = container
    this.reducedMotion = options.reducedMotion
    this.onUnavailable = options.onUnavailable
    this.boardRoot = container.closest<HTMLElement>('[data-ludo-board="true"]')
    this.canvas = document.createElement('canvas')
    this.canvas.setAttribute('data-ludo-engine-canvas', 'true')
    this.canvas.setAttribute('aria-hidden', 'true')
    this.canvas.width = BOARD_PX
    this.canvas.height = BOARD_PX
    container.appendChild(this.canvas)

    this.engine = new Engine(this.canvas, true, {
      preserveDrawingBuffer: false,
      stencil: false,
      antialias: true,
      alpha: true,
    })
    this.scene = new Scene(this.engine)
    this.scene.clearColor = new Color4(0, 0, 0, 0)
    this.camera = new FreeCamera('ludo-camera', new Vector3(0, 0, -100), this.scene)
    this.camera.setTarget(Vector3.Zero())
    this.camera.mode = Camera.ORTHOGRAPHIC_CAMERA
    this.camera.minZ = 1
    this.camera.maxZ = 400
    const light = new HemisphericLight('ludo-light', new Vector3(0.35, 0.9, -0.7), this.scene)
    light.intensity = 1
    light.groundColor = new Color3(0.45, 0.45, 0.5)

    this.scene.onBeforeRenderObservable.add(() => this.frame())
    this.engine.onContextLostObservable.add(() => {
      this.onUnavailable()
    })

    this.resize()
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost)

    // A hidden tab renders nothing: stop the loop and freeze animation clocks
    // until the tab is visible again.
    if (typeof document !== 'undefined') {
      this.visible = !document.hidden
      document.addEventListener('visibilitychange', this.onVisibility)
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(container)
    }
  }

  /** Pauses the loop while the tab is hidden and resumes seamlessly on return. */
  private syncVisibility(): void {
    if (this.disposed) return
    const nowVisible = !document.hidden
    if (nowVisible === this.visible) return
    this.visible = nowVisible
    if (!nowVisible) {
      this.pausedAt = performance.now()
      this.stopLoop()
      return
    }
    if (this.pausedAt > 0 && this.animations.length > 0) {
      const delta = performance.now() - this.pausedAt
      for (const animation of this.animations) animation.start += delta
    }
    this.pausedAt = 0
    if (this.animations.length > 0) this.startLoop()
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault()
    this.onUnavailable()
  }

  private resize(): void {
    if (this.disposed) return
    const width = Math.max(1, Math.round(this.container.clientWidth || BOARD_PX))
    const height = Math.max(1, Math.round(this.container.clientHeight || BOARD_PX))
    this.canvas.width = width
    this.canvas.height = height
    this.engine.setSize(width, height, true)
    this.camera.orthoLeft = -width / 2
    this.camera.orthoRight = width / 2
    this.camera.orthoTop = height / 2
    this.camera.orthoBottom = -height / 2
  }

  /** Board pixels -> world units (origin at the board centre, +y up). */
  private world(point: LudoPoint): { x: number; y: number } {
    const width = this.canvas.width || BOARD_PX
    const height = this.canvas.height || BOARD_PX
    const k = width / BOARD_PX
    return {
      x: point[0] * k - width / 2,
      y: height / 2 - point[1] * k,
    }
  }

  private material(name: string, colour: string, emissive: number): StandardMaterial {
    const mat = new StandardMaterial(name, this.scene)
    const c = Color3.FromHexString(colour)
    mat.diffuseColor = c
    mat.emissiveColor = c.scale(emissive)
    mat.specularColor = new Color3(0.25, 0.25, 0.25)
    mat.specularPower = 24
    mat.backFaceCulling = false
    this.transientMaterials.push(mat)
    return mat
  }

  private tokenMesh(colour: LudoColour, name: string): Mesh {
    const k = (this.canvas.width || BOARD_PX) / BOARD_PX
    const hex = LUDO_BOARD_HEX[colour]
    const body = CreateSphere(name, { diameter: TOKEN_RADIUS * 2 * k, segments: 20 }, this.scene)
    body.scaling = new Vector3(1, 1, 0.36)
    body.material = this.material(`${name}-mat`, hex, 0.55)
    const ring = CreateSphere(
      `${name}-ring`,
      { diameter: (TOKEN_RADIUS + 3) * 2 * k, segments: 20 },
      this.scene,
    )
    ring.parent = body
    ring.position = new Vector3(0, 0, 1.4 * k)
    ring.scaling = new Vector3(1, 1, 0.14)
    ring.material = this.material(`${name}-ring-mat`, '#ffffff', 0.85)
    this.transientMeshes.push(body, ring)
    return body
  }

  private dieMesh(die: number): Mesh {
    const k = (this.canvas.width || BOARD_PX) / BOARD_PX
    const size = 44 * k
    const box = CreateBox('ludo-die', { width: size, height: size, depth: size }, this.scene)
    box.material = this.material('ludo-die-mat', '#faf7f6', 0.5)
    const pipMat = this.material('ludo-pip-mat', '#39333f', 0.6)
    const pipDiameter = 7.5 * k
    const pipOffset = 12.5 * k
    const pips = DIE_PIPS[die] ?? DIE_PIPS[1] ?? []
    for (const [px, py] of pips) {
      const pip = CreateSphere('ludo-pip', { diameter: pipDiameter, segments: 10 }, this.scene)
      pip.parent = box
      pip.position = new Vector3(px * pipOffset, py * pipOffset, -(size / 2 + 0.6 * k))
      pip.scaling = new Vector3(1, 1, 0.5)
      pip.material = pipMat
      this.transientMeshes.push(pip)
    }
    this.transientMeshes.push(box)
    // The die starts over the centre diamond, slightly toward the camera.
    box.position = new Vector3(0, 0, -6)
    return box
  }

  private hideBoardToken(seat: number, token: number): void {
    if (!this.boardRoot) return
    const nodes = this.boardRoot.querySelectorAll<HTMLElement>(
      `[data-seat="${seat}"][data-token="${token}"]`,
    )
    nodes.forEach((node) => {
      if (node.style.visibility === 'hidden') return
      node.style.visibility = 'hidden'
      this.hiddenBoardTokens.push(node)
      this.hidden.add(node)
    })
  }

  private restoreBoardTokens(): void {
    for (const node of this.hiddenBoardTokens) node.style.visibility = ''
    this.hiddenBoardTokens = []
    this.hidden.clear()
  }

  private play(plan: LudoAnimationPlan): void {
    const k = (this.canvas.width || BOARD_PX) / BOARD_PX

    if (plan.roll) {
      const die = plan.roll.die
      const box = this.dieMesh(die)
      this.animations.push({
        start: performance.now(),
        duration: 680,
        tick: (elapsed, total) => {
          const t = Math.min(1, elapsed / total)
          const settle = easeOutCubic(t)
          box.rotation.x = (1 - settle) * Math.PI * 4
          box.rotation.y = (1 - settle) * Math.PI * 3
          box.rotation.z = (1 - settle) * Math.PI * 2
          const pop = t < 0.22 ? easeOutCubic(t / 0.22) : 1
          const shrink = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1
          const scale = Math.max(0.001, pop * shrink)
          box.scaling = new Vector3(scale, scale, scale)
        },
      })
    }

    for (const move of plan.moves) {
      const mesh = this.tokenMesh(move.colour, `ludo-move-${move.seat}-${move.token}`)
      this.hideBoardToken(move.seat, move.token)
      const start = this.world(move.points[0] ?? [BOARD_PX / 2, BOARD_PX / 2])
      mesh.position = new Vector3(start.x, start.y, -2)
      const steps = Math.max(1, move.points.length - 1)
      this.animations.push({
        start: performance.now(),
        duration: Math.min(1400, Math.max(260, steps * 105)),
        tick: (elapsed, total) => {
          const t = Math.min(1, elapsed / total)
          const eased = easeInOutQuad(t)
          const at = pointAlong(move.points, eased)
          const hop = Math.abs(Math.sin(Math.PI * at.step * steps)) * 5 * k
          const w = this.world([at.x, at.y])
          mesh.position = new Vector3(w.x, w.y + hop, -2)
        },
      })
    }

    for (const capture of plan.captures) {
      const mesh = this.tokenMesh(capture.colour, `ludo-capture-${capture.seat}-${capture.token}`)
      this.hideBoardToken(capture.seat, capture.token)
      this.animations.push({
        start: performance.now() + 140,
        duration: 560,
        tick: (elapsed, total) => {
          const t = Math.min(1, elapsed / total)
          const at = pointAlong(capture.points, easeOutCubic(t))
          const w = this.world([at.x, at.y])
          mesh.position = new Vector3(w.x, w.y, -2)
        },
      })
    }

    if (this.animations.length > 0) this.startLoop()
  }

  private startLoop(): void {
    if (this.loopRunning || this.disposed || !this.visible) return
    this.loopRunning = true
    this.engine.runRenderLoop(() => {
      if (!this.disposed && this.visible) this.scene.render()
    })
  }

  private stopLoop(): void {
    if (!this.loopRunning) return
    this.loopRunning = false
    this.engine.stopRenderLoop()
  }

  private frame(): void {
    if (this.animations.length === 0) return
    const now = performance.now()
    const remaining: ActiveAnimation[] = []
    for (const anim of this.animations) {
      const elapsed = now - anim.start
      if (elapsed < 0) {
        remaining.push(anim)
        continue
      }
      const total = anim.duration
      anim.tick(elapsed, total)
      if (elapsed < total) remaining.push(anim)
    }
    this.animations = remaining
    if (remaining.length === 0) this.settle()
  }

  /** Releases every transient mesh/material and restores the resting board. */
  private settle(): void {
    this.restoreBoardTokens()
    for (const mesh of this.transientMeshes) {
      if (!mesh.isDisposed()) mesh.dispose(false, false)
    }
    for (const material of this.transientMaterials) material.dispose()
    this.transientMeshes.length = 0
    this.transientMaterials.length = 0
    this.stopLoop()
  }

  update(snapshot: Record<string, unknown>): void {
    if (this.disposed) return
    const next = readLudoSnapshot(snapshot)
    if (!next) return
    const prev = this.last
    this.last = next
    if (this.reducedMotion) return
    const plan = planLudoAnimation(prev, next)
    if (plan.roll || plan.moves.length > 0 || plan.captures.length > 0) {
      // A newer action replaces any motion still running.
      if (this.animations.length > 0) this.settle()
      this.play(plan)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.animations = []
    this.restoreBoardTokens()
    this.stopLoop()
    try {
      this.engine.onContextLostObservable.clear()
      this.scene.onBeforeRenderObservable.clear()
    } catch {
      // Observables are already gone with the scene.
    }
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility)
    }
    this.resizeObserver?.disconnect()
    try {
      this.scene.dispose()
    } catch {
      // A broken context never blocks teardown of the rest.
    }
    try {
      this.engine.dispose()
    } catch {
      // Same for the engine.
    }
    if (this.canvas.parentElement === this.container) this.container.removeChild(this.canvas)
    if (active === this) active = null
  }
}

let active: LudoOverlay | null = null

async function mount(
  container: HTMLElement,
  options: GameEngineMountOptions,
): Promise<GameEngineHandle> {
  if (options.gameType !== 'LUDO') {
    options.onUnavailable()
    return { dispose: () => undefined }
  }
  if (!isWebglAvailable()) {
    options.onUnavailable()
    return { dispose: () => undefined }
  }
  let overlay: LudoOverlay
  try {
    overlay = new LudoOverlay(container, options)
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

const ludoEngineModule: GameEngineModule = { mount, update }

export { mount, update }
export default ludoEngineModule
