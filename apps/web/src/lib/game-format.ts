import {
  GAME_LABELS,
  type GameActionBody,
  type GameSeatView,
  type GameView,
} from '@getconnected/contracts'

/**
 * Small presentation helpers shared by the game overlay, the in-room game
 * panel, the game stage and the public Games view (Phase 17).
 */

/** "Ludo" / "Chess" from the shared catalogue labels. */
export function gameTypeLabel(gameType: keyof typeof GAME_LABELS | null | undefined): string {
  return gameType ? GAME_LABELS[gameType] : 'game'
}

function humanizeWord(word: string): string {
  const lower = word.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function humanizeType(type: string): string {
  const words = type.split('_').filter(Boolean).map(humanizeWord)
  if (words.length === 0) return 'Action'
  const first = words[0] ?? 'Action'
  if (first === 'Roll') return 'Roll dice'
  if (first === 'Offer') return `Offer ${(words[1] ?? 'draw').toLowerCase()}`
  return words.join(' ')
}

/**
 * Accessible label for one legal intention sent by the server. The adapter's
 * `type` is the only required key; every other scalar becomes a short suffix
 * ("Move 2", "Promote to Q", ...).
 */
export function describeGameAction(action: GameActionBody): string {
  const base = humanizeType(typeof action.type === 'string' ? action.type : 'ACTION')
  const extras: Array<[string, string]> = []
  for (const [key, value] of Object.entries(action)) {
    if (key === 'type' || value === null || value === undefined) continue
    extras.push([key, String(value)])
  }
  if (extras.length === 0) return base
  const suffix = extras.map(([key, value]) => `${humanizeWord(key)} ${value}`).join(', ')
  return `${base} (${suffix})`
}

/** Display name of a seat: nickname only (guests never expose more). */
export function seatNickname(seats: readonly GameSeatView[], seat: number | null): string {
  if (seat === null) return ''
  return seats.find((entry) => entry.seat === seat)?.member.nickname ?? ''
}

/** True when the viewer's seat is among the winners of a finished outcome. */
export function viewerWon(view: GameView): boolean {
  if (view.phase !== 'finished' || !view.outcome || view.selfSeat === null) return false
  return view.outcome.winners.includes(view.selfSeat)
}

/** "You" / the nickname for a seat relative to the viewer. */
export function seatLabel(view: GameView, seat: number): string {
  const name = seatNickname(view.seats, seat)
  if (view.selfSeat === seat) return name ? `${name} (you)` : 'You'
  return name || `Seat ${seat + 1}`
}

/** Short status line under the game title. */
export function gameTurnLine(view: GameView): string {
  if (view.phase === 'finished') {
    if (view.outcome && view.outcome.winners.length > 0) {
      const winners = view.outcome.winners.map((seat) => seatLabel(view, seat)).join(' & ')
      return `${winners} won.`
    }
    return 'Game finished.'
  }
  if (view.phase === 'aborted') {
    return view.abortReason === 'left'
      ? 'The game stopped because someone left the room.'
      : view.abortReason === 'penalty'
        ? 'The game stopped because a player was penalised.'
        : view.abortReason === 'blocked'
          ? 'The game stopped because a player was blocked.'
          : 'The game was aborted.'
  }
  if (view.snapshot) {
    const turnSeat = view.snapshot.turnSeat
    if (typeof turnSeat === 'number') {
      if (view.selfSeat === turnSeat) return 'Your turn.'
      const name = seatNickname(view.seats, turnSeat)
      return name ? `Waiting for ${name}\u2026` : `Waiting for seat ${turnSeat + 1}\u2026`
    }
  }
  if (view.selfSeat === null) return 'Spectating.'
  return 'In progress.'
}

/** Same ref the server uses in `invite.accepted`: publicRef or guestId. */
export function memberRefKey(member: GameSeatView['member']): string {
  return member.kind === 'member' ? member.publicRef : member.guestId
}

/** True when this seat has already agreed to the open invitation. */
export function seatAccepted(view: GameView, member: GameSeatView['member']): boolean {
  return view.invite?.accepted.includes(memberRefKey(member)) ?? false
}

/** Nicknames of the seats that still have to accept before the game starts. */
export function pendingInvitees(view: GameView): string[] {
  if (!view.invite) return []
  return view.seats
    .filter((seat) => !view.invite?.accepted.includes(memberRefKey(seat.member)))
    .map((seat) => seat.member.nickname)
}

/**
 * True when the viewer is an invited seat that has not accepted or declined
 * yet - the moment the "Ready for a game?" invitation overlay is shown.
 */
export function viewerIsInvitee(view: GameView): boolean {
  const invite = view.invite
  if (view.phase !== 'inviting' || !invite || invite.kind !== 'START') return false
  if (view.selfSeat === null) return false
  const own = view.seats.find((seat) => seat.seat === view.selfSeat)?.member
  if (!own) return false
  if (memberRefKey(own) === memberRefKey(invite.by)) return false
  if (invite.accepted.includes(memberRefKey(own))) return false
  if (view.declinedBy && memberRefKey(view.declinedBy) === memberRefKey(own)) return false
  return true
}
