import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameSeatView, GameView } from '@getconnected/contracts'

/**
 * Phase 17 game store tests (P17.03/P17.05): the store mirrors the server's
 * personalized GameView and never decides a game itself. These tests pin down
 * view validation, room scoping, stale-version rejection, intention-only
 * commands/actions, refusal feedback with a follow-up re-sync, and the
 * sound-cue seam (played only when the view actually changed).
 */

const mocks = vi.hoisted(() => ({
  emitGameSync: vi.fn(),
  emitGameCommand: vi.fn(),
  emitGameAction: vi.fn(),
  pushHandler: null as ((payload: unknown) => void) | null,
  cues: vi.fn(),
}))

vi.mock('@/stores/connection', () => ({
  emitGameSync: mocks.emitGameSync,
  emitGameCommand: mocks.emitGameCommand,
  emitGameAction: mocks.emitGameAction,
  onGameUpdate: (handler: (payload: unknown) => void) => {
    mocks.pushHandler = handler
    return () => undefined
  },
}))

vi.mock('@/lib/game-sound', () => ({
  playGameSoundCues: mocks.cues,
}))

import { gameErrorText, useGameStore } from './game'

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

function active(version: number, over: Partial<GameView> = {}): GameView {
  return view({
    phase: 'active',
    gameType: 'CHESS',
    seats: SEATS,
    gameId: 'game-0001',
    version,
    selfSeat: 0,
    snapshot: {
      variant: 'test-race',
      seats: 2,
      target: 9,
      progress: [0, 0],
      turnSeat: 0,
      winnerSeat: null,
      moves: version - 1,
    },
    legalActions: version > 0 ? [{ type: 'MOVE', amount: 1 }] : [],
    ...over,
  })
}

const IDLE = view()

function resetStore(): void {
  useGameStore.getState().reset()
}

async function enterRoom(roomId: string, initial: GameView): Promise<void> {
  mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: initial })
  await useGameStore.getState().sync(roomId)
}

beforeEach(() => {
  resetStore()
  mocks.emitGameSync.mockReset()
  mocks.emitGameCommand.mockReset()
  mocks.emitGameAction.mockReset()
  mocks.cues.mockReset()
})

describe('game store: sync and applyView', () => {
  it('sync scopes the store to the room and applies the returned view', async () => {
    mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: IDLE })
    const error = await useGameStore.getState().sync('room-1')
    expect(error).toBeNull()
    expect(mocks.emitGameSync).toHaveBeenCalledWith('room-1')
    const state = useGameStore.getState()
    expect(state.roomId).toBe('room-1')
    expect(state.view).toEqual(IDLE)
    expect(state.syncing).toBe(false)
    expect(state.error).toBeNull()
  })

  it('sync refuses stale answers after the tab moved to another room', async () => {
    let release: (value: { ok: true; data: GameView }) => void = () => undefined
    mocks.emitGameSync.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; data: GameView }>((resolve) => {
          release = resolve
        }),
    )
    const pending = useGameStore.getState().sync('room-1')
    await Promise.resolve()
    // The user leaves room-1 and enters room-2 before room-1 answers.
    mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: view({ roomId: 'room-2' }) })
    await useGameStore.getState().sync('room-2')
    release({ ok: true, data: active(1) })
    expect(await pending).toBeNull()
    expect(useGameStore.getState().roomId).toBe('room-2')
    expect(useGameStore.getState().view?.roomId).toBe('room-2')
  })

  it('sync failure records the error code and keeps the room scope', async () => {
    mocks.emitGameSync.mockResolvedValueOnce({ ok: false, code: 'ROOM_UNAVAILABLE' })
    const error = await useGameStore.getState().sync('room-1')
    expect(error).toBe('ROOM_UNAVAILABLE')
    const state = useGameStore.getState()
    expect(state.roomId).toBe('room-1')
    expect(state.view).toBeNull()
    expect(state.syncing).toBe(false)
    expect(state.error).toBe('ROOM_UNAVAILABLE')
  })

  it('applyView rejects malformed payloads and views for another room', async () => {
    await enterRoom('room-1', IDLE)
    expect(useGameStore.getState().applyView({ nonsense: true })).toBe(false)
    expect(useGameStore.getState().applyView({ ...active(1), extra: 'field' })).toBe(false)
    expect(useGameStore.getState().applyView(active(1, { roomId: 'room-2' }))).toBe(false)
    expect(useGameStore.getState().view).toEqual(IDLE)
  })

  it('applyView drops a stale version of the same game and phase', async () => {
    await enterRoom('room-1', IDLE)
    expect(useGameStore.getState().applyView(active(3))).toBe(true)
    expect(useGameStore.getState().applyView(active(2))).toBe(false)
    expect(useGameStore.getState().applyView(active(3))).toBe(true)
    expect(useGameStore.getState().view?.version).toBe(3)
    // A new game (different id) or a new phase is never treated as stale.
    expect(useGameStore.getState().applyView(active(1, { gameId: 'game-0002' }))).toBe(true)
    expect(useGameStore.getState().view?.gameId).toBe('game-0002')
  })

  it('game:update pushes land in the store only for the mirrored room', async () => {
    expect(mocks.pushHandler).not.toBeNull()
    await enterRoom('room-1', IDLE)
    mocks.pushHandler?.(inviting())
    expect(useGameStore.getState().view?.phase).toBe('inviting')
    mocks.pushHandler?.(active(1, { roomId: 'room-2' }))
    expect(useGameStore.getState().view?.phase).toBe('inviting')
    mocks.pushHandler?.(active(2, { roomId: 'room-1', selfSeat: 0 }))
    // Pushed views are personalized by the server; the room-1 push is applied.
    expect(useGameStore.getState().view?.version).toBe(2)
  })

  it('plays sound cues only when the view actually changed', async () => {
    await enterRoom('room-1', IDLE)
    // The first view only establishes the baseline; replaying the same idle
    // view (a reconnect sync) adds nothing.
    mocks.cues.mockClear()
    expect(useGameStore.getState().applyView(IDLE)).toBe(true)
    expect(mocks.cues).not.toHaveBeenCalled()
    useGameStore.getState().applyView(inviting())
    expect(mocks.cues).toHaveBeenCalledTimes(1)
    mocks.cues.mockClear()
    // A reconnect replay of the same invitation is silent.
    useGameStore.getState().applyView(inviting())
    expect(mocks.cues).not.toHaveBeenCalled()
    // Accepting one seat is a real change and rings again.
    useGameStore
      .getState()
      .applyView(inviting({ invite: { ...INVITE, accepted: ['ref-nadia', 'ref-rafi'] } }))
    expect(mocks.cues).toHaveBeenCalledTimes(1)
  })
})

describe('game store: commands and actions are intentions only', () => {
  it('command sends the room, command and game type, then applies the ack view', async () => {
    await enterRoom('room-1', IDLE)
    mocks.emitGameCommand.mockResolvedValueOnce({ ok: true, data: inviting() })
    const result = await useGameStore.getState().command({
      roomId: 'room-1',
      command: 'INVITE',
      gameType: 'CHESS',
    })
    expect(result).toEqual({ ok: true, code: null })
    expect(mocks.emitGameCommand).toHaveBeenCalledWith({
      roomId: 'room-1',
      command: 'INVITE',
      gameType: 'CHESS',
    })
    const state = useGameStore.getState()
    expect(state.pending).toBeNull()
    expect(state.feedback).toBeNull()
    expect(state.view?.phase).toBe('inviting')
  })

  it('omits gameType from decision commands and clears pending on success', async () => {
    await enterRoom('room-1', inviting())
    let release: (value: { ok: true; data: GameView }) => void = () => undefined
    mocks.emitGameCommand.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; data: GameView }>((resolve) => {
          release = resolve
        }),
    )
    const pending = useGameStore.getState().command({ roomId: 'room-1', command: 'ACCEPT' })
    expect(useGameStore.getState().pending).toBe('ACCEPT')
    expect(mocks.emitGameCommand).toHaveBeenCalledWith({ roomId: 'room-1', command: 'ACCEPT' })
    release({ ok: true, data: active(1) })
    expect(await pending).toEqual({ ok: true, code: null })
    expect(useGameStore.getState().pending).toBeNull()
    expect(useGameStore.getState().view?.phase).toBe('active')
  })

  it('a refused command surfaces plain feedback and a conflict re-syncs', async () => {
    await enterRoom('room-1', inviting())
    mocks.emitGameCommand.mockResolvedValueOnce({ ok: false, code: 'GAME_CONFLICT' })
    mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: IDLE })
    const result = await useGameStore.getState().command({ roomId: 'room-1', command: 'ACCEPT' })
    expect(result).toEqual({ ok: false, code: 'GAME_CONFLICT' })
    expect(useGameStore.getState().feedback).toBe(gameErrorText('GAME_CONFLICT'))
    expect(useGameStore.getState().pending).toBeNull()
    // The conflict triggered a fresh authoritative sync.
    await vi.waitFor(() => expect(mocks.emitGameSync).toHaveBeenCalledWith('room-1'))
    await vi.waitFor(() => expect(useGameStore.getState().view).toEqual(IDLE))
    useGameStore.getState().clearFeedback()
    expect(useGameStore.getState().feedback).toBeNull()
  })

  it('a refusal that is not a conflict does not re-sync', async () => {
    await enterRoom('room-1', IDLE)
    mocks.emitGameCommand.mockResolvedValueOnce({ ok: false, code: 'GAME_UNAVAILABLE' })
    mocks.emitGameSync.mockClear()
    const result = await useGameStore.getState().command({
      roomId: 'room-1',
      command: 'INVITE',
      gameType: 'CHESS',
    })
    expect(result).toEqual({ ok: false, code: 'GAME_UNAVAILABLE' })
    expect(useGameStore.getState().feedback).toBe(gameErrorText('GAME_UNAVAILABLE'))
    expect(mocks.emitGameSync).not.toHaveBeenCalled()
  })

  it('action sends a fresh action id and the exact intention, never a seat or result', async () => {
    await enterRoom('room-1', active(1))
    mocks.emitGameAction.mockResolvedValueOnce({ ok: true, data: active(2) })
    const result = await useGameStore.getState().action({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 2 },
    })
    expect(result).toEqual({ ok: true, code: null })
    expect(mocks.emitGameAction).toHaveBeenCalledTimes(1)
    const sent = mocks.emitGameAction.mock.calls[0]?.[0] as Record<string, unknown>
    expect(sent).toMatchObject({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 2 },
    })
    expect(Object.keys(sent).sort()).toEqual(['action', 'actionId', 'gameId', 'roomId', 'version'])
    expect(sent.actionId).toMatch(/^[A-Za-z0-9._:-]{8,64}$/)
    expect(useGameStore.getState().actionPending).toBe(false)
    expect(useGameStore.getState().view?.version).toBe(2)
  })

  it('each action gets its own action id so a retry is never mistaken for a replay', async () => {
    await enterRoom('room-1', active(1))
    mocks.emitGameAction.mockResolvedValue({ ok: true, data: active(2) })
    const input = {
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 1 },
    }
    await useGameStore.getState().action(input)
    await useGameStore.getState().action(input)
    const first = (mocks.emitGameAction.mock.calls[0]?.[0] as { actionId: string }).actionId
    const second = (mocks.emitGameAction.mock.calls[1]?.[0] as { actionId: string }).actionId
    expect(first).not.toBe(second)
  })

  it('a refused action surfaces feedback and re-syncs to the authoritative board', async () => {
    await enterRoom('room-1', active(1))
    mocks.emitGameAction.mockResolvedValueOnce({ ok: false, code: 'ILLEGAL_ACTION' })
    mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: active(3) })
    const result = await useGameStore.getState().action({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 3 },
    })
    expect(result).toEqual({ ok: false, code: 'ILLEGAL_ACTION' })
    expect(useGameStore.getState().feedback).toBe(gameErrorText('ILLEGAL_ACTION'))
    expect(useGameStore.getState().actionPending).toBe(false)
    await vi.waitFor(() => expect(useGameStore.getState().view?.version).toBe(3))
  })

  it('an unreachable server on action shows feedback without re-syncing', async () => {
    await enterRoom('room-1', active(1))
    mocks.emitGameAction.mockResolvedValueOnce({ ok: false, code: 'UNAVAILABLE' })
    mocks.emitGameSync.mockClear()
    const result = await useGameStore.getState().action({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 1 },
    })
    expect(result).toEqual({ ok: false, code: 'UNAVAILABLE' })
    expect(useGameStore.getState().feedback).toBe(gameErrorText('UNAVAILABLE'))
    expect(mocks.emitGameSync).not.toHaveBeenCalled()
  })

  it('reset clears the whole mirror, including feedback and pending flags', async () => {
    await enterRoom('room-1', active(1))
    mocks.emitGameAction.mockResolvedValueOnce({ ok: false, code: 'ILLEGAL_ACTION' })
    mocks.emitGameSync.mockResolvedValueOnce({ ok: true, data: active(2) })
    await useGameStore.getState().action({
      roomId: 'room-1',
      gameId: 'game-0001',
      version: 1,
      action: { type: 'MOVE', amount: 3 },
    })
    await vi.waitFor(() => expect(useGameStore.getState().view?.version).toBe(2))
    useGameStore.getState().reset()
    const state = useGameStore.getState()
    expect(state.roomId).toBeNull()
    expect(state.view).toBeNull()
    expect(state.feedback).toBeNull()
    expect(state.pending).toBeNull()
    expect(state.actionPending).toBe(false)
    expect(state.error).toBeNull()
  })

  it('gameErrorText gives distinct plain-language copy for every refusal', () => {
    expect(gameErrorText('UNAVAILABLE')).toMatch(/couldn\u2019t reach the server/i)
    expect(gameErrorText('GAME_CONFLICT')).toBeTruthy()
    expect(gameErrorText('GAME_CONFLICT')).not.toBe(gameErrorText('ILLEGAL_ACTION'))
    expect(gameErrorText('ILLEGAL_ACTION')).not.toBe(gameErrorText('GAME_UNAVAILABLE'))
    expect(gameErrorText('GAME_UNAVAILABLE').length).toBeGreaterThan(10)
  })
})
