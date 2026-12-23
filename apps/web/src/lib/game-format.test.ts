import { describe, expect, it } from 'vitest'
import type { GameSeatView, GameView } from '@getconnected/contracts'
import {
  describeGameAction,
  gameTurnLine,
  gameTypeLabel,
  memberRefKey,
  pendingInvitees,
  seatAccepted,
  seatLabel,
  seatNickname,
  viewerIsInvitee,
  viewerWon,
} from './game-format'

/**
 * Phase 17 presentation helper tests: the overlay, panels and stage all read
 * the server's personalized GameView through these helpers, so they must
 * never invent a seat, a winner or an acceptance the server did not send.
 */

function member(nickname: string, publicRef: string): GameSeatView['member'] {
  return { kind: 'member', publicRef, nickname, avatarKey: 'av-02' }
}

function guest(nickname: string, guestId: string): GameSeatView['member'] {
  return { kind: 'guest', guestId, nickname }
}

const SEATS: GameSeatView[] = [
  { seat: 0, member: member('Nadia', 'ref-nadia') },
  { seat: 1, member: guest('Rafi', 'guest-rafi') },
]

const INVITE = {
  by: member('Nadia', 'ref-nadia'),
  kind: 'START' as const,
  gameType: 'CHESS' as const,
  accepted: ['ref-nadia'],
  createdAt: 5000,
  expiresAt: 65000,
}

function view(over: Partial<GameView> = {}): GameView {
  return {
    roomId: 'room-1',
    roomType: 'duo',
    phase: 'idle',
    gameType: null,
    seats: [],
    gameId: null,
    version: 0,
    invite: null,
    snapshot: null,
    outcome: null,
    declinedBy: null,
    abortReason: null,
    selfSeat: null,
    legalActions: [],
    serverTime: 1000,
    ...over,
  }
}

function inviting(over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'inviting',
    gameType: 'CHESS',
    seats: SEATS,
    invite: INVITE,
    selfSeat: 1,
    ...over,
  })
}

describe('gameTypeLabel', () => {
  it('uses the shared catalogue labels and falls back to "game"', () => {
    expect(gameTypeLabel('CHESS')).toBe('Chess')
    expect(gameTypeLabel('LUDO')).toBe('Ludo')
    expect(gameTypeLabel(null)).toBe('game')
    expect(gameTypeLabel(undefined)).toBe('game')
  })
})

describe('describeGameAction', () => {
  it('turns the adapter action type into an accessible label', () => {
    expect(describeGameAction({ type: 'MOVE', amount: 1 })).toBe('Move (Amount 1)')
    expect(describeGameAction({ type: 'MOVE', amount: 3 })).toBe('Move (Amount 3)')
    expect(describeGameAction({ type: 'ROLL' })).toBe('Roll dice')
    expect(describeGameAction({ type: 'OFFER_DRAW' })).toBe('Offer draw')
  })

  it('lists every extra scalar field in order and skips null or undefined', () => {
    expect(describeGameAction({ type: 'MOVE', from: 'e2', to: 'e4', promotion: null })).toBe(
      'Move (From e2, To e4)',
    )
    expect(describeGameAction({ type: 'MOVE_TOKEN', token: 2, steps: 5 })).toBe(
      'Move Token (Token 2, Steps 5)',
    )
    expect(describeGameAction({ type: 'PROMOTE', piece: 'Q', rank: null })).toBe(
      'Promote (Piece Q)',
    )
  })

  it('never throws on a missing type', () => {
    expect(describeGameAction({} as { type: string })).toBe('Action')
  })
})

describe('seats and labels', () => {
  it('seatNickname returns the nickname for a seat and empty for unknown or null', () => {
    expect(seatNickname(SEATS, 0)).toBe('Nadia')
    expect(seatNickname(SEATS, 1)).toBe('Rafi')
    expect(seatNickname(SEATS, 2)).toBe('')
    expect(seatNickname(SEATS, null)).toBe('')
  })

  it('seatLabel marks the viewer with "(you)" and never exposes more than the nickname', () => {
    const self = view({ seats: SEATS, selfSeat: 0 })
    expect(seatLabel(self, 0)).toBe('Nadia (you)')
    expect(seatLabel(self, 1)).toBe('Rafi')
    expect(seatLabel(self, 7)).toBe('Seat 8')
    // A guest seat is only ever its nickname.
    expect(seatLabel(view({ seats: SEATS, selfSeat: 1 }), 1)).toBe('Rafi (you)')
  })

  it('memberRefKey matches the server rule: publicRef for members, guestId for guests', () => {
    expect(memberRefKey(member('Nadia', 'ref-nadia'))).toBe('ref-nadia')
    expect(memberRefKey(guest('Rafi', 'guest-rafi'))).toBe('guest-rafi')
  })

  it('seatAccepted and pendingInvitees read invite.accepted only', () => {
    const start = inviting()
    expect(seatAccepted(start, member('Nadia', 'ref-nadia'))).toBe(true)
    expect(seatAccepted(start, guest('Rafi', 'guest-rafi'))).toBe(false)
    expect(pendingInvitees(start)).toEqual(['Rafi'])
    expect(seatAccepted(view(), member('Nadia', 'ref-nadia'))).toBe(false)
    expect(pendingInvitees(view())).toEqual([])
  })
})

describe('viewerIsInvitee', () => {
  it('is true only for an invited seat that has not accepted or declined', () => {
    expect(viewerIsInvitee(inviting())).toBe(true)
    // The inviter never sees the invitation overlay.
    expect(viewerIsInvitee(inviting({ selfSeat: 0 }))).toBe(false)
    // A spectating member holds no seat.
    expect(viewerIsInvitee(inviting({ selfSeat: null }))).toBe(false)
    // Already accepted: the lobby, not the overlay.
    expect(
      viewerIsInvitee(inviting({ invite: { ...INVITE, accepted: ['ref-nadia', 'guest-rafi'] } })),
    ).toBe(false)
  })

  it('is false for a seat that declined, for rematches, and outside the inviting phase', () => {
    // A declined invitee is not asked again until the next invitation.
    expect(viewerIsInvitee(inviting({ declinedBy: guest('Rafi', 'guest-rafi') }))).toBe(false)
    // The inviter's own declinedBy of someone else does not hide the overlay.
    expect(viewerIsInvitee(inviting({ declinedBy: member('Other', 'ref-other') }))).toBe(true)
    // Rematch votes are handled in the stage, never as the "Ready for a game?" overlay.
    expect(
      viewerIsInvitee(
        inviting({
          phase: 'inviting',
          invite: { ...INVITE, kind: 'REMATCH' },
          selfSeat: 1,
        }),
      ),
    ).toBe(false)
    expect(viewerIsInvitee(view({ phase: 'active', seats: SEATS, selfSeat: 1 }))).toBe(false)
    expect(
      viewerIsInvitee(view({ phase: 'finished', seats: SEATS, selfSeat: 1, invite: INVITE })),
    ).toBe(false)
  })
})

describe('gameTurnLine', () => {
  it('names whose turn it is from the snapshot turnSeat', () => {
    const active = view({
      phase: 'active',
      seats: SEATS,
      snapshot: { turnSeat: 0 },
      selfSeat: 0,
    })
    expect(gameTurnLine(active)).toBe('Your turn.')
    expect(gameTurnLine({ ...active, selfSeat: 1 })).toBe('Waiting for Nadia\u2026')
    // A seat the viewer does not hold still gets the other player's nickname.
    expect(gameTurnLine({ ...active, snapshot: { turnSeat: 1 }, selfSeat: 0 })).toBe(
      'Waiting for Rafi\u2026',
    )
    expect(gameTurnLine({ ...active, snapshot: { turnSeat: 9 } })).toBe('Waiting for seat 10\u2026')
    // Without a numeric turn seat the helper never guesses a turn.
    expect(gameTurnLine({ ...active, snapshot: { turnSeat: null } })).toBe('In progress.')
  })

  it('falls back to spectating or in progress when no turn is broadcast', () => {
    expect(gameTurnLine(view({ phase: 'active', selfSeat: null }))).toBe('Spectating.')
    expect(gameTurnLine(view({ phase: 'active', selfSeat: 0 }))).toBe('In progress.')
  })

  it('announces winners for the viewer, and plain game finished when none are listed', () => {
    const finished = view({
      phase: 'finished',
      seats: SEATS,
      selfSeat: 1,
      outcome: {
        status: 'FINISHED',
        reason: 'reached target',
        endedAt: '2026-12-21T10:00:00.000Z',
        winners: [0],
        standings: [],
        settled: true,
      },
    })
    expect(gameTurnLine({ ...finished, selfSeat: 1 })).toBe('Nadia won.')
    expect(gameTurnLine({ ...finished, selfSeat: 0 })).toBe('Nadia (you) won.')
    expect(gameTurnLine({ ...finished, outcome: { ...finished.outcome!, winners: [] } })).toBe(
      'Game finished.',
    )
    expect(gameTurnLine({ ...finished, outcome: null })).toBe('Game finished.')
    expect(gameTurnLine({ ...finished, outcome: { ...finished.outcome!, winners: [0, 1] } })).toBe(
      'Nadia & Rafi (you) won.',
    )
  })

  it('explains every abort reason in plain language', () => {
    const base = view({ phase: 'aborted', seats: SEATS, selfSeat: 0 })
    expect(gameTurnLine({ ...base, abortReason: 'left' })).toMatch(/someone left the room/)
    expect(gameTurnLine({ ...base, abortReason: 'penalty' })).toMatch(/penalised/)
    expect(gameTurnLine({ ...base, abortReason: 'blocked' })).toMatch(/blocked/)
    expect(gameTurnLine({ ...base, abortReason: 'anything-else' })).toBe('The game was aborted.')
  })
})

describe('viewerWon', () => {
  const outcome = {
    status: 'FINISHED' as const,
    reason: 'reached target',
    endedAt: '2026-12-21T10:00:00.000Z',
    winners: [0],
    standings: [],
    settled: true,
  }

  it('is true only when the viewer holds a winning seat in a finished game', () => {
    expect(viewerWon(view({ phase: 'finished', selfSeat: 0, outcome }))).toBe(true)
    expect(viewerWon(view({ phase: 'finished', selfSeat: 1, outcome }))).toBe(false)
    // A finished game without a viewer seat (spectator) never counts as a win.
    expect(viewerWon(view({ phase: 'finished', selfSeat: null, outcome }))).toBe(false)
    // Not finished or no outcome yet.
    expect(viewerWon(view({ phase: 'active', selfSeat: 0, outcome }))).toBe(false)
    expect(viewerWon(view({ phase: 'finished', selfSeat: 0, outcome: null }))).toBe(false)
    // A draw lists both seats as winners, but each viewer only sees their own.
    const draw = { ...outcome, winners: [0, 1] }
    expect(viewerWon(view({ phase: 'finished', selfSeat: 1, outcome: draw }))).toBe(true)
  })
})
