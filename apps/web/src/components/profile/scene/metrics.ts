/**
 * Scene resource metrics (Phase 09, P09.04).
 *
 * A tiny always-available counter that the scene host and scenes update when
 * a WebGL canvas is created or released and when geometries, materials and
 * textures are disposed. It is how the cleanup claim is measured instead of
 * asserted: tests read `window.__GC_SCENE_METRICS__` after navigating away
 * from a profile and expect active canvases back at their starting value and
 * the disposed counters to have grown. Nothing here is personal data.
 */
export interface SceneMetrics {
  /** WebGL renderers created for a profile cover since the page loaded. */
  canvasesCreated: number
  /** Renderers released again (scene unmounted or switched back to static). */
  canvasesDisposed: number
  /** Canvases currently mounted. */
  activeCanvases: number
  /** `webglcontextlost` events handled by falling back to the static cover. */
  contextsLost: number
  /** Live scene remounts after a context loss. */
  contextsRestored: number
  /** GPU resources released by our own disposal pass. */
  geometriesDisposed: number
  materialsDisposed: number
  texturesDisposed: number
}

const EMPTY: SceneMetrics = {
  canvasesCreated: 0,
  canvasesDisposed: 0,
  activeCanvases: 0,
  contextsLost: 0,
  contextsRestored: 0,
  geometriesDisposed: 0,
  materialsDisposed: 0,
  texturesDisposed: 0,
}

let metrics: SceneMetrics = { ...EMPTY }

declare global {
  interface Window {
    __GC_SCENE_METRICS__?: SceneMetrics
  }
}

function publish(): void {
  metrics = { ...metrics }
  if (typeof window !== 'undefined') window.__GC_SCENE_METRICS__ = metrics
}

export function sceneMetrics(): SceneMetrics {
  return { ...metrics }
}

export function resetSceneMetrics(): void {
  metrics = { ...EMPTY }
  publish()
}

export function recordCanvasCreated(): void {
  metrics.canvasesCreated += 1
  metrics.activeCanvases += 1
  publish()
}

export function recordCanvasDisposed(): void {
  metrics.canvasesDisposed += 1
  metrics.activeCanvases = Math.max(0, metrics.activeCanvases - 1)
  publish()
}

export function recordContextLost(): void {
  metrics.contextsLost += 1
  publish()
}

export function recordContextRestored(): void {
  metrics.contextsRestored += 1
  publish()
}

export function recordSceneDisposal(count: {
  geometries: number
  materials: number
  textures: number
}): void {
  metrics.geometriesDisposed += count.geometries
  metrics.materialsDisposed += count.materials
  metrics.texturesDisposed += count.textures
  publish()
}
