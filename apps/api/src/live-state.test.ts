import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_TTL_SECONDS, liveKeys } from '@getconnected/contracts'
import { MemoryLiveState, createLiveState } from './live-state.js'
import { createLogger } from './logger.js'

describe('MemoryLiveState (development fallback driver)', () => {
  let state: MemoryLiveState

  beforeEach(() => {
    state = new MemoryLiveState()
  })

  afterEach(async () => {
    await state.close()
    vi.useRealTimers()
  })

  it('reports itself as the memory driver', () => {
    expect(state.driver).toBe('memory')
  })

  it('stores, reads and deletes string values', async () => {
    await state.set('gc:test:a', 'value')
    expect(await state.get('gc:test:a')).toBe('value')
    await state.del('gc:test:a')
    expect(await state.get('gc:test:a')).toBeNull()
  })

  it('expires keys after their TTL elapses', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    await state.set('gc:guest:session', 'abc', 5)
    expect(await state.ttl('gc:guest:session')).toBe(5)
    vi.advanceTimersByTime(4_000)
    expect(await state.get('gc:guest:session')).toBe('abc')
    vi.advanceTimersByTime(1_001)
    expect(await state.get('gc:guest:session')).toBeNull()
    expect(await state.ttl('gc:guest:session')).toBe(-2)
  })

  it('reports -1 for keys without expiry', async () => {
    await state.set('gc:forever', 'x')
    expect(await state.ttl('gc:forever')).toBe(-1)
  })

  it('claims a key atomically with setIfAbsent and never overwrites the holder', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    expect(await state.setIfAbsent('gc:reserve:r1', 'member-a', 15)).toBe(true)
    expect(await state.setIfAbsent('gc:reserve:r1', 'member-b', 15)).toBe(false)
    expect(await state.get('gc:reserve:r1')).toBe('member-a')
    vi.advanceTimersByTime(15_001)
    // Once the claim expires another principal can take the reservation.
    expect(await state.setIfAbsent('gc:reserve:r1', 'member-b', 15)).toBe(true)
  })

  it('renews the TTL of an existing key with expire and reports missing keys', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    expect(await state.expire('gc:guest:session:missing', 60)).toBe(false)
    await state.set('gc:guest:session:g1', '{"nickname":"Ghost"}', 60)
    vi.advanceTimersByTime(50_000)
    expect(await state.ttl('gc:guest:session:g1')).toBe(10)
    expect(await state.expire('gc:guest:session:g1', 60)).toBe(true)
    expect(await state.ttl('gc:guest:session:g1')).toBe(60)
    vi.advanceTimersByTime(59_000)
    expect(await state.get('gc:guest:session:g1')).toBe('{"nickname":"Ghost"}')
    vi.advanceTimersByTime(2_000)
    expect(await state.get('gc:guest:session:g1')).toBeNull()
  })

  it('drops a guest session, its independent penalty marker and the presence lease on their own clocks', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    const sessionKey = liveKeys.guestSession('guest-1')
    const penaltyKey = liveKeys.guestPenalty('browser-ref-1')
    const presenceKey = liveKeys.presence('socket-1')
    await state.set(sessionKey, '{"nickname":"Ghost"}', LIVE_TTL_SECONDS.guestSession)
    await state.set(penaltyKey, '1', LIVE_TTL_SECONDS.guestPenalty)
    await state.set(presenceKey, 'guest-1', LIVE_TTL_SECONDS.presence)

    // Presence lease lapses after a crash within one TTL…
    vi.advanceTimersByTime((LIVE_TTL_SECONDS.presence + 1) * 1000)
    expect(await state.get(presenceKey)).toBeNull()
    // …while the guest session is still alive and the 600 s penalty is still counting down.
    expect(await state.get(sessionKey)).not.toBeNull()
    expect(await state.get(penaltyKey)).toBe('1')

    // The guest keeps chatting: sliding renewal extends the session…
    expect(await state.expire(sessionKey, LIVE_TTL_SECONDS.guestSession)).toBe(true)
    vi.advanceTimersByTime((LIVE_TTL_SECONDS.guestPenalty + 1) * 1000)
    // …the penalty deadline expires on its own clock, independent of the session…
    expect(await state.get(penaltyKey)).toBeNull()
    expect(await state.get(sessionKey)).not.toBeNull()
    // …and the abandoned session finally expires.
    vi.advanceTimersByTime(LIVE_TTL_SECONDS.guestSession * 1000 + 1)
    expect(await state.get(sessionKey)).toBeNull()
  })

  it('increments atomically and sets TTL on first increment only', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    expect(await state.incr('gc:ratelimit:1', 60)).toBe(1)
    vi.advanceTimersByTime(20_000)
    expect(await state.incr('gc:ratelimit:1', 60)).toBe(2)
    // TTL preserved from first increment: 60 - 20 = 40 seconds remaining
    expect(await state.ttl('gc:ratelimit:1')).toBe(40)
  })
})

describe('createLiveState', () => {
  it('falls back to memory only when no Redis URL is configured', async () => {
    const lines: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const state = createLiveState(undefined, createLogger('warn'))
    expect(state.driver).toBe('memory')
    expect(lines).toHaveLength(0)
    await state.close()
    spy.mockRestore()
  })
})
