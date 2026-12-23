import {
  ADMIN_REAUTH_SECONDS,
  OWNER_SANCTION_RULES,
  buildPage,
  decodeCursor,
  encodeCursor,
  formatFullHandle,
  type AccountStatus,
  type AdminPenaltyKind,
} from '@getconnected/contracts'
import type { Prisma, PrismaClient } from '../generated/prisma/client.js'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Db } from './accounts.js'

/**
 * Owner administration repository (Phase 20, P20.01-P20.05).
 *
 * Holds the owner MFA credential, hashed one-use recovery codes, short-lived
 * admin sessions, the owner console read models and the atomic moderation
 * writes. Only the admin service calls these functions; the built-in member
 * session/recovery paths never read owner credentials.
 */

const OWNER_SANCTION_RULE_LIST = Object.values(OWNER_SANCTION_RULES)
const PERMANENT_BAN_YEARS = 100
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TAG_PATTERN = /^[A-Za-z0-9]{4}$/

function likeQuery(q: string): string {
  // Prisma parameterises LIKE input; escape wildcard characters so a member
  // cannot widen an owner search with `%` or `_`.
  return q.replace(/[\\%_]/g, (match) => `\\${match}`)
}

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}

function trimmedOrNull(value: string | null | undefined, max: number): string | null {
  const text = value?.trim() ?? ''
  return text.length === 0 ? null : text.slice(0, max)
}

// ---------------------------------------------------------------------------
// Owner MFA credential and recovery codes
// ---------------------------------------------------------------------------

export interface OwnerCredentialRow {
  userId: string
  secretCiphertext: string
  totpLastUsedStep: bigint | null
  enrolledAt: Date
  rotatedAt: Date | null
}

export async function findOwnerCredential(
  prisma: Db,
  userId: string,
): Promise<OwnerCredentialRow | null> {
  return prisma.ownerCredential.findUnique({
    where: { userId },
    select: {
      userId: true,
      secretCiphertext: true,
      totpLastUsedStep: true,
      enrolledAt: true,
      rotatedAt: true,
    },
  })
}

/**
 * Records the accepted TOTP time step atomically. Returns false when the step
 * is not newer than the last accepted one (replay or an older code).
 */
export async function advanceOwnerTotpStep(
  prisma: Db,
  userId: string,
  step: bigint,
): Promise<boolean> {
  const result = await prisma.ownerCredential.updateMany({
    where: {
      userId,
      OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: step } }],
    },
    data: { totpLastUsedStep: step },
  })
  return result.count === 1
}

export async function listUnusedOwnerRecoveryCodes(
  prisma: Db,
  userId: string,
): Promise<Array<{ id: string; codeHash: string }>> {
  return prisma.ownerRecoveryCode.findMany({
    where: { userId, usedAt: null },
    orderBy: { createdAt: 'asc' },
    select: { id: true, codeHash: true },
  })
}

export async function countUnusedOwnerRecoveryCodes(prisma: Db, userId: string): Promise<number> {
  return prisma.ownerRecoveryCode.count({ where: { userId, usedAt: null } })
}

/** Consume one single-use owner recovery code; concurrent use cannot succeed twice. */
export async function consumeOwnerRecoveryCode(
  prisma: Db,
  input: { id: string; userId: string; at: Date },
): Promise<boolean> {
  const result = await prisma.ownerRecoveryCode.updateMany({
    where: { id: input.id, userId: input.userId, usedAt: null },
    data: { usedAt: input.at },
  })
  return result.count === 1
}

// ---------------------------------------------------------------------------
// Dedicated admin sessions
// ---------------------------------------------------------------------------

export interface AdminSessionRecord {
  id: string
  userId: string
  createdAt: Date
  lastUsedAt: Date | null
  reauthenticatedAt: Date | null
  expiresAt: Date
  revokedAt: Date | null
  revokedReason: string | null
  user: {
    publicRef: string
    nickname: string
    tag: string
    role: 'MEMBER' | 'OWNER'
    status: AccountStatus
    avatarKey: string
  }
}

export async function createAdminSession(
  prisma: Db,
  input: {
    userId: string
    tokenHash: string
    expiresAt: Date
    userAgentLabel?: string | null
    ipHash?: string | null
  },
): Promise<{ id: string; expiresAt: Date }> {
  try {
    const row = await prisma.adminSession.create({
      data: {
        userId: input.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        userAgentLabel: input.userAgentLabel ?? null,
        ipHash: input.ipHash ?? null,
      },
      select: { id: true, expiresAt: true },
    })
    return row
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export async function findAdminSessionByTokenHash(
  prisma: Db,
  tokenHash: string,
): Promise<AdminSessionRecord | null> {
  const row = await prisma.adminSession.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      createdAt: true,
      lastUsedAt: true,
      reauthenticatedAt: true,
      expiresAt: true,
      revokedAt: true,
      revokedReason: true,
      user: {
        select: {
          publicRef: true,
          nickname: true,
          tag: true,
          role: true,
          status: true,
          profile: { select: { avatarKey: true } },
        },
      },
    },
  })
  if (!row) return null
  return {
    id: row.id,
    userId: row.userId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    reauthenticatedAt: row.reauthenticatedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    revokedReason: row.revokedReason,
    user: {
      publicRef: row.user.publicRef,
      nickname: row.user.nickname,
      tag: row.user.tag,
      role: row.user.role,
      status: row.user.status,
      avatarKey: row.user.profile?.avatarKey ?? 'av-01',
    },
  }
}

export async function touchAdminSession(prisma: Db, id: string, at: Date): Promise<void> {
  await prisma.adminSession.updateMany({
    where: { id, revokedAt: null },
    data: { lastUsedAt: at },
  })
}

export async function markAdminSessionReauthenticated(
  prisma: Db,
  id: string,
  at: Date,
): Promise<void> {
  await prisma.adminSession.updateMany({
    where: { id, revokedAt: null },
    data: { reauthenticatedAt: at, lastUsedAt: at },
  })
}

export async function revokeAdminSessionByTokenHash(
  prisma: Db,
  tokenHash: string,
  reason: string,
  at: Date,
): Promise<{ sessionId: string; userId: string } | null> {
  const row = await prisma.adminSession.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, revokedAt: true },
  })
  if (!row) return null
  if (row.revokedAt === null) {
    await prisma.adminSession.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: at, revokedReason: reason.slice(0, 32) },
    })
  }
  return { sessionId: row.id, userId: row.userId }
}

export async function revokeAdminSessionById(
  prisma: Db,
  id: string,
  reason: string,
  at: Date,
): Promise<boolean> {
  const result = await prisma.adminSession.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: at, revokedReason: reason.slice(0, 32) },
  })
  return result.count > 0
}

export async function revokeAdminSessionsForUser(
  prisma: Db,
  userId: string,
  reason: string,
  at: Date,
  exceptSessionId?: string,
): Promise<number> {
  const result = await prisma.adminSession.updateMany({
    where: {
      userId,
      revokedAt: null,
      ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
    },
    data: { revokedAt: at, revokedReason: reason.slice(0, 32) },
  })
  return result.count
}

// ---------------------------------------------------------------------------
// Out-of-band owner provisioning / rotation (called by tools/owner-cli.mjs)
// ---------------------------------------------------------------------------

export interface OwnerAccountIdentity {
  userId: string
  publicRef: string
  nickname: string
  tag: string
  avatarKey: string
  wasOwner: boolean
}

/**
 * Makes one existing active member the single owner and enrols a fresh MFA
 * credential + recovery codes in one transaction. Any previous owner is
 * demoted, stripped of owner credentials and signed out everywhere. The
 * database's unique `owner_slot` remains the final single-owner guarantee.
 */
export async function provisionOwnerAccount(
  prisma: PrismaClient,
  input: {
    userId: string
    secretCiphertext: string
    recoveryCodeHashes: readonly string[]
    at: Date
    mode?: 'provision' | 'rotate'
  },
): Promise<OwnerAccountIdentity> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: input.userId },
          select: {
            id: true,
            publicRef: true,
            nickname: true,
            tag: true,
            role: true,
            status: true,
            profile: { select: { avatarKey: true } },
          },
        })
        if (!target) throw new DbError('NOT_FOUND', 'Account not found')
        if (target.status !== 'ACTIVE') {
          throw new DbError('CONFLICT', 'Only an active account can be provisioned as owner')
        }
        const mode = input.mode ?? 'provision'
        if (mode === 'rotate' && target.role !== 'OWNER') {
          throw new DbError('CONFLICT', 'That account is not the current owner')
        }

        const previousOwners = await tx.user.findMany({
          where: {
            OR: [{ role: 'OWNER' }, { ownerSlot: true }],
            NOT: { id: target.id },
          },
          select: { id: true },
        })
        for (const previous of previousOwners) {
          await tx.session.updateMany({
            where: { userId: previous.id, revokedAt: null },
            data: { revokedAt: input.at, revokedReason: 'owner_rotated' },
          })
          await tx.adminSession.updateMany({
            where: { userId: previous.id, revokedAt: null },
            data: { revokedAt: input.at, revokedReason: 'owner_rotated' },
          })
          await tx.ownerCredential.deleteMany({ where: { userId: previous.id } })
          await tx.ownerRecoveryCode.deleteMany({ where: { userId: previous.id } })
        }
        if (previousOwners.length > 0) {
          await tx.user.updateMany({
            where: { id: { in: previousOwners.map((owner) => owner.id) } },
            data: { role: 'MEMBER', ownerSlot: null },
          })
        }

        // Fresh enrolment always revokes every existing session of the target.
        await tx.session.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: {
            revokedAt: input.at,
            revokedReason: mode === 'rotate' ? 'owner_rotated' : 'owner_provisioned',
          },
        })
        await tx.adminSession.updateMany({
          where: { userId: target.id, revokedAt: null },
          data: {
            revokedAt: input.at,
            revokedReason: mode === 'rotate' ? 'owner_rotated' : 'owner_provisioned',
          },
        })

        await tx.user.update({
          where: { id: target.id },
          data: { role: 'OWNER', ownerSlot: true, status: 'ACTIVE' },
        })
        await tx.ownerCredential.upsert({
          where: { userId: target.id },
          create: {
            userId: target.id,
            secretCiphertext: input.secretCiphertext,
            totpLastUsedStep: null,
            enrolledAt: input.at,
          },
          update: {
            secretCiphertext: input.secretCiphertext,
            totpLastUsedStep: null,
            ...(mode === 'rotate'
              ? { rotatedAt: input.at }
              : { enrolledAt: input.at, rotatedAt: null }),
          },
        })
        await tx.ownerRecoveryCode.deleteMany({ where: { userId: target.id } })
        await tx.ownerRecoveryCode.createMany({
          data: input.recoveryCodeHashes.map((codeHash) => ({
            userId: target.id,
            codeHash,
            createdAt: input.at,
          })),
        })
        await tx.adminAuditLog.create({
          data: {
            actorUserId: target.id,
            action: mode === 'rotate' ? 'admin.owner.rotate' : 'admin.owner.provision',
            targetType: 'user',
            targetRef: target.publicRef,
            reason:
              mode === 'rotate'
                ? 'Out-of-band owner MFA rotation'
                : 'Out-of-band owner provisioning',
          },
        })
        return {
          userId: target.id,
          publicRef: target.publicRef,
          nickname: target.nickname,
          tag: target.tag,
          avatarKey: target.profile?.avatarKey ?? 'av-01',
          wasOwner: target.role === 'OWNER',
        }
      },
      { timeout: 20_000, maxWait: 5_000 },
    )
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Account status helpers
// ---------------------------------------------------------------------------

/**
 * Restores a member whose owner-issued timed suspension/ban has expired and
 * who has no other active owner sanction. Permanent bans carry an active
 * far-future owner penalty, so they are never restored here.
 */
export async function expireTimedSanctionIfDue(
  prisma: PrismaClient,
  userId: string,
  now: Date,
): Promise<AccountStatus | null> {
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, status: true },
      })
      if (!user) return null
      if (user.role === 'OWNER' || user.status === 'ACTIVE') return 'ACTIVE'
      const stillActive = await tx.penalty.findFirst({
        where: {
          userId,
          source: 'OWNER',
          ruleCode: { in: OWNER_SANCTION_RULE_LIST },
          liftedAt: null,
          startsAt: { lte: now },
          expiresAt: { gt: now },
        },
        select: { id: true },
      })
      if (stillActive) return user.status
      await tx.user.updateMany({
        where: { id: userId, role: 'MEMBER', status: { in: ['SUSPENDED', 'BANNED'] } },
        data: { status: 'ACTIVE' },
      })
      await tx.moderationEvent.create({
        data: {
          targetUserId: userId,
          source: 'SYSTEM',
          action: 'RESTORED',
          ruleCode: 'OWNER_SANCTION_EXPIRED',
          category: 'RESTORED',
          metadata: { note: 'Timed sanction ended' },
          createdAt: now,
        },
      })
      return 'ACTIVE'
    })
  } catch (error) {
    rethrowDatabaseError(error)
    return null
  }
}

// ---------------------------------------------------------------------------
// User directory and detail
// ---------------------------------------------------------------------------

export interface AdminUserRecord {
  id: string
  publicRef: string
  handle: string
  nickname: string
  tag: string
  avatarKey: string
  status: AccountStatus
  role: 'member' | 'owner'
  universitySlug: string | null
  universityShort: string | null
  universityName: string | null
  departmentShort: string | null
  departmentName: string | null
  createdAt: Date
}

const ADMIN_USER_SELECT = {
  id: true,
  publicRef: true,
  nickname: true,
  tag: true,
  status: true,
  role: true,
  createdAt: true,
  profile: { select: { avatarKey: true } },
  university: { select: { slug: true, shortName: true, name: true } },
  department: { select: { name: true, slug: true, isCustom: true } },
} as const

type AdminUserDepartmentRow = { name: string; slug: string; isCustom: boolean } | null

/**
 * Catalog departments borrow the shared subject abbreviation ("CSE") exactly
 * like the member's own profile shows it; custom departments fall back to a
 * tidy shortening of the stored name. Subject short names fit VarChar(24).
 */
function departmentShortOf(
  department: AdminUserDepartmentRow,
  subjectShorts: ReadonlyMap<string, string> | undefined,
): string | null {
  if (!department) return null
  if (!department.isCustom) {
    const known = subjectShorts?.get(department.slug)
    if (known) return known
  }
  const name = department.name.trim()
  return name.length <= 24 ? name : `${name.slice(0, 23).trimEnd()}\u2026`
}

/** Loads the subject abbreviations for a page of user rows in one query. */
async function subjectShortNamesFor(
  prisma: Db,
  rows: ReadonlyArray<{ department: AdminUserDepartmentRow }>,
): Promise<Map<string, string>> {
  const slugs = [
    ...new Set(
      rows.flatMap((row) =>
        row.department && !row.department.isCustom ? [row.department.slug] : [],
      ),
    ),
  ]
  if (slugs.length === 0) return new Map()
  const subjects = await prisma.subject.findMany({
    where: { slug: { in: slugs } },
    select: { slug: true, shortName: true },
  })
  return new Map(subjects.map((subject) => [subject.slug, subject.shortName]))
}

function adminUserRecordOf(
  row: {
    id: string
    publicRef: string
    nickname: string
    tag: string
    status: AccountStatus
    role: 'MEMBER' | 'OWNER'
    createdAt: Date
    profile: { avatarKey: string } | null
    university: { slug: string; shortName: string; name: string } | null
    department: AdminUserDepartmentRow
  },
  subjectShorts?: ReadonlyMap<string, string>,
): AdminUserRecord {
  return {
    id: row.id,
    publicRef: row.publicRef,
    handle: formatFullHandle(row.nickname, row.tag),
    nickname: row.nickname,
    tag: row.tag,
    avatarKey: row.profile?.avatarKey ?? 'av-01',
    status: row.status,
    role: row.role === 'OWNER' ? 'owner' : 'member',
    universitySlug: row.university?.slug ?? null,
    universityShort: row.university?.shortName ?? null,
    universityName: row.university?.name ?? null,
    departmentShort: departmentShortOf(row.department, subjectShorts),
    departmentName: row.department?.name ?? null,
    createdAt: row.createdAt,
  }
}

function decodeDateKeyset(cursor: string | undefined): { createdAt: Date; id: string } | null {
  if (!cursor) return null
  const decoded = decodeCursor(cursor)
  const createdAt = decoded ? new Date(decoded.key[0] ?? '') : null
  const id = decoded?.key[1]
  if (!createdAt || Number.isNaN(createdAt.getTime()) || !id) {
    throw new DbError('CHECK_VIOLATION', 'Invalid queue cursor')
  }
  return { createdAt, id }
}

export async function listAdminUsers(
  prisma: Db,
  query: {
    q?: string | undefined
    university?: string | undefined
    status?: AccountStatus | undefined
    limit: number
    cursor?: string | undefined
  },
): Promise<{ items: AdminUserRecord[]; nextCursor: string | null }> {
  const keyset = decodeDateKeyset(query.cursor)
  const q = query.q?.trim()
  const or: Prisma.UserWhereInput[] = []
  if (q) {
    const like = likeQuery(q)
    or.push({ nickname: { contains: like, mode: 'insensitive' } })
    or.push({ nicknameLookup: { contains: q.toLowerCase(), mode: 'insensitive' } })
    if (TAG_PATTERN.test(q)) or.push({ tag: q.toUpperCase() })
    if (isUuid(q)) or.push({ publicRef: q })
  }
  const where: Prisma.UserWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.university
      ? {
          university: { is: { OR: [{ slug: query.university }, { shortName: query.university }] } },
        }
      : {}),
    ...(or.length > 0 ? { OR: or } : {}),
    ...(keyset
      ? {
          AND: [
            {
              OR: [
                { createdAt: { lt: keyset.createdAt } },
                { createdAt: keyset.createdAt, id: { lt: keyset.id } },
              ],
            },
          ],
        }
      : {}),
  }
  const rows = await prisma.user.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: ADMIN_USER_SELECT,
  })
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  const subjectShorts = await subjectShortNamesFor(prisma, page.items)
  return {
    items: page.items.map((row) => adminUserRecordOf(row, subjectShorts)),
    nextCursor: page.nextCursor,
  }
}

export async function listAdminUniversities(
  prisma: Db,
): Promise<Array<{ slug: string; shortName: string; name: string }>> {
  return prisma.university.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: { slug: true, shortName: true, name: true },
  })
}

export interface AdminModerationEntryRecord {
  action: string
  source: 'AUTOMATED' | 'OWNER' | 'SYSTEM'
  ruleCode: string | null
  category: string | null
  penaltyRef: string | null
  note: string | null
  createdAt: Date
}

function noteFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const value = (metadata as Record<string, unknown>).note
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().slice(0, 500) : null
}

export async function listUserModerationHistory(
  prisma: Db,
  userId: string,
  limit = 100,
): Promise<AdminModerationEntryRecord[]> {
  const rows = await prisma.moderationEvent.findMany({
    where: { targetUserId: userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
    select: {
      action: true,
      source: true,
      ruleCode: true,
      category: true,
      metadata: true,
      createdAt: true,
      penalty: { select: { publicRef: true } },
    },
  })
  return rows.map((row) => ({
    action: row.action,
    source: row.source,
    ruleCode: row.ruleCode,
    category: row.category,
    penaltyRef: row.penalty?.publicRef ?? null,
    note: noteFromMetadata(row.metadata),
    createdAt: row.createdAt,
  }))
}

export function adminPenaltyKindOf(
  _source: 'AUTOMATED' | 'OWNER' | 'SYSTEM',
  ruleCode: string | null,
): AdminPenaltyKind {
  if (ruleCode === OWNER_SANCTION_RULES.SUSPENSION) return 'suspension'
  if (ruleCode === OWNER_SANCTION_RULES.BAN_TIMED) return 'ban_timed'
  if (ruleCode === OWNER_SANCTION_RULES.BAN_PERMANENT) return 'ban_permanent'
  return ruleCode ? 'chat' : 'other'
}

export interface AdminActivePenaltyRecord {
  publicRef: string
  reason: string
  ruleCode: string | null
  startsAt: Date
  expiresAt: Date
  kind: AdminPenaltyKind
  permanent: boolean
  appealStatus: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED' | null
}

export interface AdminUserDetailRecord {
  user: AdminUserRecord
  dateOfBirth: string
  gender: 'MALE' | 'FEMALE'
  bio: string | null
  profileCreatedAt: Date | null
  interests: Array<{ slug: string; label: string }>
  hobbies: Array<{ slug: string; label: string; tag: string }>
  activePenalty: AdminActivePenaltyRecord | null
  moderationHistory: AdminModerationEntryRecord[]
  reportsAgainstCount: number
  deletionRequest: { status: 'PENDING' | 'WITHDRAWN' | 'COMPLETED'; requestedAt: Date } | null
}

export async function getAdminUserDetailByRef(
  prisma: Db,
  publicRef: string,
  now: Date,
): Promise<AdminUserDetailRecord | null> {
  const row = await prisma.user.findUnique({
    where: { publicRef },
    select: {
      ...ADMIN_USER_SELECT,
      dateOfBirth: true,
      gender: true,
      profile: { select: { avatarKey: true, bio: true, createdAt: true } },
      interests: {
        orderBy: { createdAt: 'asc' },
        select: { interest: { select: { slug: true, label: true } } },
      },
      hobbies: {
        orderBy: { createdAt: 'asc' },
        select: { hobby: { select: { slug: true, label: true } } },
      },
      penalties: {
        where: { liftedAt: null, startsAt: { lte: now }, expiresAt: { gt: now } },
        orderBy: [{ expiresAt: 'desc' }, { createdAt: 'desc' }],
        take: 3,
        select: {
          publicRef: true,
          reason: true,
          ruleCode: true,
          source: true,
          startsAt: true,
          expiresAt: true,
          appeals: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { status: true },
          },
        },
      },
      deletionRequests: {
        orderBy: { requestedAt: 'desc' },
        take: 1,
        select: { status: true, requestedAt: true },
      },
      _count: { select: { reportsAgainst: true } },
    },
  })
  if (!row) return null

  const active = row.penalties[0]
  const [moderationHistory, reportsAgainstByRef, subjectShorts] = await Promise.all([
    listUserModerationHistory(prisma, row.id),
    prisma.report.count({ where: { targetRef: publicRef, targetUserId: null } }),
    subjectShortNamesFor(prisma, [row]),
  ])
  return {
    user: adminUserRecordOf(row, subjectShorts),
    dateOfBirth: row.dateOfBirth.toISOString().slice(0, 10),
    gender: row.gender,
    bio: row.profile?.bio ?? null,
    profileCreatedAt: row.profile?.createdAt ?? null,
    interests: row.interests.map((item) => ({
      slug: item.interest.slug,
      label: item.interest.label,
    })),
    hobbies: row.hobbies.map((item) => {
      const label = item.hobby.label
      return {
        slug: item.hobby.slug,
        label,
        tag: label.startsWith('#') ? label : `#${label}`,
      }
    }),
    activePenalty: active
      ? {
          publicRef: active.publicRef,
          reason: active.reason,
          ruleCode: active.ruleCode,
          startsAt: active.startsAt,
          expiresAt: active.expiresAt,
          kind: adminPenaltyKindOf(active.source, active.ruleCode),
          permanent: active.ruleCode === OWNER_SANCTION_RULES.BAN_PERMANENT,
          appealStatus: active.appeals[0]?.status ?? null,
        }
      : null,
    moderationHistory,
    reportsAgainstCount: row._count.reportsAgainst + reportsAgainstByRef,
    deletionRequest: row.deletionRequests[0] ?? null,
  }
}

export async function getAdminUserPersonalByRef(
  prisma: Db,
  publicRef: string,
): Promise<{ dateOfBirth: string; gender: 'MALE' | 'FEMALE' } | null> {
  const row = await prisma.user.findUnique({
    where: { publicRef },
    select: { dateOfBirth: true, gender: true },
  })
  if (!row) return null
  return { dateOfBirth: row.dateOfBirth.toISOString().slice(0, 10), gender: row.gender }
}

// ---------------------------------------------------------------------------
// Audit trail projection
// ---------------------------------------------------------------------------

export interface AdminAuditRecord {
  id: string
  action: string
  targetType: string | null
  targetRef: string | null
  reason: string | null
  actorLabel: string | null
  createdAt: Date
}

export async function listAdminAuditTrail(
  prisma: Db,
  query: { targetType: string; targetRef: string; limit?: number },
): Promise<AdminAuditRecord[]> {
  const rows = await prisma.adminAuditLog.findMany({
    where: { targetType: query.targetType, targetRef: query.targetRef },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit ?? 50,
    select: {
      id: true,
      action: true,
      targetType: true,
      targetRef: true,
      reason: true,
      createdAt: true,
      actor: { select: { nickname: true, tag: true } },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    targetType: row.targetType,
    targetRef: row.targetRef,
    reason: row.reason,
    actorLabel: row.actor ? formatFullHandle(row.actor.nickname, row.actor.tag) : null,
    createdAt: row.createdAt,
  }))
}

// ---------------------------------------------------------------------------
// Atomic owner user actions (warning, sanctions, lift, restore, note)
// ---------------------------------------------------------------------------

export type OwnerUserActionName =
  'WARN' | 'SUSPEND' | 'BAN_TIMED' | 'BAN_PERMANENT' | 'LIFT_PENALTY' | 'RESTORE' | 'NOTE'

export interface OwnerUserActionInput {
  targetPublicRef: string
  actorUserId: string
  action: OwnerUserActionName
  reason: string
  durationSeconds?: number | undefined
  penaltyRef?: string | undefined
  note?: string | undefined
  now: Date
}

export interface OwnerUserActionResult {
  targetUserId: string
  targetPublicRef: string
  priorStatus: AccountStatus
  status: AccountStatus
  message: string
  revokedMemberSessions: boolean
  penaltyPublicRef: string | null
}

function auditActionFor(action: OwnerUserActionName): string {
  switch (action) {
    case 'WARN':
      return 'admin.user.warn'
    case 'SUSPEND':
      return 'admin.user.suspend'
    case 'BAN_TIMED':
      return 'admin.user.ban_timed'
    case 'BAN_PERMANENT':
      return 'admin.user.ban_permanent'
    case 'LIFT_PENALTY':
      return 'admin.user.lift_penalty'
    case 'RESTORE':
      return 'admin.user.restore'
    case 'NOTE':
      return 'admin.user.note'
  }
}

async function restoreUserIfNoActiveOwnerSanction(
  tx: Prisma.TransactionClient,
  input: { userId: string; actorUserId: string; note: string; now: Date },
): Promise<boolean> {
  const remaining = await tx.penalty.findFirst({
    where: {
      userId: input.userId,
      source: 'OWNER',
      ruleCode: { in: OWNER_SANCTION_RULE_LIST },
      liftedAt: null,
      startsAt: { lte: input.now },
      expiresAt: { gt: input.now },
    },
    select: { id: true },
  })
  if (remaining) return false
  const user = await tx.user.findUnique({
    where: { id: input.userId },
    select: { role: true, status: true },
  })
  if (!user || user.role === 'OWNER' || user.status === 'ACTIVE') return false
  await tx.user.update({ where: { id: input.userId }, data: { status: 'ACTIVE' } })
  await tx.moderationEvent.create({
    data: {
      targetUserId: input.userId,
      actorUserId: input.actorUserId,
      source: 'OWNER',
      action: 'RESTORED',
      ruleCode: 'OWNER_RESTORED',
      category: 'RESTORED',
      metadata: { note: input.note.slice(0, 500) },
      createdAt: input.now,
    },
  })
  return true
}

async function liftPenaltyInTx(
  tx: Prisma.TransactionClient,
  input: {
    penaltyId: string
    actorUserId: string
    reason: string
    now: Date
  },
): Promise<{ userId: string | null; ruleCode: string | null }> {
  const penalty = await tx.penalty.update({
    where: { id: input.penaltyId },
    data: {
      liftedAt: input.now,
      liftedByUserId: input.actorUserId,
      liftReason: input.reason.slice(0, 200),
    },
    select: { userId: true, ruleCode: true },
  })
  await tx.moderationEvent.create({
    data: {
      targetUserId: penalty.userId,
      actorUserId: input.actorUserId,
      source: 'OWNER',
      action: 'PENALTY_LIFTED',
      ruleCode: 'OWNER_PENALTY_LIFTED',
      category: 'PENALTY_LIFTED',
      penaltyId: input.penaltyId,
      metadata: { note: input.reason.slice(0, 500) },
      createdAt: input.now,
    },
  })
  return penalty
}

export async function applyOwnerUserAction(
  prisma: PrismaClient,
  input: OwnerUserActionInput,
): Promise<OwnerUserActionResult> {
  const reason = input.reason.trim()
  if (reason.length < 2 || reason.length > 500) {
    throw new DbError('CHECK_VIOLATION', 'A reason of 2-500 characters is required')
  }
  try {
    return await prisma.$transaction(
      async (tx) => {
        const target = await tx.user.findUnique({
          where: { publicRef: input.targetPublicRef },
          select: { id: true, publicRef: true, role: true, status: true },
        })
        if (!target) throw new DbError('NOT_FOUND', 'Member not found')
        if (target.role === 'OWNER') {
          throw new DbError('CONFLICT', 'The owner account is protected from moderation actions')
        }

        let status: AccountStatus = target.status
        let message = ''
        let revoke = false
        let penaltyPublicRef: string | null = null
        let moderationAction: 'WARNING' | 'SUSPENDED' | 'BANNED' | 'RESTORED' | 'NOTE' | null = null
        let moderationRule: string | null = null
        let moderationNote = reason

        switch (input.action) {
          case 'NOTE': {
            moderationAction = 'NOTE'
            moderationRule = 'OWNER_NOTE'
            moderationNote = (input.note ?? reason).slice(0, 500)
            message = 'Internal note added.'
            break
          }
          case 'WARN': {
            moderationAction = 'WARNING'
            moderationRule = 'OWNER_WARNING'
            message = 'Warning recorded.'
            break
          }
          case 'SUSPEND':
          case 'BAN_TIMED':
          case 'BAN_PERMANENT': {
            const durationSeconds =
              input.action === 'SUSPEND'
                ? input.durationSeconds
                : input.action === 'BAN_TIMED'
                  ? input.durationSeconds
                  : PERMANENT_BAN_YEARS * 365 * 24 * 60 * 60
            if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds < 60) {
              throw new DbError('CHECK_VIOLATION', 'Choose how long this sanction lasts')
            }
            const ruleCode =
              input.action === 'SUSPEND'
                ? OWNER_SANCTION_RULES.SUSPENSION
                : input.action === 'BAN_TIMED'
                  ? OWNER_SANCTION_RULES.BAN_TIMED
                  : OWNER_SANCTION_RULES.BAN_PERMANENT
            const expiresAt = new Date(input.now.getTime() + Math.round(durationSeconds) * 1000)
            const penalty = await tx.penalty.create({
              data: {
                userId: target.id,
                source: 'OWNER',
                reason: reason.slice(0, 200),
                ruleCode,
                startsAt: input.now,
                expiresAt,
                createdAt: input.now,
              },
              select: { id: true, publicRef: true },
            })
            penaltyPublicRef = penalty.publicRef
            await tx.moderationEvent.create({
              data: {
                targetUserId: target.id,
                actorUserId: input.actorUserId,
                source: 'OWNER',
                action: input.action === 'SUSPEND' ? 'SUSPENDED' : 'BANNED',
                ruleCode,
                category: input.action === 'SUSPEND' ? 'SUSPENDED' : 'BANNED',
                penaltyId: penalty.id,
                metadata: {
                  note: reason.slice(0, 500),
                  ...(input.action === 'BAN_PERMANENT'
                    ? { permanent: true }
                    : { durationSeconds: Math.round(durationSeconds) }),
                },
                createdAt: input.now,
              },
            })
            status = input.action === 'SUSPEND' ? 'SUSPENDED' : 'BANNED'
            await tx.user.update({ where: { id: target.id }, data: { status } })
            const sessions = await tx.session.updateMany({
              where: { userId: target.id, revokedAt: null },
              data: {
                revokedAt: input.now,
                revokedReason: input.action === 'SUSPEND' ? 'suspended' : 'banned',
              },
            })
            // Any owner console session of this account (never the owner itself,
            // since owner targets are refused above) is ended as well.
            await tx.adminSession.updateMany({
              where: { userId: target.id, revokedAt: null },
              data: {
                revokedAt: input.now,
                revokedReason: input.action === 'SUSPEND' ? 'suspended' : 'banned',
              },
            })
            revoke = sessions.count > 0
            message =
              input.action === 'SUSPEND'
                ? 'Account suspended.'
                : input.action === 'BAN_TIMED'
                  ? 'Account banned for the chosen period.'
                  : 'Account permanently banned.'
            break
          }
          case 'LIFT_PENALTY': {
            if (!input.penaltyRef) {
              throw new DbError('CHECK_VIOLATION', 'Choose the penalty to lift')
            }
            const penalty = await tx.penalty.findUnique({
              where: { publicRef: input.penaltyRef },
              select: { id: true, userId: true, liftedAt: true },
            })
            if (!penalty || penalty.userId !== target.id) {
              throw new DbError('NOT_FOUND', 'Penalty not found for this member')
            }
            if (penalty.liftedAt !== null) {
              throw new DbError('CONFLICT', 'That penalty has already been lifted')
            }
            await liftPenaltyInTx(tx, {
              penaltyId: penalty.id,
              actorUserId: input.actorUserId,
              reason,
              now: input.now,
            })
            const restored = await restoreUserIfNoActiveOwnerSanction(tx, {
              userId: target.id,
              actorUserId: input.actorUserId,
              note: reason,
              now: input.now,
            })
            status = restored ? 'ACTIVE' : target.status
            penaltyPublicRef = input.penaltyRef
            message = restored ? 'Penalty lifted and account restored.' : 'Penalty lifted.'
            break
          }
          case 'RESTORE': {
            const active = await tx.penalty.findMany({
              where: {
                userId: target.id,
                source: 'OWNER',
                ruleCode: { in: OWNER_SANCTION_RULE_LIST },
                liftedAt: null,
                startsAt: { lte: input.now },
                expiresAt: { gt: input.now },
              },
              select: { id: true },
            })
            for (const penalty of active) {
              await liftPenaltyInTx(tx, {
                penaltyId: penalty.id,
                actorUserId: input.actorUserId,
                reason,
                now: input.now,
              })
            }
            await tx.user.update({ where: { id: target.id }, data: { status: 'ACTIVE' } })
            status = 'ACTIVE'
            if (target.status !== 'ACTIVE' || active.length > 0) {
              await tx.moderationEvent.create({
                data: {
                  targetUserId: target.id,
                  actorUserId: input.actorUserId,
                  source: 'OWNER',
                  action: 'RESTORED',
                  ruleCode: 'OWNER_RESTORED',
                  category: 'RESTORED',
                  metadata: { note: reason.slice(0, 500) },
                  createdAt: input.now,
                },
              })
            }
            message = 'Account restored.'
            break
          }
        }

        if (moderationAction) {
          await tx.moderationEvent.create({
            data: {
              targetUserId: target.id,
              actorUserId: input.actorUserId,
              source: 'OWNER',
              action: moderationAction,
              ruleCode: moderationRule,
              category: moderationRule,
              metadata: { note: moderationNote.slice(0, 500) },
              createdAt: input.now,
            },
          })
        }

        await tx.adminAuditLog.create({
          data: {
            actorUserId: input.actorUserId,
            action: auditActionFor(input.action),
            targetType: 'user',
            targetRef: target.publicRef,
            reason: reason.slice(0, 500),
          },
        })

        return {
          targetUserId: target.id,
          targetPublicRef: target.publicRef,
          priorStatus: target.status,
          status,
          message,
          revokedMemberSessions: revoke,
          penaltyPublicRef,
        }
      },
      { timeout: 15_000, maxWait: 5_000 },
    )
  } catch (error) {
    rethrowDatabaseError(error)
    throw error
  }
}

// ---------------------------------------------------------------------------
// Reports queue read model
// ---------------------------------------------------------------------------

export interface AdminReportRecord {
  publicRef: string
  status: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED' | 'DISMISSED'
  category:
    | 'HARASSMENT'
    | 'ABUSIVE_LANGUAGE'
    | 'BULLYING'
    | 'HATE_SPEECH'
    | 'SEXUAL_MISCONDUCT'
    | 'SPAM'
    | 'IMPERSONATION'
    | 'THREATS'
    | 'INAPPROPRIATE_BEHAVIOR'
    | 'OTHER'
  reason: string
  targetKind: 'member' | 'guest'
  targetRef: string
  targetProfile: {
    publicRef: string | null
    handle: string | null
    nickname: string
    tag: string | null
    avatarKey: string | null
    universityShort: string | null
    gender: 'M' | 'F' | null
    status: AccountStatus | null
    role: 'member' | 'owner' | null
  } | null
  targetUserId: string | null
  evidenceCount: number
  reporterKind: 'member' | 'guest' | null
  reporterRef: string | null
  createdAt: Date
  updatedAt: Date
  reviewedAt: Date | null
  resolvedAt: Date | null
}

const ADMIN_REPORT_SELECT = {
  publicRef: true,
  status: true,
  category: true,
  description: true,
  targetType: true,
  targetRef: true,
  targetUserId: true,
  reporterGuestRef: true,
  createdAt: true,
  updatedAt: true,
  reviewedAt: true,
  resolvedAt: true,
  reporter: { select: { publicRef: true } },
  targetUser: {
    select: {
      publicRef: true,
      nickname: true,
      tag: true,
      gender: true,
      status: true,
      role: true,
      profile: { select: { avatarKey: true } },
      university: { select: { shortName: true } },
    },
  },
  _count: { select: { evidence: true } },
} as const

function adminReportRecordOf(row: {
  publicRef: string
  status: AdminReportRecord['status']
  category: AdminReportRecord['category']
  description: string
  targetType: 'MEMBER' | 'GUEST' | 'MESSAGE'
  targetRef: string
  targetUserId: string | null
  reporterGuestRef: string | null
  createdAt: Date
  updatedAt: Date
  reviewedAt: Date | null
  resolvedAt: Date | null
  reporter: { publicRef: string } | null
  targetUser: {
    publicRef: string
    nickname: string
    tag: string
    gender: 'MALE' | 'FEMALE'
    status: AccountStatus
    role: 'MEMBER' | 'OWNER'
    profile: { avatarKey: string } | null
    university: { shortName: string } | null
  } | null
  _count: { evidence: number }
}): AdminReportRecord {
  return {
    publicRef: row.publicRef,
    status: row.status,
    category: row.category,
    reason: row.description,
    targetKind: row.targetType === 'GUEST' ? 'guest' : 'member',
    targetRef: row.targetRef,
    targetProfile: row.targetUser
      ? {
          publicRef: row.targetUser.publicRef,
          handle: formatFullHandle(row.targetUser.nickname, row.targetUser.tag),
          nickname: row.targetUser.nickname,
          tag: row.targetUser.tag,
          avatarKey: row.targetUser.profile?.avatarKey ?? 'av-01',
          universityShort: row.targetUser.university?.shortName ?? null,
          gender: row.targetUser.gender === 'MALE' ? 'M' : 'F',
          status: row.targetUser.status,
          role: row.targetUser.role === 'OWNER' ? 'owner' : 'member',
        }
      : null,
    targetUserId: row.targetUserId,
    evidenceCount: row._count.evidence,
    reporterKind: row.reporter ? 'member' : row.reporterGuestRef ? 'guest' : null,
    reporterRef: row.reporter?.publicRef ?? row.reporterGuestRef ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
    resolvedAt: row.resolvedAt,
  }
}

export async function listAdminReports(
  prisma: Db,
  query: {
    tab?: 'all' | 'pending' | 'in_review' | 'resolved' | 'dismissed' | undefined
    q?: string | undefined
    limit: number
    cursor?: string | undefined
  },
): Promise<{ items: AdminReportRecord[]; nextCursor: string | null }> {
  const keyset = decodeDateKeyset(query.cursor)
  const status =
    query.tab === 'pending'
      ? 'PENDING'
      : query.tab === 'in_review'
        ? 'UNDER_REVIEW'
        : query.tab === 'resolved'
          ? 'RESOLVED'
          : query.tab === 'dismissed'
            ? 'DISMISSED'
            : undefined
  const q = query.q?.trim()
  const or: Prisma.ReportWhereInput[] = []
  if (q) {
    const like = likeQuery(q)
    or.push({ description: { contains: like, mode: 'insensitive' } })
    or.push({ targetRef: { contains: like, mode: 'insensitive' } })
    or.push({ targetUser: { is: { nickname: { contains: like, mode: 'insensitive' } } } })
    or.push({ targetUser: { is: { nicknameLookup: { contains: q.toLowerCase() } } } })
    if (TAG_PATTERN.test(q)) or.push({ targetUser: { is: { tag: q.toUpperCase() } } })
    if (isUuid(q)) {
      or.push({ publicRef: q })
      or.push({ targetUser: { is: { publicRef: q } } })
    }
  }
  const rows = await prisma.report.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(or.length > 0 ? { OR: or } : {}),
      ...(keyset
        ? {
            AND: [
              {
                OR: [
                  { createdAt: { lt: keyset.createdAt } },
                  { createdAt: keyset.createdAt, id: { lt: keyset.id } },
                ],
              },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: { ...ADMIN_REPORT_SELECT, id: true },
  })
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  return { items: page.items.map(adminReportRecordOf), nextCursor: page.nextCursor }
}

export interface AdminReportDetailRecord extends AdminReportRecord {
  ownerNotes: string | null
  evidence: Array<{
    kind: 'TEXT' | 'MESSAGE_REF' | 'INTERACTION'
    content: string
    sourceRef: string | null
    createdAt: Date
  }>
}

export async function getAdminReportDetail(
  prisma: Db,
  publicRef: string,
): Promise<AdminReportDetailRecord | null> {
  const row = await prisma.report.findUnique({
    where: { publicRef },
    select: {
      ...ADMIN_REPORT_SELECT,
      ownerNotes: true,
      evidence: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 40,
        select: { kind: true, content: true, sourceRef: true, createdAt: true },
      },
    },
  })
  if (!row) return null
  return { ...adminReportRecordOf(row), ownerNotes: row.ownerNotes, evidence: row.evidence }
}

// ---------------------------------------------------------------------------
// Feedback queue read model
// ---------------------------------------------------------------------------

export interface AdminFeedbackRecord {
  publicRef: string
  status: 'NEW' | 'REVIEWED' | 'ARCHIVED'
  rating: number | null
  category:
    | 'GENERAL_FEEDBACK'
    | 'BUG_REPORT'
    | 'FEATURE_REQUEST'
    | 'UI_UX'
    | 'MATCHMAKING'
    | 'GAMES'
    | 'SAFETY_MODERATION'
    | 'OTHER'
  body: string
  authorKind: 'member' | 'guest' | null
  authorRef: string | null
  authorLabel: string
  authorTag: string | null
  createdAt: Date
  reviewedAt: Date | null
  archivedAt: Date | null
}

const ADMIN_FEEDBACK_SELECT = {
  publicRef: true,
  status: true,
  rating: true,
  category: true,
  body: true,
  nickname: true,
  guestRef: true,
  createdAt: true,
  reviewedAt: true,
  archivedAt: true,
  user: { select: { publicRef: true, nickname: true, tag: true } },
} as const

function adminFeedbackRecordOf(row: {
  publicRef: string
  status: AdminFeedbackRecord['status']
  rating: number | null
  category: AdminFeedbackRecord['category']
  body: string
  nickname: string | null
  guestRef: string | null
  createdAt: Date
  reviewedAt: Date | null
  archivedAt: Date | null
  user: { publicRef: string; nickname: string; tag: string } | null
}): AdminFeedbackRecord {
  return {
    publicRef: row.publicRef,
    status: row.status,
    rating: row.rating,
    category: row.category,
    body: row.body,
    authorKind: row.user ? 'member' : row.guestRef ? 'guest' : null,
    authorRef: row.user?.publicRef ?? row.guestRef ?? null,
    authorLabel:
      row.user?.nickname ?? row.nickname?.trim() ?? (row.guestRef ? 'Guest' : 'Anonymous'),
    authorTag: row.user?.tag ?? null,
    createdAt: row.createdAt,
    reviewedAt: row.reviewedAt,
    archivedAt: row.archivedAt,
  }
}

export async function listAdminFeedback(
  prisma: Db,
  query: {
    tab?: 'inbox' | 'reviewed' | 'archived' | undefined
    category?: AdminFeedbackRecord['category'] | undefined
    rating?: number | undefined
    q?: string | undefined
    limit: number
    cursor?: string | undefined
  },
): Promise<{ items: AdminFeedbackRecord[]; nextCursor: string | null }> {
  const keyset = decodeDateKeyset(query.cursor)
  // No tab means the inbox: the console omits `tab` for its default view.
  const tab = query.tab ?? 'inbox'
  const status = tab === 'inbox' ? 'NEW' : tab === 'reviewed' ? 'REVIEWED' : 'ARCHIVED'
  const q = query.q?.trim()
  const or: Prisma.FeedbackWhereInput[] = []
  if (q) {
    const like = likeQuery(q)
    or.push({ body: { contains: like, mode: 'insensitive' } })
    or.push({ nickname: { contains: like, mode: 'insensitive' } })
    or.push({ user: { is: { nickname: { contains: like, mode: 'insensitive' } } } })
    if (TAG_PATTERN.test(q)) or.push({ user: { is: { tag: q.toUpperCase() } } })
  }
  const rows = await prisma.feedback.findMany({
    where: {
      ...(status ? { status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(typeof query.rating === 'number' ? { rating: query.rating } : {}),
      ...(or.length > 0 ? { OR: or } : {}),
      ...(keyset
        ? {
            AND: [
              {
                OR: [
                  { createdAt: { lt: keyset.createdAt } },
                  { createdAt: keyset.createdAt, id: { lt: keyset.id } },
                ],
              },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: { ...ADMIN_FEEDBACK_SELECT, id: true },
  })
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  return { items: page.items.map(adminFeedbackRecordOf), nextCursor: page.nextCursor }
}

export async function getAdminFeedbackDetail(
  prisma: Db,
  publicRef: string,
): Promise<AdminFeedbackRecord | null> {
  const row = await prisma.feedback.findUnique({
    where: { publicRef },
    select: ADMIN_FEEDBACK_SELECT,
  })
  return row ? adminFeedbackRecordOf(row) : null
}

// ---------------------------------------------------------------------------
// Penalties and appeals
// ---------------------------------------------------------------------------

export interface AdminAppealSummaryRecord {
  publicRef: string
  status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
  createdAt: Date
}

export interface AdminPenaltyRecord {
  id: string
  publicRef: string
  user: AdminUserRecord | null
  userId: string | null
  guestLabel: string | null
  reason: string
  ruleCode: string | null
  kind: AdminPenaltyKind
  permanent: boolean
  startsAt: Date
  expiresAt: Date
  liftedAt: Date | null
  liftReason: string | null
  violations: number
  appeal: AdminAppealSummaryRecord | null
  createdAt: Date
}

export interface AdminPenaltyAppealRecord {
  publicRef: string
  penaltyRef: string | null
  message: string
  status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
  createdAt: Date
  reviewedAt: Date | null
  resolutionNote: string | null
  reviewerLabel: string | null
}

const ADMIN_PENALTY_SELECT = {
  id: true,
  publicRef: true,
  userId: true,
  guestRef: true,
  source: true,
  reason: true,
  ruleCode: true,
  startsAt: true,
  expiresAt: true,
  liftedAt: true,
  liftReason: true,
  createdAt: true,
  user: { select: ADMIN_USER_SELECT },
  appeals: {
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { publicRef: true, status: true, createdAt: true },
  },
  _count: { select: { events: true } },
} as const

function pendingAppealOf(
  appeals: Array<{
    publicRef: string
    status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
    createdAt: Date
  }>,
): AdminAppealSummaryRecord | null {
  return (
    appeals.find((appeal) => appeal.status === 'OPEN' || appeal.status === 'UNDER_REVIEW') ?? null
  )
}

function adminPenaltyRecordOf(
  row: {
    id: string
    publicRef: string
    userId: string | null
    guestRef: string | null
    source: 'AUTOMATED' | 'OWNER' | 'SYSTEM'
    reason: string
    ruleCode: string | null
    startsAt: Date
    expiresAt: Date
    liftedAt: Date | null
    liftReason: string | null
    createdAt: Date
    user: Parameters<typeof adminUserRecordOf>[0] | null
    appeals: Array<{
      publicRef: string
      status: 'OPEN' | 'UNDER_REVIEW' | 'GRANTED' | 'DENIED'
      createdAt: Date
    }>
    _count: { events: number }
  },
  subjectShorts?: ReadonlyMap<string, string>,
): AdminPenaltyRecord {
  return {
    id: row.id,
    publicRef: row.publicRef,
    user: row.user ? adminUserRecordOf(row.user, subjectShorts) : null,
    userId: row.userId,
    guestLabel: row.guestRef ? `Guest ${row.guestRef.slice(0, 6).toUpperCase()}` : null,
    reason: row.reason,
    ruleCode: row.ruleCode,
    kind: adminPenaltyKindOf(row.source, row.ruleCode),
    permanent: row.ruleCode === OWNER_SANCTION_RULES.BAN_PERMANENT,
    startsAt: row.startsAt,
    expiresAt: row.expiresAt,
    liftedAt: row.liftedAt,
    liftReason: row.liftReason,
    violations: row._count.events,
    appeal: pendingAppealOf(row.appeals),
    createdAt: row.createdAt,
  }
}

export async function listAdminPenalties(
  prisma: Db,
  query: {
    tab?: 'active' | 'appeals' | 'history' | undefined
    q?: string | undefined
    limit: number
    cursor?: string | undefined
    now: Date
  },
): Promise<{ items: AdminPenaltyRecord[]; nextCursor: string | null; appealsCount: number }> {
  const keyset = decodeDateKeyset(query.cursor)
  const q = query.q?.trim()
  const activeFilter: Prisma.PenaltyWhereInput = {
    liftedAt: null,
    startsAt: { lte: query.now },
    expiresAt: { gt: query.now },
  }
  const tabFilter: Prisma.PenaltyWhereInput =
    query.tab === 'active'
      ? activeFilter
      : query.tab === 'appeals'
        ? { appeals: { some: { status: { in: ['OPEN', 'UNDER_REVIEW'] } } } }
        : query.tab === 'history'
          ? {
              OR: [
                { liftedAt: { not: null } },
                { expiresAt: { lte: query.now } },
                { startsAt: { gt: query.now } },
              ],
            }
          : {}
  const or: Prisma.PenaltyWhereInput[] = []
  if (q) {
    const like = likeQuery(q)
    or.push({ reason: { contains: like, mode: 'insensitive' } })
    or.push({ ruleCode: { contains: like, mode: 'insensitive' } })
    or.push({ guestRef: { contains: like, mode: 'insensitive' } })
    or.push({ user: { is: { nickname: { contains: like, mode: 'insensitive' } } } })
    if (TAG_PATTERN.test(q)) or.push({ user: { is: { tag: q.toUpperCase() } } })
  }
  const [rows, appealsCount] = await Promise.all([
    prisma.penalty.findMany({
      where: {
        AND: [
          tabFilter,
          ...(or.length > 0 ? [{ OR: or }] : []),
          ...(keyset
            ? [
                {
                  OR: [
                    { createdAt: { lt: keyset.createdAt } },
                    { createdAt: keyset.createdAt, id: { lt: keyset.id } },
                  ],
                },
              ]
            : []),
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      select: ADMIN_PENALTY_SELECT,
    }),
    prisma.appeal.count({ where: { status: { in: ['OPEN', 'UNDER_REVIEW'] } } }),
  ])
  const page = buildPage(rows, query.limit, (row) =>
    encodeCursor([row.createdAt.toISOString(), row.id]),
  )
  const subjectShorts = await subjectShortNamesFor(
    prisma,
    page.items.flatMap((row) => (row.user ? [row.user] : [])),
  )
  return {
    items: page.items.map((row) => adminPenaltyRecordOf(row, subjectShorts)),
    nextCursor: page.nextCursor,
    appealsCount,
  }
}

export interface AdminPenaltyDetailRecord extends AdminPenaltyRecord {
  appeals: AdminPenaltyAppealRecord[]
  moderationHistory: AdminModerationEntryRecord[]
  canLift: boolean
}

export async function getAdminPenaltyDetail(
  prisma: Db,
  publicRef: string,
  now: Date,
): Promise<AdminPenaltyDetailRecord | null> {
  const row = await prisma.penalty.findUnique({
    where: { publicRef },
    select: {
      ...ADMIN_PENALTY_SELECT,
      appeals: {
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: {
          publicRef: true,
          message: true,
          status: true,
          createdAt: true,
          reviewedAt: true,
          resolutionNote: true,
          penalty: { select: { publicRef: true } },
          reviewedBy: { select: { nickname: true, tag: true } },
        },
      },
    },
  })
  if (!row) return null
  const subjectShorts = await subjectShortNamesFor(prisma, row.user ? [row.user] : [])
  const base = adminPenaltyRecordOf(row, subjectShorts)
  const moderationHistory = row.userId ? await listUserModerationHistory(prisma, row.userId) : []
  const appeals: AdminPenaltyAppealRecord[] = row.appeals.map((appeal) => ({
    publicRef: appeal.publicRef,
    penaltyRef: appeal.penalty?.publicRef ?? null,
    message: appeal.message,
    status: appeal.status,
    createdAt: appeal.createdAt,
    reviewedAt: appeal.reviewedAt,
    resolutionNote: appeal.resolutionNote,
    reviewerLabel: appeal.reviewedBy
      ? formatFullHandle(appeal.reviewedBy.nickname, appeal.reviewedBy.tag)
      : null,
  }))
  return {
    ...base,
    appeals,
    moderationHistory,
    canLift: row.liftedAt === null && row.expiresAt.getTime() > now.getTime(),
  }
}

export interface LiftPenaltyResult {
  penaltyPublicRef: string
  userId: string | null
  restored: boolean
  alreadyLifted: boolean
}

/** Lifts one penalty with an explicit reason, restoring the member when no active owner sanction remains. */
export async function liftAdminPenalty(
  prisma: PrismaClient,
  input: { penaltyPublicRef: string; actorUserId: string; reason: string; now: Date },
): Promise<LiftPenaltyResult> {
  const reason = input.reason.trim()
  if (reason.length < 4 || reason.length > 200) {
    throw new DbError('CHECK_VIOLATION', 'A lift reason of 4-200 characters is required')
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const penalty = await tx.penalty.findUnique({
        where: { publicRef: input.penaltyPublicRef },
        select: {
          id: true,
          publicRef: true,
          userId: true,
          liftedAt: true,
          user: { select: { role: true, status: true } },
        },
      })
      if (!penalty) throw new DbError('NOT_FOUND', 'Penalty not found')
      if (penalty.user?.role === 'OWNER') {
        throw new DbError('CONFLICT', 'The owner account is protected from moderation actions')
      }
      if (penalty.liftedAt !== null) {
        return {
          penaltyPublicRef: penalty.publicRef,
          userId: penalty.userId,
          restored: false,
          alreadyLifted: true,
        }
      }
      await liftPenaltyInTx(tx, {
        penaltyId: penalty.id,
        actorUserId: input.actorUserId,
        reason,
        now: input.now,
      })
      const restored = penalty.userId
        ? await restoreUserIfNoActiveOwnerSanction(tx, {
            userId: penalty.userId,
            actorUserId: input.actorUserId,
            note: reason,
            now: input.now,
          })
        : false
      await tx.adminAuditLog.create({
        data: {
          actorUserId: input.actorUserId,
          action: 'admin.penalty.lift',
          targetType: 'penalty',
          targetRef: penalty.publicRef,
          reason: reason.slice(0, 500),
        },
      })
      return {
        penaltyPublicRef: penalty.publicRef,
        userId: penalty.userId,
        restored,
        alreadyLifted: false,
      }
    })
  } catch (error) {
    rethrowDatabaseError(error)
    throw error
  }
}

export interface ResolveAppealResult {
  appealPublicRef: string
  penaltyPublicRef: string | null
  alreadyResolved: boolean
  lifted: boolean
  restored: boolean
}

/** Grants or denies an appeal; granting also lifts the linked penalty when it is still unlifted. */
export async function resolveAdminAppeal(
  prisma: PrismaClient,
  input: {
    appealPublicRef: string
    actorUserId: string
    decision: 'GRANTED' | 'DENIED'
    resolutionNote: string
    now: Date
  },
): Promise<ResolveAppealResult> {
  const note = input.resolutionNote.trim()
  if (note.length < 4 || note.length > 1000) {
    throw new DbError('CHECK_VIOLATION', 'A resolution note of 4-1000 characters is required')
  }
  try {
    return await prisma.$transaction(async (tx) => {
      const appeal = await tx.appeal.findUnique({
        where: { publicRef: input.appealPublicRef },
        select: {
          id: true,
          publicRef: true,
          status: true,
          penalty: {
            select: {
              id: true,
              publicRef: true,
              userId: true,
              liftedAt: true,
              user: { select: { role: true } },
            },
          },
        },
      })
      if (!appeal) throw new DbError('NOT_FOUND', 'Appeal not found')
      if (appeal.penalty?.user?.role === 'OWNER') {
        throw new DbError('CONFLICT', 'The owner account is protected from moderation actions')
      }
      if (appeal.status === 'GRANTED' || appeal.status === 'DENIED') {
        return {
          appealPublicRef: appeal.publicRef,
          penaltyPublicRef: appeal.penalty?.publicRef ?? null,
          alreadyResolved: true,
          lifted: false,
          restored: false,
        }
      }
      await tx.appeal.update({
        where: { id: appeal.id },
        data: {
          status: input.decision,
          reviewedAt: input.now,
          reviewedByUserId: input.actorUserId,
          resolutionNote: note,
        },
      })
      let lifted = false
      let restored = false
      if (input.decision === 'GRANTED' && appeal.penalty && appeal.penalty.liftedAt === null) {
        await liftPenaltyInTx(tx, {
          penaltyId: appeal.penalty.id,
          actorUserId: input.actorUserId,
          reason: note.slice(0, 200),
          now: input.now,
        })
        lifted = true
        if (appeal.penalty.userId) {
          restored = await restoreUserIfNoActiveOwnerSanction(tx, {
            userId: appeal.penalty.userId,
            actorUserId: input.actorUserId,
            note,
            now: input.now,
          })
        }
        await tx.adminAuditLog.create({
          data: {
            actorUserId: input.actorUserId,
            action: 'admin.penalty.lift',
            targetType: 'penalty',
            targetRef: appeal.penalty.publicRef,
            reason: note.slice(0, 500),
          },
        })
      }
      await tx.adminAuditLog.create({
        data: {
          actorUserId: input.actorUserId,
          action: 'admin.appeal.resolve',
          targetType: 'appeal',
          targetRef: appeal.publicRef,
          reason: `${input.decision}: ${note}`.slice(0, 500),
        },
      })
      return {
        appealPublicRef: appeal.publicRef,
        penaltyPublicRef: appeal.penalty?.publicRef ?? null,
        alreadyResolved: false,
        lifted,
        restored,
      }
    })
  } catch (error) {
    rethrowDatabaseError(error)
    throw error
  }
}

export async function getAdminAppealByRef(
  prisma: Db,
  publicRef: string,
): Promise<AdminPenaltyAppealRecord | null> {
  const appeal = await prisma.appeal.findUnique({
    where: { publicRef },
    select: {
      publicRef: true,
      message: true,
      status: true,
      createdAt: true,
      reviewedAt: true,
      resolutionNote: true,
      penalty: { select: { publicRef: true } },
      reviewedBy: { select: { nickname: true, tag: true } },
    },
  })
  if (!appeal) return null
  return {
    publicRef: appeal.publicRef,
    penaltyRef: appeal.penalty?.publicRef ?? null,
    message: appeal.message,
    status: appeal.status,
    createdAt: appeal.createdAt,
    reviewedAt: appeal.reviewedAt,
    resolutionNote: appeal.resolutionNote,
    reviewerLabel: appeal.reviewedBy
      ? formatFullHandle(appeal.reviewedBy.nickname, appeal.reviewedBy.tag)
      : null,
  }
}

/** Remaining seconds of the fresh-MFA window for a session row. */
export function reauthenticatedUntilOf(
  session: { reauthenticatedAt: Date | null },
  now: Date,
): Date | null {
  if (!session.reauthenticatedAt) return null
  const until = new Date(session.reauthenticatedAt.getTime() + ADMIN_REAUTH_SECONDS * 1000)
  return until.getTime() > now.getTime() ? until : null
}

export { trimmedOrNull, likeQuery }
