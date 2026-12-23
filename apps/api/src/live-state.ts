import { randomUUID } from 'node:crypto'
import { Redis } from 'ioredis'
import type { Logger } from './logger.js'

/** Compare-and-delete so a lock is only ever released by the holder that owns it. */
const RELEASE_LOCK_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`

/**
 * Live (ephemeral) state adapter. Redis is the production implementation; the
 * in-process adapter exists only so local development and tests can run on a
 * machine without Redis. Readiness always reports which driver is active so a
 * production misconfiguration is visible.
 *
 * Owner phases add keys and atomic transitions (see docs/CONTRACTS.md).
 */
export interface LiveState {
  readonly driver: 'redis' | 'memory'
  ping(): Promise<void>
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSeconds?: number): Promise<void>
  /** Atomic claim: sets the key only when it does not exist. Returns true when this caller created it. */
  setIfAbsent(key: string, value: string, ttlSeconds?: number): Promise<boolean>
  /** Renew (or set) the expiry of an existing key. Returns false when the key does not exist. */
  expire(key: string, ttlSeconds: number): Promise<boolean>
  del(...keys: string[]): Promise<void>
  /** Atomic increment; sets the TTL on first creation or refresh when ttlSeconds is given. */
  incr(key: string, ttlSeconds?: number): Promise<number>
  /** Remaining TTL in seconds (-1 = no expiry, -2 = missing). */
  ttl(key: string): Promise<number>
  /**
   * Lists live keys that start with `prefix` (expired keys are never returned).
   * Used by presence to derive distinct online principals from per-socket
   * leases; callers keep the scanned set small through short TTLs.
   */
  scan(prefix: string): Promise<string[]>
  /**
   * Runs `task` while holding the named mutual-exclusion lock (Phase 12).
   * This is the "equivalent transaction" for multi-key matchmaking
   * transitions: every worker process acquires the same lock key, so queue,
   * reservation, entry and room writes inside `task` are serialised. Memory:
   * per-key promise chain. Redis: SET NX PX with a random owner token, short
   * bounded retry, compare-and-delete release; the TTL bounds a crashed holder.
   */
  withLock<T>(key: string, ttlSeconds: number, task: () => Promise<T>): Promise<T>
  close(): Promise<void>
}

function escapeGlob(value: string): string {
  return value.replace(/[*?[\]\\]/g, '\\$&')
}

export class MemoryLiveState implements LiveState {
  readonly driver = 'memory' as const
  private readonly store = new Map<string, { value: string; expiresAt: number | null }>()
  private readonly locks = new Map<string, Promise<void>>()
  private readonly sweeper: NodeJS.Timeout

  constructor() {
    this.sweeper = setInterval(() => this.sweep(), 30_000)
    this.sweeper.unref()
  }

  private sweep(): void {
    const now = Date.now()
    for (const [key, entry] of this.store) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) this.store.delete(key)
    }
  }

  private live(key: string): { value: string; expiresAt: number | null } | undefined {
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.store.delete(key)
      return undefined
    }
    return entry
  }

  async ping(): Promise<void> {
    // Memory adapter is always available while the process runs.
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.store.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null,
    })
  }

  async setIfAbsent(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    if (this.live(key)) return false
    this.store.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null,
    })
    return true
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    if (!(ttlSeconds > 0)) throw new Error('expire() requires a positive TTL in seconds')
    const entry = this.live(key)
    if (!entry) return false
    entry.expiresAt = Date.now() + ttlSeconds * 1000
    return true
  }

  async del(...keys: string[]): Promise<void> {
    for (const key of keys) this.store.delete(key)
  }

  async incr(key: string, ttlSeconds?: number): Promise<number> {
    const entry = this.live(key)
    const next = entry ? Number.parseInt(entry.value, 10) + 1 : 1
    const expiresAt =
      entry?.expiresAt ?? (ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null)
    this.store.set(key, { value: String(next), expiresAt })
    return next
  }

  async ttl(key: string): Promise<number> {
    const entry = this.live(key)
    if (!entry) return -2
    if (entry.expiresAt === null) return -1
    return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000))
  }

  async scan(prefix: string): Promise<string[]> {
    const keys: string[] = []
    for (const key of [...this.store.keys()]) {
      if (!key.startsWith(prefix)) continue
      if (this.live(key)) keys.push(key)
    }
    return keys
  }

  async withLock<T>(key: string, ttlSeconds: number, task: () => Promise<T>): Promise<T> {
    void ttlSeconds
    const previous = this.locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    // The queue tail never rejects, so one failed task cannot wedge the lock.
    const tail = previous.then(() => gate)
    this.locks.set(key, tail)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (this.locks.get(key) === tail) this.locks.delete(key)
    }
  }

  async close(): Promise<void> {
    clearInterval(this.sweeper)
    this.store.clear()
    this.locks.clear()
  }
}

export class RedisLiveState implements LiveState {
  readonly driver = 'redis' as const
  private readonly client: Redis

  constructor(url: string, logger: Logger) {
    this.client = new Redis(url, {
      lazyConnect: false,
      connectTimeout: 2000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 250, 2000),
    })
    // ioredis emits "error" continuously while Redis is down; log one safe line.
    this.client.on('error', () => {
      logger.warn('redis connection error', { dependency: 'liveState' })
    })
  }

  async ping(): Promise<void> {
    await this.client.ping()
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key)
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds && ttlSeconds > 0)
      await this.client.set(key, value, 'EX', Math.floor(ttlSeconds))
    else await this.client.set(key, value)
  }

  async setIfAbsent(key: string, value: string, ttlSeconds?: number): Promise<boolean> {
    // SET ... NX is a single atomic command in Redis.
    const result =
      ttlSeconds && ttlSeconds > 0
        ? await this.client.set(key, value, 'EX', Math.floor(ttlSeconds), 'NX')
        : await this.client.set(key, value, 'NX')
    return result === 'OK'
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    if (!(ttlSeconds > 0)) throw new Error('expire() requires a positive TTL in seconds')
    const updated = await this.client.expire(key, Math.floor(ttlSeconds))
    return updated === 1
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.client.del(...keys)
  }

  async incr(key: string, ttlSeconds?: number): Promise<number> {
    const next = await this.client.incr(key)
    if (next === 1 && ttlSeconds && ttlSeconds > 0)
      await this.client.expire(key, Math.floor(ttlSeconds))
    return next
  }

  async ttl(key: string): Promise<number> {
    return this.client.ttl(key)
  }

  async scan(prefix: string): Promise<string[]> {
    const keys: string[] = []
    let cursor = '0'
    const match = `${escapeGlob(prefix)}*`
    do {
      const [next, batch] = await this.client.scan(cursor, 'MATCH', match, 'COUNT', 200)
      keys.push(...batch)
      cursor = next
    } while (cursor !== '0')
    return keys
  }

  async withLock<T>(key: string, ttlSeconds: number, task: () => Promise<T>): Promise<T> {
    const token = randomUUID()
    const leaseMs = Math.max(1000, Math.floor(ttlSeconds * 1000))
    const deadline = Date.now() + leaseMs + 2000
    for (;;) {
      const claimed = await this.client.set(key, token, 'PX', leaseMs, 'NX')
      if (claimed === 'OK') break
      if (Date.now() > deadline) throw new Error('live-state lock timeout')
      await new Promise<void>((resolve) => setTimeout(resolve, 20))
    }
    try {
      return await task()
    } finally {
      try {
        await this.client.eval(RELEASE_LOCK_SCRIPT, 1, key, token)
      } catch {
        // The lock TTL expires on its own if Redis is unreachable at release.
      }
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.quit()
    } catch {
      this.client.disconnect()
    }
  }
}

export function createLiveState(redisUrl: string | undefined, logger: Logger): LiveState {
  if (redisUrl) return new RedisLiveState(redisUrl, logger)
  logger.warn('REDIS_URL is not set: using the in-process live-state adapter (development only)')
  return new MemoryLiveState()
}
