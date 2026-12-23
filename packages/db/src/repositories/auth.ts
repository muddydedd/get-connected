import type { AccountStatus } from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient, UserRole } from '../generated/prisma/client.js'

/**
 * Authentication repository (Phase 07: P07.01-P07.03).
 *
 * Every secret that reaches this module is already hashed by the caller
 * (Argon2id for passwords, recovery answers and recovery codes; SHA-256 for
 * opaque session tokens). Nothing here ever returns a password hash except
 * the two credential lookups that exist only to verify it.
 */

export interface LoginAccountRow {
  id: string
  publicRef: string
  nickname: string
  tag: string
  nicknameLookup: string
  passwordHash: string
  role: UserRole
  status: AccountStatus
  avatarKey: string
}

/** Find the account for a complete handle (tag unique, nickname checked by caller). */
export async function findLoginAccountByTag(
  prisma: PrismaClient,
  tag: string,
): Promise<LoginAccountRow | null> {
  const user = await prisma.user.findUnique({
    where: { tag },
    select: {
      id: true,
      publicRef: true,
      nickname: true,
      tag: true,
      nicknameLookup: true,
      passwordHash: true,
      role: true,
      status: true,
      profile: { select: { avatarKey: true } },
    },
  })
  if (!user) return null
  return {
    id: user.id,
    publicRef: user.publicRef,
    nickname: user.nickname,
    tag: user.tag,
    nicknameLookup: user.nicknameLookup,
    passwordHash: user.passwordHash,
    role: user.role,
    status: user.status,
    avatarKey: user.profile?.avatarKey ?? 'av-01',
  }
}

// ---------------------------------------------------------------------------
// Member sessions
// ---------------------------------------------------------------------------

export interface SessionWithUser {
  id: string
  userId: string
  tokenHash: string
  expiresAt: Date
  revokedAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
  user: {
    publicRef: string
    nickname: string
    tag: string
    role: UserRole
    status: AccountStatus
    avatarKey: string
  }
}

export async function findSessionByTokenHash(
  prisma: PrismaClient,
  tokenHash: string,
): Promise<SessionWithUser | null> {
  const row = await prisma.session.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      tokenHash: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      createdAt: true,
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
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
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

export async function touchSession(
  prisma: PrismaClient,
  sessionId: string,
  at: Date,
): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { lastUsedAt: at },
  })
}

export async function revokeSessionById(
  prisma: PrismaClient,
  sessionId: string,
  reason: string,
  at: Date = new Date(),
): Promise<boolean> {
  const result = await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: at, revokedReason: reason.slice(0, 32) },
  })
  return result.count > 0
}

/** Revoke every live session of one account. Returns how many were revoked. */
export async function revokeAllUserSessions(
  prisma: PrismaClient,
  userId: string,
  reason: string,
  at: Date = new Date(),
): Promise<number> {
  try {
    const result = await prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: at, revokedReason: reason.slice(0, 32) },
    })
    return result.count
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Recovery verification inputs
// ---------------------------------------------------------------------------

export interface RecoveryAccountRow {
  id: string
  nicknameLookup: string
  /** Calendar date as YYYY-MM-DD (stored date-only). */
  dateOfBirth: string
  universityId: string | null
  universitySlug: string | null
  foodAnswerHash: string | null
  role: UserRole
  status: AccountStatus
}

export async function findRecoveryAccountByTag(
  prisma: PrismaClient,
  tag: string,
): Promise<RecoveryAccountRow | null> {
  const user = await prisma.user.findUnique({
    where: { tag },
    select: {
      id: true,
      nicknameLookup: true,
      dateOfBirth: true,
      universityId: true,
      university: { select: { slug: true } },
      foodAnswerHash: true,
      role: true,
      status: true,
    },
  })
  if (!user) return null
  return {
    id: user.id,
    nicknameLookup: user.nicknameLookup,
    dateOfBirth: user.dateOfBirth.toISOString().slice(0, 10),
    universityId: user.universityId,
    universitySlug: user.university?.slug ?? null,
    foodAnswerHash: user.foodAnswerHash,
    role: user.role,
    status: user.status,
  }
}

export async function listUnusedRecoveryCodes(
  prisma: PrismaClient,
  userId: string,
): Promise<Array<{ id: string; codeHash: string }>> {
  return prisma.recoveryCode.findMany({
    where: { userId, usedAt: null },
    select: { id: true, codeHash: true },
    orderBy: { createdAt: 'asc' },
  })
}

// ---------------------------------------------------------------------------
// Atomic password reset
// ---------------------------------------------------------------------------

export interface ResetPasswordInput {
  userId: string
  recoveryCodeId: string
  passwordHash: string
  now: Date
}

export interface ResetPasswordResult {
  revokedSessions: number
  invalidatedCodes: number
}

/**
 * Complete a password reset in one transaction:
 *  1. consume the recovery code (conditional on `usedAt IS NULL`, so two
 *     concurrent resets with the same code cannot both succeed);
 *  2. replace the password hash;
 *  3. revoke every live session of the account;
 *  4. invalidate every remaining unused recovery code so leaked old codes
 *     cannot be replayed (fresh codes are issued after reauthentication).
 */
export async function resetPasswordWithCode(
  prisma: PrismaClient,
  input: ResetPasswordInput,
): Promise<ResetPasswordResult> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const consumed = await tx.recoveryCode.updateMany({
          where: { id: input.recoveryCodeId, userId: input.userId, usedAt: null },
          data: { usedAt: input.now },
        })
        if (consumed.count !== 1) {
          throw new DbError('CONFLICT', 'Recovery code is no longer available')
        }
        await tx.user.update({
          where: { id: input.userId },
          data: { passwordHash: input.passwordHash },
        })
        const sessions = await tx.session.updateMany({
          where: { userId: input.userId, revokedAt: null },
          data: { revokedAt: input.now, revokedReason: 'password_reset' },
        })
        const remaining = await tx.recoveryCode.updateMany({
          where: { userId: input.userId, usedAt: null },
          data: { usedAt: input.now },
        })
        return { revokedSessions: sessions.count, invalidatedCodes: remaining.count + 1 }
      },
      { timeout: 15_000, maxWait: 5_000 },
    )
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Replace every recovery code of an account with a fresh hashed set. */
export async function replaceRecoveryCodes(
  prisma: PrismaClient,
  userId: string,
  codeHashes: readonly string[],
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.recoveryCode.deleteMany({ where: { userId } })
      await tx.recoveryCode.createMany({
        data: codeHashes.map((codeHash) => ({ userId, codeHash })),
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export async function getMemberPasswordHash(
  prisma: PrismaClient,
  userId: string,
): Promise<{ passwordHash: string; role: UserRole; status: AccountStatus } | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true, role: true, status: true },
  })
  return user
}
