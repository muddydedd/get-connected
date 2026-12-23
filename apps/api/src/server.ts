import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadRootDotEnv, parseServerEnv } from '@getconnected/contracts'
import { createPrismaClient } from '@getconnected/db'
import { createApp } from './app.js'
import { createAdminService } from './admin/service.js'
import { createMetricsTracker } from './analytics/tracker.js'
import { createAuthService } from './auth/service.js'
import { createRetentionService } from './cleanup/service.js'
import { createDefaultGameAdapterRegistry } from './games/registry.js'
import { createInviteService } from './invites/service.js'
import { createLiveState } from './live-state.js'
import { createLogger } from './logger.js'
import { createMessagingService } from './messaging/service.js'
import { createModerationService } from './moderation/service.js'
import { attachSocketServer } from './socket.js'

const here = dirname(fileURLToPath(import.meta.url))
// dist/server.js -> repo root is three levels up; src/server.ts also three levels up.
const repoRoot = resolve(here, '../../..')
loadRootDotEnv(resolve(repoRoot, '.env'))

const env = parseServerEnv(process.env)
const logger = createLogger(env.LOG_LEVEL)

const prisma = createPrismaClient({
  connectionString: env.DATABASE_URL,
  logLevels: env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
})
const liveState = createLiveState(env.REDIS_URL, logger)
// The Redis live-state client connects asynchronously and rejects commands
// until its socket is ready (enableOfflineQueue is false). Wait for it briefly
// before wiring the services so the first matchmaking sweep and other timers
// start against an open connection instead of logging a startup failure on a
// cold host. In-process live state (development/tests) answers immediately; if
// Redis is unreachable the API still starts after the timeout and readiness
// reports the real state.
async function waitForLiveState(timeoutMs: number): Promise<void> {
  if (liveState.driver !== 'redis') return
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await liveState.ping()
      return
    } catch {
      if (Date.now() >= deadline) return
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 100))
    }
  }
}
await waitForLiveState(8000)
// One auth service drives both HTTP guards and the socket handshake/guard.
const auth = createAuthService({
  prisma,
  liveState,
  now: () => new Date(),
  appSecret: env.APP_SECRET,
  secureCookies: env.NODE_ENV === 'production',
})
// Phase 20: one owner administration service shared by HTTP routes and the
// admin socket subscription.
const admin = createAdminService({
  prisma,
  liveState,
  now: () => new Date(),
  auth,
  appSecret: env.APP_SECRET,
  secureCookies: env.NODE_ENV === 'production',
})
// One moderation gate (Phase 13) shared by HTTP routes and the socket layer.
const moderation = createModerationService({
  liveState,
  prisma,
  logger,
  now: () => new Date(),
  penaltySeconds: env.MODERATION_PENALTY_SECONDS,
})
// Phase 21: one metrics tracker shared by the HTTP app (analytics service)
// and the socket layer (accepted room/DM messages, waits, member activity).
const metrics = createMetricsTracker({ prisma, logger, now: () => new Date() })
// Phase 16: one messaging service (DMs + notification pushes) and one invite
// service shared by the HTTP routes and the socket layer. The invite sweeper
// resolves expired invitations for every connected participant.
const messaging = createMessagingService({
  prisma,
  logger,
  now: () => new Date(),
  onMessageAccepted: (input) =>
    metrics.recordMessage({
      channel: 'dm',
      subjectId: input.conversationId,
      messageId: input.messageId,
    }),
})
const invites = createInviteService({
  prisma,
  logger,
  now: () => new Date(),
  messaging,
})
// Phase 17: one adapter registry shared by the HTTP Games hub and the socket
// game runtime (no playable adapter in production until Phases 18-19).
const gameAdapters = createDefaultGameAdapterRegistry(env)
const app = createApp({
  env,
  logger,
  prisma,
  liveState,
  auth,
  admin,
  metrics,
  moderation,
  messaging,
  invites,
  gameAdapters,
})
const httpServer = createServer(app)
const io = attachSocketServer(httpServer, {
  env,
  logger,
  auth,
  prisma,
  liveState,
  moderation,
  messaging,
  invites,
  gameAdapters,
  admin,
  metrics,
})
// Phase 22: scheduled retention cleanup (expired sessions/notifications,
// closed safety records, raw metric rows, expired invitations). One bounded
// sweep per RETENTION_SWEEP_SECONDS; 0 disables the timer.
const retention = createRetentionService({
  prisma,
  logger,
  now: () => new Date(),
  intervalSeconds: env.RETENTION_SWEEP_SECONDS,
})
invites.start()
retention.start()

let shuttingDown = false

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  logger.info('shutting down', { signal })
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out; forcing exit')
    process.exit(1)
  }, 10_000)
  forceExit.unref()

  try {
    await retention.stop()
    await invites.stop()
    await metrics.flush()
    io.close()
    await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()))
    await Promise.allSettled([prisma.$disconnect(), liveState.close()])
    logger.info('shutdown complete', { signal })
    process.exit(0)
  } catch (error) {
    logger.error('error during shutdown', { error })
    process.exit(1)
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGBREAK', () => void shutdown('SIGBREAK'))
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled rejection', {
    error: reason instanceof Error ? { name: reason.name, message: reason.message } : 'unknown',
  })
})

httpServer.on('error', (error) => {
  logger.fatal('http server error', { error: { name: error.name, message: error.message } })
  process.exit(1)
})

httpServer.listen(env.API_PORT, '127.0.0.1', () => {
  logger.info('api listening', {
    port: env.API_PORT,
    liveState: liveState.driver,
    nodeEnv: env.NODE_ENV,
  })
})
