'use client'

import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useAppearanceStore } from '@/stores/appearance'

/**
 * Connects the appearance store to device storage after hydration (Phase 04,
 * P04.03). The inline boot script has already set the theme on <html> before
 * first paint; this effect only brings the React state in line with it.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const hydrate = useAppearanceStore((state) => state.hydrate)

  useEffect(() => {
    hydrate()
  }, [hydrate])

  return <>{children}</>
}
