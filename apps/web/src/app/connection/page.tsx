import type { Metadata } from 'next'
import { ConnectionRoute } from '@/components/status/ConnectionRoute'

export const metadata: Metadata = {
  title: 'Connection interrupted',
}

/**
 * Screen 50 - the connection boundary as a route. The root RealtimeBoundary
 * renders this same screen when the realtime service connection fails; this
 * route also lets the boundary be opened directly (visual reference 50).
 */
export default function ConnectionPage() {
  return <ConnectionRoute />
}
