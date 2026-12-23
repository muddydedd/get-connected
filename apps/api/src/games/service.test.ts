import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chessSnapshotSchema,
  type GameCommand,
  type GameTimeControl,
  type GameView,
  type RoomMember,
  type RoomSnapshot,
  type RoomType,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { MemoryLiveState } from '../live-state.js'
import { createLogger } from '../logger.js'
import { createDefaultGameAdapterRegistry } from './registry.js'
import { createGameService, type GameService, type GameViewSet } from './service.js'

interface SettleCall {
  gameType: string
  gameKey: string
  startedAt: Date | null
  endedAt: Date
  players: Array<{ userId: string | null; seat: number; outcome: string; rank: number | null }>
}

const hoisted = vi.hoisted(() => ({
  settleCalls: [] as SettleCall[],
  settleError: null as Error | null,
}))

vi.mock('@getconnected/db', async (importOriginal) => {
  const actual = (await importOriginal()) as {
    gameRepository: Record<string, unknown>
  }
  return {
    ...actual,
    gameRepository: {
      ...actual.gameRepository,
      settleGame: vi.fn(async (_prisma: unknown, input: SettleCall) => {
        if (hoisted.settleError) throw hoisted.settleError
        hoisted.settleCalls.push(input)
        return { publicRef: 'settled', playerCount: input.players.length }
      }),
    },
  }
})

const logger = createLogger('silent')
const prisma = { user: { findMany: async () => [] } } as unknown as PrismaClient

const guest = (id: string, nickname: string): RoomMember => ({
  kind: 'guest',
  guestId: id,
  nickname,
})

const BLITZ: GameTimeControl = { initialSeconds: 300, incrementSeconds: 0 }

function roomOf(roomType: RoomType, members: RoomMember[], roomId = 'room-chess-1'): RoomSnapshot {
  return {
    roomId,
    roomType,
    createdAt: '2026-12-21T00:00:00.000Z',
    members,
  }
}

describe('game service timing, draws and settlement (Phase 19, P19.02/P19.03)', () => {
  let clock: number
  let live: MemoryLiveState
  let service: GameService
  let published: GameViewSet[]
  let duo: RoomSnapshot
  let squad: RoomSnapshot

  function start(_room: RoomSnapshot): void {
    live = new MemoryLiveState()
    published = []
    service = createGameService({
      liveState: live,
      prisma,
      logger,
      now: () => new Date(clock),
      adapters: createDefaultGameAdapterRegistry({ NODE_ENV: 'production' }),
      publish: (views) => published.push(views),
    })
  }

  const views = (result: { views: GameViewSet | null }, ref: string): GameView => {
    if (!result.views) throw new Error('expected views')
    return result.views.forMember(ref)
  }

  async function command(
    room: RoomSnapshot,
    ref: string,
    name: GameCommand,
    gameType?: 'LUDO' | 'CHESS',
    timeControl?: GameTimeControl | null,
  ) {
    return service.command(room, ref, name, gameType, timeControl)
  }

  async function inviteAndAccept(
    room: RoomSnapshot,
    timeControl?: GameTimeControl | null,
    type: 'CHESS' | 'LUDO' = 'CHESS',
  ): Promise<GameView> {
    const invited = await command(room, 'g1', 'INVITE', type, timeControl)
    expect(invited.ok).toBe(true)
    const accepted = await command(room, 'g2', 'ACCEPT')
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true)
    return views(accepted, 'g1')
  }

  async function act(
    room: RoomSnapshot,
    ref: string,
    view: GameView,
    action: Record<string, string | number | boolean | null>,
    key = `key-${Math.random().toString(36).slice(2, 12)}`,
  ) {
    return service.action(room, ref, {
      gameId: view.gameId ?? '',
      version: view.version,
      actionId: key,
      action: { ...action, type: String(action.type) },
    })
  }

  const snapshotOf = (view: GameView) => chessSnapshotSchema.parse(view.snapshot)

  beforeEach(() => {
    vi.useFakeTimers()
    clock = Date.UTC(2026, 11, 21, 12, 0, 0)
    hoisted.settleCalls = []
    hoisted.settleError = null
    duo = roomOf('duo', [guest('g1', 'Muddy'), guest('g2', 'Nadia')])
    squad = roomOf('squad', [
      guest('g1', 'Muddy'),
      guest('g2', 'Nadia'),
      guest('g3', 'Rafi'),
      guest('g4', 'Tania'),
    ])
    start(duo)
  })

  afterEach(() => {
    service.stop()
    vi.useRealTimers()
  })

  it('agrees the time control in the invitation; omitted means Blitz 5 min, null untimed', async () => {
    const offered = await command(duo, 'g1', 'INVITE', 'CHESS', {
      initialSeconds: 60,
      incrementSeconds: 2,
    })
    expect(offered.ok).toBe(true)
    const inviteView = views(offered, 'g2')
    expect(inviteView.phase).toBe('inviting')
    expect(inviteView.invite?.timeControl).toEqual({ initialSeconds: 60, incrementSeconds: 2 })
    expect(inviteView.snapshot).toBeNull()

    // Accepting starts the exact clock both players saw in the invitation.
    const accepted = await command(duo, 'g2', 'ACCEPT')
    expect(accepted.ok).toBe(true)
    const live = views(accepted, 'g1')
    expect(live.phase).toBe('active')
    expect(live.gameType).toBe('CHESS')
    const snap = snapshotOf(live)
    expect(snap.clock).toEqual({
      initialMs: 60_000,
      incrementMs: 2_000,
      whiteMs: 60_000,
      blackMs: 60_000,
      runningSince: clock,
    })
    expect(snap.turnSeat).toBe(0)
    expect(live.selfSeat).toBe(0)
    expect(views(accepted, 'g2').selfSeat).toBe(1)

    // Rematch: omitted time control falls back to the adapter default (5 min).
    const offerDraw = await act(duo, 'g1', live, { type: 'OFFER_DRAW' })
    expect(offerDraw.ok).toBe(true)
    const agreed = await act(duo, 'g2', views(offerDraw, 'g2'), { type: 'ACCEPT_DRAW' })
    expect(agreed.ok).toBe(true)
    const rematch = await command(duo, 'g1', 'REMATCH')
    expect(views(rematch, 'g1').invite?.timeControl).toEqual(BLITZ)
    const restarted = await command(duo, 'g2', 'ACCEPT')
    expect(snapshotOf(views(restarted, 'g1')).clock).toMatchObject({
      initialMs: 300_000,
      incrementMs: 0,
    })

    // Untimed: the second rematch explicitly chooses null.
    const resign = await command(duo, 'g2', 'RESIGN')
    expect(resign.ok).toBe(true)
    await command(duo, 'g1', 'REMATCH', 'CHESS', null)
    const untimed = await command(duo, 'g2', 'ACCEPT')
    const untimedSnap = snapshotOf(views(untimed, 'g1'))
    expect(untimedSnap.clock).toBeNull()
  })

  it('refuses a time control for games without clocks and refuses Chess in a Squad room', async () => {
    const ludoTimed = await command(duo, 'g1', 'INVITE', 'LUDO', {
      initialSeconds: 300,
      incrementSeconds: 0,
    })
    expect(ludoTimed).toMatchObject({ ok: false, code: 'GAME_UNAVAILABLE' })
    // Ludo itself still invites when no time control is sent (the only form
    // its clients use) and reports an untimed (null) control.
    const ludo = await command(duo, 'g1', 'INVITE', 'LUDO')
    expect(ludo.ok).toBe(true)
    expect(views(ludo, 'g2').invite?.timeControl).toBeNull()

    const chessInSquad = await command(squad, 'g1', 'INVITE', 'CHESS', BLITZ)
    expect(chessInSquad).toMatchObject({ ok: false, code: 'GAME_UNAVAILABLE' })
    const squadView = await service.sync(squad, 'g1')
    expect(squadView.phase).toBe('idle')
    // A repeated identical invitation is idempotent; a different clock is not.
    const first = await command(duo, 'g1', 'INVITE', 'CHESS', BLITZ)
    const repeat = await command(duo, 'g1', 'INVITE', 'CHESS', BLITZ)
    expect(first.ok && repeat.ok).toBe(true)
    const other = await command(duo, 'g1', 'INVITE', 'CHESS', null)
    expect(other).toMatchObject({ ok: false, code: 'GAME_CONFLICT' })
  })

  it('flags the side to move on its own deadline, publishes the result and settles it exactly once', async () => {
    const live = await inviteAndAccept(duo, { initialSeconds: 30, incrementSeconds: 0 })
    const startedAt = clock
    const gameId = live.gameId
    // Nothing happens before the deadline, even when the timer wakes early.
    clock = startedAt + 29_000
    await vi.advanceTimersByTimeAsync(1_000)
    expect(published).toHaveLength(0)
    expect(published.length).toBe(0)

    // The single room timer fires at the deadline: White's flag falls.
    clock = startedAt + 30_000
    await vi.advanceTimersByTimeAsync(30_000)
    expect(published).toHaveLength(1)
    const finished = published[0]?.forMember('g1')
    expect(finished?.phase).toBe('finished')
    expect(finished?.gameId).toBe(gameId)
    expect(finished?.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'timeout',
      winners: [1],
      settled: true,
      standings: [
        { seat: 0, outcome: 'LOSS', rank: 2 },
        { seat: 1, outcome: 'WIN', rank: 1 },
      ],
    })
    // The result is dated at the deadline, not at some later observation.
    expect(finished?.outcome?.endedAt).toBe(new Date(startedAt + 30_000).toISOString())
    const snap = snapshotOf(finished as GameView)
    expect(snap.finished).toEqual({ reason: 'timeout', winnerSeat: 1 })
    expect(snap.clock).toEqual({
      initialMs: 30_000,
      incrementMs: 0,
      whiteMs: 0,
      blackMs: 30_000,
      runningSince: null,
    })
    expect(snap.phase).toBe('finished')
    expect(finished?.legalActions).toEqual([])
    expect(hoisted.settleCalls).toHaveLength(1)
    expect(hoisted.settleCalls[0]).toMatchObject({
      gameType: 'CHESS',
      gameKey: gameId,
      startedAt: new Date(startedAt),
      endedAt: new Date(startedAt + 30_000),
      players: [
        { userId: null, seat: 0, outcome: 'LOSS', rank: 2 },
        { userId: null, seat: 1, outcome: 'WIN', rank: 1 },
      ],
    })
    // Later syncs neither re-settle nor change the result.
    clock = startedAt + 31_000
    const synced = await service.sync(duo, 'g2')
    expect(synced.phase).toBe('finished')
    expect(synced.outcome?.settled).toBe(true)
    expect(hoisted.settleCalls).toHaveLength(1)
  })

  it('resolves a move that arrives at or after the flag as a timeout, never as a move', async () => {
    const live = await inviteAndAccept(duo, { initialSeconds: 30, incrementSeconds: 0 })
    const startedAt = clock
    // White moves with 1.5 s left: accepted, clock hands over to Black.
    clock = startedAt + 28_500
    const first = await act(
      duo,
      'g1',
      live,
      { type: 'MOVE', from: 'e2', to: 'e4' },
      'action-white-1',
    )
    expect(first.ok).toBe(true)
    const afterWhite = views(first, 'g2')
    expect(snapshotOf(afterWhite).clock).toEqual({
      initialMs: 30_000,
      incrementMs: 0,
      whiteMs: 1_500,
      blackMs: 30_000,
      runningSince: startedAt + 28_500,
    })
    // Advance to the very instant Black's clock runs out and submit a move.
    clock = startedAt + 28_500 + 30_000
    const race = await act(
      duo,
      'g2',
      afterWhite,
      { type: 'MOVE', from: 'e7', to: 'e5' },
      'action-black-late',
    )
    expect(race.ok).toBe(false)
    if (race.ok) return
    expect(race.code).toBe('GAME_CONFLICT')
    expect(race.changed).toBe(true)
    const final = views(race, 'g2')
    expect(final.phase).toBe('finished')
    expect(final.outcome).toMatchObject({ reason: 'timeout', winners: [0] })
    const snap = snapshotOf(final)
    // Only White's move exists; Black's late intention changed nothing.
    expect(snap.moves.map((m) => m.san)).toEqual(['e4'])
    expect(snap.finished).toEqual({ reason: 'timeout', winnerSeat: 0 })
    expect(snap.clock).toMatchObject({ whiteMs: 1_500, blackMs: 0, runningSince: null })
    expect(final.outcome?.endedAt).toBe(new Date(startedAt + 28_500 + 30_000).toISOString())
    expect(hoisted.settleCalls).toHaveLength(1)
    expect(hoisted.settleCalls[0]?.players).toEqual([
      { userId: null, seat: 0, outcome: 'WIN', rank: 1 },
      { userId: null, seat: 1, outcome: 'LOSS', rank: 2 },
    ])
    // A retried late move is refused as a stale version and never settles twice.
    const retry = await act(
      duo,
      'g2',
      afterWhite,
      { type: 'MOVE', from: 'e7', to: 'e5' },
      'action-black-late',
    )
    expect(retry.ok).toBe(false)
    expect(hoisted.settleCalls).toHaveLength(1)
  })

  it('awards the win to the other side when Black flags after an increment move', async () => {
    let live = await inviteAndAccept(duo, { initialSeconds: 30, incrementSeconds: 1 })
    const startedAt = clock
    // White spends 20 s on move one: 10 s left + 1 s increment.
    clock = startedAt + 20_000
    const first = await act(duo, 'g1', live, { type: 'MOVE', from: 'd2', to: 'd4' }, 'action-w1')
    expect(first.ok).toBe(true)
    live = views(first, 'g2')
    expect(snapshotOf(live).clock).toMatchObject({
      whiteMs: 11_000,
      blackMs: 30_000,
      runningSince: clock,
    })
    // Black answers after 29 s: 1 s left + 1 s increment, clock back to White.
    clock = startedAt + 49_000
    const second = await act(duo, 'g2', live, { type: 'MOVE', from: 'd7', to: 'd5' }, 'action-b1')
    expect(second.ok).toBe(true)
    live = views(second, 'g1')
    expect(snapshotOf(live).clock).toMatchObject({
      whiteMs: 11_000,
      blackMs: 2_000,
      runningSince: clock,
    })
    // White answers quickly (1 s) and Black now has 3 s (1 s left + 1 s increment) - wait:
    // the increment is added after each move, so 2 s left + 1 s = 3 s, and Black's
    // 2 s remaining at the hand-over is what runs.
    clock = startedAt + 50_000
    const third = await act(duo, 'g1', live, { type: 'MOVE', from: 'g1', to: 'f3' }, 'action-w2')
    expect(third.ok).toBe(true)
    live = views(third, 'g2')
    // White: 11_000 - 1_000 + 1_000 = 11_000. Black still 2_000 and now running.
    expect(snapshotOf(live).clock).toEqual({
      initialMs: 30_000,
      incrementMs: 1_000,
      whiteMs: 11_000,
      blackMs: 2_000,
      runningSince: startedAt + 50_000,
    })
    // Black flags 2 s later: the clock that ran out is Black's, White wins.
    clock = startedAt + 52_000
    const flagged = await service.sync(duo, 'g1')
    expect(flagged.phase).toBe('finished')
    expect(flagged.outcome).toMatchObject({ reason: 'timeout', winners: [0], settled: true })
    expect(flagged.outcome?.endedAt).toBe(new Date(startedAt + 52_000).toISOString())
    expect(snapshotOf(flagged).clock).toMatchObject({
      whiteMs: 11_000,
      blackMs: 0,
      runningSince: null,
    })
    expect(snapshotOf(flagged).moves.map((m) => m.san)).toEqual(['d4', 'd5', 'Nf3'])
    expect(hoisted.settleCalls).toHaveLength(1)
  })

  it('records an agreed draw once, with no winner and no rank for either seat', async () => {
    const live = await inviteAndAccept(duo, BLITZ)
    // Black may offer while it is White's turn; White alone can answer.
    const offered = await act(duo, 'g2', live, { type: 'OFFER_DRAW' }, 'action-offer')
    expect(offered.ok).toBe(true)
    const forWhite = views(offered, 'g1')
    expect(snapshotOf(forWhite).drawOfferBy).toBe(1)
    expect(forWhite.legalActions).toContainEqual({ type: 'ACCEPT_DRAW' })
    expect(views(offered, 'g2').legalActions.some((a) => a.type === 'ACCEPT_DRAW')).toBe(false)
    // The offerer cannot accept their own offer through a forged action.
    const selfAccept = await act(
      duo,
      'g2',
      views(offered, 'g2'),
      { type: 'ACCEPT_DRAW' },
      'action-self',
    )
    expect(selfAccept).toMatchObject({ ok: false, code: 'ILLEGAL_ACTION' })

    const accepted = await act(duo, 'g1', forWhite, { type: 'ACCEPT_DRAW' }, 'action-accept')
    expect(accepted.ok).toBe(true)
    const drawn = views(accepted, 'g1')
    expect(drawn.phase).toBe('finished')
    expect(drawn.outcome).toEqual({
      status: 'FINISHED',
      reason: 'agreement',
      endedAt: new Date(clock).toISOString(),
      winners: [],
      standings: [
        { seat: 0, outcome: 'DRAW', rank: null },
        { seat: 1, outcome: 'DRAW', rank: null },
      ],
      settled: true,
    })
    const snap = snapshotOf(drawn)
    expect(snap.finished).toEqual({ reason: 'agreement', winnerSeat: null })
    expect(snap.clock?.runningSince).toBeNull()
    expect(drawn.legalActions).toEqual([])
    expect(hoisted.settleCalls).toHaveLength(1)
    expect(hoisted.settleCalls[0]?.players).toEqual([
      { userId: null, seat: 0, outcome: 'DRAW', rank: null },
      { userId: null, seat: 1, outcome: 'DRAW', rank: null },
    ])
    expect(hoisted.settleCalls[0]?.endedAt).toEqual(new Date(clock))
    // No clock runs after the draw and nothing is published later.
    clock += 10 * 60_000
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(published).toHaveLength(0)
    expect(hoisted.settleCalls).toHaveLength(1)
  })

  it('lets a declined offer lapse, and a move by the offerer withdraw it', async () => {
    let live = await inviteAndAccept(duo, null)
    const offered = await act(duo, 'g1', live, { type: 'OFFER_DRAW' })
    live = views(offered, 'g1')
    const declined = await act(duo, 'g2', live, { type: 'DECLINE_DRAW' })
    expect(declined.ok).toBe(true)
    live = views(declined, 'g1')
    expect(snapshotOf(live).drawOfferBy).toBeNull()
    expect(live.legalActions.some((a) => a.type === 'ACCEPT_DRAW')).toBe(false)

    const again = await act(duo, 'g1', live, { type: 'OFFER_DRAW' })
    live = views(again, 'g1')
    const moved = await act(duo, 'g1', live, { type: 'MOVE', from: 'e2', to: 'e4' })
    expect(moved.ok).toBe(true)
    live = views(moved, 'g2')
    expect(snapshotOf(live).drawOfferBy).toBeNull()
    expect(live.legalActions.some((a) => a.type === 'ACCEPT_DRAW')).toBe(false)
    // The offer vanishing with the move did not end the game.
    expect(live.phase).toBe('active')
  })

  it('ends a scholars mate as checkmate for White and settles the win once', async () => {
    const live = await inviteAndAccept(duo, null)
    const gameId = live.gameId
    const line: Array<[string, string, string, string?]> = [
      ['g1', 'e2', 'e4'],
      ['g2', 'e7', 'e5'],
      ['g1', 'f1', 'c4'],
      ['g2', 'b8', 'c6'],
      ['g1', 'd1', 'h5'],
      ['g2', 'g8', 'f6'],
      ['g1', 'h5', 'f7'],
    ]
    let current = live
    for (const [ref, from, to] of line) {
      const step = await act(duo, ref, current, { type: 'MOVE', from, to })
      expect(step.ok).toBe(true)
      current = views(step, 'g1')
    }
    expect(current.phase).toBe('finished')
    expect(current.gameId).toBe(gameId)
    expect(current.outcome).toMatchObject({
      status: 'FINISHED',
      reason: 'checkmate',
      winners: [0],
      settled: true,
      standings: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    const snap = snapshotOf(current)
    expect(snap.finished).toEqual({ reason: 'checkmate', winnerSeat: 0 })
    expect(snap.turnSeat).toBeNull()
    expect(snap.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'])
    expect(snap.moves[6]).toMatchObject({ check: true, checkmate: true })
    expect(current.legalActions).toEqual([])
    expect(hoisted.settleCalls).toHaveLength(1)
    expect(hoisted.settleCalls[0]).toMatchObject({
      gameType: 'CHESS',
      gameKey: gameId,
      players: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    // A late move on the finished board is refused and changes nothing.
    const late = await act(duo, 'g2', current, { type: 'MOVE', from: 'd7', to: 'd5' })
    expect(late.ok).toBe(false)
    expect(hoisted.settleCalls).toHaveLength(1)
  })

  it('keeps resignation a generic forfeit: the resigner is last, the opponent wins, settled once', async () => {
    const live = await inviteAndAccept(duo, BLITZ)
    const first = await act(duo, 'g1', live, { type: 'MOVE', from: 'e2', to: 'e4' })
    expect(first.ok).toBe(true)
    clock += 5_000
    const resigned = await command(duo, 'g2', 'RESIGN')
    expect(resigned.ok).toBe(true)
    const final = views(resigned, 'g1')
    expect(final.phase).toBe('finished')
    expect(final.outcome).toEqual({
      status: 'FORFEIT',
      reason: 'resign',
      endedAt: new Date(clock).toISOString(),
      winners: [0],
      standings: [
        { seat: 0, outcome: 'WIN', rank: null },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
      settled: true,
    })
    // The frozen board agrees with the forfeit: the game reads as finished
    // and the clock that was running for Black stops.
    const snap = snapshotOf(final)
    expect(snap.phase).toBe('finished')
    expect(snap.finished).toEqual({ reason: 'resign', winnerSeat: 0 })
    expect(snap.turnSeat).toBeNull()
    expect(snap.clock).toMatchObject({ runningSince: null })
    expect(snap.moves.map((m) => m.san)).toEqual(['e4'])
    expect(hoisted.settleCalls).toHaveLength(1)
    expect(hoisted.settleCalls[0]).toMatchObject({
      gameKey: live.gameId,
      players: [
        { seat: 0, outcome: 'WIN', rank: null },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    // No clock timer survives the forfeit.
    clock += 10 * 60_000
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(published).toHaveLength(0)
    expect(hoisted.settleCalls).toHaveLength(1)
    // Outside a seat nobody can resign.
    const stranger = await command(duo, 'g9', 'RESIGN')
    expect(stranger.ok).toBe(false)
  })
})
