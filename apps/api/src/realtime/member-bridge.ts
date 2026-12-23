import type { ServerToClientEvents, RoomType } from '@getconnected/contracts'

/**
 * In-process bridge between HTTP routes/services and the socket layer
 * (Phase 16, P16.01/P16.03/P16.04).
 *
 * Direct messages, notifications and friend-room invitations are written to
 * PostgreSQL by HTTP routes and services; the sockets of the affected members
 * live in `socket.ts`. When both run in the same API process, services push
 * through these two hooks:
 *
 *  - `emitToMember`: send one server-to-client event to every socket of one
 *    member (server-owned `member:<publicRef>` room). No-op when no socket
 *    layer is attached (HTTP-only integration tests).
 *  - `hostPrivateRoom`: ask the matchmaking service that owns the live state
 *    to form a private friend room for an exact member set under the
 *    matchmaking lock, with the same eligibility, block, penalty and room
 *    capacity rules as public rooms.
 *
 * Both hooks are failure-isolated: a throwing or missing socket layer never
 * breaks an HTTP response that already persisted its change. A multi-instance
 * deployment would swap these emitters for a Redis pub/sub channel without
 * touching the callers.
 */

export type MemberEventEmitter = <K extends keyof ServerToClientEvents>(
  memberPublicRef: string,
  event: K,
  payload: Parameters<ServerToClientEvents[K]>[0],
) => void

let memberEmitter: MemberEventEmitter | null = null

/** Registers the active socket layer's emitter; pass null on shutdown. */
export function registerMemberEmitter(emitter: MemberEventEmitter | null): void {
  memberEmitter = emitter
}

/** Pushes one event to every live socket of a member (never throws). */
export function emitToMember<K extends keyof ServerToClientEvents>(
  memberPublicRef: string,
  event: K,
  payload: Parameters<ServerToClientEvents[K]>[0],
): void {
  if (!memberEmitter) return
  try {
    memberEmitter(memberPublicRef, event, payload)
  } catch {
    // A push failure never affects the change that was already persisted.
  }
}

export interface PrivateRoomMember {
  readonly userId: string
  readonly publicRef: string
}

export type PrivateRoomHostResult =
  | { readonly ok: true; readonly roomId: string }
  | { readonly ok: false; readonly code: 'QUEUE_CONFLICT' | 'INELIGIBLE' | 'ROOM_UNAVAILABLE' }

export type PrivateRoomHost = (
  roomType: RoomType,
  members: readonly PrivateRoomMember[],
) => Promise<PrivateRoomHostResult>

let privateRoomHost: PrivateRoomHost | null = null

/** Registers the matchmaking-backed host that forms private friend rooms. */
export function registerPrivateRoomHost(host: PrivateRoomHost | null): void {
  privateRoomHost = host
}

/** Forms a private friend room for consenting members; fails closed without a host. */
export async function hostPrivateRoom(
  roomType: RoomType,
  members: readonly PrivateRoomMember[],
): Promise<PrivateRoomHostResult> {
  if (!privateRoomHost) return { ok: false, code: 'ROOM_UNAVAILABLE' }
  try {
    return await privateRoomHost(roomType, members)
  } catch {
    return { ok: false, code: 'ROOM_UNAVAILABLE' }
  }
}
