'use client'

import { useEffect, useState } from 'react'
import { ChessFixture } from '@/components/chess/ChessFixture'
import { ChessLive } from '@/components/chess/ChessLive'
import { readVisualQaFixture } from '@/lib/qa-fixture'

/**
 * `/room/:id/chess` (Phase 19, UI19; screen 12).
 *
 * Real visitors always get the live board (`ChessLive`), whose every value
 * comes from the authoritative game view and the room chat. Only when the
 * isolated capture/test installs `window.__GC_QA__.chess` is the reference
 * fixture (`ChessFixture`) drawn instead; nothing is simulated for a visitor.
 */
export function ChessRoom({ roomId }: { roomId: string }) {
  const [fixture, setFixture] = useState(false)

  useEffect(() => {
    setFixture(readVisualQaFixture()?.chess !== undefined)
  }, [])

  if (fixture) {
    return <ChessFixture roomId={readVisualQaFixture()?.chess?.roomId ?? roomId} />
  }
  return <ChessLive roomId={roomId} />
}
