import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from './generated/prisma/client.js'

export * from './generated/prisma/client.js'

export interface DatabaseOptions {
  connectionString: string
  /** Maximum pooled connections held by this process. */
  maxConnections?: number
  /** Milliseconds to wait for a connection before reporting not-ready. */
  connectionTimeoutMs?: number
  /** Optional Prisma log levels for local debugging only. */
  logLevels?: Array<'query' | 'info' | 'warn' | 'error'>
}

/**
 * Create a Prisma client bound to PostgreSQL through the pg driver adapter.
 * Prisma 7 requires an explicit driver adapter; there is no implicit env lookup.
 */
export function createPrismaClient(options: DatabaseOptions): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: options.connectionString,
    max: options.maxConnections ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 2000,
    idleTimeoutMillis: 30_000,
  })
  return new PrismaClient({
    adapter,
    log: options.logLevels ?? ['warn', 'error'],
  })
}

export interface DatabasePing {
  ok: boolean
  latencyMs: number
  reason?: string
}

/**
 * Safe readiness probe. Returns only a short reason code on failure; the
 * underlying driver message (which could include hosts) is never returned.
 */
export async function pingDatabase(prisma: PrismaClient, timeoutMs = 2000): Promise<DatabasePing> {
  const started = performance.now()
  let timer: NodeJS.Timeout | undefined
  try {
    const query = prisma.$queryRaw`SELECT 1::int AS ok`.then(() => true)
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('DB_TIMEOUT')), timeoutMs)
    })
    await Promise.race([query, timeout])
    return { ok: true, latencyMs: Math.round(performance.now() - started) }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown'
    const reason = message === 'DB_TIMEOUT' ? 'database timed out' : 'database unreachable'
    return { ok: false, latencyMs: Math.round(performance.now() - started), reason }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type { PrismaClient } from './generated/prisma/client.js'
