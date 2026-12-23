'use client'

import { usePathname } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'
import { PublicShell } from '@/components/shell/PublicShell'
import { useConnectionStore } from '@/stores/connection'
import { ConnectionScreen } from './ConnectionScreen'

/**
 * Service-failure boundary (Phase 11, UI11; reference 50).
 *
 * Sits inside the device-offline boundary (39) in the root layout, so the two
 * failure states stay distinct:
 *
 *   - 39 "You're offline"      -> the device reports no network at all;
 *   - 50 "Connection interrupted" -> the device is online but the realtime
 *     service connection failed (`status === 'unavailable'`, i.e. after
 *     `SOCKET_LIMITS.attemptsBeforeUnavailable` consecutive failed attempts).
 *
 * The connection provider is started here, once for the whole app. Short
 * drops stay on the current page with the stale-state pill and dimmed live
 * values; only a sustained failure swaps in the boundary. The route content
 * is kept mounted (hidden, not unmounted) while the boundary is shown so draft
 * text typed into any form stays in memory and returns after Reconnect.
 *
 * `/offline` and `/connection` render their status screen themselves and do
 * not auto-start the provider.
 */
const EXEMPT_ROUTES = new Set(['/offline', '/connection'])

export function RealtimeBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const status = useConnectionStore((state) => state.status)
  const start = useConnectionStore((state) => state.start)
  const reconnectNow = useConnectionStore((state) => state.reconnectNow)
  const attempting = useConnectionStore((state) => state.attempting)
  const exempt = EXEMPT_ROUTES.has(pathname ?? '')

  useEffect(() => {
    if (!exempt) start()
  }, [exempt, start])

  const unavailable = status === 'unavailable' && !exempt

  useEffect(() => {
    if (unavailable) window.scrollTo(0, 0)
  }, [unavailable])

  return (
    <>
      <div
        className={unavailable ? 'realtime-children realtime-children--away' : 'realtime-children'}
        data-realtime-hidden={unavailable ? 'true' : undefined}
      >
        {children}
      </div>
      {unavailable ? (
        <>
          <PublicShell>
            <ConnectionScreen onReconnect={reconnectNow} reconnecting={attempting} />
          </PublicShell>
          <span className="sr-only" role="status">
            Connection interrupted. We couldn’t reach the service. Reconnect to try again.
          </span>
        </>
      ) : null}
      {status === 'reconnecting' && !exempt ? (
        <div className="conn-pill" role="status" aria-live="polite">
          Reconnecting…
        </div>
      ) : null}
    </>
  )
}
