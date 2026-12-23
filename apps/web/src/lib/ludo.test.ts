import { describe, expect, it } from 'vitest'
import {
  LUDO_BASE,
  ludoCellOf,
  type GameSeatView,
  type GameView,
  type LudoColour,
} from '@getconnected/contracts'
import {
  LUDO_BOARD_HEX,
  LUDO_SEAT_HEX,
  ludoCanRoll,
  ludoCellOccupants,
  ludoColourName,
  ludoGameTitle,
  ludoHintCopy,
  ludoIsInBaseSlot,
  ludoLastActionText,
  ludoLegalTokens,
  ludoMoveAction,
  ludoMoveHint,
  ludoRollAction,
  ludoRoomLine,
  ludoTurnText,
  readLudoSnapshot,
  runJustForfeited,
  type LudoSnapshot,
} from './ludo'

/**
 * Phase 18 pure helpers (P18.04): the client only reads the authoritative
 * snapshot and the server's legalActions. These tests pin that reading - never
 * a rule - so the board, the keyboard controls and the live region draw and
 * announce exactly what the adapter sent.
 */

const SEATS: GameSeatView[] = [
  {
    seat: 0,
    member: { kind: 'member', publicRef: 'ref-nadia', nickname: 'Nadia', avatarKey: 'av-02' },
  },
  {
    seat: 1,
    member: { kind: 'member', publicRef: 'ref-rafi', nickname: 'Rafi', avatarKey: 'av-03' },
  },
  {
    seat: 2,
    member: { kind: 'member', publicRef: 'ref-tisha', nickname: 'Tisha', avatarKey: 'av-04' },
  },
  { seat: 3, member: { kind: 'guest', guestId: 'guest-arif', nickname: 'Arif' } },
]

const COLOURS: LudoColour[] = ['red', 'green', 'blue', 'yellow']

function raw(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    variant: 'ludo',
    seats: 4,
    colours: COLOURS,
    tokens: [
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ],
    turnSeat: 0,
    phase: 'awaiting_roll',
    die: null,
    sixStreak: 0,
    ranked: [],
    moveCount: 0,
    rollCount: 0,
    lastAction: null,
    ...over,
  }
}

function snap(over: Partial<LudoSnapshot> = {}): LudoSnapshot {
  return {
    variant: 'ludo',
    seats: 4,
    colours: COLOURS,
    tokens: [
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ],
    turnSeat: 0,
    phase: 'awaiting_roll',
    die: null,
    sixStreak: 0,
    ranked: [],
    moveCount: 0,
    rollCount: 0,
    lastAction: null,
    ...over,
  }
}

function gameView(over: Partial<GameView> = {}): GameView {
  return {
    roomId: 'room-1',
    roomType: 'squad',
    phase: 'active',
    gameType: 'LUDO',
    seats: SEATS,
    gameId: 'game-0001',
    version: 3,
    invite: null,
    snapshot: null,
    outcome: null,
    declinedBy: null,
    abortReason: null,
    selfSeat: 0,
    legalActions: [],
    serverTime: 1000,
    ...over,
  }
}

describe('readLudoSnapshot', () => {
  it('reads a real 2-seat and 4-seat snapshot', () => {
    const duo = readLudoSnapshot(
      raw({
        seats: 2,
        colours: ['red', 'blue'],
        tokens: [
          [-1, 2, -1, -1],
          [-1, -1, 3, -1],
        ],
        turnSeat: 1,
        phase: 'awaiting_move',
        die: 5,
        rollCount: 4,
      }),
    )
    expect(duo).not.toBeNull()
    expect(duo?.seats).toBe(2)
    expect(duo?.colours).toEqual(['red', 'blue'])
    expect(duo?.die).toBe(5)
    expect(duo?.turnSeat).toBe(1)

    const squad = readLudoSnapshot(
      raw({
        tokens: [
          [-1, -1, 2, -1],
          [-1, -1, 3, -1],
          [-1, -1, 2, -1],
          [-1, -1, 1, -1],
        ],
        ranked: [2],
        sixStreak: 1,
        moveCount: 9,
        rollCount: 11,
      }),
    )
    expect(squad?.tokens[0]).toEqual([-1, -1, 2, -1])
    expect(squad?.ranked).toEqual([2])
    expect(squad?.sixStreak).toBe(1)
    expect(squad?.moveCount).toBe(9)
    expect(squad?.rollCount).toBe(11)
  })

  it('returns null for anything that is not a Ludo snapshot', () => {
    expect(readLudoSnapshot(null)).toBeNull()
    expect(readLudoSnapshot(raw({ variant: 'test-race' }))).toBeNull()
    expect(readLudoSnapshot(raw({ seats: 3, colours: ['red', 'green', 'blue'] }))).toBeNull()
    expect(readLudoSnapshot(raw({ colours: ['red', 'green', 'blue'] }))).toBeNull()
    expect(readLudoSnapshot(raw({ colours: ['red', 'green', 'blue', 'purple'] }))).toBeNull()
    expect(readLudoSnapshot(raw({ tokens: [[-1, -1, -1, -1]] }))).toBeNull()
    expect(
      readLudoSnapshot(
        raw({
          tokens: [
            [-1, -1, -1],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        }),
      ),
    ).toBeNull()
    expect(
      readLudoSnapshot(
        raw({
          tokens: [
            [-2, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        }),
      ),
    ).toBeNull()
    expect(
      readLudoSnapshot(
        raw({
          tokens: [
            [57, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        }),
      ),
    ).toBeNull()
    expect(readLudoSnapshot(raw({ phase: 'lobby' }))).toBeNull()
  })

  it('only keeps the die while a rolled token is waiting to move', () => {
    expect(readLudoSnapshot(raw({ phase: 'awaiting_roll', die: 4 }))?.die).toBeNull()
    expect(readLudoSnapshot(raw({ phase: 'awaiting_move', die: 4 }))?.die).toBe(4)
    expect(readLudoSnapshot(raw({ phase: 'awaiting_move', die: 9 }))?.die).toBeNull()
  })

  it('normalises an out-of-range turn seat to null and keeps only known lastAction fields', () => {
    expect(readLudoSnapshot(raw({ turnSeat: 4 }))?.turnSeat).toBeNull()
    expect(readLudoSnapshot(raw({ turnSeat: null }))?.turnSeat).toBeNull()
    const parsed = readLudoSnapshot(
      raw({
        phase: 'awaiting_move',
        die: 6,
        lastAction: {
          type: 'MOVE',
          seat: 1,
          token: 2,
          from: 10,
          to: 16,
          captured: true,
          capturedSeats: [0],
          capturedTokens: [3],
          extraRoll: true,
          rogue: 'never copied',
          die: { nested: true },
        },
      }),
    )
    expect(parsed?.lastAction).toEqual({
      type: 'MOVE',
      seat: 1,
      token: 2,
      from: 10,
      to: 16,
      captured: true,
      capturedSeats: [0],
      capturedTokens: [3],
      extraRoll: true,
    })
    expect('rogue' in (parsed?.lastAction ?? {})).toBe(false)
    expect('die' in (parsed?.lastAction ?? {})).toBe(false)
    expect(readLudoSnapshot(raw({ lastAction: { type: 'PASS', seat: 0 } }))?.lastAction).toBeNull()
  })
})

describe('legal intentions come only from the server view', () => {
  it('lists MOVE tokens sorted and ignores ROLL or malformed entries', () => {
    const view = gameView({
      legalActions: [
        { type: 'MOVE', token: 3 },
        { type: 'MOVE', token: 1 },
        { type: 'MOVE', token: 9 },
        { type: 'MOVE', token: 'x' },
      ],
    })
    expect(ludoLegalTokens(view)).toEqual([1, 3])
    expect(ludoCanRoll(view)).toBe(false)
  })

  it('offers no legal token or roll outside an active game or for a waiting seat', () => {
    expect(
      ludoLegalTokens(gameView({ legalActions: [{ type: 'MOVE', token: 0 }], phase: 'finished' })),
    ).toEqual([])
    expect(ludoCanRoll(gameView({ legalActions: [{ type: 'ROLL' }], phase: 'finished' }))).toBe(
      false,
    )
    expect(ludoLegalTokens(null)).toEqual([])
    expect(ludoCanRoll(null)).toBe(false)
    expect(ludoCanRoll(gameView({ legalActions: [{ type: 'ROLL' }] }))).toBe(true)
  })

  it('wraps intentions in the Phase 17 action bodies', () => {
    expect(ludoRollAction()).toEqual({ type: 'ROLL' })
    expect(ludoMoveAction(2)).toEqual({ type: 'MOVE', token: 2 })
  })
})

describe('ludoMoveHint', () => {
  it('describes entering from base and moving along the track', () => {
    const fromBase = ludoMoveHint(snap({ die: 6 }), 0, 2)
    expect(fromBase.label).toBe('Token 3: bring a token into play on the Red start')
    expect(fromBase.toCell).toEqual(ludoCellOf('red', 0))

    const onTrack = ludoMoveHint(
      snap({
        tokens: [
          [-1, -1, 2, -1],
          [-1, -1, -1, -1],
          [-1, -1, -1, -1],
          [-1, -1, -1, -1],
        ],
        die: 3,
      }),
      0,
      2,
    )
    expect(onTrack.label).toBe('Token 3: move 3 from step 2 to 5 of 50 track steps')
    expect(onTrack.toCell).toEqual(ludoCellOf('red', 5))
  })

  it('names the home lane, an exact finish and the player colour', () => {
    const intoLane = ludoMoveHint(
      snap({
        tokens: [
          [-1, -1, 49, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        die: 4,
      }),
      0,
      2,
    )
    expect(intoLane.label).toBe('Token 3: move 4 from step 49 to home lane, 3 of 5')
    expect(intoLane.toCell).toEqual(ludoCellOf('red', 53))

    const home = ludoMoveHint(
      snap({
        tokens: [
          [-1, -1, 53, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        die: 3,
      }),
      0,
      2,
    )
    expect(home.label).toBe('Token 3: move 3 from step 53 to home')
    expect(home.toCell).toEqual([8, 8])

    const green = ludoMoveHint(snap({ seats: 2, colours: ['red', 'green'], die: 6 }), 1, 0)
    expect(green.label).toBe('Token 1: bring a token into play on the Green start')
  })
})

describe('turn and last-action copy', () => {
  it('speaks to the seat on turn and about everyone else', () => {
    expect(ludoTurnText(gameView(), snap())).toBe('Your turn. Roll the dice.')
    expect(ludoTurnText(gameView({ selfSeat: 1 }), snap())).toBe('Waiting for Nadia to roll\u2026')
    expect(ludoTurnText(gameView(), snap({ phase: 'awaiting_move', die: 4 }))).toBe(
      'You rolled 4. Choose a token to move.',
    )
    expect(
      ludoTurnText(
        gameView({ selfSeat: 2 }),
        snap({ phase: 'awaiting_move', die: 4, turnSeat: 1 }),
      ),
    ).toBe('Rafi rolled 4 and is choosing a token.')
    expect(ludoTurnText(gameView(), snap({ phase: 'finished', turnSeat: null }))).toBe('Game over')
  })

  it('explains a forfeited third six and flags it', () => {
    const forfeited = snap({
      lastAction: { type: 'ROLL', seat: 0, die: 6, forfeited: true, endedTurn: true },
    })
    expect(runJustForfeited(forfeited)).toBe(true)
    expect(ludoTurnText(gameView(), forfeited)).toBe(
      'Third six in a row: the roll is forfeited and your turn ends.',
    )
    expect(ludoTurnText(gameView({ selfSeat: 2 }), forfeited)).toBe(
      'Nadia rolled a third six; the turn passes.',
    )
    // In a real snapshot the turn has already passed to seat 2: the sentence
    // still names the seat that rolled the third six, never the next player.
    const passed = snap({
      turnSeat: 2,
      lastAction: { type: 'ROLL', seat: 0, die: 6, forfeited: true, endedTurn: true },
    })
    expect(ludoTurnText(gameView({ selfSeat: 2 }), passed)).toBe(
      'Nadia rolled a third six; the turn passes.',
    )
    expect(ludoTurnText(gameView({ selfSeat: 0 }), passed)).toBe(
      'Third six in a row: the roll is forfeited and your turn ends.',
    )
    expect(ludoTurnText(gameView({ selfSeat: 1 }), passed)).toBe(
      'Nadia rolled a third six; the turn passes.',
    )
    expect(runJustForfeited(snap())).toBe(false)
    expect(
      runJustForfeited(
        snap({ lastAction: { type: 'MOVE', seat: 0, token: 1, from: 4, to: 10, forfeited: true } }),
      ),
    ).toBe(false)
  })

  it('summarises rolls and moves for the live region', () => {
    const text = (lastAction: LudoSnapshot['lastAction'], selfSeat = 2) =>
      ludoLastActionText(gameView({ selfSeat }), snap({ lastAction }))
    expect(text(null)).toBeNull()
    expect(text({ type: 'ROLL', seat: 0, die: 6, forfeited: true, endedTurn: true })).toBe(
      'Nadia rolled a third six and forfeited the roll.',
    )
    expect(text({ type: 'ROLL', seat: 0, die: 3, forfeited: false, endedTurn: true })).toBe(
      'Nadia rolled 3 with no legal move.',
    )
    expect(text({ type: 'ROLL', seat: 0, die: 6, forfeited: false, endedTurn: false })).toBe(
      'Nadia rolled a 6.',
    )
    expect(text({ type: 'ROLL', seat: 0, die: 2, forfeited: false, endedTurn: false }, 0)).toBe(
      'you rolled 2.',
    )
    expect(text({ type: 'MOVE', seat: 1, token: 0, from: -1, to: 0, extraRoll: true })).toBe(
      'Rafi moved token 1. Extra roll.',
    )
    expect(
      text({
        type: 'MOVE',
        seat: 1,
        token: 2,
        from: 50,
        to: 56,
        captured: true,
        capturedSeats: [0],
        capturedTokens: [3],
      }),
    ).toBe('Rafi moved token 3 and reached home and captured a rival token.')
    expect(text({ type: 'MOVE', seat: 3, token: 0, from: 50, to: 56, ranked: true })).toBe(
      'Arif finished all four tokens.',
    )
  })
})

describe('board occupants', () => {
  it('places track, home-lane and home tokens on the shared geometry', () => {
    const occupants = ludoCellOccupants(
      snap({
        tokens: [
          [-1, 0, 2, 56],
          [0, 51, 53, 56],
          [0, 26, -1, -1],
          [0, 0, 0, 0],
        ],
      }),
    )
    // Base tokens, finished tokens (56) and base-slot home tokens are not on the board.
    expect(occupants.has('1:1')).toBe(false)
    // Red token 1 sits on its start (7,2); blue token 1 walked 26 steps from its
    // start offset 26, so it lands on the same shared cell.
    expect(occupants.get('7:2')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'red:1',
      'blue:1',
    ])
    // Green token 0 starts at offset 13 -> (2,9); blue token 0 is on its own start (9,14).
    expect(occupants.get('2:9')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'green:0',
    ])
    expect(occupants.get('9:14')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'blue:0',
    ])
    // Red token 2 at progress 2 -> route[2] (7,4).
    expect(occupants.get('7:4')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'red:2',
    ])
    // Home-lane cells are private: green progress 51 -> (2,8), progress 53 -> (4,8).
    expect(occupants.get('2:8')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'green:1',
    ])
    expect(occupants.get('4:8')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'green:2',
    ])
    // Four yellow tokens stacked on the yellow start (14,7), in seat then token order.
    expect(occupants.get('14:7')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'yellow:0',
      'yellow:1',
      'yellow:2',
      'yellow:3',
    ])
  })

  it('lets rival colours share an unsafe track cell and keeps the seat order', () => {
    const occupants = ludoCellOccupants(
      snap({
        tokens: [
          [0, -1, -1, -1],
          [39, -1, -1, -1],
          [13, -1, -1, -1],
          [26, -1, -1, -1],
        ],
      }),
    )
    // Red progress 0 (7,2), green progress 39 -> (0+39+39)%52? green start 13 + 39 = 52 -> 0 -> (7,2).
    expect(occupants.get('7:2')?.map((entry) => `${entry.colour}:${entry.token}`)).toEqual([
      'red:0',
      'green:0',
    ])
    // Blue progress 13 -> offset 39 -> (14,7); yellow progress 26 -> offset 13 -> (2,9).
    expect(occupants.get('14:7')?.map((entry) => entry.colour)).toEqual(['blue'])
    expect(occupants.get('2:9')?.map((entry) => entry.colour)).toEqual(['yellow'])
  })

  it('treats base and home tokens as base-slot tokens only', () => {
    expect(ludoIsInBaseSlot(LUDO_BASE)).toBe(true)
    expect(ludoIsInBaseSlot(55)).toBe(false)
    expect(ludoIsInBaseSlot(56)).toBe(true)
    expect(ludoIsInBaseSlot(0)).toBe(false)
  })
})

describe('resting copy and palette', () => {
  it('names colours, the title and the room line', () => {
    expect(ludoColourName('red')).toBe('Red')
    expect(ludoColourName('blue')).toBe('Blue')
    expect(ludoGameTitle()).toBe('Ludo')
    expect(ludoRoomLine('squad')).toBe('Squad  /  4 players')
    expect(ludoRoomLine('duo')).toBe('Duo  /  2 players')
  })

  it('uses the approved board and muted seat colours', () => {
    expect(LUDO_BOARD_HEX).toEqual({
      red: '#f73f57',
      green: '#22be8d',
      blue: '#4589ee',
      yellow: '#ffb52e',
    })
    expect(LUDO_SEAT_HEX).toEqual({
      red: '#bd666c',
      green: '#5caa97',
      blue: '#688ac6',
      yellow: '#ddae5e',
    })
  })

  it('explains the current state in the hint sentence', () => {
    expect(ludoHintCopy(null, 'squad')).toBe('Roll a six to bring a new token into play.')
    expect(ludoHintCopy(snap({ phase: 'finished', turnSeat: null }), 'squad')).toBe(
      'Every token is home. The table is ranked.',
    )
    expect(
      ludoHintCopy(
        snap({
          phase: 'awaiting_move',
          die: 6,
          tokens: [
            [-1, 3, -1, -1],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        }),
        'squad',
      ),
    ).toBe('Six rolled: bring a token into play or move a token six steps.')
    expect(ludoHintCopy(snap({ phase: 'awaiting_move', die: 1 }), 'duo')).toBe(
      'Rolled 1. Pick a token to move it one step.',
    )
    expect(ludoHintCopy(snap({ phase: 'awaiting_move', die: 4 }), 'squad')).toBe(
      'Rolled 4. Pick a token to move it 4 steps.',
    )
    expect(ludoHintCopy(snap({ sixStreak: 2 }), 'squad')).toBe(
      'One more six in a row would forfeit the roll.',
    )
    expect(ludoHintCopy(snap(), 'squad')).toContain('Roll a six to bring a new token into play')
  })
})
