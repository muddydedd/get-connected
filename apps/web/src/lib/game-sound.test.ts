import { describe, expect, it } from 'vitest'
import type { GameSeatView, GameView } from '@getconnected/contracts'
import { gameSoundCues } from './game-sound'

/**
 * Phase 17 game sound transition tests: cues are derived from the difference
 * between two server views and keyed so a replayed view stays silent.
 */

function member(nickname: string, publicRef: string): GameSeatView['member'] {
  return { kind: 'member', publicRef, nickname, avatarKey: 'av-02' }
}

const SEATS: GameSeatView[] = [
  { seat: 0, member: member('Nadia', 'ref-nadia') },
  { seat: 1, member: member('Rafi', 'ref-rafi') },
]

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

const INVITE = {
  by: member('Nadia', 'ref-nadia'),
  kind: 'START' as const,
  gameType: 'CHESS' as const,
  accepted: ['ref-nadia'],
  createdAt: 5000,
  expiresAt: 65000,
}

function active(version: number, progress: number[], over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'active',
    gameType: 'LUDO',
    seats: SEATS,
    gameId: 'game-0001',
    version,
    selfSeat: 1,
    snapshot: {
      variant: 'test-race',
      seats: 2,
      target: 9,
      progress,
      turnSeat: 0,
      winnerSeat: null,
      moves: version - 1,
    },
    ...over,
  })
}

describe('gameSoundCues', () => {
  it('rings a notification when an invitation arriving is for the viewer', () => {
    const invited = view({
      phase: 'inviting',
      gameType: 'CHESS',
      seats: SEATS,
      selfSeat: 1,
      invite: INVITE,
    })
    expect(gameSoundCues(null, invited)).toEqual([
      { category: 'notification', key: 'invite:room-1:5000:START:CHESS' },
    ])
    // The inviter does not get an "invited" cue for their own invitation.
    expect(gameSoundCues(null, { ...invited, selfSeat: 0 })).toEqual([])
    // Same invitation re-sent (reconnect): no cue.
    expect(gameSoundCues(invited, { ...invited })).toEqual([])
  })

  it('plays match found when a fresh game becomes active, even for spectators', () => {
    const inviting = view({
      phase: 'inviting',
      gameType: 'LUDO',
      seats: SEATS,
      selfSeat: 1,
      invite: INVITE,
    })
    const started = active(3, [0, 0], { selfSeat: null })
    expect(gameSoundCues(inviting, started)).toEqual([
      { category: 'match', key: 'start:game-0001' },
    ])
    // A refreshed view of the same running game is silent.
    expect(gameSoundCues(started, { ...started })).toEqual([])
  })

  it('plays a move cue when the board advanced and stays silent on a replayed version', () => {
    const before = active(4, [3, 2])
    const after = active(5, [4, 2])
    expect(gameSoundCues(before, after)).toEqual([{ category: 'move', key: 'move:game-0001:5' }])
    // Reconnect replay of an older or equal version: no cue.
    expect(gameSoundCues(after, before)).toEqual([])
    expect(gameSoundCues(after, { ...after })).toEqual([])
    // A version bump that did not change the board (e.g. a side field): no move cue.
    expect(gameSoundCues(after, active(6, [4, 2]))).toEqual([])
  })

  it('prefers an explicit cue named by the adapter snapshot', () => {
    const before = active(4, [3, 2])
    const after = active(5, [3, 2], {
      snapshot: { progress: [3, 2], lastAction: { type: 'ROLL' }, lastCue: 'dice' },
    })
    expect(gameSoundCues(before, after)).toEqual([{ category: 'dice', key: 'move:game-0001:5' }])
  })

  it('maps chess SAN flags to chess, capture and check cues', () => {
    const before = active(4, [3, 2], { gameType: 'CHESS' })
    const san = (value: string): GameView =>
      active(5, [3, 2], { gameType: 'CHESS', snapshot: { lastMove: { san: value } } })
    expect(gameSoundCues(before, san('Nf3'))).toEqual([
      { category: 'chess', key: 'move:game-0001:5' },
    ])
    expect(gameSoundCues(before, san('Nxe5'))).toEqual([
      { category: 'capture', key: 'move:game-0001:5' },
    ])
    expect(gameSoundCues(before, san('Qh5+'))).toEqual([
      { category: 'check', key: 'move:game-0001:5' },
    ])
  })

  it('plays victory only for a winner, once', () => {
    const before = active(9, [8, 8])
    const finished = active(10, [9, 8], {
      phase: 'finished',
      outcome: {
        status: 'FINISHED',
        reason: 'reached_target',
        endedAt: '2026-12-21T10:00:00.000Z',
        winners: [1],
        standings: [
          { seat: 0, outcome: 'LOSS', rank: 2 },
          { seat: 1, outcome: 'WIN', rank: 1 },
        ],
        settled: true,
      },
    })
    expect(gameSoundCues(before, finished)).toEqual([
      { category: 'victory', key: 'won:game-0001:2026-12-21T10:00:00.000Z' },
    ])
    // The loser hears no victory cue.
    expect(gameSoundCues(before, { ...finished, selfSeat: 0 })).toEqual([])
    // Re-sent finished view: silent.
    expect(gameSoundCues(finished, { ...finished })).toEqual([])
  })

  it('does not ring victory for an aborted game', () => {
    const before = active(4, [3, 2])
    const aborted = view({
      phase: 'aborted',
      gameType: 'LUDO',
      seats: SEATS,
      gameId: 'game-0001',
      version: 5,
      selfSeat: 0,
      abortReason: 'left',
      outcome: {
        status: 'ABORTED',
        reason: 'left',
        endedAt: '2026-12-21T10:00:00.000Z',
        winners: [],
        standings: [],
        settled: false,
      },
    })
    expect(gameSoundCues(before, aborted)).toEqual([])
  })
})
