import * as THREE from 'three'

/**
 * Shared scene kit for the two exclusive profile scenes (Phase 09, P09.04).
 *
 * Both scenes use the same light rigs, sprite generator, particle field and
 * disposal utilities; only their effect lists differ. Nothing here loads an
 * external bitmap: every sprite is drawn procedurally into a small canvas so
 * the scenes add no network requests and no third-party art.
 */

export type SceneTone = 'crimson' | 'sakura'

export interface LightRig {
  readonly ambient: { readonly color: string; readonly intensity: number }
  readonly key: {
    readonly color: string
    readonly intensity: number
    readonly position: [number, number, number]
  }
  readonly rim: {
    readonly color: string
    readonly intensity: number
    readonly position: [number, number, number]
  }
}

/** Shared light rigs (one per collection), used by `SceneLighting`. */
export const SCENE_LIGHT_RIGS: Readonly<Record<SceneTone, LightRig>> = {
  crimson: {
    ambient: { color: '#ffe7e2', intensity: 0.55 },
    key: { color: '#ff6b7d', intensity: 1.15, position: [2.5, 3, 4] },
    rim: { color: '#a3122a', intensity: 0.9, position: [-3, -1.5, 3] },
  },
  sakura: {
    ambient: { color: '#fff4f8', intensity: 0.8 },
    key: { color: '#ffd0e2', intensity: 0.95, position: [2, 3, 4] },
    rim: { color: '#f2a7c3', intensity: 0.6, position: [-3, -1, 3] },
  },
}

export type ParticleShape = 'soft' | 'spark' | 'petal' | 'heart' | 'cloud'

/** Shared particle motion styles. */
export type ParticleDrift = 'rise' | 'fall' | 'twinkle' | 'drift'

export interface ParticleSpec {
  readonly id: string
  readonly shape: ParticleShape
  readonly color: string
  readonly count: number
  /** Sprite size in CSS pixels before device-pixel-ratio scaling. */
  readonly size: number
  readonly opacity: number
  readonly drift: ParticleDrift
  /** Vertical (rise/fall) or horizontal (drift) speed in banner-heights per second. */
  readonly speed: number
  /** Sideways sway amplitude in banner-heights. */
  readonly sway: number
  readonly additive: boolean
  /** Spawn region in normalised cover coordinates (0..1, origin top-left). */
  readonly region: {
    readonly x0: number
    readonly x1: number
    readonly y0: number
    readonly y1: number
  }
}

/** Pointer state shared between the DOM cover and the WebGL scene. */
export interface ScenePointer {
  /** Pointer position inside the cover, 0..1 on both axes. */
  x: number
  y: number
  /** True while a pointer hovers the cover. */
  hover: boolean
  /** Rising counter bumped on every pointer enter (triggers a transient glint). */
  pulses: number
}

export function createScenePointer(): ScenePointer {
  return { x: 0.5, y: 0.5, hover: false, pulses: 0 }
}

/** Small deterministic PRNG so particle layouts are stable between renders. */
export class SeededRandom {
  private state: number

  constructor(seed: number) {
    this.state = seed >>> 0 || 1
  }

  next(): number {
    // Mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let t = this.state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next()
  }
}

function paintSprite(
  ctx: CanvasRenderingContext2D,
  shape: ParticleShape,
  width: number,
  height: number,
): void {
  const cx = width / 2
  const cy = height / 2
  ctx.clearRect(0, 0, width, height)
  if (shape === 'soft' || shape === 'cloud') {
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, width / 2)
    gradient.addColorStop(0, 'rgba(255,255,255,1)')
    gradient.addColorStop(shape === 'cloud' ? 0.45 : 0.35, 'rgba(255,255,255,0.55)')
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
    return
  }
  if (shape === 'spark') {
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, width / 2)
    gradient.addColorStop(0, 'rgba(255,255,255,1)')
    gradient.addColorStop(0.3, 'rgba(255,255,255,0.45)')
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
    ctx.strokeStyle = 'rgba(255,255,255,0.9)'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(cx, 2)
    ctx.lineTo(cx, height - 2)
    ctx.moveTo(2, cy)
    ctx.lineTo(width - 2, cy)
    ctx.stroke()
    return
  }
  if (shape === 'petal') {
    ctx.translate(cx, cy)
    ctx.rotate(-0.6)
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, width * 0.42)
    gradient.addColorStop(0, 'rgba(255,255,255,1)')
    gradient.addColorStop(0.75, 'rgba(255,255,255,0.85)')
    gradient.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.ellipse(0, 0, width * 0.24, height * 0.4, 0, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  // heart
  ctx.fillStyle = 'rgba(255,255,255,0.95)'
  const r = width * 0.2
  ctx.beginPath()
  ctx.arc(cx - r * 0.85, cy - r * 0.35, r, 0, Math.PI * 2)
  ctx.arc(cx + r * 0.85, cy - r * 0.35, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(cx - r * 1.78, cy - r * 0.02)
  ctx.lineTo(cx, cy + r * 1.9)
  ctx.lineTo(cx + r * 1.78, cy - r * 0.02)
  ctx.closePath()
  ctx.fill()
}

/**
 * Draws a white sprite on a transparent canvas; the material colour tints it.
 * Callers own the returned texture and dispose it with their material.
 */
export function createSpriteTexture(shape: ParticleShape): THREE.CanvasTexture {
  const size = shape === 'cloud' ? 64 : shape === 'petal' ? 48 : 32
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) paintSprite(ctx, shape, size, size)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/** Long soft highlight bar used for the blade glint, liquid highlight and ribbon. */
export function createGlintBarTexture(width = 128, height = 24): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.clearRect(0, 0, width, height)
    const vertical = ctx.createLinearGradient(0, 0, 0, height)
    vertical.addColorStop(0, 'rgba(255,255,255,0)')
    vertical.addColorStop(0.5, 'rgba(255,255,255,1)')
    vertical.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = vertical
    ctx.fillRect(0, 0, width, height)
    ctx.globalCompositeOperation = 'destination-in'
    const horizontal = ctx.createLinearGradient(0, 0, width, 0)
    horizontal.addColorStop(0, 'rgba(0,0,0,0)')
    horizontal.addColorStop(0.45, 'rgba(0,0,0,1)')
    horizontal.addColorStop(0.55, 'rgba(0,0,0,1)')
    horizontal.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = horizontal
    ctx.fillRect(0, 0, width, height)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

/** Disposes one material and every texture it references. */
export function disposeMaterial(material: THREE.Material | null | undefined): void {
  if (!material) return
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value instanceof THREE.Texture) value.dispose()
  }
  material.dispose()
}

export interface DisposalCount {
  readonly geometries: number
  readonly materials: number
  readonly textures: number
}

/**
 * Disposes every geometry, material and texture below `root` and detaches its
 * children. Returns what was released so the cleanup can be measured in tests
 * and reported honestly (P09.04). Safe to call more than once.
 */
export function disposeSceneContents(root: THREE.Object3D): DisposalCount {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  root.traverse((node) => {
    const mesh = node as Partial<THREE.Mesh> & Partial<THREE.Points>
    if (mesh.geometry) geometries.add(mesh.geometry)
    const material = mesh.material
    if (material) {
      for (const item of Array.isArray(material) ? material : [material]) {
        materials.add(item)
        for (const value of Object.values(item as unknown as Record<string, unknown>)) {
          if (value instanceof THREE.Texture) textures.add(value)
        }
      }
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
  for (const texture of textures) texture.dispose()
  root.clear()
  return { geometries: geometries.size, materials: materials.size, textures: textures.size }
}

/** Wraps a possibly-negative value into [0, 1). */
export function wrap01(value: number): number {
  const wrapped = value % 1
  return wrapped < 0 ? wrapped + 1 : wrapped
}

/**
 * Advances one particle of a `rise`/`fall`/`drift`/`twinkle` field. Pure
 * function of elapsed time and the seeded start, so it can be unit-tested
 * without a browser. `u` and `v` are relative to the particle's region
 * (0..1 across its width and height); the component maps them into the cover.
 * `phase` is the per-particle offset (0..1); `swayPhase` drives the sideways
 * oscillation.
 */
export function particlePosition(
  spec: Pick<ParticleSpec, 'drift' | 'speed' | 'sway'>,
  startU: number,
  startV: number,
  phase: number,
  swayPhase: number,
  elapsed: number,
): { u: number; v: number; hidden: boolean } {
  if (spec.drift === 'twinkle') {
    const cycle = wrap01(elapsed * spec.speed + phase)
    return {
      u: startU + Math.sin(elapsed * 0.9 + swayPhase * 6.28) * spec.sway * 0.3,
      v: startV + Math.cos(elapsed * 0.7 + swayPhase * 6.28) * spec.sway * 0.2,
      // Visible for the first 45% of each cycle, rested otherwise.
      hidden: cycle > 0.45,
    }
  }
  if (spec.drift === 'drift') {
    const u = wrap01(startU + elapsed * spec.speed + phase)
    const v = startV + Math.sin(elapsed * 0.8 + swayPhase * 6.28) * spec.sway * 0.6
    return { u, v, hidden: false }
  }
  const direction = spec.drift === 'rise' ? -1 : 1
  const v = wrap01(startV + elapsed * spec.speed * direction + phase)
  const u = startU + Math.sin(elapsed * 1.1 + swayPhase * 6.28) * spec.sway
  return { u, v, hidden: false }
}

/** True when WebGL can be used for a small overlay canvas (checked lazily on the client). */
export function detectWebgl(): boolean {
  if (typeof document === 'undefined') return false
  try {
    const canvas = document.createElement('canvas')
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext('webgl')
    if (!gl) return false
    const lose = (gl as WebGLRenderingContext).getExtension('WEBGL_lose_context')
    lose?.loseContext()
    return true
  } catch {
    return false
  }
}
