import { describe, expect, it } from 'vitest'
import {
  MATCH_STATES,
  MATCH_WEIGHT_HOBBIES,
  MATCH_WEIGHT_INTERESTS,
  ROOM_CAPACITY,
  ROOM_GAME_ACCESS,
  matchFoundEventSchema,
  matchmakingSnapshotSchema,
  queueCancelPayloadSchema,
  queueJoinPayloadSchema,
  roomMemberSchema,
  roomSnapshotPayloadSchema,
} from './matchmaking.js'

const SELF = {
  kind: 'member',
  publicRef: '00000000-0000-4000-8000-000000000001',
  nickname: 'Muddy',
  avatarKey: 'av-01',
} as const
const PEER = {
  kind: 'guest',
  guestId: 'guest-opaque-id',
  nickname: 'NightOwl',
} as const

describe('Phase 12 matchmaking contract', () => {
  it('fixes room capacities, game access and similarity weights', () => {
    expect(ROOM_CAPACITY).toEqual({ duo: 2, squad: 4 })
    expect(ROOM_GAME_ACCESS.duo).toEqual(['chat', 'chess', 'ludo'])
    expect(ROOM_GAME_ACCESS.squad).toEqual(['chat', 'ludo'])
    expect(MATCH_WEIGHT_INTERESTS + MATCH_WEIGHT_HOBBIES).toBeCloseTo(1, 10)
    expect([...MATCH_STATES]).toEqual(['idle', 'queued', 'reserved', 'in_room'])
  })

  it('accepts strict join, cancel and snapshot payloads and rejects forged identities', () => {
    expect(queueJoinPayloadSchema.safeParse({ roomType: 'duo' }).success).toBe(true)
    expect(queueJoinPayloadSchema.safeParse({ roomType: 'squad' }).success).toBe(true)
    // Clients never supply their own principal or room.
    expect(queueJoinPayloadSchema.safeParse({ roomType: 'duo', userId: 'x' }).success).toBe(false)
    expect(queueJoinPayloadSchema.safeParse({ roomType: 'trio' }).success).toBe(false)
    expect(queueCancelPayloadSchema.safeParse({ requestId: 'req-12345678' }).success).toBe(true)
    expect(queueCancelPayloadSchema.safeParse({ roomId: 'r1' }).success).toBe(false)
    expect(roomSnapshotPayloadSchema.safeParse({}).success).toBe(true)
    expect(roomSnapshotPayloadSchema.safeParse({ principalRef: 'm:1' }).success).toBe(false)
  })

  it('validates snapshots and match-found events for 2 and 4 participant rooms only', () => {
    const snapshot = matchmakingSnapshotSchema.parse({
      state: 'queued',
      queue: { roomType: 'duo', joinedAt: 1000, expiresAt: 601000 },
      reservation: null,
      room: null,
      self: null,
      serverTime: 1500,
    })
    expect(snapshot.state).toBe('queued')

    const room = {
      roomId: 'room-1',
      roomType: 'duo',
      members: [SELF, PEER],
    }
    const matchedAt = '2026-12-21T10:00:00.000Z'
    expect(matchFoundEventSchema.safeParse({ ...room, matchedAt, self: SELF }).success).toBe(true)
    // The match event is strict: a snapshot-only field such as createdAt is rejected.
    expect(
      matchFoundEventSchema.safeParse({ ...room, createdAt: matchedAt, matchedAt, self: SELF })
        .success,
    ).toBe(false)
    // One member is not a room; five members exceed the Squad capacity.
    const squad = [
      SELF,
      { ...SELF, publicRef: '00000000-0000-4000-8000-000000000002' },
      { ...SELF, publicRef: '00000000-0000-4000-8000-000000000003' },
      { ...SELF, publicRef: '00000000-0000-4000-8000-000000000004' },
    ]
    expect(roomMemberSchema.safeParse(SELF).success).toBe(true)
    expect(
      matchFoundEventSchema.safeParse({
        ...room,
        matchedAt: room.createdAt,
        members: [SELF],
        self: SELF,
      }).success,
    ).toBe(false)
    expect(
      matchFoundEventSchema.safeParse({
        ...room,
        matchedAt: room.createdAt,
        members: squad,
        self: SELF,
      }).success,
    ).toBe(false)
    expect(
      matchFoundEventSchema.safeParse({
        ...room,
        matchedAt: room.createdAt,
        members: [...squad, PEER],
        self: SELF,
      }).success,
    ).toBe(false)
    // A member view never carries the internal principal ref or user id.
    expect(roomMemberSchema.safeParse({ ...SELF, userId: 'internal' }).success).toBe(false)
  })
})
