'use client'

import { Canvas } from '@react-three/fiber'
import dynamic from 'next/dynamic'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { SceneTone } from './kit'
import type { ScenePointer } from './kit'
import {
  recordCanvasCreated,
  recordCanvasDisposed,
  recordContextLost,
  recordContextRestored,
} from './metrics'

// Only the active collection's scene is ever requested: each is its own
// lazy chunk, so a Crimson Samurai profile never downloads the Sakura scene
// and the other way round.
const SamuraiScene = dynamic(() => import('./SamuraiScene'), { ssr: false, loading: () => null })
const SakuraScene = dynamic(() => import('./SakuraScene'), { ssr: false, loading: () => null })

export interface ExclusiveSceneProps {
  readonly tone: SceneTone
  readonly pointer: RefObject<ScenePointer>
  /** Called once when the WebGL context is lost; the cover then stays static. */
  readonly onContextLost: () => void
}

/**
 * WebGL host for one live profile cover (P09.04).
 *
 * A single small transparent canvas sits exactly over the cover banner
 * (`position:absolute; inset:0`), ignores pointer input (hover is tracked on
 * the cover element itself) and never renders outside the banner. One canvas
 * serves one profile: cards and lists use the lightweight CSS preview
 * instead (see `ProfileScenePreview`), so there is never a canvas per
 * participant.
 *
 * Context loss: `webglcontextlost` is intercepted, the host reports it to the
 * cover and the canvas unmounts in favour of the static cover art; if the
 * scene mounts again later (context restored) the counters record both.
 * React Three Fiber forces a context loss of its own when it tears the canvas
 * down, so the loss is only counted when this host is still mounted once the
 * browser has finished the dispatch (a microtask later); a teardown loss is
 * ignored.
 */
export function ExclusiveScene({ tone, pointer, onContextLost }: ExclusiveSceneProps) {
  const mounted = useRef(true)

  // Layout effect on purpose: its cleanup runs synchronously while the canvas is
  // torn down, before the microtask below can observe the mounted flag.
  useLayoutEffect(() => {
    mounted.current = true
    recordCanvasCreated()
    return () => {
      mounted.current = false
      recordCanvasDisposed()
    }
  }, [])

  return (
    <Canvas
      className="profile-cover__canvas"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      orthographic
      flat
      dpr={[1, 1.5]}
      camera={{ position: [0, 0, 10], zoom: 1, near: 0.1, far: 60 }}
      gl={{
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'low-power',
        preserveDrawingBuffer: false,
      }}
      fallback={null}
      aria-hidden="true"
      onCreated={(state) => {
        const canvas = state.gl.domElement
        canvas.style.pointerEvents = 'none'
        canvas.setAttribute('aria-hidden', 'true')
        canvas.dataset.sceneCanvas = tone
        const handleLost = (event: Event) => {
          // Always signal that a restore is possible; only a loss that happens
          // while the scene is still mounted is a real loss to fall back from.
          event.preventDefault()
          queueMicrotask(() => {
            if (!mounted.current) return
            recordContextLost()
            onContextLost()
          })
        }
        const handleRestored = () => {
          recordContextRestored()
        }
        canvas.addEventListener('webglcontextlost', handleLost, false)
        canvas.addEventListener('webglcontextrestored', handleRestored, false)
      }}
    >
      {tone === 'sakura' ? <SakuraScene pointer={pointer} /> : <SamuraiScene pointer={pointer} />}
    </Canvas>
  )
}
