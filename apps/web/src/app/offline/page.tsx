import type { Metadata } from 'next'
import { OfflineScreen } from '@/components/status/OfflineScreen'

export const metadata: Metadata = {
  title: 'You’re offline',
}

/**
 * Screen 39 — the offline boundary as a route. The root OfflineBoundary
 * switches any page to this same screen when the browser loses its
 * connection; this route also lets the boundary be opened directly.
 */
export default function OfflinePage() {
  return <OfflineScreen />
}
