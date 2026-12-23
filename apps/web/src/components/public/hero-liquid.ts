import * as THREE from 'three'

/**
 * Liquid reflection layer for the landing hero motif (Phase 05, P05.02/P05.03).
 *
 * Loaded lazily by `HeroMotif` through a dynamic import, so Three.js never
 * ships in the first-paint bundle. The layer is bound to the 295 x 192 plate
 * and sits above the static `hero.png` image; it starts fully transparent
 * (uFade = 0), so the resting image is pixel-identical to the static motif.
 * On pointer interaction the glass bubbles refract with a slow ripple and
 * catch studio light - Fresnel rim, a warm key-light glint that follows the
 * pointer, slight chromatic dispersion, an accent caustic pool and sheen
 * sweep, and film grain - then fade back to nothing.
 *
 * Budget: one fullscreen triangle (one draw call), pixel ratio capped at 1.5,
 * frames paced to ~30 fps, the loop stops completely when idle, paused while
 * the tab is hidden, and every GPU resource is released on dispose.
 */

export interface LiquidHeroOptions {
  imageUrl: string
  /** CSS colour of the current theme accent (retinted on theme change). */
  accent: string
  /** Called once if the WebGL context is lost; the caller should fall back to static. */
  onLost?: () => void
}

export interface LiquidHeroScene {
  /** Pointer position in plate-normalised coordinates (0..1 on both axes). */
  setPointer(nx: number, ny: number): void
  /** True while the pointer interacts with the motif. */
  setActive(active: boolean): void
  /** Retint the sheen for a new theme accent. */
  setTheme(accent: string): void
  /** Pause rendering (tab hidden); resumes the loop when un-paused while active. */
  setPaused(paused: boolean): void
  /** True while a frame loop is scheduled. */
  isRunning(): boolean
  /** Cancel the loop, detach observers/listeners and release all GPU resources. */
  dispose(): void
}

/**
 * Rendering budget of the liquid layer (P05.03): the motif is never rendered
 * above 1.5x its CSS pixels, the scene is one mesh / one material (a single
 * draw call per frame), frames are paced to ~30 fps and the loop stops once
 * the fade is below `restFade`. Exported so tests can pin the budget.
 */
export const LIQUID_BUDGET = {
  maxPixelRatio: 1.5,
  maxDrawCalls: 1,
  frameIntervalMs: 1000 / 30,
  restFade: 0.012,
} as const

const MAX_PIXEL_RATIO = LIQUID_BUDGET.maxPixelRatio
const MAX_DRAW_CALLS = LIQUID_BUDGET.maxDrawCalls
const FRAME_INTERVAL_MS = LIQUID_BUDGET.frameIntervalMs
const REST_FADE = LIQUID_BUDGET.restFade

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

/*
 * Studio-glass liquid layer. The resting frame is fully transparent (uFade 0);
 * while the visitor interacts, the glass bubbles refract with a slow ripple and
 * catch light the way heavy glass does in a studio: a warm key-light glint that
 * drifts around the pointer, a Fresnel rim at glancing angles, a faint chromatic
 * split in the refraction, an accent-tinted caustic pool and sheen sweep, and a
 * fine film grain that gives the surface texture. Everything is multiplied by
 * uFade, so the effect fades in on interaction and dissolves back to nothing.
 */
const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uTex;
uniform vec2 uResolution;
uniform vec2 uImageSize;
uniform vec2 uPointer;
uniform float uTime;
uniform float uFade;
uniform vec3 uAccent;
uniform vec3 uKey;
varying vec2 vUv;

// Maps plate coordinates onto the image with background-size: cover.
vec2 coverUv(vec2 uv) {
  float canvasAspect = uResolution.x / uResolution.y;
  float imageAspect = uImageSize.x / uImageSize.y;
  vec2 scale = vec2(1.0);
  if (imageAspect > canvasAspect) {
    scale.x = canvasAspect / imageAspect;
  } else {
    scale.y = imageAspect / canvasAspect;
  }
  return (uv - 0.5) * scale + 0.5;
}

// Cheap per-pixel grain for the film-texture pass.
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = vUv;
  vec2 aspect = vec2(uResolution.x / uResolution.y, 1.0);
  vec2 delta = (uv - uPointer) * aspect;
  float dist = length(delta);
  float lens = smoothstep(0.62, 0.0, dist);
  float t = uTime;

  // Liquid field: two slow cross-waves plus a ring radiating from the pointer.
  vec2 ripple = vec2(
    sin(delta.y * 24.0 + t * 2.2) + 0.5 * sin(delta.x * 15.0 - t * 1.5),
    cos(delta.x * 22.0 + t * 2.0) + 0.5 * cos(delta.y * 16.0 - t * 1.3)
  );
  float ring = sin(dist * 30.0 - t * 3.4) * exp(-dist * 3.2);
  vec2 offset = ripple * 0.012 * uFade * (0.35 + 0.65 * lens);
  offset += normalize(delta + 1e-5) * ring * 0.014 * uFade * (0.3 + 0.7 * lens);
  // A small parallax toward the pointer adds depth without moving the frame.
  offset += (uPointer - 0.5) * vec2(-0.02, -0.016) * uFade;

  // Depth on interaction: the glass leans toward the pointer. The plate itself
  // never gets a CSS transform (that would isolate the screen blend and turn
  // the motif into a rectangle), so the lean is a lens magnification around
  // the pointer plus the parallax already added to offset.
  float lean = 1.0 - 0.06 * uFade * (0.35 + 0.65 * lens);
  vec2 tilted = uPointer + (uv - uPointer) * lean;

  // Chromatic dispersion: red and blue refract slightly apart on interaction.
  vec2 base = tilted + offset;
  vec2 spread = (delta + ripple * 0.05) * 0.0075 * uFade * (0.25 + 0.75 * lens);
  float sampleR = texture2D(uTex, coverUv(base + spread)).r;
  vec4 centre = texture2D(uTex, coverUv(base));
  float sampleB = texture2D(uTex, coverUv(base - spread)).b;
  vec3 col = vec3(sampleR, centre.g, sampleB);

  // Slightly richer grade than the static motif (saturate 0.36, brightness 0.98).
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, 0.36) * 0.98;

  // Only the bright glass bubbles catch light.
  float glass = smoothstep(0.06, 0.6, luma);

  // Fresnel rim: brightest at glancing angles of the pointer's lens.
  float facing = clamp(1.0 - dist * 1.5, 0.0, 1.0);
  float rim = pow(1.0 - facing, 2.4) * lens * glass;
  col += mix(uAccent, uKey, 0.45) * rim * 0.55 * uFade;

  // Studio key light: a warm glint that drifts slowly around the pointer.
  vec2 lightPos = uPointer + vec2(0.07 * sin(t * 0.8), -0.05 * cos(t * 0.65));
  float glint = pow(max(0.0, 1.0 - length((uv - lightPos) * aspect) * 1.9), 7.0);
  col += uKey * glint * glass * uFade * 0.85;

  // Accent-tinted sheen sweep across the bubbles.
  float sweep = sin((uv.x * 1.2 + uv.y * 0.9) * 9.0 - t * 1.1 + ripple.x * 1.6);
  float sheen = smoothstep(0.82, 1.0, sweep) * uFade * (0.12 + 0.4 * lens);
  col += uAccent * sheen * 0.55;
  col += uKey * pow(max(sheen * 1.2, 0.0), 2.0) * 0.35;

  // Caustic pool beneath the pointer, like light through glass onto a floor.
  float pool = exp(-dist * dist * 16.0) * (0.55 + 0.45 * sin(dist * 34.0 - t * 3.2)) * uFade;
  col += uAccent * pool * 0.16 * (0.35 + 0.65 * glass);

  // Iridescent band that follows the theme accent.
  float band = smoothstep(0.32, 0.0, abs(uv.x - (0.5 + (uPointer.x - 0.5) * 0.22)));
  col += uAccent * band * 0.05 * uFade * lens;

  // Film grain: fine texture refreshed ~12 times a second, only in the layer.
  float grain = hash21(floor(gl_FragCoord.xy) + floor(t * 12.0) * 17.0) - 0.5;
  col += grain * 0.035 * uFade;

  gl_FragColor = vec4(max(col, 0.0), centre.a * uFade);
}
`

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}

export async function createLiquidHero(
  canvas: HTMLCanvasElement,
  options: LiquidHeroOptions,
): Promise<LiquidHeroScene> {
  const host = canvas.parentElement
  if (!host) throw new Error('The liquid hero layer needs a positioned host element.')
  const plateHost: HTMLElement = host

  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    powerPreference: 'low-power',
  })
  renderer.setClearColor(0x000000, 0)
  renderer.info.autoReset = true

  let image: THREE.Texture
  try {
    image = await new THREE.TextureLoader().loadAsync(options.imageUrl)
  } catch (error) {
    renderer.dispose()
    throw error
  }
  image.colorSpace = THREE.SRGBColorSpace
  image.wrapS = THREE.ClampToEdgeWrapping
  image.wrapT = THREE.ClampToEdgeWrapping
  image.minFilter = THREE.LinearFilter
  image.magFilter = THREE.LinearFilter
  image.generateMipmaps = false
  image.needsUpdate = true

  const source = image.image as { width?: number; height?: number } | undefined
  const imageWidth = source?.width ?? 1
  const imageHeight = source?.height ?? 1

  // One fullscreen triangle in clip space: covers the plate with a single draw.
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  )
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2))

  const uniforms = {
    uTex: { value: image },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uImageSize: { value: new THREE.Vector2(imageWidth, imageHeight) },
    uPointer: { value: new THREE.Vector2(0.5, 0.5) },
    uTime: { value: 0 },
    uFade: { value: 0 },
    uAccent: { value: new THREE.Color(options.accent) },
    // Warm studio key light; screen-blended over the dark hero it reads as glass.
    uKey: { value: new THREE.Color('#ffe3c8') },
  }

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: THREE.NormalBlending,
    premultipliedAlpha: false,
  })

  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.Camera()

  let disposed = false
  let paused = false
  let target = 0
  let fade = 0
  let raf = 0
  let lastFrame = 0
  let lastRender = 0
  let elapsed = 0
  const pointerTarget = new THREE.Vector2(0.5, 0.5)
  const pointer = new THREE.Vector2(0.5, 0.5)

  function resize() {
    if (disposed) return
    const rect = plateHost.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width) || 295)
    const height = Math.max(1, Math.round(rect.height) || 192)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO))
    renderer.setSize(width, height, false)
    uniforms.uResolution.value.set(width, height)
  }
  resize()

  const resizeObserver =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => resize())
  resizeObserver?.observe(plateHost)

  function stop() {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }

  function draw() {
    renderer.render(scene, camera)
    // Guard: the scene is exactly one triangle. If anything ever pushed it past
    // the budget, drop back to the static motif instead of rendering more.
    if (renderer.info.render.calls > MAX_DRAW_CALLS) {
      stop()
      target = 0
      fade = 0
      uniforms.uFade.value = 0
      renderer.clear()
    }
  }

  function frame(now: number) {
    raf = 0
    if (disposed || paused) return
    if (now - lastRender < FRAME_INTERVAL_MS - 1) {
      raf = requestAnimationFrame(frame)
      return
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000))
    lastFrame = now
    lastRender = now
    elapsed += dt

    fade += (target - fade) * (1 - Math.exp(-dt * 7))
    pointer.lerp(pointerTarget, 1 - Math.exp(-dt * 6))
    uniforms.uPointer.value.copy(pointer)
    uniforms.uTime.value = elapsed

    if (target === 0 && fade < REST_FADE) {
      // Fully at rest: clear once so the canvas holds no pixels, then idle.
      fade = 0
      uniforms.uFade.value = 0
      renderer.clear()
      return
    }

    uniforms.uFade.value = fade
    draw()
    raf = requestAnimationFrame(frame)
  }

  function start() {
    if (disposed || paused || raf) return
    lastFrame = performance.now()
    lastRender = 0
    raf = requestAnimationFrame(frame)
  }

  function handleContextLost(event: Event) {
    // Keep the static motif: stop drawing, drop the layer, and let the caller
    // unmount this scene. The listener stays attached so the browser can
    // restore the context if the canvas is reused.
    event.preventDefault()
    stop()
    target = 0
    fade = 0
    uniforms.uFade.value = 0
    if (!disposed) options.onLost?.()
  }

  function handleContextRestored() {
    // The component remounts a fresh scene on the next interaction window, so
    // nothing to rebuild here.
  }

  canvas.addEventListener('webglcontextlost', handleContextLost, false)
  canvas.addEventListener('webglcontextrestored', handleContextRestored, false)

  return {
    setPointer(nx, ny) {
      pointerTarget.set(clamp01(nx), clamp01(ny))
    },
    setActive(active) {
      if (disposed) return
      target = active ? 1 : 0
      if (active) start()
    },
    setTheme(accent) {
      try {
        uniforms.uAccent.value.set(accent)
      } catch {
        // An unreadable colour keeps the previous accent.
      }
    },
    setPaused(next) {
      if (disposed) return
      paused = next
      if (paused) stop()
      else if (target > 0 || fade > 0) start()
    },
    isRunning() {
      return raf !== 0
    },
    dispose() {
      if (disposed) return
      disposed = true
      stop()
      resizeObserver?.disconnect()
      canvas.removeEventListener('webglcontextlost', handleContextLost, false)
      canvas.removeEventListener('webglcontextrestored', handleContextRestored, false)
      scene.remove(mesh)
      geometry.dispose()
      material.dispose()
      image.dispose()
      renderer.dispose()
      try {
        renderer.forceContextLoss()
      } catch {
        // Some browsers refuse once the context is already gone; nothing to do.
      }
    },
  }
}
