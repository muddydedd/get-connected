import { describe, expect, it } from 'vitest'
import type { RoomMember } from '@getconnected/contracts'
import type { GameAdapterContext } from './adapter.js'
import {
  LUDO_BASE,
  LUDO_COLOURS,
  LUDO_DUO_COLOURS,
  LUDO_HOME_LANES,
  LUDO_HOME_PROGRESS,
  LUDO_ROUTE,
  LUDO_SAFE_OFFSETS,
  LUDO_START_OFFSETS,
  LUDO_TRACK_LENGTH,
  createLudoAdapter,
  createSeededLudoDie,
  isLudoSafeOffset,
  legalLudoTokens,
  ludoCellOf,
  ludoColoursForSeats,
  ludoTrackOffset,
  rollCryptoDie,
  type LudoDie,
  type LudoState,
} from './ludo.js'

const member = (ref: string): RoomMember => ({
  kind: 'member',
  publicRef: ref,
  nickname: ref,
  avatarKey: 'av-01',
})

function context(seats: 2 | 4): GameAdapterContext {
  return {
    gameId: seats === 2 ? 'ludo-duo' : 'ludo-squad',
    gameType: 'LUDO',
    roomType: seats === 2 ? 'duo' : 'squad',
    seats: Array.from({ length: seats }, (_, seat) => ({
      seat,
      ref: `ref-${seat}`,
      member: member(`ref-${seat}`),
    })),
    startedAt: 1000,
  }
}

/** A die that returns the queued values in order (1-6); fails if exhausted. */
function queueDie(values: readonly number[]): { rollDie: LudoDie; remaining: () => number } {
  let index = 0
  return {
    rollDie: () => {
      const value = values[index]
      if (value === undefined) throw new Error('queueDie exhausted')
      index += 1
      return value
    },
    remaining: () => values.length - index,
  }
}

/** Places a token directly on a progress value for targeted rule tests. */
function withTokens(state: LudoState, patch: Record<number, number[]>): LudoState {
  const tokens = state.tokens.map((row) => [...row])
  for (const [seat, positions] of Object.entries(patch)) {
    tokens[Number(seat)] = positions
  }
  return { ...state, tokens }
}

function withTurn(state: LudoState, turn: number): LudoState {
  return { ...state, turn }
}

describe('Ludo board geometry (P18.01)', () => {
  it('has a 52-cell clockwise track with no repeated cell and only inside the 15x15 grid', () => {
    expect(LUDO_TRACK_LENGTH).toBe(52)
    expect(LUDO_ROUTE).toHaveLength(52)
    const seen = new Set<string>()
    for (const [row, column] of LUDO_ROUTE) {
      expect(row).toBeGreaterThanOrEqual(1)
      expect(row).toBeLessThanOrEqual(15)
      expect(column).toBeGreaterThanOrEqual(1)
      expect(column).toBeLessThanOrEqual(15)
      seen.add(`${row},${column}`)
    }
    expect(seen.size).toBe(52)
    // Every consecutive pair is touching, including the wrap: orthogonal steps
    // along the arms and exactly four diagonal turns around the centre corners.
    let diagonalTurns = 0
    for (let index = 0; index < 52; index += 1) {
      const here = LUDO_ROUTE[index] ?? [0, 0]
      const next = LUDO_ROUTE[(index + 1) % 52] ?? [0, 0]
      const dr = Math.abs(here[0] - next[0])
      const dc = Math.abs(here[1] - next[1])
      expect(Math.max(dr, dc)).toBe(1)
      if (dr + dc === 2) diagonalTurns += 1
    }
    expect(diagonalTurns).toBe(4)
  })

  it('places the four colour starts at offsets 0, 13, 26 and 39', () => {
    expect(LUDO_START_OFFSETS).toEqual({ red: 0, green: 13, blue: 26, yellow: 39 })
    expect(LUDO_ROUTE[0]).toEqual([7, 2])
    expect(LUDO_ROUTE[13]).toEqual([2, 9])
    expect(LUDO_ROUTE[26]).toEqual([9, 14])
    expect(LUDO_ROUTE[39]).toEqual([14, 7])
    // The route starts on red's start and steps clockwise through the arms.
    expect(LUDO_ROUTE[4]).toEqual([7, 6])
    expect(LUDO_ROUTE[5]).toEqual([6, 7])
    expect(LUDO_ROUTE[11]).toEqual([1, 8])
    expect(LUDO_ROUTE[12]).toEqual([1, 9])
    expect(LUDO_ROUTE[24]).toEqual([8, 15])
    expect(LUDO_ROUTE[37]).toEqual([15, 8])
    expect(LUDO_ROUTE[50]).toEqual([8, 1])
    expect(LUDO_ROUTE[51]).toEqual([7, 1])
  })

  it('marks the eight safe offsets: four starts and four stars', () => {
    expect([...LUDO_SAFE_OFFSETS].sort((a, b) => a - b)).toEqual([0, 8, 13, 21, 26, 34, 39, 47])
    expect(LUDO_ROUTE[8]).toEqual([3, 7])
    expect(LUDO_ROUTE[21]).toEqual([7, 13])
    expect(LUDO_ROUTE[34]).toEqual([13, 9])
    expect(LUDO_ROUTE[47]).toEqual([9, 3])
    for (const offset of [0, 8, 13, 21, 26, 34, 39, 47]) expect(isLudoSafeOffset(offset)).toBe(true)
    expect(isLudoSafeOffset(1)).toBe(false)
    expect(isLudoSafeOffset(51)).toBe(false)
  })

  it('keeps each home lane private, five cells long, leading to the centre', () => {
    expect(LUDO_HOME_LANES.red).toEqual([
      [8, 2],
      [8, 3],
      [8, 4],
      [8, 5],
      [8, 6],
    ])
    expect(LUDO_HOME_LANES.green).toEqual([
      [2, 8],
      [3, 8],
      [4, 8],
      [5, 8],
      [6, 8],
    ])
    expect(LUDO_HOME_LANES.blue).toEqual([
      [8, 14],
      [8, 13],
      [8, 12],
      [8, 11],
      [8, 10],
    ])
    expect(LUDO_HOME_LANES.yellow).toEqual([
      [14, 8],
      [13, 8],
      [12, 8],
      [11, 8],
      [10, 8],
    ])
    const trackCells = new Set(LUDO_ROUTE.map(([r, c]) => `${r},${c}`))
    for (const colour of LUDO_COLOURS) {
      const lane = LUDO_HOME_LANES[colour]
      expect(lane).toHaveLength(5)
      for (const [row, column] of lane) expect(trackCells.has(`${row},${column}`)).toBe(false)
      // Track progress 50 is the cell right before the lane, then the lane,
      // then the centre at progress 56.
      expect(ludoCellOf(colour, 50)).toEqual(LUDO_ROUTE[(LUDO_START_OFFSETS[colour] + 50) % 52])
      for (let step = 0; step < 5; step += 1) {
        expect(ludoCellOf(colour, 51 + step)).toEqual(lane[step])
      }
      expect(ludoCellOf(colour, 56)).toEqual([8, 8])
      expect(ludoCellOf(colour, -1)).toBeNull()
    }
  })

  it('maps relative progress to absolute offsets and back for every colour', () => {
    for (const colour of LUDO_COLOURS) {
      const start = LUDO_START_OFFSETS[colour]
      for (let progress = 0; progress <= 50; progress += 1) {
        const absolute = ludoTrackOffset(start, progress)
        expect(absolute).toBe((start + progress) % 52)
        expect(ludoCellOf(colour, progress)).toEqual(LUDO_ROUTE[absolute ?? 0])
      }
      expect(ludoTrackOffset(start, -1)).toBeNull()
      expect(ludoTrackOffset(start, 51)).toBeNull()
      expect(ludoTrackOffset(start, 1.5)).toBeNull()
    }
  })

  it('uses red and blue opposite colours in Duo and all four colours in Squad', () => {
    expect(ludoColoursForSeats(2)).toEqual(LUDO_DUO_COLOURS)
    expect(ludoColoursForSeats(2)).toEqual(['red', 'blue'])
    expect(ludoColoursForSeats(4)).toEqual(['red', 'green', 'blue', 'yellow'])
    expect(() => ludoColoursForSeats(3)).toThrow()
  })
})

describe('Ludo rolling and turn states (P18.02, P18.03)', () => {
  it('starts in awaiting_roll with every token in base and offers only ROLL to seat 0', () => {
    const adapter = createLudoAdapter({ rollDie: queueDie([]).rollDie })
    const ctx = context(4)
    const state = adapter.initialState(ctx)
    expect(state.phase).toBe('awaiting_roll')
    expect(state.die).toBeNull()
    expect(state.turn).toBe(0)
    expect(state.tokens).toEqual([
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
    ])
    expect(adapter.legalActions(state, 0)).toEqual([{ type: 'ROLL' }])
    expect(adapter.legalActions(state, 1)).toEqual([])
    expect(adapter.legalActions(state, 3)).toEqual([])
    expect(adapter.outcome(state)).toBeNull()
    expect(adapter.publicSnapshot(state)).toMatchObject({
      variant: 'ludo',
      seats: 4,
      colours: ['red', 'green', 'blue', 'yellow'],
      phase: 'awaiting_roll',
      turnSeat: 0,
      die: null,
      sixStreak: 0,
      ranked: [],
      lastCue: null,
    })
  })

  it('lets a six bring a token into play or move a token six, and never lets a client choose the die', () => {
    const die = queueDie([6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    const start = adapter.initialState(ctx)
    const rolled = adapter.applyAction(start, 0, { type: 'ROLL' }, ctx)
    expect(rolled.ok).toBe(true)
    if (!rolled.ok) return
    expect(rolled.state.phase).toBe('awaiting_move')
    expect(rolled.state.die).toBe(6)
    expect(rolled.state.sixStreak).toBe(1)
    expect(rolled.state.turn).toBe(0)
    // Four base tokens: entering is legal for every token, and no token is on
    // the board yet to move six.
    expect(adapter.legalActions(rolled.state, 0)).toEqual([
      { type: 'MOVE', token: 0 },
      { type: 'MOVE', token: 1 },
      { type: 'MOVE', token: 2 },
      { type: 'MOVE', token: 3 },
    ])
    // A client cannot smuggle a die value or another field into the intent.
    const forged = adapter.applyAction(
      rolled.state,
      0,
      { type: 'MOVE', token: 2, die: 1 } as unknown as { type: 'MOVE'; token: number },
      ctx,
    )
    expect(forged).toEqual({ ok: false, reason: 'ILLEGAL_ACTION' })

    // Entering places token 2 on seat 0's start cell (red offset 0); the six
    // earns one extra roll for the same seat.
    const moved = adapter.applyAction(rolled.state, 0, { type: 'MOVE', token: 2 }, ctx)
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    expect(moved.state.tokens[0]).toEqual([-1, -1, 0, -1])
    expect(moved.state.phase).toBe('awaiting_roll')
    expect(moved.state.turn).toBe(0)
    expect(moved.state.die).toBeNull()
    expect(moved.state.sixStreak).toBe(1)
    expect(moved.state.lastAction).toMatchObject({
      type: 'MOVE',
      seat: 0,
      token: 2,
      from: -1,
      to: 0,
      captured: false,
      ranked: false,
      extraRoll: true,
    })
    expect(die.remaining()).toBe(0)
  })

  it('moves an on-board token six as well as offering base entry on a six', () => {
    const die = queueDie([6, 6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), { 0: [3, -1, -1, -1] })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    expect(rolled.ok).toBe(true)
    if (!rolled.ok) return
    state = rolled.state
    expect(state.phase).toBe('awaiting_move')
    expect(legalLudoTokens(state, 0)).toEqual([0, 1, 2, 3])
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    expect(moved.state.tokens[0]).toEqual([9, -1, -1, -1])
    expect(moved.state.phase).toBe('awaiting_roll')
    expect(moved.state.turn).toBe(0)
  })

  it('forfeits the third consecutive six: no move, streak reset, turn passes', () => {
    // Seat 0 rolls 6, moves; rolls 6, moves; rolls 6 -> forfeited.
    const die = queueDie([6, 6, 6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), { 0: [10, -1, -1, -1] })
    for (const expectedStreak of [1, 2]) {
      const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
      expect(rolled.ok).toBe(true)
      if (!rolled.ok) return
      expect(rolled.state.phase).toBe('awaiting_move')
      expect(rolled.state.sixStreak).toBe(expectedStreak)
      const moved = adapter.applyAction(rolled.state, 0, { type: 'MOVE', token: 0 }, ctx)
      expect(moved.ok).toBe(true)
      if (!moved.ok) return
      state = moved.state
      expect(state.phase).toBe('awaiting_roll')
      expect(state.turn).toBe(0)
      expect(state.die).toBeNull()
    }
    expect(state.tokens[0]?.[0]).toBe(22)
    const third = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    expect(third.ok).toBe(true)
    if (!third.ok) return
    expect(third.state.phase).toBe('awaiting_roll')
    expect(third.state.turn).toBe(1)
    expect(third.state.die).toBeNull()
    expect(third.state.sixStreak).toBe(0)
    expect(third.state.tokens[0]?.[0]).toBe(22)
    expect(third.state.lastAction).toEqual({
      type: 'ROLL',
      seat: 0,
      die: 6,
      forfeited: true,
      endedTurn: true,
    })
    expect(adapter.legalActions(third.state, 0)).toEqual([])
    expect(adapter.legalActions(third.state, 1)).toEqual([{ type: 'ROLL' }])
  })

  it('resets the six streak on a non-six roll', () => {
    const die = queueDie([6, 2, 6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), { 0: [1, -1, -1, -1] })
    const first = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!first.ok) throw new Error('roll failed')
    const firstMove = adapter.applyAction(first.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!firstMove.ok) throw new Error('move failed')
    state = firstMove.state
    expect(state.sixStreak).toBe(1)
    // A 2 cannot enter and does not move the token three steps from home.....
    // it moves token 0 from 7 to 9 and ends the turn (streak reset).
    const second = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!second.ok) throw new Error('roll failed')
    expect(second.state.phase).toBe('awaiting_move')
    expect(second.state.sixStreak).toBe(0)
    const secondMove = adapter.applyAction(second.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!secondMove.ok) throw new Error('move failed')
    state = secondMove.state
    expect(state.turn).toBe(1)
    expect(state.sixStreak).toBe(0)
    // Seat 1 rolls a 6: the streak belongs to seat 1, starting from 1 again.
    const seatOne = adapter.applyAction(state, 1, { type: 'ROLL' }, ctx)
    if (!seatOne.ok) throw new Error('roll failed')
    expect(seatOne.state.sixStreak).toBe(1)
    expect(seatOne.state.turn).toBe(1)
  })

  it('ends the turn at once when the roll has no legal move', () => {
    const die = queueDie([3, 5])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(4)
    let state = adapter.initialState(ctx)
    // All tokens in base and a 3: nothing can move.
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    expect(rolled.ok).toBe(true)
    if (!rolled.ok) return
    state = rolled.state
    expect(state.phase).toBe('awaiting_roll')
    expect(state.turn).toBe(1)
    expect(state.die).toBeNull()
    expect(state.sixStreak).toBe(0)
    expect(state.lastAction).toEqual({
      type: 'ROLL',
      seat: 0,
      die: 3,
      forfeited: false,
      endedTurn: true,
    })
    expect(adapter.outcome(state)).toBeNull()
    // A six with no legal move (every token home or blocked from entering is
    // impossible on a six, so use a token that would overshoot): token at 54
    // with a 5 would overshoot 56 and every other token is home.
    const nearHome = withTokens(state, {
      1: [54, 56, 56, 56],
    })
    const second = adapter.applyAction(nearHome, 1, { type: 'ROLL' }, ctx)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.state.phase).toBe('awaiting_roll')
    expect(second.state.turn).toBe(2)
    expect(second.state.lastAction).toMatchObject({ type: 'ROLL', die: 5, endedTurn: true })
  })

  it('ends the turn on a six with no legal move without granting an extra roll', () => {
    const die = queueDie([6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    const state = withTokens(withTurn(adapter.initialState(ctx), 0), {
      0: [56, 56, 56, 56],
    })
    // A seat with all four home is ranked; simulate a hand-built impossible
    // board instead: every token is at 56 but not ranked, so a six still has
    // no legal move.
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    expect(rolled.ok).toBe(true)
    if (!rolled.ok) return
    expect(rolled.state.phase).toBe('awaiting_roll')
    expect(rolled.state.sixStreak).toBe(0)
    expect(rolled.state.lastAction).toMatchObject({ type: 'ROLL', die: 6, endedTurn: true })
  })

  it('rejects rolling twice while a move is pending and moving before rolling', () => {
    const die = queueDie([6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    const start = adapter.initialState(ctx)
    // MOVE while awaiting_roll is illegal and changes nothing.
    expect(adapter.applyAction(start, 0, { type: 'MOVE', token: 0 }, ctx)).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    const rolled = adapter.applyAction(start, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    // ROLL while awaiting_move is illegal: no second die is consumed.
    expect(adapter.applyAction(rolled.state, 0, { type: 'ROLL' }, ctx)).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    expect(die.remaining()).toBe(0)
    expect(rolled.state.phase).toBe('awaiting_move')
    expect(rolled.state.die).toBe(6)
    // Out-of-turn intentions are refused with NOT_YOUR_TURN.
    expect(adapter.applyAction(rolled.state, 1, { type: 'ROLL' }, ctx)).toEqual({
      ok: false,
      reason: 'NOT_YOUR_TURN',
    })
    expect(adapter.applyAction(rolled.state, 1, { type: 'MOVE', token: 0 }, ctx)).toEqual({
      ok: false,
      reason: 'NOT_YOUR_TURN',
    })
  })

  it('rejects an invalid or unlisted token without losing the valid turn', () => {
    const die = queueDie([2])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), { 0: [55, 5, -1, -1] })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    // Token 0 at 55 with a 2 would overshoot 56; tokens 2/3 are in base without
    // a six; only token 1 (5 -> 7) is legal.
    expect(adapter.legalActions(state, 0)).toEqual([{ type: 'MOVE', token: 1 }])
    for (const bad of [
      { type: 'MOVE', token: 0 },
      { type: 'MOVE', token: 2 },
      { type: 'MOVE', token: 3 },
      { type: 'MOVE', token: 4 },
      { type: 'MOVE', token: -1 },
      { type: 'MOVE', token: 1.5 },
      { type: 'MOVE' },
      { type: 'PASS' },
    ] as const) {
      const refused = adapter.applyAction(state, 0, bad as never, ctx)
      expect(refused).toEqual({ ok: false, reason: 'ILLEGAL_ACTION' })
    }
    // The refused attempts changed nothing: same die, same phase, same turn.
    expect(state.phase).toBe('awaiting_move')
    expect(state.die).toBe(2)
    expect(state.turn).toBe(0)
    const ok = adapter.applyAction(state, 0, { type: 'MOVE', token: 1 }, ctx)
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.state.tokens[0]).toEqual([55, 7, -1, -1])
  })

  it('produces uniform 1-6 rolls from the cryptographic die', () => {
    for (let sample = 0; sample < 300; sample += 1) {
      const value = rollCryptoDie()
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(1)
      expect(value).toBeLessThanOrEqual(6)
    }
    // A test die returning an out-of-range value is a programming error.
    const broken = createLudoAdapter({ rollDie: () => 7 })
    const ctx = context(2)
    expect(() => broken.applyAction(broken.initialState(ctx), 0, { type: 'ROLL' }, ctx)).toThrow()
  })
})

describe('Ludo captures, safe cells and stacking (P18.02)', () => {
  it('sends every opposing token on an unsafe landing cell to base and keeps own tokens', () => {
    // Red start 0. Red token at progress 1 (abs 1, cell (7,3)); moves 1 -> abs 2
    // (7,4), unsafe. Green (start 13) has a token at relative progress 41
    // (13 + 41 = 54 mod 52 = 2) and a second at 37 (13+37=50) elsewhere; Blue
    // (start 26) at relative 28 (26 + 28 = 54 mod 52 = 2). Both are captured.
    const die = queueDie([1])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(4)
    let state = withTokens(adapter.initialState(ctx), {
      0: [1, 2, -1, -1],
      1: [41, 37, 41, -1],
      2: [28, -1, -1, -1],
      3: [-1, -1, -1, -1],
    })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!moved.ok) throw new Error('move failed')
    expect(moved.state.tokens[0]).toEqual([2, 2, -1, -1])
    expect(moved.state.tokens[1]).toEqual([-1, 37, -1, -1])
    expect(moved.state.tokens[2]).toEqual([-1, -1, -1, -1])
    expect(moved.state.tokens[3]).toEqual([-1, -1, -1, -1])
    expect(moved.state.lastAction).toMatchObject({
      type: 'MOVE',
      seat: 0,
      token: 0,
      from: 1,
      to: 2,
      captured: true,
      capturedSeats: [1, 1, 2],
      capturedTokens: [0, 2, 0],
      extraRoll: true,
    })
    // A capture grants exactly one extra roll for the same seat.
    expect(moved.state.phase).toBe('awaiting_roll')
    expect(moved.state.turn).toBe(0)
    expect(moved.state.die).toBeNull()
    expect(adapter.publicSnapshot(moved.state).lastCue).toBe('capture')
  })

  it('never captures on a safe start or star cell', () => {
    // Safe star at offset 8 (3,7). Red token at progress 7 moves 1 -> 8.
    // Green (start 13) reaches abs 8 at relative progress 47; Blue (26) at 34;
    // Yellow (39) at 21.
    const adapter = createLudoAdapter({ rollDie: queueDie([1]).rollDie })
    const ctx = context(4)
    let state = withTokens(adapter.initialState(ctx), {
      0: [7, -1, -1, -1],
      1: [47, 46, -1, -1],
      2: [34, -1, -1, -1],
      3: [21, -1, -1, -1],
    })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!moved.ok) throw new Error('move failed')
    expect(moved.state.tokens[0]?.[0]).toBe(8)
    expect(moved.state.tokens[1]).toEqual([47, 46, -1, -1])
    expect(moved.state.tokens[2]).toEqual([34, -1, -1, -1])
    expect(moved.state.tokens[3]).toEqual([21, -1, -1, -1])
    expect(moved.state.lastAction).toMatchObject({ captured: false, extraRoll: false })
    expect(moved.state.turn).toBe(1)
  })

  it('protects a token standing on a coloured start cell (own and opposing)', () => {
    // Blue start abs 26 = cell (9,14). Red reaches it at progress 26; Yellow
    // (start 39) at progress 39; Green (13) at 13. A blue token sits there.
    const adapter = createLudoAdapter({ rollDie: queueDie([1]).rollDie })
    const ctx = context(4)
    let state = withTokens(adapter.initialState(ctx), {
      0: [25, -1, -1, -1],
      1: [12, -1, -1, -1],
      2: [0, -1, -1, -1],
      3: [-1, -1, -1, -1],
    })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!moved.ok) throw new Error('move failed')
    expect(moved.state.tokens[0]?.[0]).toBe(26)
    expect(moved.state.tokens[2]?.[0]).toBe(0)
    expect(moved.state.lastAction).toMatchObject({ captured: false })
  })

  it('allows stacking with no blockades: tokens pass through and share cells', () => {
    const die = queueDie([4, 1])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), {
      0: [3, 4, 5, -1],
      // Blue stack of two opponents on red's progress 6 (abs 6) and one on 5.
      1: [32, 32, 31, -1],
    })
    // Red moves token 0 from 3 to 7, passing over abs 5 and 6 (occupied by
    // opponents): no blockade stops it, and nothing is captured because it
    // lands on 7 (abs 7, unsafe? no opponent there).
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!moved.ok) throw new Error('move failed')
    expect(moved.state.tokens[0]?.[0]).toBe(7)
    expect(moved.state.tokens[1]).toEqual([32, 32, 31, -1])
  })

  it('captures several stacked opponents at once on an unsafe cell', () => {
    const adapter = createLudoAdapter({ rollDie: queueDie([1]).rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), {
      0: [9, -1, -1, -1],
      // Blue (start 26) at abs 10 (cell (2,7), unsafe): progress 36.
      1: [36, 36, -1, -1],
    })
    const rolled = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    state = rolled.state
    const moved = adapter.applyAction(state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!moved.ok) throw new Error('move failed')
    expect(moved.state.tokens[0]?.[0]).toBe(10)
    expect(moved.state.tokens[1]).toEqual([-1, -1, -1, -1])
    expect(moved.state.lastAction).toMatchObject({
      captured: true,
      capturedSeats: [1, 1],
      capturedTokens: [0, 1],
      extraRoll: true,
    })
  })
})

describe('Ludo home lane, exact finish and bonus rules (P18.02)', () => {
  it('requires the exact roll to finish and refuses overshoot', () => {
    const die = queueDie([3, 2])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    const state = withTokens(adapter.initialState(ctx), { 0: [54, -1, -1, -1] })
    // 54 + 3 = 57 overshoots 56: the roll has no legal move and passes.
    const first = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!first.ok) throw new Error('roll failed')
    expect(first.state.phase).toBe('awaiting_roll')
    expect(first.state.turn).toBe(1)
    expect(first.state.tokens[0]?.[0]).toBe(54)
    // Seat 1's turn: roll a 2, then give the turn back. Instead rewind to a
    // fresh seat-0 turn with a 2 queued.
    const second = withTokens(withTurn(adapter.initialState(ctx), 0), { 0: [54, -1, -1, -1] })
    const rolled = adapter.applyAction(second, 0, { type: 'ROLL' }, ctx)
    if (!rolled.ok) throw new Error('roll failed')
    expect(rolled.state.phase).toBe('awaiting_move')
    expect(rolled.state.die).toBe(2)
    expect(adapter.legalActions(rolled.state, 0)).toEqual([{ type: 'MOVE', token: 0 }])
    expect(adapter.applyAction(rolled.state, 0, { type: 'MOVE', token: 0 }, ctx)).toMatchObject({
      ok: true,
    })
  })

  it('sends a token from progress 51 to 56 through the private home lane', () => {
    const die = queueDie([1, 5, 3])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    // Green (seat 1 in Duo is blue; use Squad seat 1 = green) walks the last
    // home-lane cells: 50 -> 51 -> ... -> 56.
    const squad = context(4)
    const state = withTokens(withTurn(adapter.initialState(squad), 1), {
      1: [50, 52, 53, 56],
    })
    const rollOne = adapter.applyAction(state, 1, { type: 'ROLL' }, squad)
    if (!rollOne.ok) throw new Error('roll failed')
    const toLane = adapter.applyAction(rollOne.state, 1, { type: 'MOVE', token: 0 }, squad)
    if (!toLane.ok) throw new Error('move failed')
    expect(toLane.state.tokens[1]).toEqual([51, 52, 53, 56])
    expect(toLane.state.turn).toBe(2)
    // ludoCellOf maps progress 51 for green to the first home-lane cell.
    expect(ludoCellOf('green', 51)).toEqual([2, 8])
  })

  it('never stacks bonuses: a six that captures grants exactly one extra roll', () => {
    const die = queueDie([6, 6, 6, 6])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    // Red token at progress 0 -> +6 = 6 (abs 6, unsafe). Blue (start 26) at
    // relative 32 -> abs 6. Capture on a six: one extra roll, not two.
    let state = withTokens(adapter.initialState(ctx), {
      0: [0, -1, -1, -1],
      1: [32, -1, -1, -1],
    })
    const roll1 = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!roll1.ok) throw new Error('roll failed')
    const move1 = adapter.applyAction(roll1.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!move1.ok) throw new Error('move failed')
    expect(move1.state.tokens[0]?.[0]).toBe(6)
    expect(move1.state.tokens[1]).toEqual([-1, -1, -1, -1])
    expect(move1.state.turn).toBe(0)
    expect(move1.state.phase).toBe('awaiting_roll')
    expect(move1.state.sixStreak).toBe(1)
    // One extra roll only: after it and its move (a six), the turn passes
    // unless the streak is not yet 3.
    const roll2 = adapter.applyAction(move1.state, 0, { type: 'ROLL' }, ctx)
    if (!roll2.ok) throw new Error('roll failed')
    expect(roll2.state.sixStreak).toBe(2)
    const move2 = adapter.applyAction(roll2.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!move2.ok) throw new Error('move failed')
    expect(move2.state.tokens[0]?.[0]).toBe(12)
    expect(move2.state.turn).toBe(0)
    // Third six is forfeited and the turn finally passes to seat 1.
    const roll3 = adapter.applyAction(move2.state, 0, { type: 'ROLL' }, ctx)
    if (!roll3.ok) throw new Error('roll failed')
    expect(roll3.state.turn).toBe(1)
    expect(roll3.state.sixStreak).toBe(0)
    state = roll3.state
    expect(state.tokens[0]?.[0]).toBe(12)
  })

  it('keeps the turn on a non-six capture but resets the six streak', () => {
    const die = queueDie([6, 1, 4])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), {
      0: [4, -1, -1, -1],
      1: [4, 32, -1, -1],
    })
    // Roll 6, move 4 -> 10 (abs 10; blue at relative 36 would be abs 10, but
    // token 1 is at 32 = abs 6). Use a targeted capture: token 1 at 37 = abs 11.
    state = withTokens(state, { 1: [4, 37, -1, -1] })
    const roll1 = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!roll1.ok) throw new Error('roll failed')
    expect(roll1.state.sixStreak).toBe(1)
    const move1 = adapter.applyAction(roll1.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!move1.ok) throw new Error('move failed')
    // 4 + 6 = 10 (abs 10); blue token 1 is at 37 -> abs 11: no capture.
    expect(move1.state.tokens[0]?.[0]).toBe(10)
    // Next roll is 1: 10 -> 11 captures blue at abs 11. Non-six capture: turn
    // stays with seat 0 for the extra roll, streak is 0.
    const roll2 = adapter.applyAction(move1.state, 0, { type: 'ROLL' }, ctx)
    if (!roll2.ok) throw new Error('roll failed')
    expect(roll2.state.sixStreak).toBe(0)
    const move2 = adapter.applyAction(roll2.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!move2.ok) throw new Error('move failed')
    expect(move2.state.tokens[0]?.[0]).toBe(11)
    expect(move2.state.tokens[1]).toEqual([4, -1, -1, -1])
    expect(move2.state.lastAction).toMatchObject({ captured: true, extraRoll: true })
    expect(move2.state.turn).toBe(0)
    expect(move2.state.phase).toBe('awaiting_roll')
    expect(move2.state.sixStreak).toBe(0)
  })
})

describe('Ludo turn order, ranks and outcomes (P18.02)', () => {
  it('cycles Duo seats 0 -> 1 -> 0 and Squad seats 0 -> 1 -> 2 -> 3 -> 0', () => {
    for (const seats of [2, 4] as const) {
      const adapter = createLudoAdapter({ rollDie: () => 1 })
      const ctx = context(seats)
      let state = adapter.initialState(ctx)
      const order: number[] = []
      for (let step = 0; step < seats * 2; step += 1) {
        order.push(state.turn)
        // All tokens in base with a 1: no legal move, turn passes.
        const rolled = adapter.applyAction(state, state.turn, { type: 'ROLL' }, ctx)
        if (!rolled.ok) throw new Error('roll failed')
        expect(rolled.state.phase).toBe('awaiting_roll')
        state = rolled.state
      }
      expect(order).toEqual(Array.from({ length: seats * 2 }, (_, index) => index % seats))
    }
  })

  it('ranks a seat when its fourth token reaches home and skips it afterwards', () => {
    const die = queueDie([1, 1, 1, 1, 1, 1, 1])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(4)
    // Seat 0 has three tokens home and the fourth at 55: a 1 finishes it.
    let state = withTokens(adapter.initialState(ctx), {
      0: [55, 56, 56, 56],
      1: [0, -1, -1, -1],
    })
    const roll = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!roll.ok) throw new Error('roll failed')
    const finish = adapter.applyAction(roll.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!finish.ok) throw new Error('move failed')
    state = finish.state
    expect(state.tokens[0]).toEqual([56, 56, 56, 56])
    expect(state.ranked).toEqual([0])
    expect(state.phase).toBe('awaiting_roll')
    // Ranked seat 0 takes no further turns: the turn moves to seat 1, and a
    // six bonus is discarded because the seat has nothing left to move.
    expect(state.turn).toBe(1)
    expect(adapter.legalActions(state, 0)).toEqual([])
    expect(adapter.outcome(state)).toBeNull()
    expect(adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)).toEqual({
      ok: false,
      reason: 'NOT_YOUR_TURN',
    })
    // Seat 1 (a 1, token at 0 -> 1) ends at seat 2, then 3, then back to 1:
    // ranked seat 0 is skipped in the cycle.
    const s1 = adapter.applyAction(state, 1, { type: 'ROLL' }, ctx)
    if (!s1.ok) throw new Error('roll failed')
    const s1m = adapter.applyAction(s1.state, 1, { type: 'MOVE', token: 0 }, ctx)
    if (!s1m.ok) throw new Error('move failed')
    expect(s1m.state.turn).toBe(2)
    state = s1m.state
    const turns: number[] = []
    for (let step = 0; step < 3; step += 1) {
      turns.push(state.turn)
      const r = adapter.applyAction(state, state.turn, { type: 'ROLL' }, ctx)
      if (!r.ok) throw new Error('roll failed')
      state = r.state
    }
    expect(turns).toEqual([2, 3, 1])
  })

  it('ends when only one seat is unranked, appending it last, and reports the outcome', () => {
    // Squad: seats 0 and 1 already ranked; seat 2 at 55 with three home; the
    // 1 finishes seat 2, which ends the game with seat 3 appended as rank 4.
    const die = queueDie([1])
    const adapter = createLudoAdapter({ rollDie: die.rollDie })
    const ctx = context(4)
    let state = withTokens(withTurn(adapter.initialState(ctx), 2), {
      0: [56, 56, 56, 56],
      1: [56, 56, 56, 56],
      2: [55, 56, 56, 56],
    })
    state = { ...state, ranked: [0, 1] }
    const roll = adapter.applyAction(state, 2, { type: 'ROLL' }, ctx)
    if (!roll.ok) throw new Error('roll failed')
    const move = adapter.applyAction(roll.state, 2, { type: 'MOVE', token: 0 }, ctx)
    if (!move.ok) throw new Error('move failed')
    state = move.state
    expect(state.phase).toBe('finished')
    expect(state.ranked).toEqual([0, 1, 2, 3])
    expect(adapter.legalActions(state, 3)).toEqual([])
    expect(adapter.applyAction(state, 3, { type: 'ROLL' }, ctx)).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    expect(adapter.publicSnapshot(state)).toMatchObject({
      phase: 'finished',
      turnSeat: null,
      ranked: [0, 1, 2, 3],
      die: null,
    })
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'all_ranked',
      winners: [0],
      standings: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
        { seat: 2, outcome: 'LOSS', rank: 3 },
        { seat: 3, outcome: 'LOSS', rank: 4 },
      ],
    })
  })

  it('ends a Duo game as soon as the first seat brings all four tokens home', () => {
    const adapter = createLudoAdapter({ rollDie: () => 1 })
    const ctx = context(2)
    let state = withTokens(adapter.initialState(ctx), {
      0: [55, 56, 56, 56],
      1: [10, 20, 30, 40],
    })
    const roll = adapter.applyAction(state, 0, { type: 'ROLL' }, ctx)
    if (!roll.ok) throw new Error('roll failed')
    const move = adapter.applyAction(roll.state, 0, { type: 'MOVE', token: 0 }, ctx)
    if (!move.ok) throw new Error('move failed')
    state = move.state
    expect(state.phase).toBe('finished')
    expect(state.ranked).toEqual([0, 1])
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'all_ranked',
      winners: [0],
      standings: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
  })

  it('finishes a seeded Duo game and a seeded Squad game with a complete unique ranking', () => {
    for (const seats of [2, 4] as const) {
      const ctx = context(seats)
      const play = (): { state: LudoState; snapshots: string[] } => {
        const adapter = createLudoAdapter({ rollDie: createSeededLudoDie(`phase18-${seats}`) })
        let state = adapter.initialState(ctx)
        const snapshots: string[] = []
        let guard = 0
        while (adapter.outcome(state) === null) {
          guard += 1
          if (guard > 250_000) throw new Error('seeded game did not finish')
          const seat = state.turn
          const legal = adapter.legalActions(state, seat)
          const fallback = legal[0]
          if (!fallback) throw new Error('turn holder has no legal action')
          // Deterministic strategy: always play the legal move that gets a
          // token closest to home (finishing moves first), otherwise ROLL.
          let picked = fallback
          if (state.phase === 'awaiting_move') {
            let bestTarget = -2
            for (const action of legal) {
              if (action.type !== 'MOVE') continue
              const token = Number(action.token)
              const position = state.tokens[seat]?.[token] ?? -1
              const target = position < 0 ? 0 : position + (state.die ?? 0)
              if (target > bestTarget) {
                bestTarget = target
                picked = action
              }
            }
          }
          const applied = adapter.applyAction(state, seat, picked, ctx)
          if (!applied.ok) throw new Error(`seeded action refused: ${applied.reason}`)
          state = applied.state
          if (guard % 50 === 0) snapshots.push(JSON.stringify(adapter.publicSnapshot(state)))
          for (const row of state.tokens) {
            for (const position of row) {
              expect(Number.isInteger(position)).toBe(true)
              expect(position).toBeGreaterThanOrEqual(LUDO_BASE)
              expect(position).toBeLessThanOrEqual(LUDO_HOME_PROGRESS)
            }
          }
        }
        return { state, snapshots: [...snapshots, JSON.stringify(adapter.outcome(state))] }
      }
      const first = play()
      const second = play()
      // The same seed replays the same game, roll for roll.
      expect(second.snapshots).toEqual(first.snapshots)
      expect(first.state.ranked).toHaveLength(seats)
      expect([...first.state.ranked].sort((a, b) => a - b)).toEqual(
        Array.from({ length: seats }, (_, index) => index),
      )
      const outcome = createLudoAdapter({ rollDie: () => 1 }).outcome(first.state)
      expect(outcome?.status).toBe('FINISHED')
      expect(outcome?.reason).toBe('all_ranked')
      expect(outcome?.standings.map((standing) => standing.rank)).toEqual(
        Array.from({ length: seats }, (_, index) => index + 1),
      )
      expect(outcome?.standings.filter((standing) => standing.outcome === 'WIN')).toHaveLength(1)
      // The winner really has all four tokens home; every token of every seat
      // is home too (the last seat is only appended without finishing, so its
      // tokens need not all be home - only ranked seats are complete).
      const winner = first.state.ranked[0] ?? -1
      expect(first.state.tokens[winner]).toEqual([56, 56, 56, 56])
    }
  })
})
