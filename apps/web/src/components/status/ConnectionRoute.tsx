'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'
import { PublicShell } from '@/components/shell/PublicShell'
import { useConnectionStore } from '@/stores/connection'
import { ConnectionScreen } from './ConnectionScreen'

/**
 * Screen 50 as a route (`/connection`): the service-failure boundary opened
 * directly. It mirrors the boundary the root layout swaps in when the
 * realtime connection fails, and its "Reconnect" button drives the same
 * connection provider. Once a manual retry succeeds the visitor is returned
 * to the home route; a failed retry keeps the screen and stops the spinner.
 */
export function ConnectionRoute() {
  const router = useRouter()
  const status = useConnectionStore((state) => state.status)
  const attempting = useConnectionStore((state) => state.attempting)
  const reconnectNow = useConnectionStore((state) => state.reconnectNow)

  useEffect(() => {
    if (status === 'connected') router.replace('/')
  }, [status, router])

  return (
    <PublicShell>
      <ConnectionScreen
        onReconnect={reconnectNow}
        reconnecting={attempting || status === 'connecting'}
      />
    </PublicShell>
  )
}
