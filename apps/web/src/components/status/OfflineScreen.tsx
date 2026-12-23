'use client'

import { useCallback, useEffect, useState } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { Button } from '@/components/ui/Button'
import { StatusScreen } from './StatusScreen'

export interface OfflineScreenProps {
  /**
   * Called by "Try again" once the browser reports a connection, and when the
   * connection comes back while this screen is open. Defaults to reloading the
   * current page; Phase 11 passes the room reconnect handler instead.
   */
  onRetry?: () => void
}

/**
 * Offline boundary (reference 39, Phase 04 UI04).
 *
 * The visual state always matches the reference. "Try again" is a real
 * control: while the browser reports no connection it leaves the screen in
 * place and announces that the device is still offline; once a connection is
 * available it runs the retry (page reload by default). The `online` event
 * triggers the same retry, which is what the copy promises. Final reconnect
 * routing for rooms is wired in Phase 11.
 */
export function OfflineScreen({ onRetry }: OfflineScreenProps) {
  const [announcement, setAnnouncement] = useState('')

  const reload = useCallback(() => {
    window.location.reload()
  }, [])
  const retry = onRetry ?? reload

  function handleRetry() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setAnnouncement('Still offline. Check your connection and try again.')
      return
    }
    setAnnouncement('')
    retry()
  }

  useEffect(() => {
    function handleOnline() {
      setAnnouncement('')
      retry()
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [retry])

  return (
    <PublicShell>
      <StatusScreen
        icon="wifiOff"
        title="You’re offline"
        description="Check your connection. We’ll try to reconnect you automatically."
        action={
          <Button
            variant="primary"
            size="lg"
            leadingIcon={<PixelIcon name="retry" size={18} />}
            onClick={handleRetry}
          >
            Try again
          </Button>
        }
      />
      <span className="sr-only" role="status">
        {announcement}
      </span>
    </PublicShell>
  )
}
