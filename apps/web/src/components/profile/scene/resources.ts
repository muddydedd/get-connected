import { createContext, useContext } from 'react'
import type * as THREE from 'three'

/**
 * Per-scene resource registry (P09.04).
 *
 * React Three Fiber detaches a scene group's children before React runs the
 * scene's own effect cleanup, so a traverse at cleanup time would find an
 * empty group. Instead each layer registers the geometry, material and
 * texture it creates while the scene is mounted, and the scene releases the
 * whole set through `disposeAll()` when it unmounts, reporting the counts to
 * the scene metrics.
 */
export interface SceneResourceRegistry {
  /** Registers resources; duplicates (a shared texture) are only counted once. */
  track(resources: {
    geometry?: THREE.BufferGeometry | null
    material?: THREE.Material | THREE.Material[] | null
    texture?: THREE.Texture | null
  }): void
  /** Disposes everything registered so far, empties the registry and reports what was released. */
  disposeAll(): { geometries: number; materials: number; textures: number }
}

function collectTextures(material: THREE.Material, textures: Set<THREE.Texture>): void {
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value instanceof Object && (value as { isTexture?: boolean }).isTexture) {
      textures.add(value as THREE.Texture)
    }
  }
}

export function createSceneResourceRegistry(): SceneResourceRegistry {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  const textures = new Set<THREE.Texture>()
  return {
    track({ geometry, material, texture }) {
      if (geometry) geometries.add(geometry)
      if (material) {
        for (const item of Array.isArray(material) ? material : [material]) {
          materials.add(item)
          collectTextures(item, textures)
        }
      }
      if (texture) textures.add(texture)
    },
    disposeAll() {
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      for (const texture of textures) texture.dispose()
      const counts = {
        geometries: geometries.size,
        materials: materials.size,
        textures: textures.size,
      }
      geometries.clear()
      materials.clear()
      textures.clear()
      return counts
    },
  }
}

export const SceneResourcesContext = createContext<SceneResourceRegistry | null>(null)

/** The registry of the scene this layer is mounted in, if any. */
export function useSceneResources(): SceneResourceRegistry | null {
  return useContext(SceneResourcesContext)
}
