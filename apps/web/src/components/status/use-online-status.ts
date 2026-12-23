'use client'

import { useEffect, useState } from 'react'

/**
 * Browser connectivity as reported by `navigator.onLine`, kept in sync with
 * the `online` / `offline` window events (Phase 04, P04.04).
 *
 * Returns `null` until after mount so server HTML and the first client render
 * always agree; callers treat `null` as "assume online" and only switch to the
 * offline state once the browser has confirmed it.
 */
export function useOnlineStatus(): boolean | null {
  const [online, setOnline] = useState<boolean | null>(null)

  useEffect(() => {
    const update = () => setOnline(window.navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  return online
}
