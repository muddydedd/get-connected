'use client'

import { useEffect, useState } from 'react'

/**
 * Tracks the operating system's `prefers-reduced-motion: reduce` setting.
 * Starts as `false` on the server and during the first client render (so the
 * hydrated markup matches), then follows the media query live.
 */
export function useSystemReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  return reduced
}
