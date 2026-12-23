import { describe, expect, it } from 'vitest'
import {
  CHESS_START_FEN,
  chessTimeControlLabel,
  type ChessMoveView,
  type ChessSnapshot,
  type GameSeatView,
  type GameView,
} from '@getconnected/contracts'
import {
  CHESS_GLYPHS,
  chessCapturedBy,
  chessClockRemaining,
  chessColourName,
  chessColourOfSeat,
  chessDrawAction,
  chessEndingLabel,
  chessFinishedText,
  chessLegalMoves,
  chessMoveAction,
  chessOffersAction,
  chessRunningColour,
  chessSeatName,
  chessStatusText,
  chessTargetsFrom,
  chessTimeControlForId,
  chessTimeControlId,
  chessTimeControlOptions,
  formatChessClock,
  formatChessHistory,
  formatChessPairs,
  isChessPromotion,
  readBoardCells,
  readChessSnapshot,
} from '@/lib/chess'

/**
 * Phase 19 web Chess helpers (P19.01-P19.05): board decoding from the
 * authoritative FEN, legal highlights built strictly from `legalActions`,
 * clock formatting from server-aligned time, move-pair history, time-control
 * presets and result wording.
 */

const FIXTURE_FEN = 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4'

function snapshot(over: Partial<ChessSnapshot> = {}): ChessSnapshot {
  return {
    variant: 'chess',
    fen: CHESS_START_FEN,
    turn: 'w',
    turnSeat: 0,
    check: false,
    phase: 'playing',
    moves: [],
    lastMove: null,
    captured: { w: [], b: [] },
    clock: null,
    drawOfferBy: null,
    finished: null,
    ...over,
  }
}

function move(ply: number, san: string, colour: 'w' | 'b'): ChessMoveView {
  return {
    ply,
    san,
    from: colour === 'w' ? 'e2' : 'e7',
    to: colour === 'w' ? 'e4' : 'e5',
    colour,
    piece: 'p',
    captured: null,
    promotion: null,
    check: false,
    checkmate: false,
  }
}

const SEATS: GameSeatView[] = [
  {
    seat: 0,
    member: {
      kind: 'member',
      publicRef: 'ref-a',
      nickname: 'Muddy',
      tag: '4Y22',
      avatarKey: 'av-01',
    },
  },
  { seat: 1, member: { kind: 'guest', guestId: 'g-1', nickname: 'Nadia' } },
]

function view(over: Partial<GameView> = {}): GameView {
  return {
    roomId: 'room-1',
    roomType: 'duo',
    phase: 'active',
    gameType: 'CHESS',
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
    serverTime: 1_000_000,
    ...over,
  }
}

describe('board cells from FEN', () => {
  it('reads the start position into 64 cells, a8 first and h1 last', () => {
    const cells = readBoardCells(CHESS_START_FEN)
    expect(cells).toHaveLength(64)
    expect(cells[0]).toMatchObject({
      square: 'a8',
      file: 0,
      rank: 8,
      light: true,
      piece: { colour: 'b', type: 'r' },
    })
    expect(cells[7]?.square).toBe('h8')
    expect(cells[7]?.light).toBe(false)
    expect(cells[56]).toMatchObject({
      square: 'a1',
      file: 0,
      rank: 1,
      light: false,
      piece: { colour: 'w', type: 'r' },
    })
    expect(cells[63]).toMatchObject({
      square: 'h1',
      light: true,
      piece: { colour: 'w', type: 'r' },
    })
    expect(cells.find((cell) => cell.square === 'e1')?.piece).toEqual({ colour: 'w', type: 'k' })
    expect(cells.find((cell) => cell.square === 'e4')?.piece).toBeNull()
  })

  it('reads the screen-12 position: White to play after 3...Nf6, both knights out', () => {
    const cells = readBoardCells(FIXTURE_FEN)
    expect(cells.find((cell) => cell.square === 'c4')?.piece).toEqual({ colour: 'w', type: 'b' })
    expect(cells.find((cell) => cell.square === 'f6')?.piece).toEqual({ colour: 'b', type: 'n' })
    expect(cells.find((cell) => cell.square === 'c6')?.piece).toEqual({ colour: 'b', type: 'n' })
    expect(cells.find((cell) => cell.square === 'f3')?.piece).toEqual({ colour: 'w', type: 'n' })
    expect(cells.filter((cell) => cell.piece !== null)).toHaveLength(32)
  })

  it('marks the light squares of the a8 corner and handles a single piece', () => {
    const cells = readBoardCells('4k3/8/8/8/8/8/8/4K3 w - - 0 1')
    expect(cells.filter((cell) => cell.piece !== null).map((cell) => cell.square)).toEqual([
      'e8',
      'e1',
    ])
    expect(cells.find((cell) => cell.square === 'e8')?.light).toBe(true)
    expect(cells.find((cell) => cell.square === 'e1')?.light).toBe(false)
  })
})

describe('snapshot validation', () => {
  it('accepts a well-formed snapshot and rejects a foreign one', () => {
    expect(readChessSnapshot(null)).toBeNull()
    expect(readChessSnapshot({ variant: 'ludo' })).toBeNull()
    expect(readChessSnapshot({ ...snapshot(), fen: 'too short' })).toBeNull()
    const parsed = readChessSnapshot({
      ...snapshot({ fen: FIXTURE_FEN, moves: [move(1, 'e4', 'w'), move(2, 'e5', 'b')] }),
    })
    expect(parsed?.fen).toBe(FIXTURE_FEN)
    expect(parsed?.moves).toHaveLength(2)
  })
})

describe('legal intentions from the server', () => {
  it('builds sources and targets strictly from MOVE actions', () => {
    const legal = chessLegalMoves(
      view({
        legalActions: [
          { type: 'MOVE', from: 'e2', to: 'e3' },
          { type: 'MOVE', from: 'e2', to: 'e4' },
          { type: 'MOVE', from: 'g1', to: 'f3' },
          { type: 'OFFER_DRAW' },
          { type: 'MOVE', from: 'a7', to: 'a8', promotion: 'q' },
          { type: 'MOVE', from: 'a7', to: 'a8', promotion: 'n' },
          { type: 'MOVE', from: 'a7', to: 'a8', promotion: 'q' },
        ],
      }),
    )
    expect([...legal.from].sort()).toEqual(['a7', 'e2', 'g1'])
    expect(chessTargetsFrom(legal, 'e2').map((entry) => entry.to)).toEqual(['e3', 'e4'])
    expect(chessTargetsFrom(legal, 'a7')).toEqual([{ to: 'a8', promotions: ['q', 'n'] }])
    expect(chessTargetsFrom(legal, 'g1')).toEqual([{ to: 'f3', promotions: [] }])
    expect(chessTargetsFrom(legal, 'h2')).toEqual([])
  })

  it('offers nothing for a finished game, a spectator or another game type', () => {
    const actions = [{ type: 'MOVE', from: 'e2', to: 'e4' }] as const
    expect(chessLegalMoves(view({ phase: 'finished', legalActions: [...actions] })).from.size).toBe(
      0,
    )
    expect(chessLegalMoves(view({ selfSeat: null, legalActions: [...actions] })).from.size).toBe(0)
    expect(chessLegalMoves(view({ gameType: 'LUDO', legalActions: [...actions] })).from.size).toBe(
      0,
    )
    expect(chessLegalMoves(null).from.size).toBe(0)
  })

  it('recognises only the four promotion pieces', () => {
    expect(isChessPromotion('q')).toBe(true)
    expect(isChessPromotion('n')).toBe(true)
    expect(isChessPromotion('k')).toBe(false)
    expect(isChessPromotion('p')).toBe(false)
    expect(isChessPromotion(undefined)).toBe(false)
  })

  it('builds MOVE and draw intentions without naming a seat', () => {
    expect(chessMoveAction('e2', 'e4')).toEqual({ type: 'MOVE', from: 'e2', to: 'e4' })
    expect(chessMoveAction('a7', 'a8', 'r')).toEqual({
      type: 'MOVE',
      from: 'a7',
      to: 'a8',
      promotion: 'r',
    })
    expect(chessMoveAction('a7', 'a8', null)).toEqual({ type: 'MOVE', from: 'a7', to: 'a8' })
    expect(chessDrawAction('OFFER_DRAW')).toEqual({ type: 'OFFER_DRAW' })
    expect(chessDrawAction('ACCEPT_DRAW')).toEqual({ type: 'ACCEPT_DRAW' })
    expect(chessDrawAction('DECLINE_DRAW')).toEqual({ type: 'DECLINE_DRAW' })
  })

  it('checks which draw intentions the server currently offers', () => {
    const v = view({ legalActions: [{ type: 'OFFER_DRAW' }] })
    expect(chessOffersAction(v, 'OFFER_DRAW')).toBe(true)
    expect(chessOffersAction(v, 'ACCEPT_DRAW')).toBe(false)
    expect(chessOffersAction(view({ phase: 'finished' }), 'OFFER_DRAW')).toBe(false)
  })
})

describe('seats, colours and status text', () => {
  it('maps seats to colours', () => {
    expect(chessColourOfSeat(0)).toBe('w')
    expect(chessColourOfSeat(1)).toBe('b')
    expect(chessColourOfSeat(null)).toBeNull()
    expect(chessColourName('w')).toBe('White')
    expect(chessColourName('b')).toBe('Black')
  })

  it('shows the member tag only for members, and never a guest id', () => {
    expect(chessSeatName(view(), 0)).toEqual({ nickname: 'Muddy', tag: '#4Y22' })
    expect(chessSeatName(view(), 1)).toEqual({ nickname: 'Nadia', tag: null })
    expect(chessSeatName(view(), 4)).toEqual({ nickname: '', tag: null })
  })

  it('tells the viewer whose turn it is, including check', () => {
    expect(chessStatusText(view(), snapshot())).toBe('Your turn')
    expect(chessStatusText(view(), snapshot({ check: true }))).toBe('Your turn \u2014 check')
    expect(chessStatusText(view(), snapshot({ turn: 'b', turnSeat: 1 }))).toBe('Waiting for Nadia')
    expect(chessStatusText(view({ selfSeat: 1 }), snapshot({ turn: 'b', turnSeat: 1 }))).toBe(
      'Your turn',
    )
  })
})

describe('results', () => {
  it('labels every ending reason', () => {
    expect(chessEndingLabel('checkmate')).toBe('Checkmate')
    expect(chessEndingLabel('stalemate')).toBe('Draw by stalemate')
    expect(chessEndingLabel('insufficient_material')).toBe('Draw by insufficient material')
    expect(chessEndingLabel('threefold_repetition')).toBe('Draw by threefold repetition')
    expect(chessEndingLabel('fifty_move_rule')).toBe('Draw by the fifty-move rule')
    expect(chessEndingLabel('agreement')).toBe('Draw agreed')
    expect(chessEndingLabel('timeout')).toBe('Time out')
    expect(chessEndingLabel('resign')).toBe('Resignation')
    expect(chessEndingLabel(null)).toBe('Game over')
    expect(chessEndingLabel('some_new_reason')).toBe('some new reason')
  })

  it('describes a finished snapshot with or without a winner', () => {
    expect(chessFinishedText(snapshot())).toBe('Game over')
    expect(
      chessFinishedText(
        snapshot({ phase: 'finished', finished: { reason: 'resign', winnerSeat: 0 } }),
      ),
    ).toBe('Resignation \u2014 White wins.')
    expect(
      chessFinishedText(
        snapshot({ phase: 'finished', finished: { reason: 'stalemate', winnerSeat: null } }),
      ),
    ).toBe('Draw by stalemate.')
  })
})

describe('clocks', () => {
  const clock = {
    initialMs: 300_000,
    incrementMs: 0,
    whiteMs: 278_000,
    blackMs: 282_000,
    runningSince: 1_000_000,
  }

  it('deducts elapsed server time only from the running colour', () => {
    const at = chessClockRemaining(clock, 'w', 1_000_000 + 4_600)
    expect(at.w).toBe(273_400)
    expect(at.b).toBe(282_000)
    const black = chessClockRemaining(clock, 'b', 1_000_000 + 4_600)
    expect(black.w).toBe(278_000)
    expect(black.b).toBe(277_400)
  })

  it('never goes negative and stays frozen when no clock runs', () => {
    expect(chessClockRemaining(clock, 'w', 2_000_000).w).toBe(0)
    expect(chessClockRemaining(clock, null, 2_000_000)).toEqual({ w: 278_000, b: 282_000 })
    expect(chessClockRemaining({ ...clock, runningSince: null }, 'w', 2_000_000).w).toBe(278_000)
  })

  it('runs only the side to move during play', () => {
    expect(chessRunningColour(snapshot({ clock }))).toBe('w')
    expect(chessRunningColour(snapshot({ clock, turn: 'b', turnSeat: 1 }))).toBe('b')
    expect(chessRunningColour(snapshot({ clock: null }))).toBeNull()
    expect(chessRunningColour(snapshot({ clock: { ...clock, runningSince: null } }))).toBeNull()
    expect(
      chessRunningColour(
        snapshot({
          clock,
          phase: 'finished',
          finished: { reason: 'timeout', winnerSeat: 1 },
        }),
      ),
    ).toBeNull()
  })

  it('formats mm:ss above 20 s rounding up, and tenths under 20 s', () => {
    expect(formatChessClock(282_000)).toBe('04:42')
    expect(formatChessClock(278_000)).toBe('04:38')
    expect(formatChessClock(300_000)).toBe('05:00')
    expect(formatChessClock(20_000)).toBe('00:20')
    expect(formatChessClock(20_001)).toBe('00:21')
    expect(formatChessClock(19_960)).toBe('00:19.9')
    expect(formatChessClock(9_400)).toBe('00:09.4')
    expect(formatChessClock(100)).toBe('00:00.1')
    expect(formatChessClock(0)).toBe('00:00.0')
    expect(formatChessClock(-500)).toBe('00:00.0')
  })
})

describe('move-pair history', () => {
  const six = [
    move(1, 'e4', 'w'),
    move(2, 'e5', 'b'),
    move(3, 'Nf3', 'w'),
    move(4, 'Nc6', 'b'),
    move(5, 'Bc4', 'w'),
    move(6, 'Nf6', 'b'),
  ]

  it('reproduces the approved screen-12 row', () => {
    expect(formatChessPairs(six)).toEqual(['1.  e4  e5', '2. Nf3 Nc6', '3. Bc4 Nf6'])
    expect(formatChessHistory(six)).toEqual(['1.  e4  e5', '2. Nf3 Nc6', '3. Bc4 Nf6'])
  })

  it('shows only the last pairs in the row but the whole game in the history', () => {
    const seven = [...six, move(7, 'd3', 'w')]
    expect(formatChessPairs(seven)).toEqual(['2. Nf3 Nc6', '3. Bc4 Nf6', '4.  d3'])
    expect(formatChessHistory(seven)).toEqual(['1.  e4  e5', '2. Nf3 Nc6', '3. Bc4 Nf6', '4.  d3'])
  })

  it('leaves an unfinished pair without padding and handles an empty game', () => {
    expect(formatChessPairs([move(1, 'e4', 'w')])).toEqual(['1.  e4'])
    expect(formatChessPairs([move(1, 'e4', 'w'), move(2, 'e5', 'b'), move(3, 'Qh5', 'w')])).toEqual(
      ['1.  e4  e5', '2. Qh5'],
    )
    expect(formatChessPairs([])).toEqual([])
    expect(formatChessHistory([])).toEqual([])
  })

  it('right-aligns long SAN tokens in their own width', () => {
    expect(formatChessPairs([move(1, 'e4', 'w'), move(2, 'exd4', 'b')])).toEqual(['1.  e4 exd4'])
    expect(
      formatChessPairs([move(1, 'O-O', 'w'), move(2, 'Qxf7#', 'b'), move(3, 'Rae1', 'w')]),
    ).toEqual(['1. O-O Qxf7#', '2. Rae1'])
  })
})

describe('time controls', () => {
  it('lists the five presets with readable labels', () => {
    const options = chessTimeControlOptions()
    expect(options.map((option) => option.id)).toEqual([
      'untimed',
      'bullet',
      'blitz3',
      'blitz',
      'rapid',
    ])
    expect(options[0]).toEqual({
      id: 'untimed',
      label: 'Untimed \u00b7 No clock',
      timeControl: null,
    })
    expect(options[3]).toEqual({
      id: 'blitz',
      label: 'Blitz \u00b7 5 min',
      timeControl: { initialSeconds: 300, incrementSeconds: 0 },
    })
  })

  it('round-trips a picker id to the exact time control and back', () => {
    expect(chessTimeControlForId('untimed')).toBeNull()
    expect(chessTimeControlForId('blitz3')).toEqual({ initialSeconds: 180, incrementSeconds: 2 })
    expect(chessTimeControlForId('rapid')).toEqual({ initialSeconds: 600, incrementSeconds: 0 })
    expect(chessTimeControlForId('nope')).toBeNull()
    expect(chessTimeControlId({ initialSeconds: 300, incrementSeconds: 0 })).toBe('blitz')
    expect(chessTimeControlId({ initialSeconds: 180, incrementSeconds: 2 })).toBe('blitz3')
    expect(chessTimeControlId(null)).toBe('untimed')
    // A custom clock is not one of the presets: the picker falls back to 5 min.
    expect(chessTimeControlId({ initialSeconds: 245, incrementSeconds: 0 })).toBe('blitz')
  })

  it('matches the reference subtitle', () => {
    expect(chessTimeControlLabel({ initialSeconds: 300, incrementSeconds: 0 })).toBe(
      'Blitz  /  5 min',
    )
    expect(chessTimeControlLabel(null)).toBe('Untimed')
    expect(chessTimeControlLabel({ initialSeconds: 180, incrementSeconds: 2 })).toBe(
      'Blitz  /  3 min + 2',
    )
  })
})

describe('captured pieces and glyphs', () => {
  it('lists what each colour captured (the opponent\u2019s lost pieces)', () => {
    const snap = snapshot({ captured: { w: ['p', 'n'], b: ['b'] } })
    expect(chessCapturedBy(snap, 'w')).toEqual(['b'])
    expect(chessCapturedBy(snap, 'b')).toEqual(['p', 'n'])
  })

  it('uses the solid black Unicode glyphs for both colours', () => {
    expect(CHESS_GLYPHS.k.codePointAt(0)).toBe(0x265a)
    expect(CHESS_GLYPHS.q.codePointAt(0)).toBe(0x265b)
    expect(CHESS_GLYPHS.r.codePointAt(0)).toBe(0x265c)
    expect(CHESS_GLYPHS.b.codePointAt(0)).toBe(0x265d)
    expect(CHESS_GLYPHS.n.codePointAt(0)).toBe(0x265e)
    expect(CHESS_GLYPHS.p.codePointAt(0)).toBe(0x265f)
  })
})
