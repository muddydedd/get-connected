'use client'

import { SCENE_LIGHT_RIGS, type SceneTone } from './kit'

/**
 * Shared light rig (P09.04). Both exclusive scenes mount this one component
 * so the ambient, key and rim lights come from a single table
 * (`SCENE_LIGHT_RIGS`); a scene only chooses its tone.
 */
export function SceneLighting({ tone }: { tone: SceneTone }) {
  const rig = SCENE_LIGHT_RIGS[tone]
  return (
    <>
      <ambientLight color={rig.ambient.color} intensity={rig.ambient.intensity} />
      <directionalLight
        color={rig.key.color}
        intensity={rig.key.intensity}
        position={rig.key.position}
      />
      <pointLight
        color={rig.rim.color}
        intensity={rig.rim.intensity}
        position={rig.rim.position}
        distance={14}
        decay={1.4}
      />
    </>
  )
}
