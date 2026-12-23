'use client'

import { useEffect } from 'react'
import { PixelIcon } from '@/components/PixelIcon'
import { PublicShell } from '@/components/shell/PublicShell'
import { StatusScreen } from '@/components/status/StatusScreen'
import { Button } from '@/components/ui/Button'

/**
 * Route error boundary (Phase 04, P04.04). Catches render errors inside a
 * route segment and offers a real retry: `reset()` re-renders the segment
 * without discarding the shell.
 */
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // Surface the error for local debugging; the digest (not the message) is
    // what the server log correlates with in production.
    console.error(error)
  }, [error])

  return (
    <PublicShell>
      <StatusScreen
        icon="plugOff"
        title="Something went wrong"
        description="An unexpected error interrupted this page. Try again, or head back home."
        action={
          <>
            <Button
              variant="primary"
              size="lg"
              leadingIcon={<PixelIcon name="retry" size={18} />}
              onClick={() => reset()}
            >
              Try again
            </Button>
            <Button variant="secondary" size="lg" onClick={() => window.location.assign('/')}>
              Back to home
            </Button>
          </>
        }
      />
    </PublicShell>
  )
}
