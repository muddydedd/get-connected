/**
 * Phase 20 end-to-end fixture helper (owner-only administration).
 *
 * The Playwright spec is transpiled to CommonJS, so it cannot import the
 * ESM-only `@getconnected/db` package or the out-of-band CLI library
 * directly. This small ESM script runs in a child Node process instead and
 * does the few things the browser cannot:
 *
 *   provision   run the real `tools/owner-cli-lib.mjs` in `provision` mode
 *               with a scripted prompter and print the enrolment (secret,
 *               one-time recovery codes) for the test only
 *   fixtures    create the isolated report + evidence + feedback rows
 *   appeal      file an OPEN appeal against the target's active owner penalty
 *   inspect     read back target/owner state, penalties, appeals and audit
 *   secondOwner try to occupy the single owner slot with another member
 *   revoke      revoke every live admin session of the owner
 *   demote      return the owner account to an ordinary member and remove
 *               its authenticator, recovery codes and admin sessions
 *   cleanup     remove this run's fixture rows, restore the target to ACTIVE
 *               and demote the owner (audit rows are kept: append-only)
 *
 * Usage: node tests/e2e/helpers/owner-fixtures.mjs <command>  (JSON on stdin)
 * Output: one JSON object on stdout. Secrets are never logged, only printed
 * to the test process that asked for them.
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const OWNER_SANCTION_RULES = ['OWNER_SUSPENSION', 'OWNER_BAN_TIMED', 'OWNER_BAN_PERMANENT']
const SECRET_LINE = /Secret:\s+([A-Z2-7]+)/
const RECOVERY_LINE = /^ {2}([A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4})\s*$/gm

async function readPayload() {
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  return raw.trim() ? JSON.parse(raw) : {}
}

async function provision(payload) {
  const { runOwnerCli } = await import(pathToFileURL(resolve(repoRoot, 'tools/owner-cli-lib.mjs')).href)
  let output = ''
  const result = await runOwnerCli(['provision', payload.handle], {
    prisma,
    env: { APP_SECRET: appSecret },
    output: {
      write(chunk) {
        output += chunk
        return true
      },
    },
    prompter: {
      async askHidden() {
        return payload.password
      },
      async ask() {
        const match = SECRET_LINE.exec(output)
        // Before the key is shown the CLI is asking for a recovery code
        // (only the `recover` command does); afterwards it asks for TOTP.
        return match ? totpCode(match[1], Date.now()) : ''
      },
      close() {},
    },
  })
  const secret = SECRET_LINE.exec(output)?.[1] ?? null
  const recoveryCodes =
    result.recoveryCodes ?? [...output.matchAll(RECOVERY_LINE)].map((match) => match[1])
  const [nickname = '', tag = ''] = String(payload.handle).split('#')
  const user = await prisma.user.findFirst({
    where: { nicknameLookup: nickname.toLowerCase(), tag: tag.toUpperCase() },
    select: { id: true, publicRef: true, role: true, ownerSlot: true },
  })
  return {
    ok: result.ok,
    code: result.code,
    secret,
    recoveryCodes,
    userId: user?.id ?? null,
    publicRef: user?.publicRef ?? null,
    role: user?.role ?? null,
    output,
  }
}

async function fixtures(payload) {
  const token = payload.token
  const [target, reporter] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { publicRef: payload.targetPublicRef },
      select: { id: true, publicRef: true, nickname: true, tag: true },
    }),
    prisma.user.findUniqueOrThrow({
      where: { publicRef: payload.reporterPublicRef },
      select: { id: true },
    }),
  ])
  const report = await prisma.report.create({
    data: {
      reporterUserId: reporter.id,
      targetType: 'MEMBER',
      targetUserId: target.id,
      targetRef: target.publicRef,
      category: 'HARASSMENT',
      description: `Fixture report ${token}: hostile messages in a Duo room.`,
      dedupeKey: `e2e:p20:report:${token}`,
    },
    select: { id: true, publicRef: true },
  })
  await prisma.evidence.createMany({
    data: [
      {
        reportId: report.id,
        kind: 'TEXT',
        content: `Reporter note ${token}: the member kept sending hostile messages after being asked to stop.`,
      },
      {
        reportId: report.id,
        kind: 'MESSAGE_REF',
        content: `Hostile message ${token}: "nobody wants you here"`,
        sourceRef: `msg:${token}:1`,
      },
    ],
  })
  const feedback = await prisma.feedback.create({
    data: {
      userId: target.id,
      rating: 4,
      category: 'GAMES',
      body: `Fixture feedback ${token}: the Ludo rooms are smooth and fun.`,
      dedupeKey: `e2e:p20:feedback:${token}`,
    },
    select: { publicRef: true },
  })
  return {
    reportRef: report.publicRef,
    feedbackRef: feedback.publicRef,
    targetNickname: target.nickname,
    targetTag: target.tag,
  }
}

async function appeal(payload) {
  const target = await prisma.user.findUniqueOrThrow({
    where: { publicRef: payload.targetPublicRef },
    select: { id: true },
  })
  const penalty = await prisma.penalty.findFirst({
    where: {
      userId: target.id,
      source: 'OWNER',
      ruleCode: { in: OWNER_SANCTION_RULES },
      liftedAt: null,
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, publicRef: true },
  })
  if (!penalty) return { appealRef: null, penaltyRef: null }
  const created = await prisma.appeal.create({
    data: {
      penaltyId: penalty.id,
      userId: target.id,
      message: payload.message,
      status: 'OPEN',
    },
    select: { publicRef: true },
  })
  return { appealRef: created.publicRef, penaltyRef: penalty.publicRef }
}

async function inspect(payload) {
  const target = payload.targetPublicRef
    ? await prisma.user.findUnique({
        where: { publicRef: payload.targetPublicRef },
        select: { id: true, status: true, role: true, ownerSlot: true },
      })
    : null
  const owner = payload.ownerPublicRef
    ? await prisma.user.findUnique({
        where: { publicRef: payload.ownerPublicRef },
        select: { id: true, role: true, ownerSlot: true },
      })
    : null
  const penalties = target
    ? await prisma.penalty.findMany({
        where: { userId: target.id },
        orderBy: { createdAt: 'desc' },
        select: {
          publicRef: true,
          ruleCode: true,
          reason: true,
          liftedAt: true,
          liftReason: true,
          expiresAt: true,
        },
      })
    : []
  const appeals = target
    ? await prisma.appeal.findMany({
        where: { userId: target.id },
        orderBy: { createdAt: 'desc' },
        select: { publicRef: true, status: true, resolutionNote: true, penaltyId: true },
      })
    : []
  const audit = owner
    ? await prisma.adminAuditLog.findMany({
        where: {
          actorUserId: owner.id,
          ...(payload.auditSince ? { createdAt: { gte: new Date(payload.auditSince) } } : {}),
        },
        orderBy: { createdAt: 'asc' },
        select: { action: true, targetType: true, targetRef: true, reason: true, createdAt: true },
      })
    : []
  const activeTargetSessions = target
    ? await prisma.session.count({ where: { userId: target.id, revokedAt: null } })
    : 0
  const activeAdminSessions = owner
    ? await prisma.adminSession.count({ where: { userId: owner.id, revokedAt: null } })
    : 0
  return {
    targetStatus: target?.status ?? null,
    targetRole: target?.role ?? null,
    targetOwnerSlot: target?.ownerSlot ?? null,
    ownerRole: owner?.role ?? null,
    ownerSlot: owner?.ownerSlot ?? null,
    penalties: penalties.map((row) => ({
      ...row,
      liftedAt: row.liftedAt ? row.liftedAt.toISOString() : null,
      expiresAt: row.expiresAt.toISOString(),
    })),
    appeals,
    audit: audit.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    activeTargetSessions,
    activeAdminSessions,
  }
}

/** The database's unique `owner_slot` must refuse a second owner row. */
async function secondOwner(payload) {
  let rejected = false
  let code = null
  try {
    await prisma.user.update({
      where: { publicRef: payload.targetPublicRef },
      data: { ownerSlot: true, role: 'OWNER' },
    })
  } catch (error) {
    rejected = true
    code = typeof error?.code === 'string' ? error.code : 'ERROR'
  }
  const target = await prisma.user.findUniqueOrThrow({
    where: { publicRef: payload.targetPublicRef },
    select: { role: true, ownerSlot: true },
  })
  // Never leave a second owner behind even if the constraint were missing.
  if (!rejected) {
    await prisma.user.update({
      where: { publicRef: payload.targetPublicRef },
      data: { ownerSlot: null, role: 'MEMBER' },
    })
  }
  return { rejected, code, targetRoleAfter: target.role, targetOwnerSlotAfter: target.ownerSlot }
}

async function revoke(payload) {
  const owner = await prisma.user.findUniqueOrThrow({
    where: { publicRef: payload.ownerPublicRef },
    select: { id: true },
  })
  const at = new Date()
  const result = await prisma.adminSession.updateMany({
    where: { userId: owner.id, revokedAt: null },
    data: { revokedAt: at, revokedReason: 'owner_revoked' },
  })
  return { revoked: result.count }
}

async function demote(payload) {
  const owner = await prisma.user.findUniqueOrThrow({
    where: { publicRef: payload.ownerPublicRef },
    select: { id: true },
  })
  const at = new Date()
  await prisma.$transaction([
    prisma.adminSession.updateMany({
      where: { userId: owner.id, revokedAt: null },
      data: { revokedAt: at, revokedReason: 'owner_demoted' },
    }),
    prisma.ownerCredential.deleteMany({ where: { userId: owner.id } }),
    prisma.ownerRecoveryCode.deleteMany({ where: { userId: owner.id } }),
    prisma.user.update({
      where: { id: owner.id },
      data: { role: 'MEMBER', ownerSlot: null },
    }),
  ])
  const after = await prisma.user.findUniqueOrThrow({
    where: { id: owner.id },
    select: { role: true, ownerSlot: true },
  })
  return { role: after.role, ownerSlot: after.ownerSlot }
}

async function cleanup(payload) {
  if (payload.feedbackRef) {
    await prisma.feedback.deleteMany({ where: { publicRef: payload.feedbackRef } })
  }
  if (payload.reportRef) {
    await prisma.report.deleteMany({ where: { publicRef: payload.reportRef } })
  }
  const target = payload.targetPublicRef
    ? await prisma.user.findUnique({ where: { publicRef: payload.targetPublicRef }, select: { id: true } })
    : null
  const owner = payload.ownerPublicRef
    ? await prisma.user.findUnique({ where: { publicRef: payload.ownerPublicRef }, select: { id: true } })
    : null
  if (target) {
    const penalties = await prisma.penalty.findMany({
      where: { userId: target.id, source: 'OWNER' },
      select: { id: true },
    })
    const ids = penalties.map((row) => row.id)
    await prisma.appeal.deleteMany({
      where: {
        OR: [{ userId: target.id }, ...(ids.length > 0 ? [{ penaltyId: { in: ids } }] : [])],
      },
    })
    await prisma.moderationEvent.deleteMany({ where: { targetUserId: target.id, source: 'OWNER' } })
    if (ids.length > 0) await prisma.penalty.deleteMany({ where: { id: { in: ids } } })
    await prisma.user.update({ where: { id: target.id }, data: { status: 'ACTIVE' } })
  }
  if (owner) {
    await prisma.$transaction([
      prisma.adminSession.deleteMany({ where: { userId: owner.id } }),
      prisma.ownerCredential.deleteMany({ where: { userId: owner.id } }),
      prisma.ownerRecoveryCode.deleteMany({ where: { userId: owner.id } }),
      prisma.user.update({ where: { id: owner.id }, data: { role: 'MEMBER', ownerSlot: null } }),
    ])
  }
  // Audit rows are append-only and deliberately stay.
  return { ok: true }
}

const COMMANDS = { provision, fixtures, appeal, inspect, secondOwner, revoke, demote, cleanup }

const [, , command] = process.argv

// `totp` is pure arithmetic and needs no database: the spec asks for a
// current code and how long that step stays valid before typing it into the
// sign-in form.
if (command === 'totp') {
  const payload = await readPayload()
  const { totpCode } = await import(pathToFileURL(resolve(repoRoot, 'packages/db/dist/index.js')).href)
  const now = Date.now()
  const remainingMs = 30_000 - (now % 30_000)
  process.stdout.write(JSON.stringify({ code: totpCode(String(payload.secret ?? ''), now), remainingMs }))
  process.exit(0)
}

const handler = COMMANDS[command]
if (!handler) {
  console.error(`Unknown command "${command ?? ''}". Expected one of: ${Object.keys(COMMANDS).join(', ')}`)
  process.exit(2)
}

const connectionString = process.env.DATABASE_URL
const appSecret = process.env.APP_SECRET
if (!connectionString || !appSecret) {
  console.error('DATABASE_URL and APP_SECRET are required (root .env is loaded when present).')
  process.exit(2)
}

const payload = await readPayload()
const { createPrismaClient, totpCode } = await import(
  pathToFileURL(resolve(repoRoot, 'packages/db/dist/index.js')).href
)

// No Prisma log output: an expected error (the second-owner rejection) would
// otherwise be printed to stdout and corrupt the single JSON reply.
const prisma = createPrismaClient({ connectionString, maxConnections: 3, logLevels: [] })

try {
  const result = await handler(payload)
  process.stdout.write(JSON.stringify(result))
} catch (error) {
  console.error(error?.stack ?? String(error))
  process.exitCode = 1
} finally {
  await prisma.$disconnect().catch(() => undefined)
}
