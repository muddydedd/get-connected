import { GUEST_BLOCK_LIMIT, LIVE_TTL_SECONDS, liveKeys } from '@getconnected/contracts'
import type { LiveState } from '../live-state.js'

/**
 * Temporary block references for guest browsers (P10.04).
 *
 * Guests have no account row, so a guest who mutes or blocks a member in a
 * stranger room cannot be stored in the SQL `blocks` table. Instead the
 * guest's browser reference (`browserRef`, an opaque HMAC reference - never a
 * nickname, session id or IP address) owns one live-state key:
 *
 *   gc:guest:block:<browserRef>  ->  JSON array of blocked member public refs
 *
 * Rules:
 *  - The key lives for LIVE_TTL_SECONDS.guestBlock (24 h) and is never
 *    renewed: adding another reference rewrites the list with the remaining
 *    TTL, so the whole set expires on the same deadline it started with.
 *  - Redis/memory expiry is the cleanup; `clear()` is called when the owner
 *    of the browser reference ends the guest session (Phase 16 wires the
 *    browserRef cookie and that call; the store is complete and tested here).
 *  - At most GUEST_BLOCK_LIMIT references are kept; the oldest is dropped
 *    first.
 *  - Only public refs (the opaque member identifier) are stored - never an
 *    internal user id, nickname or handle.
 *
 * `list` is what `canInteract` receives through its `guestBlocks` option.
 */
export interface GuestBlockSnapshot {
  /** Blocked member public refs, oldest first. */
  readonly blocked: readonly string[]
  /** Seconds until the whole set expires (0 when nothing is stored). */
  readonly expiresInSeconds: number
}

export interface GuestBlockStore {
  list(browserRef: string): Promise<string[]>
  add(browserRef: string, accountRef: string): Promise<GuestBlockSnapshot>
  remove(browserRef: string, accountRef: string): Promise<GuestBlockSnapshot>
  /** Remove the key entirely (guest session end). */
  clear(browserRef: string): Promise<void>
}

function parseBlockList(raw: string | null): string[] {
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string' && value.length > 0)
  } catch {
    return []
  }
}

export function createGuestBlockStore(liveState: LiveState): GuestBlockStore {
  async function read(
    browserRef: string,
  ): Promise<{ key: string; raw: string | null; list: string[]; ttl: number }> {
    const key = liveKeys.guestBlock(browserRef)
    const raw = await liveState.get(key)
    if (raw === null) return { key, raw: null, list: [], ttl: -2 }
    const ttl = await liveState.ttl(key)
    return { key, raw, list: parseBlockList(raw), ttl }
  }

  async function add(browserRef: string, accountRef: string): Promise<GuestBlockSnapshot> {
    const current = await read(browserRef)
    const ttl = current.raw !== null && current.ttl > 0 ? current.ttl : LIVE_TTL_SECONDS.guestBlock
    if (current.list.includes(accountRef)) {
      return { blocked: current.list, expiresInSeconds: ttl }
    }
    let list = [...current.list, accountRef]
    if (list.length > GUEST_BLOCK_LIMIT) list = list.slice(list.length - GUEST_BLOCK_LIMIT)
    // Rewrite with the remaining TTL so existing references are not renewed.
    await liveState.set(current.key, JSON.stringify(list), ttl)
    return { blocked: list, expiresInSeconds: ttl }
  }

  async function remove(browserRef: string, accountRef: string): Promise<GuestBlockSnapshot> {
    const current = await read(browserRef)
    if (current.raw === null) return { blocked: [], expiresInSeconds: 0 }
    const list = current.list.filter((ref) => ref !== accountRef)
    if (list.length === 0) {
      await liveState.del(current.key)
      return { blocked: [], expiresInSeconds: 0 }
    }
    if (list.length === current.list.length) {
      return { blocked: current.list, expiresInSeconds: Math.max(0, current.ttl) }
    }
    const ttl = current.ttl > 0 ? current.ttl : LIVE_TTL_SECONDS.guestBlock
    await liveState.set(current.key, JSON.stringify(list), ttl)
    return { blocked: list, expiresInSeconds: ttl }
  }

  return {
    async list(browserRef) {
      const current = await read(browserRef)
      return current.raw === null ? [] : current.list
    },
    add,
    remove,
    async clear(browserRef) {
      await liveState.del(liveKeys.guestBlock(browserRef))
    },
  }
}
