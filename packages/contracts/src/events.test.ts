import { describe, expect, it } from 'vitest'
import {
  CLIENT_SOCKET_EVENTS,
  PUBLIC_SOCKET_EVENTS,
  SOCKET_ERROR_CODES,
  SOCKET_ERROR_MESSAGES,
  SOCKET_LIMITS,
  presenceFriendsEventSchema,
  presenceHeartbeatDataSchema,
  presenceHeartbeatPayloadSchema,
  presenceSiteEventSchema,
  presenceSnapshotSchema,
  presenceSyncPayloadSchema,
  sessionRevokedEventSchema,
  typingUpdateEventSchema,
} from './index.js'

describe('socket event contracts (Phase 11)', () => {
  it('accepts well-formed envelopes and rejects spoofed or oversized fields', () => {
    expect(presenceHeartbeatPayloadSchema.parse({ clientAt: 1_700_000_000_000 })).toEqual({
      clientAt: 1_700_000_000_000,
    })
    expect(
      presenceHeartbeatPayloadSchema.safeParse({
        requestId: 'req-12345678',
        idempotencyKey: 'idem-12345678',
      }).success,
    ).toBe(true)
    expect(presenceSyncPayloadSchema.parse({})).toEqual({})

    // Strict objects: a client cannot smuggle a sender identity.
    for (const spoof of [
      { senderId: 'someone-else' },
      { userId: '00000000-0000-4000-8000-000000000001' },
      { publicRef: 'abc' },
      { room: 'member:someone' },
    ]) {
      expect(presenceHeartbeatPayloadSchema.safeParse(spoof).success).toBe(false)
      expect(presenceSyncPayloadSchema.safeParse(spoof).success).toBe(false)
    }
    expect(presenceHeartbeatPayloadSchema.safeParse({ requestId: 'short' }).success).toBe(false)
    expect(presenceHeartbeatPayloadSchema.safeParse({ requestId: 'x'.repeat(65) }).success).toBe(
      false,
    )
    expect(presenceHeartbeatPayloadSchema.safeParse({ clientAt: -1 }).success).toBe(false)
    expect(presenceSyncPayloadSchema.safeParse({ extra: true }).success).toBe(false)
    expect(presenceSyncPayloadSchema.safeParse('payload').success).toBe(false)
  })

  it('bounds server payloads so wrong shapes never reach the client', () => {
    const at = new Date().toISOString()
    expect(presenceSiteEventSchema.parse({ online: 0, at })).toEqual({ online: 0, at })
    expect(presenceSiteEventSchema.safeParse({ online: -1, at }).success).toBe(false)
    expect(presenceSiteEventSchema.safeParse({ online: 1.5, at }).success).toBe(false)
    expect(presenceSiteEventSchema.safeParse({ online: 3, at, members: ['a'] }).success).toBe(false)

    expect(
      presenceFriendsEventSchema.safeParse({
        friends: [{ publicRef: 'p1', online: true }],
        at,
      }).success,
    ).toBe(true)
    expect(
      presenceFriendsEventSchema.safeParse({
        friends: Array.from({ length: SOCKET_LIMITS.maxFriends + 1 }, (_, i) => ({
          publicRef: `p${i}`,
          online: false,
        })),
        at,
      }).success,
    ).toBe(false)

    expect(
      presenceSnapshotSchema.safeParse({ online: 0, at, self: { online: false }, friends: [] })
        .success,
    ).toBe(true)
    expect(
      presenceSnapshotSchema.safeParse({ online: 0, at, self: null, friends: [] }).success,
    ).toBe(true)
    expect(
      presenceSnapshotSchema.safeParse({
        online: 0,
        at,
        self: { online: true },
        friends: [],
        extra: 1,
      }).success,
    ).toBe(false)

    expect(
      presenceHeartbeatDataSchema.safeParse({ renewedAt: 10, leaseTtlSeconds: 60, online: 0 })
        .success,
    ).toBe(true)
    expect(
      presenceHeartbeatDataSchema.safeParse({ renewedAt: 10, leaseTtlSeconds: 0, online: 0 })
        .success,
    ).toBe(false)
  })

  it('keeps error codes, revocation reasons and typing updates on fixed allowlists', () => {
    for (const code of SOCKET_ERROR_CODES) {
      expect(SOCKET_ERROR_MESSAGES[code].length).toBeGreaterThan(5)
    }
    expect(sessionRevokedEventSchema.safeParse({ reason: 'logout', at: 'now' }).success).toBe(true)
    expect(sessionRevokedEventSchema.safeParse({ reason: 'made-up', at: 'now' }).success).toBe(
      false,
    )
    expect(
      typingUpdateEventSchema.safeParse({
        conversationRef: 'c1',
        typers: ['Nadia'],
        expiresAt: 1_700_000_000_000,
      }).success,
    ).toBe(true)
    expect(
      typingUpdateEventSchema.safeParse({
        conversationRef: 'c1',
        typers: ['a', 'b', 'c', 'd', 'e'],
        expiresAt: 1,
      }).success,
    ).toBe(false)
  })

  it('lists every client event the transport answers and leaves account-only events out of the public set', () => {
    expect([...CLIENT_SOCKET_EVENTS].sort()).toEqual([
      // Phase 20: owner-console live hints (admin session cookie required).
      'admin:subscribe',
      'chat:send',
      // Phase 16: account-only direct message events (never in the public set).
      'dm:read',
      'dm:send',
      'dm:typing',
      // Phase 17: shared multiplayer runtime events (signed-in room members).
      'game:action',
      'game:command',
      'game:sync',
      'moderation:sync',
      'presence:heartbeat',
      'presence:sync',
      'queue:cancel',
      'queue:join',
      'room:leave',
      'room:resume',
      'room:send',
      'room:snapshot',
      'transport:ping',
      'typing:start',
      'typing:stop',
    ])
    for (const event of PUBLIC_SOCKET_EVENTS) expect(CLIENT_SOCKET_EVENTS).toContain(event)
    // Creating or joining rooms stays account-only (and is not a Phase 11 event).
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('rooms:join')
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('room:join')
    expect(CLIENT_SOCKET_EVENTS).not.toContain('room:join')
    // Direct messages are for accounts only: guests and visitors can never send them.
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('dm:send')
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('dm:read')
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('dm:typing')
    // Owner-console hints are account-only for the provisioned owner, and the
    // server-to-console update event is never something a client may send.
    expect(PUBLIC_SOCKET_EVENTS).not.toContain('admin:subscribe')
    expect(CLIENT_SOCKET_EVENTS).not.toContain('admin:update')
    expect(SOCKET_LIMITS.maxPayloadBytes).toBeLessThanOrEqual(8192)
    expect(SOCKET_LIMITS.heartbeatIntervalMs).toBeLessThan(SOCKET_LIMITS.windowSeconds * 1000)
  })
})
