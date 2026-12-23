'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { RoomRulesLifelines } from '@/components/moderation/RoomRulesLifelines'
import { WarningOverlay } from '@/components/moderation/WarningOverlay'
import { RoomFixture, type RoomFixtureKind } from '@/components/room/RoomFixture'
import { RoomLive } from '@/components/room/RoomLive'
import { readVisualQaFixture } from '@/lib/qa-fixture'
import { emitModerationSync } from '@/stores/connection'
import { useConnectionStore } from '@/stores/connection'
import { useModerationStore } from '@/stores/moderation'
import { useSessionStore } from '@/stores/session'

/**
 * `/room/:id` (Phase 14, UI14; references 09 and 10).
 *
 * Real visitors get the live room (`RoomLive`): membership, messages and
 * endings all come from the server. The isolated QA fixtures rendered only
 * when `window.__GC_QA__.room` is installed (visual captures and the isolated
 * Phase 07/13 E2E specs) reproduce:
 *
 *   - `duo`     reference 09: Nadia#Y82A, one message column, Nadia typing;
 *   - `squad`   reference 10: avatar group, labelled incoming rows, Rafi
 *               typing;
 *   - `warning` reference 48: the Squad scene under the private warning;
 *   - 49        the Squad scene dimmed behind the guest signup prompt
 *               (`openPrompt: true`).
 *
 * The live gate below keeps the Phase 13 moderation consequences on the real
 * route: a caller inside a penalty is taken to /penalty, and a private
 * `moderation:warning` sent to this tab opens the same alert dialog as
 * reference 48 over the room.
 */

export function RoomView({ roomId }: { roomId: string }) {
  const [fixture, setFixture] = useState<
    'none' | RoomFixtureKind | 'warning' | 'report' | 'invite'
  >('none')

  useEffect(() => {
    const room = readVisualQaFixture()?.room
    if (!room) setFixture('none')
    else if (room.warning) setFixture('warning')
    else if (room.report) setFixture('report')
    else if (room.gameInvite) setFixture('invite')
    else setFixture(room.kind === 'duo' ? 'duo' : 'squad')
  }, [])

  if (fixture === 'warning') {
    const warning = readVisualQaFixture()?.room?.warning
    return <RoomFixture kind="squad" warning={warning ?? {}} />
  }
  if (fixture === 'report') {
    const report = readVisualQaFixture()?.room?.report
    return <RoomFixture kind="squad" report={report ?? {}} />
  }
  if (fixture === 'invite') {
    // Reference 51: the Squad scene dimmed behind a real Chess invitation
    // (presentation-only fixture; the live overlay comes from the game runtime).
    const gameInvite = readVisualQaFixture()?.room?.gameInvite
    return <RoomFixture kind="squad" gameInvite={gameInvite ?? {}} />
  }
  if (fixture === 'duo') return <RoomFixture kind="duo" />
  if (fixture === 'squad') return <RoomFixture kind="squad" />
  return <LiveRoomGate roomId={roomId} />
}

function LiveRoomGate({ roomId }: { roomId: string }) {
  const router = useRouter()
  const status = useSessionStore((state) => state.status)
  const hydrate = useSessionStore((state) => state.hydrate)
  const connectionStatus = useConnectionStore((state) => state.status)
  const moderation = useModerationStore((state) => state.state)
  const warning = useModerationStore((state) => state.warning)
  const dismissWarning = useModerationStore((state) => state.dismissWarning)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    void hydrate()
  }, [hydrate])

  // Ask the server for the caller's state once the session is known and again
  // after every (re)connect, so a refresh or dropped socket never hides a
  // sanction or a warning.
  useEffect(() => {
    if (status === 'idle' || status === 'loading') return
    void emitModerationSync()
  }, [status, connectionStatus])

  const penalized = moderation?.status === 'penalized'

  useEffect(() => {
    if (penalized) router.replace('/penalty')
  }, [penalized, router])

  if (penalized) {
    return (
      <div className="signup" data-room-id={roomId}>
        <p role="status" className="mut">
          {'Taking you to your countdown\u2026'}
        </p>
      </div>
    )
  }

  return (
    <div data-room-id={roomId} data-room-ready={mounted ? 'true' : 'false'}>
      <RoomLive roomId={roomId} />
      <div className="shell-wrap room-rules-wrap">
        <RoomRulesLifelines />
      </div>
      {warning ? (
        <WarningOverlay
          variant="live"
          warning={{
            ruleLabel: warning.ruleLabel,
            lifelinesRemaining: warning.lifelinesRemaining,
            finalWarning: warning.finalWarning,
          }}
          onDismiss={dismissWarning}
        />
      ) : null}
    </div>
  )
}
