import { Chess } from 'chess.js'
import { describe, expect, it } from 'vitest'
import { CHESS_START_FEN, chessSnapshotSchema, type GameActionBody } from '@getconnected/contracts'
import type { GameAdapterContext } from './adapter.js'
import {
  activeColourOf,
  chessFinishFrom,
  chessMoveActions,
  colourOfSeat,
  createChessAdapter,
  replayMoves,
  type ChessState,
} from './chess.js'

const adapter = createChessAdapter()

function context(
  nowMs = 1_000,
  timeControl: GameAdapterContext['timeControl'] = null,
): GameAdapterContext {
  return {
    gameId: 'chess-test',
    gameType: 'CHESS',
    roomType: 'duo',
    seats: [
      {
        seat: 0,
        ref: 'w',
        member: { kind: 'member', publicRef: 'w', nickname: 'White', avatarKey: 'avatar-01' },
      },
      {
        seat: 1,
        ref: 'b',
        member: { kind: 'member', publicRef: 'b', nickname: 'Black', avatarKey: 'avatar-02' },
      },
    ],
    startedAt: nowMs,
    nowMs,
    timeControl,
  }
}

const move = (from: string, to: string, promotion?: string): GameActionBody => ({
  type: 'MOVE',
  from,
  to,
  ...(promotion !== undefined ? { promotion } : {}),
})

/** Applies one move for the seat to move; throws on refusal to keep tests short. */
function play(
  state: ChessState,
  from: string,
  to: string,
  nowMs = 1_000,
  promotion?: string,
): ChessState {
  const seat = activeColourOf(state) === 'w' ? 0 : 1
  const result = adapter.applyAction(state, seat, move(from, to, promotion), context(nowMs))
  if (!result.ok) throw new Error(`move ${from}${to} refused: ${result.reason}`)
  return result.state
}

function playLine(state: ChessState, line: readonly string[], nowMs = 1_000): ChessState {
  let next = state
  for (const san of line) {
    const seat = activeColourOf(next) === 'w' ? 0 : 1
    const legal = adapter.legalActions(next, seat)
    const replay = replayMoves(next.moves)
    if (!replay) throw new Error('replay failed')
    const chess = replay.chess
    const probe = new Chess(chess.fen())
    const applied = probe.move(san)
    const action = legal.find(
      (candidate) =>
        candidate.type === 'MOVE' &&
        candidate.from === applied.from &&
        candidate.to === applied.to &&
        (candidate.promotion ?? null) === (applied.promotion ?? null),
    )
    if (!action) throw new Error(`move ${san} not offered`)
    const result = adapter.applyAction(next, seat, action, context(nowMs))
    if (!result.ok) throw new Error(`move ${san} refused: ${result.reason}`)
    next = result.state
  }
  return next
}

const actionsFrom = (chess: Chess, from: string): string[] =>
  chessMoveActions(chess)
    .filter((action) => action.from === from)
    .map((action) => String(action.to))

describe('chess adapter basics (P19.01, P19.04, P19.05)', () => {
  it('is a Duo-only adapter with a Blitz 5+0 default clock and seat 0 as White', () => {
    expect(adapter.gameType).toBe('CHESS')
    expect(adapter.roomTypes).toEqual(['duo'])
    expect(adapter.defaultTimeControl?.()).toEqual({ initialSeconds: 300, incrementSeconds: 0 })
    expect(colourOfSeat(0)).toBe('w')
    expect(colourOfSeat(1)).toBe('b')
    expect(colourOfSeat(2)).toBeNull()
    expect(adapter.roomTypes).not.toContain('squad')
  })

  it('starts from the standard position with 20 moves for White and only draw actions for Black', () => {
    const state = adapter.initialState(context())
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.fen).toBe(CHESS_START_FEN)
    expect(snapshot.turnSeat).toBe(0)
    expect(snapshot.phase).toBe('playing')
    expect(snapshot.moves).toEqual([])
    expect(snapshot.lastMove).toBeNull()
    expect(snapshot.clock).toBeNull()
    expect(snapshot.captured).toEqual({ w: [], b: [] })
    expect(snapshot.drawOfferBy).toBeNull()
    expect(snapshot.finished).toBeNull()

    const white = adapter.legalActions(state, 0)
    const whiteMoves = white.filter((action) => action.type === 'MOVE')
    expect(whiteMoves).toHaveLength(20)
    expect(white).toContainEqual({ type: 'OFFER_DRAW' })
    // Black is not on turn: no moves, but a draw may still be offered.
    expect(adapter.legalActions(state, 1)).toEqual([{ type: 'OFFER_DRAW' }])
    expect(adapter.legalActions(state, 2)).toEqual([])
    expect(adapter.outcome(state)).toBeNull()
    expect(adapter.deadline?.(state)).toBeNull()
  })

  it('accepts only the seat to move, refuses illegal or forged intentions and never mutates', () => {
    let state = adapter.initialState(context())
    expect(adapter.applyAction(state, 1, move('e7', 'e5'), context())).toEqual({
      ok: false,
      reason: 'NOT_YOUR_TURN',
    })
    expect(adapter.applyAction(state, 2, move('e2', 'e4'), context())).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    for (const forged of [
      move('e2', 'e5'),
      move('e2', 'e2'),
      move('z9', 'e4'),
      { type: 'MOVE', from: 'e2', to: 'e4', seat: 1 },
      { type: 'MOVE', from: 'e2', to: 'e4', promotion: 'k' },
      { type: 'MOVE', from: 'e2', to: 'e4', promotion: 'q' },
      { type: 'MOVE', from: 'e2', to: 'e4', amount: 1 },
      { type: 'RESIGN' },
      { type: 'ACCEPT_DRAW' },
      { type: 'OFFER_DRAW', extra: 1 },
    ]) {
      const result = adapter.applyAction(state, 0, forged, context())
      expect(result.ok, JSON.stringify(forged)).toBe(false)
    }
    expect(state.moves).toEqual([])
    state = play(state, 'e2', 'e4')
    state = play(state, 'e7', 'e5')
    state = play(state, 'g1', 'f3')
    state = play(state, 'b8', 'c6')
    state = play(state, 'f1', 'c4')
    state = play(state, 'g8', 'f6')
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.moves.map((entry) => entry.san)).toEqual([
      'e4',
      'e5',
      'Nf3',
      'Nc6',
      'Bc4',
      'Nf6',
    ])
    expect(snapshot.lastMove).toEqual({ from: 'g8', to: 'f6' })
    expect(snapshot.turnSeat).toBe(0)
    expect(snapshot.fen).toBe('r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4')
    expect(snapshot.moves.map((entry) => entry.ply)).toEqual([1, 2, 3, 4, 5, 6])
    // Replaying the stored move list is deterministic and JSON round-trips.
    expect(JSON.parse(JSON.stringify(state))).toEqual(state)
    expect(adapter.publicSnapshot(JSON.parse(JSON.stringify(state)))).toEqual(
      adapter.publicSnapshot(state),
    )
  })
})

describe('chess rules (P19.02)', () => {
  it('offers all four promotion choices, refuses a missing or bogus one and records underpromotion', () => {
    // 1. e4 d5 2. exd5 c6 3. dxc6 Nf6 4. cxb7 e6 -> 5. bxa8=?
    const line = ['e4', 'd5', 'exd5', 'c6', 'dxc6', 'Nf6', 'cxb7', 'e6']
    const state = playLine(adapter.initialState(context()), line)
    const offered = adapter
      .legalActions(state, 0)
      .filter((action) => action.from === 'b7' && action.to === 'a8')
    expect(offered.map((action) => action.promotion).sort()).toEqual(['b', 'n', 'q', 'r'])

    expect(adapter.applyAction(state, 0, move('b7', 'a8'), context()).ok).toBe(false)
    expect(adapter.applyAction(state, 0, move('b7', 'a8', 'k'), context()).ok).toBe(false)
    expect(adapter.applyAction(state, 0, move('b7', 'a8', 'p'), context()).ok).toBe(false)

    for (const [promotion, expected] of [
      ['q', 'Q'],
      ['r', 'R'],
      ['b', 'B'],
      ['n', 'N'],
    ] as const) {
      const result = adapter.applyAction(state, 0, move('b7', 'a8', promotion), context())
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(result.state))
      const last = snapshot.moves[snapshot.moves.length - 1]
      expect(last?.san).toBe(`bxa8=${expected}`)
      expect(last?.promotion).toBe(promotion)
      expect(last?.captured).toBe('r')
      // a8 promoted piece, b8 knight, c8 bishop, d8 queen, e8 king, f8 bishop,
      // g8 empty (the knight went to f6), h8 rook.
      expect(snapshot.fen.startsWith(`${expected}nbqkb1r/`)).toBe(true)
      // The stored record keeps the promotion choice so replay stays exact.
      expect(result.state.moves[result.state.moves.length - 1]).toEqual({
        from: 'b7',
        to: 'a8',
        promotion,
      })
    }
  })

  it('castles kingside and queenside only off, through and onto safe squares', () => {
    // 1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O d6 5. d3 Bd7 6. Nc3 Qe7 7. h3 O-O-O
    const line = [
      'e4',
      'e5',
      'Nf3',
      'Nc6',
      'Bc4',
      'Bc5',
      'O-O',
      'd6',
      'd3',
      'Bd7',
      'Nc3',
      'Qe7',
      'h3',
      'O-O-O',
    ]
    let state = adapter.initialState(context())
    state = playLine(state, line.slice(0, 6))
    // White kingside: king e1 -> g1 (rook h1 -> f1 moves with it).
    const kingside = adapter.legalActions(state, 0).find((a) => a.from === 'e1' && a.to === 'g1')
    expect(kingside).toBeDefined()
    // A king "two-square jump" without the rook is not a move of its own.
    expect(adapter.applyAction(state, 0, move('e1', 'h1'), context()).ok).toBe(false)
    // Castling is offered only as the king's two-square destination.
    const kingTargets = adapter
      .legalActions(state, 0)
      .filter((action) => action.from === 'e1')
      .map((action) => action.to)
    expect(kingTargets).toContain('g1')
    expect(kingTargets).not.toContain('h1')
    state = playLine(state, line.slice(6))
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.moves[6]?.san).toBe('O-O')
    expect(snapshot.moves[6]?.from).toBe('e1')
    expect(snapshot.moves[6]?.to).toBe('g1')
    expect(snapshot.moves[13]?.san).toBe('O-O-O')
    expect(snapshot.fen).toBe('2kr2nr/pppbqppp/2np4/2b1p3/2B1P3/2NP1N1P/PPP2PP1/R1BQ1RK1 w - - 1 8')
  })

  it('refuses castling out of, through or into check while the other side may still castle', () => {
    // White king e1, rook h1, rook a1. Black rook on the g-file attacks g1.
    const throughCheck = new Chess('6rk/8/8/8/8/8/8/R3K2R w KQ - 0 1')
    const whiteActions = chessMoveActions(throughCheck)
    expect(whiteActions.some((a) => a.from === 'e1' && a.to === 'g1')).toBe(false)
    // Queenside is untouched: b1/c1/d1 are safe.
    expect(whiteActions.some((a) => a.from === 'e1' && a.to === 'c1')).toBe(true)

    // Black rook on d8 attacks d1, the square the king crosses on O-O-O.
    const queensideThrough = new Chess('3r3k/8/8/8/8/8/8/R3K2R w KQ - 0 1')
    const queensideActions = chessMoveActions(queensideThrough)
    expect(queensideActions.some((a) => a.from === 'e1' && a.to === 'c1')).toBe(false)
    expect(queensideActions.some((a) => a.from === 'e1' && a.to === 'g1')).toBe(true)

    // A rook on b8 attacks b1, where only the rook passes: both castles stand.
    const rookPathAttacked = new Chess('1r5k/8/8/8/8/8/8/R3K2R w KQ - 0 1')
    const rookPathActions = chessMoveActions(rookPathAttacked)
    expect(rookPathActions.some((a) => a.from === 'e1' && a.to === 'c1')).toBe(true)
    expect(rookPathActions.some((a) => a.from === 'e1' && a.to === 'g1')).toBe(true)

    // Rook on e8 checks the king: no castling at all, only king escapes.
    const inCheck = new Chess('4r2k/8/8/8/8/8/8/R3K2R w KQ - 0 1')
    const checkActions = chessMoveActions(inCheck)
    expect(checkActions.some((a) => a.from === 'e1' && (a.to === 'g1' || a.to === 'c1'))).toBe(
      false,
    )
    // Castling into check: rook on g8 covers g1.
    const intoCheck = new Chess('6rk/8/8/8/8/8/8/R3K2R w KQ - 0 1')
    expect(chessMoveActions(intoCheck).some((a) => a.from === 'e1' && a.to === 'g1')).toBe(false)
  })

  it('plays en passant on the very next move only, and the chance expires', () => {
    // 1. e4 a6 2. e5 d5 then 3. exd6 e.p.
    const state = playLine(adapter.initialState(context()), ['e4', 'a6', 'e5', 'd5'])
    const enPassant = adapter.legalActions(state, 0).find((a) => a.from === 'e5' && a.to === 'd6')
    expect(enPassant).toEqual({ type: 'MOVE', from: 'e5', to: 'd6' })
    const taken = adapter.applyAction(state, 0, move('e5', 'd6'), context())
    expect(taken.ok).toBe(true)
    if (taken.ok) {
      const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(taken.state))
      const last = snapshot.moves[snapshot.moves.length - 1]
      expect(last?.san).toBe('exd6')
      expect(last?.captured).toBe('p')
      // The captured pawn stood on d5, not on the landing square d6.
      expect(snapshot.captured).toEqual({ w: [], b: ['p'] })
      expect(snapshot.fen.split(' ')[0]).toBe('rnbqkbnr/1pp1pppp/p2P4/8/8/8/PPPP1PPP/RNBQKBNR')
    }

    // Declining the capture (a knight move) lets the right expire after ...h6.
    const declined = playLine(adapter.initialState(context()), [
      'e4',
      'a6',
      'e5',
      'd5',
      'Nf3',
      'h6',
    ])
    expect(adapter.legalActions(declined, 0).some((a) => a.from === 'e5' && a.to === 'd6')).toBe(
      false,
    )
    expect(adapter.applyAction(declined, 0, move('e5', 'd6'), context()).ok).toBe(false)
    // ...exd6 is now an ordinary illegal pawn move: d6 is empty but nothing is captured there.
    const drift = playLine(declined, ['d4', 'Nf6'])
    expect(drift.moves.some((entry) => entry.to === 'd6')).toBe(false)
  })

  it('never lets a pinned piece expose its king', () => {
    // White rook e2 is pinned on the e-file by the black rook e8.
    const pinnedRook = new Chess('4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1')
    expect(actionsFrom(pinnedRook, 'e2').sort()).toEqual(['e3', 'e4', 'e5', 'e6', 'e7', 'e8'])
    // A pinned knight cannot move at all.
    const pinnedKnight = new Chess('4r2k/8/8/8/8/8/4N3/4K3 w - - 0 1')
    expect(actionsFrom(pinnedKnight, 'e2')).toEqual([])
    // While the pin exists the king and the pinning attack stay untouched.
    expect(pinnedKnight.inCheck()).toBe(false)
  })

  it('ends on checkmate for either colour with the mates in the history flagged', () => {
    // Fool's mate: 1. f3 e5 2. g4 Qh4#
    let state = playLine(adapter.initialState(context()), ['f3', 'e5', 'g4'])
    expect(adapter.outcome(state)).toBeNull()
    state = playLine(state, ['Qh4'])
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.phase).toBe('finished')
    expect(snapshot.turn).toBeNull()
    expect(snapshot.turnSeat).toBeNull()
    expect(snapshot.check).toBe(false)
    expect(snapshot.finished).toEqual({ reason: 'checkmate', winnerSeat: 1 })
    const last = snapshot.moves[snapshot.moves.length - 1]
    expect(last?.san).toBe('Qh4#')
    expect(last?.check).toBe(true)
    expect(last?.checkmate).toBe(true)
    expect(snapshot.moves[0]?.checkmate).toBe(false)
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'checkmate',
      winners: [1],
      standings: [
        { seat: 0, outcome: 'LOSS', rank: 2 },
        { seat: 1, outcome: 'WIN', rank: 1 },
      ],
    })
    expect(adapter.legalActions(state, 0)).toEqual([])
    expect(adapter.legalActions(state, 1)).toEqual([])
    expect(adapter.applyAction(state, 0, move('e2', 'e4'), context()).ok).toBe(false)
    expect(adapter.deadline?.(state)).toBeNull()

    // Scholar's mate the other way: 1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#
    const scholars = playLine(adapter.initialState(context()), [
      'e4',
      'e5',
      'Bc4',
      'Nc6',
      'Qh5',
      'Nf6',
      'Qxf7',
    ])
    expect(adapter.outcome(scholars)).toMatchObject({
      reason: 'checkmate',
      winners: [0],
      standings: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
  })

  it('ends on stalemate as a draw with no winner and no rank', () => {
    expect(chessFinishFrom(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'))).toEqual({
      reason: 'stalemate',
      winnerSeat: null,
    })
    // Through the adapter: 1. e3 a5 2. Qh5 Ra6 3. Qxa5 h5 4. Qxc7 Rah6 5. h4 f6
    // 6. Qxd7+ Kf7 7. Qxb7 Qd3 8. Qxb8 Qh7 9. Qxc8 Kg6 10. Qe6 -> stalemate.
    const stalemateLine = [
      'e3',
      'a5',
      'Qh5',
      'Ra6',
      'Qxa5',
      'h5',
      'Qxc7',
      'Rah6',
      'h4',
      'f6',
      'Qxd7+',
      'Kf7',
      'Qxb7',
      'Qd3',
      'Qxb8',
      'Qh7',
      'Qxc8',
      'Kg6',
      'Qe6',
    ]
    const state = playLine(adapter.initialState(context()), stalemateLine)
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.finished).toEqual({ reason: 'stalemate', winnerSeat: null })
    expect(snapshot.check).toBe(false)
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'stalemate',
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW', rank: null },
        { seat: 1, outcome: 'DRAW', rank: null },
      ],
    })
    // Captures are listed by the side that lost the piece, in capture order.
    expect(snapshot.captured).toEqual({ w: [], b: ['p', 'p', 'p', 'p', 'n', 'b'] })
  })

  it('treats insufficient material as an automatic draw and nothing else as material death', () => {
    const reasonOf = (fen: string) => chessFinishFrom(new Chess(fen))?.reason ?? null
    expect(reasonOf('8/8/8/4k3/8/8/4K3/8 w - - 0 1')).toBe('insufficient_material') // K vs K
    expect(reasonOf('8/8/8/4k3/8/8/4KB2/8 w - - 0 1')).toBe('insufficient_material') // KB vs K
    expect(reasonOf('8/8/8/4k3/8/8/4KN2/8 w - - 0 1')).toBe('insufficient_material') // KN vs K
    // Bishops on the same colour squares: dead draw.
    expect(reasonOf('8/2b5/8/4k3/8/8/4KB2/8 w - - 0 1')).toBe('insufficient_material')
    // Bishops on opposite colours: mate is still possible, so play continues.
    expect(reasonOf('8/5b2/8/4k3/8/8/4KB2/8 w - - 0 1')).toBeNull()
    // Two knights cannot force mate but mate is possible: not automatic.
    expect(reasonOf('8/8/8/4k3/8/8/4KNN1/8 w - - 0 1')).toBeNull()
    // A single pawn keeps the game alive.
    expect(reasonOf('8/8/8/4k3/8/8/4K1P1/8 w - - 0 1')).toBeNull()
    // A lone king with a rook is a win, not a draw.
    expect(reasonOf('8/8/8/4k3/8/8/4KR2/8 w - - 0 1')).toBeNull()
  })

  it('ends on threefold repetition automatically, counting the third occurrence', () => {
    const cycle = ['Nf3', 'Nf6', 'Ng1', 'Ng8']
    let state = playLine(adapter.initialState(context()), [...cycle, ...cycle.slice(0, 3)])
    // Two occurrences of the start position so far, plus one of each in-between.
    expect(adapter.outcome(state)).toBeNull()
    state = playLine(state, ['Ng8'])
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.finished).toEqual({ reason: 'threefold_repetition', winnerSeat: null })
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'threefold_repetition',
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW', rank: null },
        { seat: 1, outcome: 'DRAW', rank: null },
      ],
    })
    expect(adapter.legalActions(state, 0)).toEqual([])
  })

  it('ends on the fifty-move rule at 100 half-moves, after checkmate takes priority', () => {
    const reasonOf = (fen: string) => chessFinishFrom(new Chess(fen))?.reason ?? null
    expect(reasonOf('8/8/8/4k3/8/8/4R3/4K3 w - - 99 60')).toBeNull()
    expect(reasonOf('8/8/8/4k3/8/8/4R3/4K3 w - - 100 60')).toBe('fifty_move_rule')
    // Checkmate on the 100th half-move is still checkmate, not a draw.
    expect(chessFinishFrom(new Chess('R5k1/5ppp/8/8/8/8/8/4K3 b - - 100 60'))).toEqual({
      reason: 'checkmate',
      winnerSeat: 0,
    })
    // Stalemate outranks the fifty-move rule as well.
    expect(reasonOf('7k/5Q2/6K1/8/8/8/8/8 b - - 100 60')).toBe('stalemate')
  })

  it('offers, declines and accepts draws with mutual consent only', () => {
    let state = playLine(adapter.initialState(context()), ['e4', 'e5'])
    expect(adapter.legalActions(state, 0)).toContainEqual({ type: 'OFFER_DRAW' })
    expect(adapter.legalActions(state, 0)).not.toContainEqual({ type: 'ACCEPT_DRAW' })

    const offered = adapter.applyAction(state, 0, { type: 'OFFER_DRAW' }, context())
    expect(offered.ok).toBe(true)
    if (!offered.ok) return
    state = offered.state
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(state)).drawOfferBy).toBe(0)
    // The offerer cannot accept or decline their own offer nor offer twice.
    expect(adapter.legalActions(state, 0)).toEqual(expect.arrayContaining([move('d2', 'd4')]))
    expect(adapter.legalActions(state, 0).some((a) => a.type.includes('DRAW'))).toBe(false)
    expect(adapter.applyAction(state, 0, { type: 'ACCEPT_DRAW' }, context()).ok).toBe(false)
    expect(adapter.applyAction(state, 0, { type: 'DECLINE_DRAW' }, context()).ok).toBe(false)
    expect(adapter.applyAction(state, 0, { type: 'OFFER_DRAW' }, context()).ok).toBe(false)
    // The opponent (not on turn) may answer right away; no moves are offered.
    expect(adapter.legalActions(state, 1)).toEqual([
      { type: 'ACCEPT_DRAW' },
      { type: 'DECLINE_DRAW' },
    ])
    expect(adapter.applyAction(state, 1, { type: 'ACCEPT_DRAW', extra: 1 }, context()).ok).toBe(
      false,
    )

    const declined = adapter.applyAction(state, 1, { type: 'DECLINE_DRAW' }, context())
    expect(declined.ok).toBe(true)
    if (!declined.ok) return
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(declined.state)).drawOfferBy).toBeNull()

    // Offering and then moving lets the offer lapse.
    const reoffered = adapter.applyAction(declined.state, 0, { type: 'OFFER_DRAW' }, context())
    expect(reoffered.ok).toBe(true)
    if (!reoffered.ok) return
    const moved = adapter.applyAction(reoffered.state, 0, move('d2', 'd4'), context())
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(moved.state)).drawOfferBy).toBeNull()

    // Offer by Black (not to move), accepted by White: agreed draw.
    const blackOffer = adapter.applyAction(moved.state, 1, { type: 'OFFER_DRAW' }, context())
    expect(blackOffer.ok).toBe(true)
    if (!blackOffer.ok) return
    expect(adapter.legalActions(blackOffer.state, 1).some((a) => a.type === 'ACCEPT_DRAW')).toBe(
      false,
    )
    expect(adapter.legalActions(blackOffer.state, 0)).toContainEqual({ type: 'ACCEPT_DRAW' })
    const agreed = adapter.applyAction(blackOffer.state, 0, { type: 'ACCEPT_DRAW' }, context())
    expect(agreed.ok).toBe(true)
    if (!agreed.ok) return
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(agreed.state))
    expect(snapshot.phase).toBe('finished')
    expect(snapshot.finished).toEqual({ reason: 'agreement', winnerSeat: null })
    expect(snapshot.turnSeat).toBeNull()
    expect(snapshot.drawOfferBy).toBeNull()
    expect(adapter.outcome(agreed.state)).toEqual({
      status: 'FINISHED',
      reason: 'agreement',
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW', rank: null },
        { seat: 1, outcome: 'DRAW', rank: null },
      ],
    })
    expect(adapter.legalActions(agreed.state, 0)).toEqual([])
  })

  it('never accepts a draw once the position is already over', () => {
    const mated = playLine(adapter.initialState(context()), ['f3', 'e5', 'g4', 'Qh4#'])
    expect(adapter.applyAction(mated, 1, { type: 'OFFER_DRAW' }, context()).ok).toBe(false)
    // A draw offer made before mate does not survive the mating move.
    let state = playLine(adapter.initialState(context()), ['f3', 'e5', 'g4'])
    const offered = adapter.applyAction(state, 1, { type: 'OFFER_DRAW' }, context())
    expect(offered.ok).toBe(true)
    if (!offered.ok) return
    state = offered.state
    expect(adapter.legalActions(state, 0)).toContainEqual({ type: 'ACCEPT_DRAW' })
    // The offerer mates instead: the offer lapses and mate outranks any draw.
    expect(adapter.legalActions(state, 1).some((a) => a.type === 'ACCEPT_DRAW')).toBe(false)
    const mated2 = adapter.applyAction(state, 1, move('d8', 'h4'), context())
    expect(mated2.ok).toBe(true)
    if (mated2.ok) {
      const snap = chessSnapshotSchema.parse(adapter.publicSnapshot(mated2.state))
      expect(snap.finished).toEqual({ reason: 'checkmate', winnerSeat: 1 })
      expect(snap.drawOfferBy).toBeNull()
    }
  })
})

describe('chess clocks and timeout settlement (P19.03)', () => {
  const blitz = { initialSeconds: 300, incrementSeconds: 0 }

  function timed(nowMs: number, timeControl = blitz): ChessState {
    return adapter.initialState(context(nowMs, timeControl))
  }

  it('starts White’s clock at kickoff and owns the deadline on the server', () => {
    const state = timed(10_000)
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.clock).toEqual({
      initialMs: 300_000,
      incrementMs: 0,
      whiteMs: 300_000,
      blackMs: 300_000,
      runningSince: 10_000,
    })
    // White's flag falls 300 s after kickoff.
    expect(adapter.deadline?.(state)).toBe(310_000)
    // One millisecond before: nothing happens.
    expect(adapter.applyDeadline?.(state, context(309_999, blitz))).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    // At the deadline: White flags, Black wins on time.
    const flagged = adapter.applyDeadline?.(state, context(310_000, blitz))
    expect(flagged?.ok).toBe(true)
    if (!flagged || !flagged.ok) return
    const final = chessSnapshotSchema.parse(adapter.publicSnapshot(flagged.state))
    expect(final.finished).toEqual({ reason: 'timeout', winnerSeat: 1 })
    expect(final.clock).toEqual({
      initialMs: 300_000,
      incrementMs: 0,
      whiteMs: 0,
      blackMs: 300_000,
      runningSince: null,
    })
    expect(final.phase).toBe('finished')
    expect(final.turnSeat).toBeNull()
    expect(adapter.deadline?.(flagged.state)).toBeNull()
    expect(
      adapter.applyAction(flagged.state, 0, move('e2', 'e4'), context(310_000, blitz)).ok,
    ).toBe(false)
    expect(adapter.outcome(flagged.state)).toEqual({
      status: 'FINISHED',
      reason: 'timeout',
      winners: [1],
      standings: [
        { seat: 0, outcome: 'LOSS', rank: 2 },
        { seat: 1, outcome: 'WIN', rank: 1 },
      ],
    })
  })

  it('deducts elapsed time from the mover only, hands the clock over and adds the increment', () => {
    const state = timed(10_000, { initialSeconds: 180, incrementSeconds: 2 })
    // White thinks for 10 s: 170 s left + 2 s increment; Black's 180 s starts now.
    const afterWhite = adapter.applyAction(state, 0, move('e2', 'e4'), context(20_000, blitz))
    expect(afterWhite.ok).toBe(true)
    if (!afterWhite.ok) return
    let clock = chessSnapshotSchema.parse(adapter.publicSnapshot(afterWhite.state)).clock
    expect(clock).toEqual({
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteMs: 172_000,
      blackMs: 180_000,
      runningSince: 20_000,
    })
    expect(adapter.deadline?.(afterWhite.state)).toBe(20_000 + 180_000)
    // A stalled request clock never makes time go backwards.
    const early = adapter.applyAction(afterWhite.state, 1, move('e7', 'e5'), context(15_000, blitz))
    expect(early.ok).toBe(true)
    if (!early.ok) return
    clock = chessSnapshotSchema.parse(adapter.publicSnapshot(early.state)).clock
    expect(clock?.blackMs).toBe(182_000)
    // Black spends 5 s on the next move: 175 s left, then White resumes.
    const afterBlack = adapter.applyAction(
      afterWhite.state,
      1,
      move('e7', 'e5'),
      context(25_000, blitz),
    )
    expect(afterBlack.ok).toBe(true)
    if (!afterBlack.ok) return
    clock = chessSnapshotSchema.parse(adapter.publicSnapshot(afterBlack.state)).clock
    expect(clock).toEqual({
      initialMs: 180_000,
      incrementMs: 2_000,
      whiteMs: 172_000,
      blackMs: 177_000,
      runningSince: 25_000,
    })
    expect(adapter.deadline?.(afterBlack.state)).toBe(25_000 + 172_000)
    // White flags now: Black (the non-flagged side) wins, White's time is zero.
    const flagged = adapter.applyDeadline?.(afterBlack.state, context(25_000 + 172_000, blitz))
    expect(flagged?.ok).toBe(true)
    if (!flagged || !flagged.ok) return
    const final = chessSnapshotSchema.parse(adapter.publicSnapshot(flagged.state))
    expect(final.finished).toEqual({ reason: 'timeout', winnerSeat: 1 })
    expect(final.clock?.whiteMs).toBe(0)
    expect(final.clock?.blackMs).toBe(177_000)
  })

  it('flags Black when the second player runs out, even with a larger remaining time', () => {
    const state = timed(0)
    const moved = adapter.applyAction(state, 0, move('e2', 'e4'), context(299_000, blitz))
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    // White used 299 s (1 s left), Black now has 300 s from t=299000.
    const deadline = adapter.deadline?.(moved.state)
    expect(deadline).toBe(299_000 + 300_000)
    expect(adapter.applyDeadline?.(moved.state, context(deadline ?? 0, blitz))).toMatchObject({
      ok: true,
      state: { finished: { reason: 'timeout', winnerSeat: 0 } },
    })
  })

  it('refuses a move submitted at or after the flag fell so a timeout race is atomic', () => {
    const state = timed(0)
    // The move arrives exactly at the deadline: it must never be accepted.
    const late = adapter.applyAction(state, 0, move('e2', 'e4'), context(300_000, blitz))
    expect(late).toEqual({ ok: false, reason: 'ILLEGAL_ACTION' })
    const later = adapter.applyAction(state, 0, move('e2', 'e4'), context(300_001, blitz))
    expect(later).toEqual({ ok: false, reason: 'ILLEGAL_ACTION' })
    // Just in time is accepted and leaves one millisecond on White's clock.
    const inTime = adapter.applyAction(state, 0, move('e2', 'e4'), context(299_999, blitz))
    expect(inTime.ok).toBe(true)
    if (!inTime.ok) return
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(inTime.state)).clock?.whiteMs).toBe(1)
  })

  it('keeps an untimed game free of clocks and refuses deadline settlement', () => {
    const state = adapter.initialState(context(5_000, null))
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(state)).clock).toBeNull()
    expect(adapter.deadline?.(state)).toBeNull()
    expect(adapter.applyDeadline?.(state, context(10_000_000, null)).ok).toBe(false)
    // A draw offer and timeout: timeout simply does not exist here, play goes on.
    const moved = adapter.applyAction(state, 0, move('e2', 'e4'), context(9_999_999, null))
    expect(moved.ok).toBe(true)
  })

  it('stops the clock when the game ends by mate or agreement', () => {
    const timedState = timed(0)
    const state = playLine(timedState, ['f3', 'e5', 'g4', 'Qh4'], 5_000)
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(state))
    expect(snapshot.finished?.reason).toBe('checkmate')
    expect(snapshot.clock?.runningSince).toBeNull()
    expect(adapter.deadline?.(state)).toBeNull()
    // Time spent before mate is still deducted from the mover's own clock.
    expect(snapshot.clock?.whiteMs).toBe(295_000)
    expect(snapshot.clock?.blackMs).toBe(300_000)

    const fresh = timed(0)
    const offered = adapter.applyAction(fresh, 0, { type: 'OFFER_DRAW' }, context(1_000, blitz))
    expect(offered.ok).toBe(true)
    if (!offered.ok) return
    const agreed = adapter.applyAction(
      offered.state,
      1,
      { type: 'ACCEPT_DRAW' },
      context(2_000, blitz),
    )
    expect(agreed.ok).toBe(true)
    if (!agreed.ok) return
    const drawn = chessSnapshotSchema.parse(adapter.publicSnapshot(agreed.state))
    expect(drawn.finished).toEqual({ reason: 'agreement', winnerSeat: null })
    expect(drawn.clock?.runningSince).toBeNull()
    expect(drawn.clock).toEqual({
      initialMs: 300_000,
      incrementMs: 0,
      whiteMs: 300_000,
      blackMs: 300_000,
      runningSince: null,
    })
  })

  it('lets the clock decide before a pending draw offer is answered', () => {
    const state = timed(0)
    const offered = adapter.applyAction(state, 0, { type: 'OFFER_DRAW' }, context(100_000, blitz))
    expect(offered.ok).toBe(true)
    if (!offered.ok) return
    const flagged = adapter.applyDeadline?.(offered.state, context(300_000, blitz))
    expect(flagged?.ok).toBe(true)
    if (!flagged || !flagged.ok) return
    const snapshot = chessSnapshotSchema.parse(adapter.publicSnapshot(flagged.state))
    expect(snapshot.finished).toEqual({ reason: 'timeout', winnerSeat: 1 })
    expect(snapshot.drawOfferBy).toBeNull()
  })
})

describe('chess replay and snapshots', () => {
  it('rebuilds the same position from a serialised move list and rejects corrupt records', () => {
    const line = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6']
    const state = playLine(adapter.initialState(context()), line)
    const restored: ChessState = JSON.parse(JSON.stringify(state)) as ChessState
    expect(adapter.publicSnapshot(restored)).toEqual(adapter.publicSnapshot(state))
    // A fresh move from the restored record continues the same game, and the
    // history stays complete.
    const next = playLine(restored, ['d3'])
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(next)).moves.map((m) => m.san)).toEqual(
      ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3'],
    )
    // Corrupt records never produce a board.
    expect(replayMoves([{ from: 'e2', to: 'e5' }])).toBeNull()
    expect(
      replayMoves([
        { from: 'e2', to: 'e4' },
        { from: 'e7', to: 'e5' },
        { from: 'e4', to: 'e5' },
      ]),
    ).toBeNull()
    expect(replayMoves([{ from: 'x', to: 'e4' }])).toBeNull()
    const corrupt: ChessState = { ...state, moves: [{ from: 'e2', to: 'e5' }] }
    expect(chessSnapshotSchema.parse(adapter.publicSnapshot(corrupt)).phase).toBe('finished')
  })

  it('keeps repetition history across a reconnect that stored only the move list', () => {
    const cycle = ['Nf3', 'Nf6', 'Ng1', 'Ng8']
    // First process: one full cycle and three more plies - two occurrences of
    // the starting position, not three, so the game is still running.
    const first = playLine(adapter.initialState(context()), [...cycle, ...cycle.slice(0, 3)])
    // "Reconnect": the board record is loaded from JSON in a brand-new adapter.
    const second = createChessAdapter()
    const restored: ChessState = JSON.parse(JSON.stringify(first)) as ChessState
    expect(chessSnapshotSchema.parse(second.publicSnapshot(restored)).finished).toBeNull()
    // Completing the third occurrence of the starting position ends the game.
    const finishedState = playLine(restored, ['Ng8'])
    expect(chessSnapshotSchema.parse(second.publicSnapshot(finishedState)).finished).toEqual({
      reason: 'threefold_repetition',
      winnerSeat: null,
    })
    expect(second.outcome(finishedState)).toMatchObject({
      reason: 'threefold_repetition',
      winners: [],
    })
  })
})
