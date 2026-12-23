'use client'

import { useEffect, useState } from 'react'

/**
 * Ambient surface texture (Phase 05 studio-glass effects).
 *
 * A fixed, non-interactive layer behind the page content: warm paper grain
 * plus two very soft washes and a theme-accent glow that follows the pointer
 * like studio light on a backdrop. It is mounted once in the root layout.
 *
 * The layer is not in the DOM at all until the visitor first moves the
 * pointer, presses a key, scrolls or touches the page. That keeps first paint
 * and the resting reference captures exactly as before (even an opacity-0
 * fixed layer changes how Chromium rasterises the page). Once activated, the
 * layer fades in and the glow position is written to `<html>` as
 * `--ambient-x` / `--ambient-y` (one rAF-throttled update per frame). The
 * texture itself never animates; reduced-motion visitors get the same static
 * grain without the fade.
 */
export function AmbientLayer() {
  const [active, setActive] = useState(false)

  useEffect(() => {
    const root = document.documentElement
    let frame = 0
    let pendingX = -1
    let pendingY = -1
    let started = false

    const flush = () => {
      frame = 0
      if (pendingX < 0) return
      root.style.setProperty('--ambient-x', `${((pendingX / window.innerWidth) * 100).toFixed(1)}%`)
      root.style.setProperty(
        '--ambient-y',
        `${((pendingY / window.innerHeight) * 100).toFixed(1)}%`,
      )
      pendingX = -1
      pendingY = -1
    }

    const activate = () => {
      if (started) return
      started = true
      setActive(true)
    }

    const onPointer = (event: PointerEvent) => {
      activate()
      pendingX = event.clientX
      pendingY = event.clientY
      if (!frame) frame = requestAnimationFrame(flush)
    }
    const onIntent = () => activate()

    window.addEventListener('pointermove', onPointer, { passive: true })
    window.addEventListener('pointerdown', onPointer, { passive: true })
    window.addEventListener('keydown', onIntent)
    window.addEventListener('wheel', onIntent, { passive: true })
    window.addEventListener('scroll', onIntent, { passive: true })

    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onPointer)
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onIntent)
      window.removeEventListener('wheel', onIntent)
      window.removeEventListener('scroll', onIntent)
      delete root.dataset.ambient
      root.style.removeProperty('--ambient-x')
      root.style.removeProperty('--ambient-y')
    }
  }, [])

  // Reveal one frame after the layer mounts so the opacity transition runs.
  useEffect(() => {
    if (!active) return
    const root = document.documentElement
    const frame = requestAnimationFrame(() => {
      root.dataset.ambient = 'on'
    })
    return () => cancelAnimationFrame(frame)
  }, [active])

  if (!active) return null
  return <div className="ambient" aria-hidden="true" />
}
