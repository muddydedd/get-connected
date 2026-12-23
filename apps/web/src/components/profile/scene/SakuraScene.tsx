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
 * Sakura Cassette scene (P09.02, P09.04). Loaded lazily - only when a Sakura
 * Cassette profile is on screen with effects on and motion allowed.
 *
 * Layers come from `SCENE_LAYERS.sakura`: a wide liquid highlight, a thin
 * ribbon, falling petals, a few rising hearts, twinkling sparkles and soft
 * cloud puffs. All are low-opacity, transient details inside the cover; the
 * getconnected cassette artwork (`tape.png`) stays untouched underneath and
 * the character is never redrawn or joined by large floating art.
 */
export default function SakuraScene({ pointer }: { pointer: RefObject<ScenePointer> }) {
  const layers = SCENE_LAYERS.sakura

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
    <group name="sakura-cassette-scene">
      <SceneResourcesContext.Provider value={resources}>
        <SceneLighting tone="sakura" />
        {layers.particles.map((spec, index) => (
          <ParticleField
            key={spec.id}
            spec={spec}
            pointer={pointer}
            seed={211 + index * 23}
            hoverBoost={spec.drift === 'twinkle' ? 1.9 : 1.35}
          />
        ))}
        {layers.sweeps.map((spec, index) => (
          <GlintSweep key={spec.id} spec={spec} pointer={pointer} seed={index + 1} />
        ))}
      </SceneResourcesContext.Provider>
    </group>
  )
}
