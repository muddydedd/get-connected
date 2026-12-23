'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { PixelStar } from './PixelStar'
import type { LiquidHeroScene } from './hero-liquid'

/** Stars placed inside the 295 x 192 plate around the glass bubbles (reference 01). */
const PLATE_STARS = [
  { size: 12, left: '9%', top: '63%', color: '#88525c' },
  { size: 15, left: '81%', top: '27%', color: '#cc8f99' },
  { size: 7, left: '24%', top: '13%', color: '#c4b6a7' },
] as const

/** True when the browser can create a WebGL context at all. */
function supportsWebGl(): boolean {
  try {
    const probe = document.createElement('canvas')
    return Boolean(probe.getContext('webgl2') ?? probe.getContext('webgl'))
  } catch {
    return false
  }
}

/** Current theme accent (rose in Crimson Night, ink in Pure White, ...). */
function readAccent(): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
  return value || '#e5949e'
}

/** Data-saver or slow connections count as resource pressure: stay on the static motif. */
function prefersLiteData(): boolean {
  return (
    (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true
  )
}

/** Reduced motion, data saving or no WebGL: never start the liquid layer. */
function mayStartLiquid(): boolean {
  if (typeof window === 'undefined') return false
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  if (document.documentElement.dataset.motion === 'off') return false
  if (prefersLiteData()) return false
  return supportsWebGl()
}

/**
 * Landing hero motif (Phase 05, P05.02/P05.03).
 *
 * The resting motif is the supplied `hero.png` at 169 CSS px inside the
 * 295 x 192 plate with its three stars, screen blend and grade - the static
 * fallback. Nothing else exists in the DOM until the visitor interacts with
 * the plate.
 *
 * On the first pointer interaction the component lazy-loads `hero-liquid`
 * (a dynamic import, so Three.js is its own chunk that is never part of the
 * first-paint bundle), creates a transparent canvas over the motif and starts
 * a slow liquid ripple that follows the pointer. The layer is bound to the
 * plate, capped at 1.5x pixel ratio and one draw call, paced to ~30 fps and
 * stops completely once the ripple has faded out. It pauses while the tab is
 * hidden and is disposed on unmount; if WebGL is missing, the context is lost
 * or the import fails, the canvas is removed and the static motif simply
 * stays. Text, navigation and the call to action never depend on the canvas.
 */
export function HeroMotif() {
  const plateRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sceneRef = useRef<LiquidHeroScene | null>(null)
  const activeRef = useRef(false)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const [mounted, setMounted] = useState(false)
  const [live, setLive] = useState(false)

  useEffect(() => {
    if (!mounted) return
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    let scene: LiquidHeroScene | null = null

    void import('./hero-liquid')
      .then(({ createLiquidHero }) =>
        createLiquidHero(canvas, {
          imageUrl: '/art/hero.png',
          accent: readAccent(),
          onLost: () => {
            if (cancelled) return
            sceneRef.current = null
            setMounted(false)
            setLive(false)
          },
        }),
      )
      .then((created) => {
        if (cancelled) {
          created.dispose()
          return
        }
        scene = created
        sceneRef.current = created
        created.setTheme(readAccent())
        created.setPaused(document.hidden)
        const first = pointerRef.current
        if (first) created.setPointer(first.x, first.y)
        if (activeRef.current) created.setActive(true)
        setLive(true)
      })
      .catch(() => {
        if (!cancelled) {
          setMounted(false)
          setLive(false)
        }
      })

    // Theme changes retint the sheen; the theme store writes <html data-theme>.
    const themeObserver = new MutationObserver(() => sceneRef.current?.setTheme(readAccent()))
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })

    return () => {
      cancelled = true
      themeObserver.disconnect()
      scene?.dispose()
      scene = null
      sceneRef.current = null
    }
  }, [mounted])

  // Pause while the tab is hidden (the scene stays loaded for the next visit).
  useEffect(() => {
    if (!live) return
    const onVisibility = () => sceneRef.current?.setPaused(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [live])

  const updatePointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const plate = plateRef.current
    if (!plate) return
    const rect = plate.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const point = {
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    }
    pointerRef.current = point
    sceneRef.current?.setPointer(point.x, point.y)
  }, [])

  const activate = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      activeRef.current = true
      updatePointer(event)
      if (sceneRef.current) {
        sceneRef.current.setActive(true)
        return
      }
      // First interaction: decide once whether the liquid layer may run.
      if (!mounted && mayStartLiquid()) setMounted(true)
    },
    [mounted, updatePointer],
  )

  const deactivate = useCallback(() => {
    activeRef.current = false
    sceneRef.current?.setActive(false)
  }, [])

  return (
    <div
      ref={plateRef}
      className="plate hero__plate"
      data-liquid={live ? 'live' : 'static'}
      onPointerEnter={activate}
      onPointerDown={activate}
      onPointerMove={updatePointer}
      onPointerLeave={deactivate}
      onPointerCancel={deactivate}
    >
      {/* Static resting motif and permanent fallback: the reference `.art`
          (hero.png at 169px, cover, screen blend, grade and soft mask) drawn
          exactly like reference 01. Decorative, so it carries no text. */}
      <div className="art hero__art" aria-hidden="true" />
      {PLATE_STARS.map((star) => (
        <PixelStar key={`${star.left}-${star.top}`} {...star} />
      ))}
      {mounted ? (
        <canvas
          ref={canvasRef}
          className="hero-liquid"
          width={295}
          height={192}
          aria-hidden="true"
        />
      ) : null}
    </div>
  )
}
