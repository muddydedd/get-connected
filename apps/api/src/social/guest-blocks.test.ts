import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GUEST_BLOCK_LIMIT, LIVE_TTL_SECONDS, liveKeys } from '@getconnected/contracts'
import { MemoryLiveState } from '../live-state.js'
import { createGuestBlockStore, type GuestBlockStore } from './guest-blocks.js'

/**
 * P10.04: temporary block references for guest sessions.
 *
 * A guest browser owns one `gc:guest:block:<browserRef>` key holding the
 * public refs it blocked. The key lives LIVE_TTL_SECONDS.guestBlock (24 h),
 * is never renewed by later additions and disappears on expiry; `clear`
 * removes it when the guest session ends.
 */
describe('guest block store (P10.04)', () => {
  const BROWSER = 'browser-ref-opaque-hmac'
  const MEMBER_A = '00000000-0000-4000-8000-0000000000a1'
  const MEMBER_B = '00000000-0000-4000-8000-0000000000b2'

  let live: MemoryLiveState
  let store: GuestBlockStore

  beforeEach(() => {
    live = new MemoryLiveState()
    store = createGuestBlockStore(live)
  })

  afterEach(async () => {
    await live.close()
    vi.useRealTimers()
  })

  it('stores blocked public refs under the browser-ref key with the 24 hour TTL', async () => {
    const snapshot = await store.add(BROWSER, MEMBER_A)
    expect(snapshot.blocked).toEqual([MEMBER_A])
    expect(snapshot.expiresInSeconds).toBe(LIVE_TTL_SECONDS.guestBlock)

    const raw = await live.get(liveKeys.guestBlock(BROWSER))
    expect(raw).toBe(JSON.stringify([MEMBER_A]))
    expect(await live.ttl(liveKeys.guestBlock(BROWSER))).toBe(LIVE_TTL_SECONDS.guestBlock)
    expect(await store.list(BROWSER)).toEqual([MEMBER_A])

    // Another browser reference has its own list.
    expect(await store.list('someone-else')).toEqual([])
  })

  it('is idempotent and never renews the deadline of an existing set', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T00:00:00.000Z'))
    await store.add(BROWSER, MEMBER_A)

    // Half the lifetime later a second ref is added: the TTL is the remainder.
    vi.advanceTimersByTime((LIVE_TTL_SECONDS.guestBlock / 2) * 1000)
    const second = await store.add(BROWSER, MEMBER_B)
    expect(second.blocked).toEqual([MEMBER_A, MEMBER_B])
    expect(second.expiresInSeconds).toBe(LIVE_TTL_SECONDS.guestBlock / 2)
    expect(await live.ttl(liveKeys.guestBlock(BROWSER))).toBe(LIVE_TTL_SECONDS.guestBlock / 2)

    // Re-adding an existing ref changes nothing (no renew either).
    vi.advanceTimersByTime(60_000)
    const again = await store.add(BROWSER, MEMBER_A)
    expect(again.blocked).toEqual([MEMBER_A, MEMBER_B])
    expect(await live.ttl(liveKeys.guestBlock(BROWSER))).toBe(LIVE_TTL_SECONDS.guestBlock / 2 - 60)

    // After the original 24 hours the whole set is gone (expiry cleanup).
    vi.advanceTimersByTime((LIVE_TTL_SECONDS.guestBlock / 2) * 1000 + 1_000)
    expect(await live.get(liveKeys.guestBlock(BROWSER))).toBeNull()
    expect(await store.list(BROWSER)).toEqual([])
  })

  it('removes one reference, deletes the key with the last one, and clears on session end', async () => {
    await store.add(BROWSER, MEMBER_A)
    await store.add(BROWSER, MEMBER_B)

    const remaining = await store.remove(BROWSER, MEMBER_A)
    expect(remaining.blocked).toEqual([MEMBER_B])
    expect(remaining.expiresInSeconds).toBeGreaterThan(0)
    expect(await store.list(BROWSER)).toEqual([MEMBER_B])

    // Removing an absent ref leaves the stored list untouched.
    expect((await store.remove(BROWSER, MEMBER_A)).blocked).toEqual([MEMBER_B])

    const empty = await store.remove(BROWSER, MEMBER_B)
    expect(empty).toEqual({ blocked: [], expiresInSeconds: 0 })
    expect(await live.get(liveKeys.guestBlock(BROWSER))).toBeNull()
    // Unknown browsers are safe to read, remove and clear.
    expect(await store.remove('unknown', MEMBER_A)).toEqual({ blocked: [], expiresInSeconds: 0 })
    await expect(store.clear('unknown')).resolves.toBeUndefined()

    await store.add(BROWSER, MEMBER_A)
    await store.clear(BROWSER)
    expect(await live.get(liveKeys.guestBlock(BROWSER))).toBeNull()
  })

  it('caps the list at GUEST_BLOCK_LIMIT, dropping the oldest reference first', async () => {
    const refs = Array.from(
      { length: GUEST_BLOCK_LIMIT + 2 },
      (_value, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    )
    for (const ref of refs) await store.add(BROWSER, ref)
    const list = await store.list(BROWSER)
    expect(list).toHaveLength(GUEST_BLOCK_LIMIT)
    expect(list[0]).toBe(refs[2])
    expect(list[list.length - 1]).toBe(refs[refs.length - 1])
  })

  it('treats a corrupt stored value as an empty list and heals on the next add', async () => {
    await live.set(liveKeys.guestBlock(BROWSER), 'not-json{', 60)
    expect(await store.list(BROWSER)).toEqual([])
    const snapshot = await store.add(BROWSER, MEMBER_A)
    expect(snapshot.blocked).toEqual([MEMBER_A])
    expect(await live.get(liveKeys.guestBlock(BROWSER))).toBe(JSON.stringify([MEMBER_A]))

    await live.set(liveKeys.guestBlock(BROWSER), JSON.stringify({ nope: true }), 60)
    expect(await store.list(BROWSER)).toEqual([])
  })
})
