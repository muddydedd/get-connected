import { describe, expect, it } from 'vitest'
import {
  gameAllowedInRoom,
  gameCommandPayloadSchema,
  gameActionPayloadSchema,
  type RoomMember,
} from '@getconnected/contracts'
import { createGameAdapterRegistry } from './adapter.js'
import { createDefaultGameAdapterRegistry } from './registry.js'
import { createTestRaceAdapter, TEST_RACE_TARGET } from './test-adapter.js'

const member = (ref: string): RoomMember => ({
  kind: 'member',
  publicRef: ref,
  nickname: ref,
  avatarKey: 'avatar-01',
})

const seats = (count: number) =>
  Array.from({ length: count }, (_, seat) => ({
    seat,
    ref: `ref-${seat}`,
    member: member(`ref-${seat}`),
  }))

describe('game adapter registry (P17.01, P17.05)', () => {
  const contextFor = (gameType: 'LUDO' | 'CHESS', roomType: 'duo' | 'squad') => ({
    gameId: `prod-${gameType}-${roomType}`,
    gameType,
    roomType,
    seats: seats(roomType === 'duo' ? 2 : 4),
    startedAt: 1,
    nowMs: 1,
    timeControl: gameType === 'CHESS' ? { initialSeconds: 300, incrementSeconds: 0 } : null,
  })

  it('registers the real Ludo and real Chess adapters in production and never a test adapter', () => {
    const production = createDefaultGameAdapterRegistry({
      NODE_ENV: 'production',
      GAMES_TEST_ADAPTER: 'true',
    })
    expect(production.list()).toHaveLength(2)
    expect(production.ready('LUDO', 'duo')).toBe(true)
    expect(production.ready('LUDO', 'squad')).toBe(true)
    expect(production.ready('CHESS', 'duo')).toBe(true)
    // Chess is a Duo-only game: it is never seated in a Squad room.
    expect(production.ready('CHESS', 'squad')).toBe(false)
    expect(production.forGame('CHESS', 'squad')).toBeNull()
    const ludo = production.forGame('LUDO', 'duo')
    const chess = production.forGame('CHESS', 'duo')
    expect(ludo).not.toBeNull()
    expect(chess).not.toBeNull()
    if (!ludo || !chess) return
    expect(ludo.publicSnapshot(ludo.initialState(contextFor('LUDO', 'duo'))).variant).toBe('ludo')
    expect(chess.publicSnapshot(chess.initialState(contextFor('CHESS', 'duo'))).variant).toBe(
      'chess',
    )
  })

  it('registers both real adapters in every environment; the test race replaces both only when explicitly enabled outside production', () => {
    const plain = createDefaultGameAdapterRegistry({ NODE_ENV: 'development' })
    expect(plain.list()).toHaveLength(2)
    expect(plain.ready('LUDO', 'duo')).toBe(true)
    expect(plain.ready('LUDO', 'squad')).toBe(true)
    expect(plain.ready('CHESS', 'duo')).toBe(true)
    expect(plain.ready('CHESS', 'squad')).toBe(false)

    const enabled = createDefaultGameAdapterRegistry({
      NODE_ENV: 'test',
      GAMES_TEST_ADAPTER: 'true',
    })
    expect(enabled.ready('LUDO', 'duo')).toBe(true)
    expect(enabled.ready('LUDO', 'squad')).toBe(true)
    expect(enabled.ready('CHESS', 'duo')).toBe(true)
    // Chess can never be seated in a Squad room, whatever an adapter declares.
    expect(enabled.ready('CHESS', 'squad')).toBe(false)
    expect(enabled.forGame('CHESS', 'squad')).toBeNull()
    // The override replaces each listing instead of duplicating it.
    expect(enabled.list()).toHaveLength(2)
    const raceLudo = enabled.forGame('LUDO', 'squad')
    const raceChess = enabled.forGame('CHESS', 'duo')
    expect(raceLudo).not.toBeNull()
    expect(raceChess).not.toBeNull()
    if (raceLudo) {
      expect(
        raceLudo.publicSnapshot(raceLudo.initialState(contextFor('LUDO', 'squad'))).variant,
      ).toBe('test-race')
    }
    if (raceChess) {
      expect(
        raceChess.publicSnapshot(raceChess.initialState(contextFor('CHESS', 'duo'))).variant,
      ).toBe('test-race')
    }
  })

  it('drops room types a game is not allowed in when an adapter over-declares', () => {
    const registry = createGameAdapterRegistry()
    registry.register(createTestRaceAdapter('CHESS', ['duo', 'squad']))
    expect(registry.ready('CHESS', 'duo')).toBe(true)
    expect(registry.ready('CHESS', 'squad')).toBe(false)
    expect(gameAllowedInRoom('CHESS', 'squad')).toBe(false)
    expect(gameAllowedInRoom('LUDO', 'squad')).toBe(true)
  })
})

describe('deterministic test adapter (P17.05)', () => {
  it('accepts only intents 1-3 on the seat whose turn it is and reports a scored finish', () => {
    const adapter = createTestRaceAdapter('LUDO', ['duo'])
    const context = {
      gameId: 'game-1',
      gameType: 'LUDO' as const,
      roomType: 'duo' as const,
      seats: seats(2),
      startedAt: 1000,
      nowMs: 1000,
      timeControl: null,
    }
    let state = adapter.initialState(context)
    expect(adapter.legalActions(state, 0).map((a) => a.amount)).toEqual([1, 2, 3])
    expect(adapter.legalActions(state, 1)).toEqual([])

    // Out of turn and out of range intents are refused without changing state.
    expect(adapter.applyAction(state, 1, { type: 'MOVE', amount: 1 }, context)).toEqual({
      ok: false,
      reason: 'NOT_YOUR_TURN',
    })
    expect(adapter.applyAction(state, 0, { type: 'MOVE', amount: 4 }, context)).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    expect(adapter.applyAction(state, 0, { type: 'MOVE', amount: 1.5 }, context)).toEqual({
      ok: false,
      reason: 'ILLEGAL_ACTION',
    })
    expect(adapter.outcome(state)).toBeNull()

    // Seat 0 needs three moves of 3; seat 1 moves once in between.
    for (let turn = 0; turn < 3; turn += 1) {
      const mine = adapter.applyAction(state, 0, { type: 'MOVE', amount: 3 }, context)
      expect(mine.ok).toBe(true)
      if (!mine.ok) return
      state = mine.state
      if (adapter.outcome(state)) break
      const theirs = adapter.applyAction(state, 1, { type: 'MOVE', amount: 1 }, context)
      expect(theirs.ok).toBe(true)
      if (!theirs.ok) return
      state = theirs.state
    }
    expect(adapter.publicSnapshot(state)).toMatchObject({
      progress: [TEST_RACE_TARGET, 2],
      winnerSeat: 0,
      turnSeat: null,
    })
    expect(adapter.outcome(state)).toEqual({
      status: 'FINISHED',
      reason: 'reached_target',
      winners: [0],
      standings: [
        { seat: 0, outcome: 'WIN', rank: 1 },
        { seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    // Once finished nobody has a legal action.
    expect(adapter.legalActions(state, 0)).toEqual([])
  })
})

describe('game payload schemas (P17.01)', () => {
  const roomId = 'room-1'
  const envelope = { roomId, requestId: 'req-12345', idempotencyKey: 'idem-12345' }

  it('requires a game for INVITE and forbids seats, dice or results in an action', () => {
    expect(gameCommandPayloadSchema.safeParse({ ...envelope, command: 'INVITE' }).success).toBe(
      false,
    )
    expect(
      gameCommandPayloadSchema.safeParse({ ...envelope, command: 'INVITE', gameType: 'CHESS' })
        .success,
    ).toBe(true)
    expect(
      gameCommandPayloadSchema.safeParse({ ...envelope, command: 'ACCEPT', gameType: 'LUDO' })
        .success,
    ).toBe(false)
    // The action schema is strict at the top level and only allows scalars inside.
    const base = {
      ...envelope,
      gameId: 'game-12345',
      version: 2,
      actionId: 'action-12345',
    }
    expect(
      gameActionPayloadSchema.safeParse({ ...base, action: { type: 'MOVE', amount: 2 } }).success,
    ).toBe(true)
    expect(
      gameActionPayloadSchema.safeParse({
        ...base,
        seat: 0,
        action: { type: 'MOVE', amount: 2 },
      }).success,
    ).toBe(false)
    expect(
      gameActionPayloadSchema.safeParse({ ...base, action: { type: 'MOVE', nested: { a: 1 } } })
        .success,
    ).toBe(false)
    // Too many keys in one intention are refused by the schema itself.
    expect(
      gameActionPayloadSchema.safeParse({
        ...base,
        action: { type: 'MOVE', a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8 },
      }).success,
    ).toBe(false)
  })
})
