'use client'

import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import {
  SeededRandom,
  createSpriteTexture,
  particlePosition,
  type ParticleSpec,
  type ScenePointer,
} from './kit'
import { useSceneResources } from './resources'

export interface ParticleFieldProps {
  readonly spec: ParticleSpec
  readonly pointer: RefObject<ScenePointer>
  /** Stable seed so the layout never changes between renders. */
  readonly seed: number
  /** Speed / opacity multiplier while a pointer hovers the cover. */
  readonly hoverBoost?: number
}

/**
 * One particle layer of a profile scene (P09.02/P09.03).
 *
 * All particles of a layer share one procedural sprite texture, one
 * BufferGeometry and one PointsMaterial. Motion is driven by the pure
 * `particlePosition` helper on the banner clock, so it is restrained,
 * bounded to the cover (never floating outside the banner) and speeds up
 * slightly while the cover is hovered.
 */
export function ParticleField({ spec, pointer, seed, hoverBoost = 1.35 }: ParticleFieldProps) {
  const size = useThree((state) => state.size)
  const dpr = useThree((state) => state.viewport.dpr)
  const resources = useSceneResources()
  const texture = useMemo(() => createSpriteTexture(spec.shape), [spec.shape])
  const elapsed = useRef(0)

  const layout = useMemo(() => {
    const random = new SeededRandom(seed)
    return Array.from({ length: spec.count }, () => ({
      startU: random.next(),
      startV: random.next(),
      phase: random.next(),
      swayPhase: random.next(),
    }))
  }, [seed, spec.count])

  const positions = useMemo(() => new Float32Array(spec.count * 3), [spec.count])
  const geometry = useMemo(() => {
    const buffer = new THREE.BufferGeometry()
    buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    return buffer
  }, [positions])
  const material = useMemo(
    () =>
      new THREE.PointsMaterial({
        map: texture,
        color: spec.color,
        size: spec.size * dpr,
        sizeAttenuation: false,
        transparent: true,
        opacity: spec.opacity,
        depthWrite: false,
        depthTest: false,
        blending: spec.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        toneMapped: false,
      }),
    // The colour/opacity/blending values are fixed per layer spec; the map is the layer texture.
    [texture, spec.color, spec.additive],
  )

  // Register what this layer created; the scene disposes the whole set together.
  useEffect(() => {
    resources?.track({ geometry, material, texture })
  }, [resources, geometry, material, texture])

  useFrame((_state, delta) => {
    const hovered = pointer.current.hover
    elapsed.current += Math.min(delta, 0.05) * (hovered ? hoverBoost : 1)
    const width = size.width
    const height = size.height
    const { region } = spec
    let index = 0
    for (const particle of layout) {
      const { u, v, hidden } = particlePosition(
        spec,
        particle.startU,
        particle.startV,
        particle.phase,
        particle.swayPhase,
        elapsed.current,
      )
      if (hidden) {
        // Parked far outside the banner; frustum culling is off, so it is
        // simply not drawn anywhere visible.
        positions[index] = 100000
        positions[index + 1] = 100000
      } else {
        const nx = region.x0 + u * (region.x1 - region.x0)
        const ny = region.y0 + v * (region.y1 - region.y0)
        positions[index] = (nx - 0.5) * width
        positions[index + 1] = (0.5 - ny) * height
      }
      positions[index + 2] = 0
      index += 3
    }
    const attribute = geometry.getAttribute('position') as THREE.BufferAttribute | undefined
    if (attribute) attribute.needsUpdate = true
    material.size = spec.size * dpr
    material.opacity = spec.opacity * (hovered ? 1.15 : 1)
  })

  return <points geometry={geometry} material={material} frustumCulled={false} />
}
