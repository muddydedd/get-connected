'use client'

import { useEffect, useMemo, type RefObject } from 'react'
import { SCENE_LAYERS } from './collections'
import { GlintSweep } from './GlintSweep'
import type { ScenePointer } from './kit'
import { recordSceneDisposal } from './metrics'
import { ParticleField } from './ParticleField'
import { SceneResourcesContext, createSceneResourceRegistry } from './resources'
import { SceneLighting } from './SceneLighting'

/**
 * Crimson Samurai scene (P09.03, P09.04). Loaded lazily - only when a
 * Crimson Samurai profile is on screen with effects on and motion allowed.
 *
 * Layers come from `SCENE_LAYERS.crimson`: restrained rising embers, one
 * blade glint and a faint red edge sheen, all inside the cover banner. The
 * katana artwork itself is the untouched `sword.png` underneath.
 */
export default function SamuraiScene({ pointer }: { pointer: RefObject<ScenePointer> }) {
  const layers = SCENE_LAYERS.crimson

  // One registry per mounted scene: every layer registers the geometry, material
  // and texture it creates, and this cleanup releases the whole set and reports
  // the counts to the scene metrics (measured by the cleanup test).
  const resources = useMemo(() => createSceneResourceRegistry(), [])
  useEffect(
    () => () => {
      recordSceneDisposal(resources.disposeAll())
    },
    [resources],
  )

  return (
    <group name="crimson-samurai-scene">
      <SceneResourcesContext.Provider value={resources}>
        <SceneLighting tone="crimson" />
        {layers.particles.map((spec, index) => (
          <ParticleField
            key={spec.id}
            spec={spec}
            pointer={pointer}
            seed={101 + index * 17}
            hoverBoost={1.3}
          />
        ))}
        {layers.sweeps.map((spec, index) => (
          <GlintSweep key={spec.id} spec={spec} pointer={pointer} seed={index + 1} />
        ))}
      </SceneResourcesContext.Provider>
    </group>
  )
}
