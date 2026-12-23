'use client'

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { ProfileCollection } from '@getconnected/contracts'
import { useProfileStore } from '@/stores/profile'
import { ExclusiveScene } from './ExclusiveScene'
import { createScenePointer, detectWebgl, type ScenePointer } from './kit'
import { resolveSceneMode, sceneForCollection, type SceneSpec } from './registry'
import { useSystemReducedMotion } from './use-reduced-motion'

export interface ExclusiveCoverProps {
  /** The member's stored collection; `null` when the server withheld it (basic profile). */
  readonly collection: ProfileCollection | null
  /** The member's stored effects switch. */
  readonly effectsEnabled: boolean
  /** Visual tone of the acquisition frame (for test hooks only). */
  readonly profileRef: string
}

/**
 * Cover banner of a profile (references 14, 45-47, 52-53; P09.02-P09.04).
 *
 * At rest this is exactly the static cover: the supplied artwork
 * (`sword.png` or `tape.png`) at its reference crop and saturation with the
 * `.tape` scanline overlay. Only when every condition holds (entitled
 * collection, the member left effects on, neither the viewer's stored reduce
 * motion nor the operating system asks for less motion, WebGL available and no
 * context loss) does the live R3F scene mount as a transparent overlay inside
 * this banner. Hovering the cover feeds the scene a pointer position and
 * boosts its motion slightly; it never leaves the banner.
 */
export function ExclusiveCover({ collection, effectsEnabled, profileRef }: ExclusiveCoverProps) {
  const scene: SceneSpec = sceneForCollection(collection)
  const viewerReduceMotion = useProfileStore((state) => state.self?.settings.reduceMotion ?? false)
  const systemReduceMotion = useSystemReducedMotion()
  const [mounted, setMounted] = useState(false)
  const [webglAvailable, setWebglAvailable] = useState(false)
  const [contextLost, setContextLost] = useState(false)
  const pointer = useRef<ScenePointer>(createScenePointer())

  useEffect(() => {
    setWebglAvailable(detectWebgl())
    setMounted(true)
  }, [])

  // A different profile gets a fresh scene attempt even if the previous
  // canvas lost its context.
  useEffect(() => {
    setContextLost(false)
  }, [profileRef, scene.key])

  const mode =
    mounted && collection
      ? resolveSceneMode({
          collection,
          profileEffectsEnabled: effectsEnabled,
          viewerReduceMotion,
          systemReduceMotion,
          webglAvailable,
          contextLost,
        })
      : 'static'

  function track(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    pointer.current.x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    pointer.current.y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  }

  // At rest the cover is painted exactly like the approved renders: the
  // supplied artwork is the background of the `.tape` banner itself and the
  // saturation filter sits on that same element (so the scanline overlay is
  // composited before the filter). Only the live scene splits the artwork into
  // its own layer beneath the canvas.
  const staticStyle =
    mode === 'static' ? { background: `url("${scene.cover}") center / cover` } : undefined

  return (
    <div
      className={`tape profile-cover profile-cover--${scene.slug}`}
      data-cover={scene.slug}
      data-collection={collection ?? 'BASIC'}
      data-scene={mode}
      data-context-lost={contextLost ? 'true' : 'false'}
      style={staticStyle}
      aria-hidden="true"
      onPointerEnter={(event) => {
        pointer.current.hover = true
        pointer.current.pulses += 1
        track(event)
      }}
      onPointerMove={track}
      onPointerLeave={() => {
        pointer.current.hover = false
      }}
      onPointerCancel={() => {
        pointer.current.hover = false
      }}
    >
      {mode === 'live' ? (
        <>
          <div
            className="profile-cover__art"
            style={{ backgroundImage: `url("${scene.cover}")` }}
            data-cover-art={scene.slug}
          />
          <ExclusiveScene
            tone={scene.slug === 'sakura' ? 'sakura' : 'crimson'}
            pointer={pointer}
            onContextLost={() => setContextLost(true)}
          />
        </>
      ) : null}
    </div>
  )
}
