'use client'

import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import { createGlintBarTexture, type ScenePointer } from './kit'
import { useSceneResources } from './resources'

export interface SweepSpec {
  readonly id: string
  readonly color: string
  /** Highlight bar size in CSS pixels. */
  readonly width: number
  readonly height: number
  /** Tilt in radians (positive rises to the right, like the katana blade). */
  readonly angle: number
  /** Start and end of the sweep path in normalised cover coordinates (0..1). */
  readonly from: readonly [number, number]
  readonly to: readonly [number, number]
  /** Seconds between automatic sweeps. */
  readonly period: number
  /** Seconds one sweep takes. */
  readonly duration: number
  readonly opacity: number
  readonly additive: boolean
}

export interface GlintSweepProps {
  readonly spec: SweepSpec
  readonly pointer: RefObject<ScenePointer>
  readonly seed?: number
}

/**
 * A single transient highlight: the Crimson blade glint, or the Sakura
 * liquid highlight / ribbon. At rest it sweeps once per period with a fade
 * in and out; while the cover is hovered it follows the pointer along its
 * path instead, so the banner answers the cursor without ever leaving it.
 */
export function GlintSweep({ spec, pointer, seed = 0 }: GlintSweepProps) {
  const width = useThree((state) => state.size.width)
  const height = useThree((state) => state.size.height)
  const meshRef = useRef<THREE.Mesh>(null)
  const resources = useSceneResources()
  const texture = useMemo(() => createGlintBarTexture(), [])
  const geometry = useMemo(() => new THREE.PlaneGeometry(1, 1), [])
  // Lit standard material: the shared light rig (SceneLighting) colours the
  // glint, and the same procedural bar is its map and emissive map.
  const material = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map: texture,
        emissiveMap: texture,
        color: spec.color,
        emissive: spec.color,
        emissiveIntensity: 1.15,
        roughness: 0.55,
        metalness: 0.15,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: spec.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        toneMapped: false,
      }),
    // The colour/blending values are fixed per sweep spec; the map is the procedural bar.
    [texture, spec.color, spec.additive],
  )
  const clock = useRef(0)

  // Register what this sweep created; the scene disposes the whole set together.
  useEffect(() => {
    resources?.track({ geometry, material, texture })
  }, [resources, geometry, material, texture])

  useFrame((_state, delta) => {
    const mesh = meshRef.current
    if (!mesh) return
    clock.current += Math.min(delta, 0.05)
    const time = clock.current
    const hovered = pointer.current.hover

    let progress: number
    let opacity: number
    if (hovered) {
      // Follow the pointer's horizontal position, clamped to the sweep path.
      const raw = (pointer.current.x - spec.from[0]) / (spec.to[0] - spec.from[0])
      progress = Math.min(1.08, Math.max(-0.08, raw))
      opacity = spec.opacity * (0.55 + 0.25 * Math.sin(time * 2.4))
    } else {
      const cycle = (time + seed * 1.31) % spec.period
      if (cycle >= spec.duration) {
        material.opacity = 0
        mesh.visible = false
        return
      }
      progress = cycle / spec.duration
      opacity = spec.opacity * Math.sin(Math.PI * progress)
    }

    const nx = spec.from[0] + (spec.to[0] - spec.from[0]) * progress
    const ny = spec.from[1] + (spec.to[1] - spec.from[1]) * progress
    mesh.visible = true
    mesh.position.set((nx - 0.5) * width, (0.5 - ny) * height, 0)
    mesh.rotation.z = spec.angle
    mesh.scale.set(spec.width, spec.height, 1)
    material.opacity = Math.max(0, opacity)
  })

  return (
    <mesh
      ref={meshRef}
      geometry={geometry}
      material={material}
      frustumCulled={false}
      visible={false}
    />
  )
}
