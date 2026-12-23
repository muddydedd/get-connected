'use client'

import type { ReactNode } from 'react'
import { OfflineScreen } from './OfflineScreen'
import { useOnlineStatus } from './use-online-status'

export interface OfflineBoundaryProps {
  children: ReactNode
  /**
   * Retry handler used instead of the default page reload. Phase 11 passes
   * the room reconnection here for game routes.
   */
  onRetry?: () => void
}

/**
 * Offline boundary (Phase 04, P04.04). Mounted once in the root layout: while
 * the browser reports a connection (or before hydration has checked) the
 * route renders normally; the moment the `offline` event fires, or the page
 * is opened without a connection, the reference 39 offline shell replaces it.
 * When connectivity returns, the offline screen retries.
 */
export function OfflineBoundary({ children, onRetry }: OfflineBoundaryProps) {
  const online = useOnlineStatus()
  if (online === false) return <OfflineScreen onRetry={onRetry} />
  return <>{children}</>
}
