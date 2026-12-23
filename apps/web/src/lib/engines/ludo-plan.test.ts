import { describe, expect, it } from 'vitest'
import { LUDO_BASE, ludoCellOf, type LudoColour } from '@getconnected/contracts'
import type { LudoSnapshot } from '@/lib/ludo'
import {
  EMPTY_LUDO_PLAN,
  isWebglAvailable,
  ludoPathPoints,
  ludoTokenPixel,
  planLudoAnimation,
} from './ludo'

/**
 * Phase 18 Babylon.js layer, pure planning (P18.04): where a token sits in
 * board pixels, which cells a move walks through, and when motion is planned.
 * Motion happens only for an actual roll or move (a higher rollCount or
 * moveCount); a reconnect replay or a re-fetched view stays still.
 */

const COLOURS: LudoColour[] = ['red', 'green', 'blue', 'yellow']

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

describe('ludoTokenPixel', () => {
  it('places base tokens at their 48px slot centre', () => {
    const [x, y] = ludoTokenPixel('red', 0, LUDO_BASE) ?? [0, 0]
    // red origin (1,1) + slot 0 offset 1.1316 cells -> centre 2.1316 cells.
    expect(x).toBeCloseTo((1 + 1.1316 - 0.5) * 38, 3)
    expect(y).toBeCloseTo((1 + 1.1316 - 0.5) * 38, 3)
    const [bx, by] = ludoTokenPixel('blue', 3, LUDO_BASE) ?? [0, 0]
    expect(bx).toBeCloseTo((10 + 3.8684 - 0.5) * 38, 3)
    expect(by).toBeCloseTo((10 + 3.8684 - 0.5) * 38, 3)
    const [gx, gy] = ludoTokenPixel('green', 1, LUDO_BASE) ?? [0, 0]
    expect(gx).toBeCloseTo((10 + 3.8684 - 0.5) * 38, 3)
    expect(gy).toBeCloseTo((1 + 1.1316 - 0.5) * 38, 3)
  })

  it('places track, home-lane and home tokens on cell centres', () => {
    // red progress 2 -> route[2] (7,4) -> centre (3*38+19, 6*38+19).
    expect(ludoTokenPixel('red', 2, 2)).toEqual([133, 247])
    // green start (2,9).
    expect(ludoTokenPixel('green', 0, 0)).toEqual([323, 57])
    // blue start (9,14).
    expect(ludoTokenPixel('blue', 1, 0)).toEqual([513, 323])
    // yellow start (14,7).
    expect(ludoTokenPixel('yellow', 2, 0)).toEqual([247, 513])
    // red home lane first cell (8,2).
    expect(ludoTokenPixel('red', 0, 51)).toEqual([57, 285])
    // yellow home lane last cell (10,8).
    expect(ludoTokenPixel('yellow', 0, 55)).toEqual([285, 361])
    // every colour finishes on the centre cell (8,8).
    for (const colour of COLOURS) {
      expect(ludoTokenPixel(colour, 0, 56)).toEqual([285, 285])
    }
  })

  it('returns null for a position off the play surface', () => {
    expect(ludoTokenPixel('red', 0, -2)).toBeNull()
    expect(ludoTokenPixel('red', 0, 57)).toBeNull()
  })
})

describe('ludoPathPoints', () => {
  it('returns no path for a no-op move', () => {
    expect(ludoPathPoints('red', 0, 4, 4)).toEqual([])
  })

  it('jumps from the base to the start cell when a six enters', () => {
    const points = ludoPathPoints('red', 0, LUDO_BASE, 0)
    expect(points).toHaveLength(2)
    expect(points[0]).toEqual(ludoTokenPixel('red', 0, LUDO_BASE))
    expect(points[1]).toEqual(ludoCellOf('red', 0) ? [57, 247] : null)
  })

  it('continues from the start cell when a token enters and moves further', () => {
    const points = ludoPathPoints('red', 0, LUDO_BASE, 3)
    expect(points).toHaveLength(5)
    expect(points[0]).toEqual(ludoTokenPixel('red', 0, LUDO_BASE))
    expect(points[1]).toEqual([57, 247])
    expect(points[4]).toEqual(ludoTokenPixel('red', 0, 3))
  })

  it('visits every track cell in order', () => {
    const points = ludoPathPoints('red', 2, 2, 5)
    // route[2] (7,4) -> route[3] (7,5) -> route[4] (7,6) -> route[5] (6,7).
    expect(points).toEqual([
      [133, 247],
      [171, 247],
      [209, 247],
      [247, 209],
    ])
  })

  it('walks through the home lane and finishes exactly on the centre cell', () => {
    const lane = ludoPathPoints('red', 0, 54, 56)
    expect(lane).toEqual([ludoTokenPixel('red', 0, 54), ludoTokenPixel('red', 0, 55), [285, 285]])
    const fromTrack = ludoPathPoints('blue', 1, 50, 53)
    expect(fromTrack).toHaveLength(4)
    expect(fromTrack[0]).toEqual(ludoTokenPixel('blue', 1, 50))
    expect(fromTrack[3]).toEqual(ludoTokenPixel('blue', 1, 53))
  })
})

describe('planLudoAnimation', () => {
  const rollAction = { type: 'ROLL' as const, seat: 1, die: 4, forfeited: false, endedTurn: true }

  it('never animates the first snapshot', () => {
    expect(planLudoAnimation(null, snap({ rollCount: 3, lastAction: rollAction }))).toBe(
      EMPTY_LUDO_PLAN,
    )
  })

  it('plans a die tumble when the roll counter increases', () => {
    const plan = planLudoAnimation(
      snap({ rollCount: 2 }),
      snap({ rollCount: 3, sixStreak: 0, lastAction: rollAction }),
    )
    expect(plan).toEqual({ roll: { seat: 1, die: 4 }, moves: [], captures: [] })
  })

  it('plans a token path when the move counter increases', () => {
    const plan = planLudoAnimation(
      snap({
        tokens: [
          [-1, -1, 2, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        moveCount: 5,
        rollCount: 6,
      }),
      snap({
        tokens: [
          [-1, -1, 5, -1],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
        moveCount: 6,
        rollCount: 6,
        lastAction: { type: 'MOVE', seat: 0, token: 2, from: 2, to: 5, captured: false },
      }),
    )
    expect(plan.roll).toBeNull()
    expect(plan.captures).toEqual([])
    expect(plan.moves).toHaveLength(1)
    expect(plan.moves[0]).toMatchObject({ seat: 0, token: 2, colour: 'red', from: 2, to: 5 })
    expect(plan.moves[0]?.points).toEqual(ludoPathPoints('red', 2, 2, 5))
  })

  it('plans captured rival tokens flying back to their base slots', () => {
    const prev = snap({
      tokens: [
        [-1, 0, 23, -1],
        [0, 0, 0, 0],
        [-1, 13, -1, -1],
        [0, 0, 0, 0],
      ],
      moveCount: 7,
      rollCount: 9,
    })
    const next = snap({
      tokens: [
        [-1, 0, 26, -1],
        [0, 0, 0, 0],
        [-1, -1, -1, -1],
        [0, 0, 0, 0],
      ],
      moveCount: 8,
      rollCount: 9,
      lastAction: {
        type: 'MOVE',
        seat: 0,
        token: 2,
        from: 23,
        to: 26,
        captured: true,
        capturedSeats: [2],
        capturedTokens: [1],
        extraRoll: true,
      },
    })
    const plan = planLudoAnimation(prev, next)
    expect(plan.moves).toHaveLength(1)
    expect(plan.captures).toHaveLength(1)
    const landing = ludoTokenPixel('red', 2, 26)
    const base = ludoTokenPixel('blue', 1, LUDO_BASE)
    expect(plan.captures[0]).toEqual({
      seat: 2,
      token: 1,
      colour: 'blue',
      points: [landing, base],
    })
  })

  it('stays still for a reconnect replay or re-fetched view with the same counters', () => {
    const prev = snap({
      tokens: [
        [-1, -1, 2, -1],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      moveCount: 5,
      rollCount: 6,
      lastAction: { type: 'MOVE', seat: 0, token: 2, from: 0, to: 2 },
    })
    const replayed = snap({
      tokens: [
        [-1, -1, 5, -1],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      moveCount: 5,
      rollCount: 6,
      lastAction: { type: 'MOVE', seat: 0, token: 2, from: 2, to: 5 },
    })
    expect(planLudoAnimation(prev, replayed)).toBe(EMPTY_LUDO_PLAN)
    const replayRoll = snap({ rollCount: 6, lastAction: rollAction })
    expect(planLudoAnimation(snap({ rollCount: 6 }), replayRoll)).toBe(EMPTY_LUDO_PLAN)
  })

  it('ignores a counter change whose lastAction does not describe it', () => {
    const prev = snap({ moveCount: 1, rollCount: 2 })
    // A move counter without a MOVE action next to it plans nothing.
    expect(
      planLudoAnimation(prev, snap({ moveCount: 2, rollCount: 2, lastAction: rollAction })),
    ).toBe(EMPTY_LUDO_PLAN)
    expect(planLudoAnimation(prev, snap({ moveCount: 2, rollCount: 2, lastAction: null }))).toBe(
      EMPTY_LUDO_PLAN,
    )
    // A roll plans only when the roll counter itself increased.
    expect(
      planLudoAnimation(
        snap({ moveCount: 5, rollCount: 2 }),
        snap({ moveCount: 5, rollCount: 2, lastAction: rollAction }),
      ),
    ).toBe(EMPTY_LUDO_PLAN)
    // A roll with no die value has nothing to show.
    expect(
      planLudoAnimation(
        snap({ rollCount: 1 }),
        snap({
          rollCount: 2,
          lastAction: { type: 'ROLL', seat: 0, forfeited: false, endedTurn: false },
        }),
      ),
    ).toBe(EMPTY_LUDO_PLAN)
  })
})

describe('isWebglAvailable', () => {
  it('is false where there is no document', () => {
    expect(typeof document).toBe('undefined')
    expect(isWebglAvailable()).toBe(false)
  })
})
