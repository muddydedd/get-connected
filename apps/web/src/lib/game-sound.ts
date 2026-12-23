import type { GameView } from '@getconnected/contracts'
import { playSound, type SoundCategory } from '@/lib/room-sound'

/**
 * Maps game state transitions to sound cues (Phase 17, P17.04).
 *
 * `game:update` is pushed after every accepted command or action and is also
 * re-sent after a reconnect. Cues are therefore derived by comparing the
 * previous view with the next one, and every cue carries a stable key built
 * from the game id, version and transition, so a replayed or re-fetched view
 * can never play the same sound twice. The engine's own per-category throttle
 * backs this up for bursts of moves.
 */

export interface GameSoundCue {
  readonly category: SoundCategory
  readonly key: string
}

const SNAPSHOT_CUES: readonly SoundCategory[] = [
  'dice',
  'move',
  'capture',
  'chess',
  'check',
  'victory',
  'notification',
  'match',
  'message',
]

function cueFromSnapshot(snapshot: Record<string, unknown> | null): SoundCategory | null {
  if (!snapshot) return null
  // Adapters may name the cue of the latest action explicitly (`lastCue`).
  const declared = snapshot.lastCue
  if (typeof declared === 'string' && (SNAPSHOT_CUES as readonly string[]).includes(declared)) {
    return declared as SoundCategory
  }
  // Chess-style snapshots carry SAN flags on the last move.
  const lastMove = snapshot.lastMove
  if (lastMove && typeof lastMove === 'object') {
    const san = (lastMove as { san?: unknown }).san
    if (typeof san === 'string') {
      if (san.includes('#')) return 'check'
      if (san.includes('+')) return 'check'
      if (san.includes('x')) return 'capture'
      return 'chess'
    }
  }
  // Ludo-style snapshots carry the latest action type.
  const lastAction = snapshot.lastAction
  if (lastAction && typeof lastAction === 'object') {
    const type = (lastAction as { type?: unknown }).type
    if (type === 'ROLL') return 'dice'
    if (type === 'MOVE') {
      return (lastAction as { captured?: unknown }).captured === true ? 'capture' : 'move'
    }
  }
  return null
}

function sameProgress(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((value, index) => value === b[index])
}

/**
 * Returns the cues warranted by moving from `prev` to `next` for a viewer
 * holding `selfSeat`. Pure: no audio and no state.
 */
export function gameSoundCues(prev: GameView | null, next: GameView): GameSoundCue[] {
  const cues: GameSoundCue[] = []
  const lastSoundVersion =
    next.gameId !== null ? `${next.gameId}:${next.version}` : `room:${next.phase}:${next.version}`

  // An invitation (start or rematch) arriving for the viewer.
  if (
    next.phase === 'inviting' &&
    next.invite &&
    (prev?.invite?.createdAt !== next.invite.createdAt ||
      prev?.invite?.kind !== next.invite.kind ||
      prev?.invite?.gameType !== next.invite.gameType)
  ) {
    const own =
      next.selfSeat === null ? null : next.seats.find((seat) => seat.seat === next.selfSeat)
    const ownKey = own
      ? own.member.kind === 'member'
        ? own.member.publicRef
        : own.member.guestId
      : null
    const byKey =
      next.invite.by.kind === 'member' ? next.invite.by.publicRef : next.invite.by.guestId
    if (ownKey !== null && ownKey !== byKey) {
      cues.push({
        category: 'notification',
        key: `invite:${next.roomId}:${next.invite.createdAt}:${next.invite.kind}:${next.invite.gameType}`,
      })
    }
  }

  // A fresh game became active: match found.
  const prevActiveId = prev?.phase === 'active' ? prev.gameId : null
  if (next.phase === 'active' && next.gameId !== null && next.gameId !== prevActiveId) {
    cues.push({ category: 'match', key: `start:${next.gameId}` })
  }

  // A move inside the same running game.
  if (
    next.phase === 'active' &&
    prev?.phase === 'active' &&
    prev.gameId === next.gameId &&
    next.version > prev.version
  ) {
    let category = cueFromSnapshot(next.snapshot)
    if (category === null) {
      const before = prev.snapshot
      const after = next.snapshot
      if (before && after && !sameProgress(before.progress, after.progress)) category = 'move'
    }
    if (category !== null) cues.push({ category, key: `move:${lastSoundVersion}` })
  }

  // The game just finished: victory for the winners.
  const justFinished =
    next.phase === 'finished' &&
    next.outcome !== null &&
    next.outcome.status !== 'ABORTED' &&
    !(
      prev?.phase === 'finished' &&
      prev.gameId === next.gameId &&
      prev.outcome?.endedAt === next.outcome.endedAt
    )
  if (justFinished) {
    if (next.outcome && next.selfSeat !== null && next.outcome.winners.includes(next.selfSeat)) {
      cues.push({
        category: 'victory',
        key: `won:${next.gameId ?? lastSoundVersion}:${next.outcome.endedAt}`,
      })
    }
  }

  return cues
}

/** Plays the cues for a transition; each cue is keyed so replays stay silent. */
export function playGameSoundCues(prev: GameView | null, next: GameView): void {
  for (const cue of gameSoundCues(prev, next)) playSound(cue.category, { key: cue.key })
}
