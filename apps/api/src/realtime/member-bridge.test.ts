import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  emitToMember,
  hostPrivateRoom,
  registerMemberEmitter,
  registerPrivateRoomHost,
} from './member-bridge.js'

/**
 * Phase 16 realtime bridge (P16.01/P16.03/P16.04): HTTP-side services push to
 * member sockets and request private friend rooms through registered hooks;
 * both are failure-isolated and fail closed when no socket layer is attached.
 */

afterEach(() => {
  registerMemberEmitter(null)
  registerPrivateRoomHost(null)
})

describe('member event bridge', () => {
  it('is a silent no-op when no socket layer is attached', () => {
    expect(() => emitToMember('member-1', 'notification:changed', { unreadCount: 3 })).not.toThrow()
  })

  it('forwards the member ref, event and payload to the registered emitter', () => {
    const emitter = vi.fn()
    registerMemberEmitter(emitter)
    emitToMember('member-1', 'notification:changed', { unreadCount: 3 })
    expect(emitter).toHaveBeenCalledWith('member-1', 'notification:changed', { unreadCount: 3 })
  })

  it('swallows emitter failures so a persisted change is never lost', () => {
    registerMemberEmitter(() => {
      throw new Error('socket layer down')
    })
    expect(() => emitToMember('member-1', 'notification:changed', { unreadCount: 1 })).not.toThrow()
  })

  it('a null registration removes the emitter', () => {
    const emitter = vi.fn()
    registerMemberEmitter(emitter)
    registerMemberEmitter(null)
    emitToMember('member-1', 'notification:changed', { unreadCount: 1 })
    expect(emitter).not.toHaveBeenCalled()
  })
})

describe('private room host bridge', () => {
  const members = [
    { userId: 'u1', publicRef: 'p1' },
    { userId: 'u2', publicRef: 'p2' },
  ]

  it('fails closed with ROOM_UNAVAILABLE when no host is registered (HTTP-only mode)', async () => {
    await expect(hostPrivateRoom('duo', members)).resolves.toEqual({
      ok: false,
      code: 'ROOM_UNAVAILABLE',
    })
  })

  it('returns the host result unchanged for both success and refusal codes', async () => {
    registerPrivateRoomHost(async (roomType, seated) => {
      expect(roomType).toBe('duo')
      expect(seated).toEqual(members)
      return { ok: true, roomId: 'room-9' }
    })
    await expect(hostPrivateRoom('duo', members)).resolves.toEqual({ ok: true, roomId: 'room-9' })

    registerPrivateRoomHost(async () => ({ ok: false, code: 'QUEUE_CONFLICT' }))
    await expect(hostPrivateRoom('duo', members)).resolves.toEqual({
      ok: false,
      code: 'QUEUE_CONFLICT',
    })
  })

  it('turns a throwing host into ROOM_UNAVAILABLE instead of an unhandled rejection', async () => {
    registerPrivateRoomHost(async () => {
      throw new Error('live state exploded')
    })
    await expect(hostPrivateRoom('squad', members)).resolves.toEqual({
      ok: false,
      code: 'ROOM_UNAVAILABLE',
    })
  })
})
