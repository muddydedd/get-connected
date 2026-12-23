'use client'

import { useEffect, useState } from 'react'
import { LudoFixture } from '@/components/ludo/LudoFixture'
import { LudoLive } from '@/components/ludo/LudoLive'
import { readVisualQaFixture } from '@/lib/qa-fixture'

/**
 * `/room/:id/ludo` (Phase 18, UI18; screen 11).
 *
 * Real visitors always get the live board (`LudoLive`), whose every value
 * comes from the authoritative game view and the room chat. Only when the
 * isolated capture/test installs `window.__GC_QA__.ludo` is the reference
 * fixture (`LudoFixture`) drawn instead; nothing is simulated for a visitor.
 */
export function LudoRoom({ roomId }: { roomId: string }) {
  const [fixture, setFixture] = useState(false)

  useEffect(() => {
    setFixture(readVisualQaFixture()?.ludo !== undefined)
  }, [])

  if (fixture) {
    const block = readVisualQaFixture()?.ludo
    return <LudoFixture roomId={roomId} roomType={block?.roomType === 'duo' ? 'duo' : 'squad'} />
  }
  return <LudoLive roomId={roomId} />
}
