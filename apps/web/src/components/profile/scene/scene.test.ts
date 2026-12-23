import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  SAKURA_PARTICLES,
  SAKURA_SWEEPS,
  SAMURAI_PARTICLES,
  SAMURAI_SWEEPS,
  SCENE_LAYERS,
} from './collections'
import {
  SCENE_LIGHT_RIGS,
  SeededRandom,
  createScenePointer,
  detectWebgl,
  disposeMaterial,
  disposeSceneContents,
  particlePosition,
  wrap01,
} from './kit'
import {
  recordCanvasCreated,
  recordCanvasDisposed,
  recordContextLost,
  recordContextRestored,
  recordSceneDisposal,
  resetSceneMetrics,
  sceneMetrics,
} from './metrics'
import {
  BASIC_SCENE,
  PROFILE_SCENES,
  resolveSceneMode,
  sceneForCollection,
  type SceneModeInput,
} from './registry'
import { createSceneResourceRegistry } from './resources'

/**
 * Phase 09 unit checks for the pure scene helpers (P09.01, P09.04).
 *
 * The WebGL scene components themselves need a real browser and are covered
 * end to end in `tests/e2e/phase09-profiles.spec.ts`; everything here runs in
 * Node and pins the rules the scenes rely on: collection lookup, the
 * motion-safe live/static decision, deterministic particle motion, shared
 * lighting data, GPU disposal counting and the cleanup metrics.
 */

const LIVE: SceneModeInput = {
  collection: 'CRIMSON_SAMURAI',
  profileEffectsEnabled: true,
  viewerReduceMotion: false,
  systemReduceMotion: false,
  webglAvailable: true,
  contextLost: false,
}

describe('scene registry (P09.01)', () => {
  it('maps each exclusive collection to its own cover art, slug and badge', () => {
    expect(PROFILE_SCENES.CRIMSON_SAMURAI).toMatchObject({
      slug: 'samurai',
      cover: '/art/sword.png',
      badge: 'sword',
      label: 'Crimson Samurai',
    })
    expect(PROFILE_SCENES.SAKURA_CASSETTE).toMatchObject({
      slug: 'sakura',
      cover: '/art/tape.png',
      badge: 'bow',
      label: 'Sakura Cassette',
    })
    expect(sceneForCollection('CRIMSON_SAMURAI')).toBe(PROFILE_SCENES.CRIMSON_SAMURAI)
    expect(sceneForCollection('SAKURA_CASSETTE')).toBe(PROFILE_SCENES.SAKURA_CASSETTE)
  })

  it('falls back to the basic cover when the server withheld a collection', () => {
    // A basic viewer receives `profileCollection: null`; the page must still render.
    expect(sceneForCollection(null)).toBe(BASIC_SCENE)
    expect(sceneForCollection(undefined)).toBe(BASIC_SCENE)
    expect(BASIC_SCENE.cover).toBe('/art/sword.png')
  })

  it('mounts the live scene only when entitlement, effects, motion and WebGL all allow it', () => {
    expect(resolveSceneMode(LIVE)).toBe('live')
    expect(resolveSceneMode({ ...LIVE, collection: 'SAKURA_CASSETTE' })).toBe('live')
  })

  it('stays static for every single disqualifying condition', () => {
    const staticCases: Array<[string, Partial<SceneModeInput>]> = [
      ['basic viewer (no collection)', { collection: null }],
      ['member turned effects off', { profileEffectsEnabled: false }],
      ['viewer stored reduce motion', { viewerReduceMotion: true }],
      ['operating system reduce motion', { systemReduceMotion: true }],
      ['WebGL unavailable', { webglAvailable: false }],
      ['context lost', { contextLost: true }],
    ]
    for (const [label, patch] of staticCases) {
      expect(resolveSceneMode({ ...LIVE, ...patch }), label).toBe('static')
    }
  })
})

describe('scene kit (P09.04)', () => {
  it('wraps values into [0, 1) for every drift direction', () => {
    expect(wrap01(0)).toBe(0)
    expect(wrap01(0.25)).toBeCloseTo(0.25, 12)
    expect(wrap01(1.25)).toBeCloseTo(0.25, 12)
    expect(wrap01(3)).toBe(0)
    expect(wrap01(-0.1)).toBeCloseTo(0.9, 12)
    expect(wrap01(-2.25)).toBeCloseTo(0.75, 12)
  })

  it('produces the same particle layout for the same seed and stays inside its range', () => {
    const a = new SeededRandom(42)
    const b = new SeededRandom(42)
    const c = new SeededRandom(43)
    const firstA = Array.from({ length: 8 }, () => a.next())
    const firstB = Array.from({ length: 8 }, () => b.next())
    const firstC = Array.from({ length: 8 }, () => c.next())
    expect(firstA).toEqual(firstB)
    expect(firstA).not.toEqual(firstC)
    for (const value of firstA) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
    const rng = new SeededRandom(7)
    for (let index = 0; index < 50; index += 1) {
      const value = rng.range(2, 6)
      expect(value).toBeGreaterThanOrEqual(2)
      expect(value).toBeLessThan(6)
    }
    // Seed 0 is remapped to 1 rather than producing a degenerate stream.
    expect(new SeededRandom(0).next()).toBe(new SeededRandom(1).next())
  })

  it('moves rising embers upward, falling petals downward and drifting clouds sideways without leaving [0, 1)', () => {
    const rise = { drift: 'rise' as const, speed: 0.12, sway: 0.03 }
    const start = particlePosition(rise, 0.5, 0.8, 0, 0, 0)
    expect(start).toEqual({ u: 0.5, v: 0.8, hidden: false })
    const later = particlePosition(rise, 0.5, 0.8, 0, 0, 2)
    expect(later.v).toBeCloseTo(0.8 - 0.24, 10)
    expect(later.hidden).toBe(false)
    // Wrapping keeps the value inside the banner after long elapsed times.
    for (const elapsed of [0, 1.7, 5.3, 9.1, 40, 123.45]) {
      const p = particlePosition(rise, 0.5, 0.8, 0.3, 0.6, elapsed)
      expect(p.v).toBeGreaterThanOrEqual(0)
      expect(p.v).toBeLessThan(1)
      expect(p.u).toBeGreaterThan(0.5 - 0.03 - 1e-9)
      expect(p.u).toBeLessThan(0.5 + 0.03 + 1e-9)
    }

    const fall = { drift: 'fall' as const, speed: 0.085, sway: 0.05 }
    const petal = particlePosition(fall, 0.4, 0.1, 0, 0.5, 1)
    expect(petal.v).toBeCloseTo(0.1 + 0.085, 10)
    expect(petal.hidden).toBe(false)

    const drift = { drift: 'drift' as const, speed: 0.035, sway: 0.02 }
    const cloud = particlePosition(drift, 0.2, 0.3, 0.1, 0.4, 4)
    expect(cloud.u).toBeCloseTo(wrap01(0.2 + 4 * 0.035 + 0.1), 10)
    expect(cloud.u).toBeGreaterThanOrEqual(0)
    expect(cloud.u).toBeLessThan(1)
    expect(cloud.hidden).toBe(false)
    // Drift wraps horizontally instead of leaving the banner.
    const wrapped = particlePosition(drift, 0.9, 0.3, 0.15, 0, 3)
    expect(wrapped.u).toBeGreaterThanOrEqual(0)
    expect(wrapped.u).toBeLessThan(1)
  })

  it('twinkles sparkles on and off through their cycle', () => {
    const twinkle = { drift: 'twinkle' as const, speed: 0.26, sway: 0.02 }
    // Cycle starts at `phase`; hidden once past 45% of the cycle.
    expect(particlePosition(twinkle, 0.5, 0.5, 0, 0.5, 0).hidden).toBe(false)
    expect(particlePosition(twinkle, 0.5, 0.5, 0, 0.5, 0.4 / 0.26).hidden).toBe(false)
    expect(particlePosition(twinkle, 0.5, 0.5, 0, 0.5, 0.6 / 0.26).hidden).toBe(true)
    // A full cycle later it is visible again at the same phase.
    expect(particlePosition(twinkle, 0.5, 0.5, 0, 0.5, 1 / 0.26).hidden).toBe(false)
  })

  it('shares one light rig table between both collections', () => {
    for (const tone of ['crimson', 'sakura'] as const) {
      const rig = SCENE_LIGHT_RIGS[tone]
      expect(rig.ambient.intensity).toBeGreaterThan(0)
      expect(rig.key.intensity).toBeGreaterThan(0)
      expect(rig.rim.intensity).toBeGreaterThan(0)
      expect(rig.key.position).toHaveLength(3)
      expect(rig.rim.position).toHaveLength(3)
    }
    expect(SCENE_LIGHT_RIGS.crimson).not.toEqual(SCENE_LIGHT_RIGS.sakura)
  })

  it('keeps every effect a small, transient banner detail tied to its collection', () => {
    expect(SAMURAI_PARTICLES.map((layer) => layer.id)).toEqual(['embers', 'edge-embers'])
    expect(SAMURAI_SWEEPS.map((layer) => layer.id)).toEqual(['blade-glint', 'edge-sheen'])
    expect(SAMURAI_PARTICLES.every((layer) => layer.drift === 'rise')).toBe(true)
    expect(SAKURA_PARTICLES.map((layer) => layer.shape)).toEqual([
      'petal',
      'heart',
      'spark',
      'cloud',
    ])
    expect(SAKURA_SWEEPS.map((layer) => layer.id)).toEqual(['liquid-highlight', 'ribbon'])
    expect(SCENE_LAYERS.crimson.particles).toBe(SAMURAI_PARTICLES)
    expect(SCENE_LAYERS.sakura.sweeps).toBe(SAKURA_SWEEPS)

    // Restrained: bounded particle counts, sub-1 opacity and coordinates inside the banner.
    for (const layer of [...SAMURAI_PARTICLES, ...SAKURA_PARTICLES]) {
      expect(layer.count).toBeLessThanOrEqual(30)
      expect(layer.opacity).toBeGreaterThan(0)
      expect(layer.opacity).toBeLessThanOrEqual(0.7)
      expect(layer.speed).toBeLessThan(0.5)
      expect(layer.region.x0).toBeGreaterThanOrEqual(0)
      expect(layer.region.x1).toBeLessThanOrEqual(1)
      expect(layer.region.y0).toBeGreaterThanOrEqual(0)
      expect(layer.region.y1).toBeLessThanOrEqual(1)
      expect(layer.region.x0).toBeLessThan(layer.region.x1)
      expect(layer.region.y0).toBeLessThan(layer.region.y1)
    }
    for (const sweep of [...SAMURAI_SWEEPS, ...SAKURA_SWEEPS]) {
      expect(sweep.opacity).toBeLessThanOrEqual(0.7)
      expect(sweep.duration).toBeLessThan(sweep.period)
      for (const point of [sweep.from, sweep.to]) {
        expect(point[0]).toBeGreaterThanOrEqual(0)
        expect(point[0]).toBeLessThanOrEqual(1)
        expect(point[1]).toBeGreaterThanOrEqual(0)
        expect(point[1]).toBeLessThanOrEqual(1)
      }
      // A sweep is a brief transit, not a permanent overlay.
      expect(sweep.duration / sweep.period).toBeLessThan(0.5)
    }
  })

  it('starts from a neutral pointer that only pulses on enter', () => {
    const pointer = createScenePointer()
    expect(pointer).toEqual({ x: 0.5, y: 0.5, hover: false, pulses: 0 })
    expect(createScenePointer()).not.toBe(pointer)
  })

  it('reports no WebGL outside a browser instead of throwing', () => {
    expect(detectWebgl()).toBe(false)
  })
})

describe('scene disposal and metrics (P09.04)', () => {
  it('disposes every geometry, material and texture below a root and reports the counts', () => {
    const texture = new THREE.Texture()
    const material = new THREE.MeshBasicMaterial()
    material.map = texture
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const root = new THREE.Group()
    const mesh = new THREE.Mesh(geometry, material)
    const child = new THREE.Group()
    child.add(new THREE.Points(new THREE.BufferGeometry(), material))
    root.add(mesh, child)

    const geometrySpy = vi.spyOn(geometry, 'dispose')
    const childGeometrySpy = vi.spyOn((child.children[0] as THREE.Points).geometry, 'dispose')
    const materialSpy = vi.spyOn(material, 'dispose')
    const textureSpy = vi.spyOn(texture, 'dispose')

    const counts = disposeSceneContents(root)

    // One shared material/texture used by two nodes is only counted and disposed once.
    expect(counts).toEqual({ geometries: 2, materials: 1, textures: 1 })
    expect(geometrySpy).toHaveBeenCalledTimes(1)
    expect(childGeometrySpy).toHaveBeenCalledTimes(1)
    expect(materialSpy).toHaveBeenCalledTimes(1)
    expect(textureSpy).toHaveBeenCalledTimes(1)
    // Children are detached so the scene graph holds nothing after cleanup.
    expect(root.children).toHaveLength(0)

    // Safe to call again: nothing left to dispose, counts stay zero.
    expect(disposeSceneContents(root)).toEqual({ geometries: 0, materials: 0, textures: 0 })
    expect(materialSpy).toHaveBeenCalledTimes(1)
  })

  it('handles multi-material meshes, empty roots and missing materials', () => {
    const first = new THREE.MeshBasicMaterial()
    const second = new THREE.MeshBasicMaterial()
    const firstMap = new THREE.Texture()
    first.map = firstMap
    const root = new THREE.Group()
    root.add(
      new THREE.Mesh(new THREE.PlaneGeometry(1, 1), [first, second]),
      new THREE.Sprite(new THREE.SpriteMaterial()),
      new THREE.Object3D(),
    )
    // The plane mesh and the sprite's shared internal geometry are both released.
    expect(disposeSceneContents(root)).toEqual({ geometries: 2, materials: 3, textures: 1 })
    expect(disposeSceneContents(new THREE.Group())).toEqual({
      geometries: 0,
      materials: 0,
      textures: 0,
    })
  })

  it('disposes a single material together with the textures it references', () => {
    const material = new THREE.MeshBasicMaterial()
    const map = new THREE.Texture()
    material.map = map
    const materialSpy = vi.spyOn(material, 'dispose')
    const mapSpy = vi.spyOn(map, 'dispose')
    disposeMaterial(material)
    expect(materialSpy).toHaveBeenCalledTimes(1)
    expect(mapSpy).toHaveBeenCalledTimes(1)
    // Nullish input is ignored.
    expect(() => disposeMaterial(null)).not.toThrow()
    expect(() => disposeMaterial(undefined)).not.toThrow()
  })

  it('disposes every resource a mounted scene registered, shared ones only once', () => {
    const registry = createSceneResourceRegistry()
    const sharedTexture = new THREE.Texture()
    const geometry = new THREE.BufferGeometry()
    const glint = new THREE.MeshStandardMaterial({ map: sharedTexture, emissiveMap: sharedTexture })
    const points = new THREE.PointsMaterial({ map: sharedTexture })
    const plane = new THREE.PlaneGeometry(1, 1)

    const textureSpy = vi.spyOn(sharedTexture, 'dispose')
    const geometrySpy = vi.spyOn(geometry, 'dispose')
    const planeSpy = vi.spyOn(plane, 'dispose')
    const glintSpy = vi.spyOn(glint, 'dispose')
    const pointsSpy = vi.spyOn(points, 'dispose')

    // Two layers register: one shares the texture through its material and its map prop.
    registry.track({ geometry, material: points, texture: sharedTexture })
    registry.track({ geometry: plane, material: glint, texture: sharedTexture })

    expect(registry.disposeAll()).toEqual({ geometries: 2, materials: 2, textures: 1 })
    expect(textureSpy).toHaveBeenCalledTimes(1)
    expect(geometrySpy).toHaveBeenCalledTimes(1)
    expect(planeSpy).toHaveBeenCalledTimes(1)
    expect(glintSpy).toHaveBeenCalledTimes(1)
    expect(pointsSpy).toHaveBeenCalledTimes(1)

    // A second pass has nothing left to release, and the registry can be reused.
    expect(registry.disposeAll()).toEqual({ geometries: 0, materials: 0, textures: 0 })
    expect(textureSpy).toHaveBeenCalledTimes(1)
    registry.track({ material: [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()] })
    expect(registry.disposeAll()).toEqual({ geometries: 0, materials: 2, textures: 0 })
  })

  it('tracks created and disposed canvases without going negative', () => {
    resetSceneMetrics()
    expect(sceneMetrics()).toMatchObject({
      canvasesCreated: 0,
      canvasesDisposed: 0,
      activeCanvases: 0,
      contextsLost: 0,
      contextsRestored: 0,
    })
    recordCanvasCreated()
    recordCanvasCreated()
    expect(sceneMetrics()).toMatchObject({ canvasesCreated: 2, activeCanvases: 2 })
    recordCanvasDisposed()
    recordCanvasDisposed()
    recordCanvasDisposed()
    expect(sceneMetrics()).toMatchObject({
      canvasesCreated: 2,
      canvasesDisposed: 3,
      activeCanvases: 0,
    })
    // Returned snapshots are copies, not the live counter object.
    const snapshot = sceneMetrics()
    recordCanvasCreated()
    expect(snapshot.activeCanvases).toBe(0)
    expect(sceneMetrics().activeCanvases).toBe(1)
    resetSceneMetrics()
  })

  it('accumulates context-loss and GPU disposal counters', () => {
    resetSceneMetrics()
    recordContextLost()
    recordContextRestored()
    recordSceneDisposal({ geometries: 3, materials: 4, textures: 6 })
    recordSceneDisposal({ geometries: 1, materials: 2, textures: 2 })
    expect(sceneMetrics()).toMatchObject({
      contextsLost: 1,
      contextsRestored: 1,
      geometriesDisposed: 4,
      materialsDisposed: 6,
      texturesDisposed: 8,
    })
    resetSceneMetrics()
    expect(sceneMetrics()).toEqual({
      canvasesCreated: 0,
      canvasesDisposed: 0,
      activeCanvases: 0,
      contextsLost: 0,
      contextsRestored: 0,
      geometriesDisposed: 0,
      materialsDisposed: 0,
      texturesDisposed: 0,
    })
  })
})
