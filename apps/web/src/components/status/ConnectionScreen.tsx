'use client'

import { PixelIcon } from '@/components/PixelIcon'
import { Button } from '@/components/ui/Button'
import { StatusScreen } from './StatusScreen'

export interface ConnectionScreenProps {
  /**
   * Retry handler for "Reconnect". Phase 11 passes the room reconnection
   * request here; until then the screen is a complete, honest shell whose
   * button only reports when no handler is connected.
   */
  onReconnect?: () => void
  /** Shows the busy state while a reconnection attempt is in flight. */
  reconnecting?: boolean
}

/**
 * Connection-error shell (reference 50, Phase 04 UI04). It is a drop-in body
 * for a failed room connection: the caller owns the shell (public or game)
 * and supplies the reconnect behaviour in Phase 11. The copy and glyphs match
 * the reference; no automatic retry loop is started here.
 */
export function ConnectionScreen({ onReconnect, reconnecting = false }: ConnectionScreenProps) {
  return (
    <StatusScreen
      icon="plugOff"
      title="Connection interrupted"
      description="We couldn’t reach the room. Retry to reconnect with your group."
      action={
        <Button
          variant="primary"
          size="lg"
          leadingIcon={<PixelIcon name="retry" size={18} />}
          loading={reconnecting}
          onClick={onReconnect}
        >
          Reconnect
        </Button>
      }
    />
  )
}
