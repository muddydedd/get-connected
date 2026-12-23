import {
  RECOVERY_QUESTION,
  dashboardResponseSchema,
  describeSessionDevice,
  hobbyCatalogSlug,
  interestsUpdateRequestSchema,
  isPublicRef,
  normalizeHandle,
  normalizeLookupKey,
  privacyPatchSchema,
  profileOptionsSchema,
  profileUpdateRequestSchema,
  profileViewSchema,
  securityResponseSchema,
  canonicalPairKey,
  toCatalogSlug,
  toEntitledPublicProfile,
  toMemberSummary,
  type DashboardResponse,
  type DeletionRequest,
  type PrivacyPatch,
  type ProfileEntitlement,
  type ProfileOptions,
  type ProfileRelationship,
  type ProfileUpdateRequest,
  type ProfileView,
  type SecurityResponse,
  type SelfProfile,
  type SelfSettings,
  type SessionSummary,
} from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { PrismaClient } from '../generated/prisma/client.js'
import { getPublicDetails, getSelfProfile, type Db, type PublicDetailsViewer } from './accounts.js'

/**
 * Profile, account-settings and dashboard repository (Phase 08).
 *
 * Every mutation is scoped by the member id resolved from the server session
 * (never from a request body or route parameter), validates its payload with
 * the strict shared schema and returns a freshly projected DTO. Ownership of
 * a session row is checked before it can be revoked.
 */

async function requireSelf(prisma: Db, userId: string): Promise<SelfProfile> {
  const profile = await getSelfProfile(prisma, userId)
  if (!profile) throw new DbError('NOT_FOUND', 'Account not found')
  return profile
}

// ---------------------------------------------------------------------------
// Profile lookup by opaque reference or URL-encoded full handle
// ---------------------------------------------------------------------------

export interface ResolvedProfileRef {
  id: string
  publicRef: string
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Resolve the `[id]` route segment: an opaque public UUID reference, or a
 * URL-encoded (or plain) complete `Nickname#TAG` handle matched
 * case-insensitively. Nicknames may change, so a stale handle simply misses.
 */
export async function resolveProfileRef(
  prisma: Db,
  ref: string,
): Promise<ResolvedProfileRef | null> {
  const raw = ref.trim()
  if (raw.length === 0 || raw.length > 96) return null
  if (isPublicRef(raw)) {
    const user = await prisma.user.findUnique({
      where: { publicRef: raw.toLowerCase() },
      select: { id: true, publicRef: true },
    })
    return user
  }
  const parsed = normalizeHandle(safeDecode(raw))
  if (!parsed) return null
  const user = await prisma.user.findUnique({
    where: { tag: parsed.tag },
    select: { id: true, publicRef: true, nicknameLookup: true },
  })
  if (!user || user.nicknameLookup !== parsed.lookup) return null
  return { id: user.id, publicRef: user.publicRef }
}

export interface ProfileViewer extends PublicDetailsViewer {
  /** True when the target member currently holds a live presence lease. */
  isOnline?: (userId: string) => Promise<boolean>
  /**
   * Entitlement of the viewer to the exclusive profile presentation
   * (P09.01). Defaults to `FULL` for signed-in member viewers; a `BASIC`
   * viewer receives the basic profile (no collection, effects off).
   */
  entitlement?: ProfileEntitlement
}

/** Relationship of the viewer to the profile owner, from real graph rows. */
async function relationshipFor(
  prisma: Db,
  viewerUserId: string | null,
  targetUserId: string,
  isSelf: boolean,
): Promise<ProfileRelationship> {
  if (isSelf) return 'SELF'
  if (viewerUserId === null) return 'NONE'
  const pairKey = canonicalPairKey(viewerUserId, targetUserId)
  const [friendship, pending] = await Promise.all([
    prisma.friendship.findFirst({
      where: { pairKey },
      select: { id: true },
    }),
    prisma.friendRequest.findFirst({
      where: { pendingKey: pairKey },
      select: { senderId: true },
    }),
  ])
  if (friendship) return 'FRIENDS'
  if (pending) return pending.senderId === viewerUserId ? 'REQUEST_SENT' : 'REQUEST_RECEIVED'
  return 'NONE'
}

/**
 * Compact profile plus authorized "More about" details (P08.01, P08.02).
 * Returns null when the profile does not exist, is banned (for other
 * viewers), is not discoverable for this viewer, or a block exists in either
 * direction. Presence is omitted (null) when the member switched it off.
 */
export async function getProfileView(
  prisma: Db,
  ref: string,
  viewer: ProfileViewer = {},
  now: Date = new Date(),
): Promise<ProfileView | null> {
  const target = await resolveProfileRef(prisma, ref)
  if (!target) return null

  const user = await prisma.user.findUnique({
    where: { id: target.id },
    select: {
      id: true,
      publicRef: true,
      nickname: true,
      tag: true,
      gender: true,
      status: true,
      profile: { select: { avatarKey: true, bio: true } },
      settings: {
        select: {
          profileCollection: true,
          effectsEnabled: true,
          discoverable: true,
          showPresence: true,
        },
      },
      university: { select: { shortName: true } },
      department: { select: { name: true } },
      interests: { select: { interest: { select: { label: true } } } },
    },
  })
  if (!user) return null

  const viewerUserId = viewer.viewerUserId ?? null
  const isSelf = viewerUserId !== null && viewerUserId === user.id
  const ownerAccount = viewer.viewerIsOwnerAccount === true
  if (user.status === 'BANNED' && !isSelf && !ownerAccount) return null

  const discoverable = user.settings?.discoverable ?? true
  let blocked = false
  if (viewerUserId !== null && !isSelf) {
    const row = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: viewerUserId, blockedId: user.id },
          { blockerId: user.id, blockedId: viewerUserId },
        ],
      },
      select: { id: true },
    })
    blocked = row !== null
  }
  if (!isSelf && !ownerAccount && (!discoverable || blocked)) return null

  const showPresence = user.settings?.showPresence ?? true
  let presence: 'ONLINE' | 'OFFLINE' | null = null
  if (showPresence && viewer.isOnline) {
    presence = (await viewer.isOnline(user.id)) ? 'ONLINE' : 'OFFLINE'
  } else if (showPresence && isSelf) {
    presence = 'ONLINE'
  }

  // Server-side entitlement (P09.01): only FULL viewers receive the member's
  // exclusive collection and effect preference; a BASIC projection withholds
  // both even if a future surface reaches this function without a member.
  const entitlement: ProfileEntitlement =
    viewer.entitlement ?? (viewerUserId !== null ? 'FULL' : 'BASIC')
  const profile = toEntitledPublicProfile(entitlement, {
    publicRef: user.publicRef,
    nickname: user.nickname,
    tag: user.tag,
    avatarKey: user.profile?.avatarKey ?? null,
    bio: user.profile?.bio ?? null,
    gender: user.gender,
    universityShortName: user.university?.shortName ?? null,
    departmentName: user.department?.name ?? null,
    interests: user.interests.map((row) => row.interest.label),
    profileCollection: user.settings?.profileCollection ?? 'CRIMSON_SAMURAI',
    effectsEnabled: user.settings?.effectsEnabled ?? true,
    presence,
  })

  const details = await getPublicDetails(
    prisma,
    user.publicRef,
    { viewerUserId, viewerIsOwnerAccount: ownerAccount },
    now,
  )

  const relationship = await relationshipFor(prisma, viewerUserId, user.id, isSelf)

  // Phase 10: the pending incoming request lets "Respond to request" on the
  // public profile accept through the same endpoint as the Requests tab.
  let incomingRequestId: string | null = null
  if (relationship === 'REQUEST_RECEIVED' && viewerUserId !== null) {
    const pending = await prisma.friendRequest.findFirst({
      where: { senderId: user.id, receiverId: viewerUserId, status: 'PENDING' },
      select: { id: true },
    })
    incomingRequestId = pending?.id ?? null
  }

  return profileViewSchema.parse({
    profile,
    details,
    isSelf,
    detailsVisible: details !== null,
    relationship,
    incomingRequestId,
  })
}

// ---------------------------------------------------------------------------
// Profile edits
// ---------------------------------------------------------------------------

/** PATCH /api/profile — nickname, bio, academic information and gender; never the tag. */
export async function updateProfile(
  prisma: PrismaClient,
  userId: string,
  input: ProfileUpdateRequest,
): Promise<SelfProfile> {
  const parsed = profileUpdateRequestSchema.parse(input)
  try {
    return await prisma.$transaction(async (tx) => {
      const university = await tx.university.findFirst({
        where: { slug: parsed.universitySlug, isActive: true },
        select: { id: true },
      })
      if (!university) throw new DbError('CHECK_VIOLATION', 'Select a valid university')

      let departmentId: string
      if (parsed.major.kind === 'catalog') {
        const subject = await tx.subject.findFirst({
          where: { slug: parsed.major.slug, isActive: true },
          select: { slug: true, name: true },
        })
        if (!subject) throw new DbError('CHECK_VIOLATION', 'Select a valid department or major')
        const department = await tx.department.upsert({
          where: { universityId_slug: { universityId: university.id, slug: subject.slug } },
          create: {
            universityId: university.id,
            slug: subject.slug,
            name: subject.name,
            isCustom: false,
          },
          update: {},
          select: { id: true },
        })
        departmentId = department.id
      } else {
        const name = parsed.major.name.replace(/\s+/gu, ' ').trim()
        const slug = toCatalogSlug(name, 96)
        if (!slug) throw new DbError('CHECK_VIOLATION', 'Major name is not valid')
        const department = await tx.department.upsert({
          where: { universityId_slug: { universityId: university.id, slug } },
          create: { universityId: university.id, slug, name, isCustom: true },
          update: {},
          select: { id: true },
        })
        departmentId = department.id
      }

      await tx.user.update({
        where: { id: userId },
        data: {
          nickname: parsed.nickname,
          nicknameLookup: normalizeLookupKey(parsed.nickname),
          gender: parsed.gender,
          universityId: university.id,
          departmentId,
          profile: {
            upsert: {
              create: { bio: parsed.bio },
              update: { bio: parsed.bio },
            },
          },
        },
      })
      return requireSelf(tx, userId)
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** PUT /api/profile/interests — replaces interests and hobbies as the matching source of truth. */
export async function updateInterests(
  prisma: PrismaClient,
  userId: string,
  input: unknown,
): Promise<SelfProfile> {
  const parsed = interestsUpdateRequestSchema.parse(input)
  try {
    return await prisma.$transaction(async (tx) => {
      const interests =
        parsed.interests.length === 0
          ? []
          : await tx.interest.findMany({
              where: { slug: { in: parsed.interests }, isActive: true },
              select: { id: true, slug: true },
            })
      if (interests.length !== parsed.interests.length) {
        throw new DbError('CHECK_VIOLATION', 'Select valid interests')
      }

      const hobbyIds: string[] = []
      for (const hobby of parsed.hobbies) {
        const slug = hobbyCatalogSlug(hobby.tag)
        if (!slug) continue
        const row = await tx.hobby.upsert({
          where: { slug },
          create: { slug, label: hobby.tag, isSuggested: false },
          update: {},
          select: { id: true },
        })
        hobbyIds.push(row.id)
      }

      await tx.userInterest.deleteMany({ where: { userId } })
      await tx.userHobby.deleteMany({ where: { userId } })
      if (interests.length > 0) {
        await tx.userInterest.createMany({
          data: interests.map((interest) => ({ userId, interestId: interest.id })),
        })
      }
      if (hobbyIds.length > 0) {
        await tx.userHobby.createMany({
          data: hobbyIds.map((hobbyId) => ({ userId, hobbyId })),
        })
      }
      return requireSelf(tx, userId)
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** GET /api/profile/options — interest chips and hobby suggestions ranked by real usage. */
export async function listProfileOptions(prisma: Db): Promise<ProfileOptions> {
  const [interests, hobbies] = await Promise.all([
    prisma.interest.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
      select: { slug: true, label: true },
    }),
    prisma.hobby.findMany({
      where: { isSuggested: true },
      orderBy: [{ users: { _count: 'desc' } }, { label: 'asc' }],
      take: 16,
      select: { slug: true, label: true },
    }),
  ])
  return profileOptionsSchema.parse({
    interests,
    popularHobbies: hobbies.map((hobby) => ({
      slug: hobby.slug,
      label: hobby.label,
      tag: hobby.label.startsWith('#') ? hobby.label : `#${hobby.label}`,
    })),
  })
}

// ---------------------------------------------------------------------------
// Privacy and appearance
// ---------------------------------------------------------------------------

const SETTINGS_SELECT = {
  theme: true,
  profileCollection: true,
  effectsEnabled: true,
  reduceMotion: true,
  ageVisibility: true,
  discoverable: true,
  showPresence: true,
  shareCommonInterests: true,
} as const

/** PATCH /api/settings/privacy — age visibility, discovery, presence and common interests. */
export async function updatePrivacy(
  prisma: Db,
  userId: string,
  patch: PrivacyPatch,
): Promise<SelfSettings> {
  const parsed = privacyPatchSchema.parse(patch)
  try {
    return await prisma.settings.update({
      where: { userId },
      data: parsed,
      select: SETTINGS_SELECT,
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Sessions, password, recovery answer and date of birth
// ---------------------------------------------------------------------------

export type RevokeOutcome = 'revoked' | 'not_found' | 'current'

export async function listActiveSessions(
  prisma: Db,
  userId: string,
  currentSessionId: string | null,
  now: Date = new Date(),
): Promise<SessionSummary[]> {
  const rows = await prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      userAgentLabel: true,
      locationLabel: true,
      createdAt: true,
      lastUsedAt: true,
      expiresAt: true,
    },
  })
  return rows
    .map((row) => ({
      id: row.id,
      deviceLabel: describeSessionDevice(row.userAgentLabel),
      locationLabel: row.locationLabel ?? null,
      isCurrent: currentSessionId !== null && row.id === currentSessionId,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      expiresAt: row.expiresAt.toISOString(),
    }))
    .sort(
      (a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.createdAt.localeCompare(a.createdAt),
    )
}

/** Revoke every live session of the member except the one making the request. */
export async function revokeOtherSessions(
  prisma: PrismaClient,
  userId: string,
  currentSessionId: string | null,
  now: Date,
): Promise<number> {
  try {
    const result = await prisma.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(currentSessionId ? { NOT: { id: currentSessionId } } : {}),
      },
      data: { revokedAt: now, revokedReason: 'revoked_other' },
    })
    return result.count
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Revoke one session owned by the member. The current session must use logout. */
export async function revokeOwnedSession(
  prisma: PrismaClient,
  userId: string,
  sessionId: string,
  currentSessionId: string | null,
  now: Date,
): Promise<RevokeOutcome> {
  const row = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { id: true, userId: true, revokedAt: true },
  })
  if (!row || row.userId !== userId || row.revokedAt !== null) return 'not_found'
  if (currentSessionId !== null && row.id === currentSessionId) return 'current'
  try {
    await prisma.session.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: now, revokedReason: 'revoked_by_member' },
    })
    return 'revoked'
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** GET /api/settings/security — password/answer/code summary plus the live session list. */
export async function getSecuritySummary(
  prisma: PrismaClient,
  userId: string,
  currentSessionId: string | null,
  now: Date = new Date(),
): Promise<SecurityResponse> {
  const [user, unusedRecoveryCodes, sessions] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { passwordChangedAt: true, foodAnswerHash: true },
    }),
    prisma.recoveryCode.count({ where: { userId, usedAt: null } }),
    listActiveSessions(prisma, userId, currentSessionId, now),
  ])
  if (!user) throw new DbError('NOT_FOUND', 'Account not found')
  return securityResponseSchema.parse({
    security: {
      passwordChangedAt: user.passwordChangedAt ? user.passwordChangedAt.toISOString() : null,
      recoveryQuestion: RECOVERY_QUESTION,
      hasRecoveryAnswer: user.foodAnswerHash !== null,
      unusedRecoveryCodes,
    },
    sessions,
  })
}

/**
 * Set a new password hash and revoke every other session of the account in
 * one transaction. The current session stays valid.
 */
export async function changePassword(
  prisma: PrismaClient,
  userId: string,
  passwordHash: string,
  now: Date,
  currentSessionId: string | null,
): Promise<{ revokedOtherSessions: number; passwordChangedAt: Date }> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { passwordHash, passwordChangedAt: now },
      })
      const revoked = await tx.session.updateMany({
        where: {
          userId,
          revokedAt: null,
          ...(currentSessionId ? { NOT: { id: currentSessionId } } : {}),
        },
        data: { revokedAt: now, revokedReason: 'password_change' },
      })
      return { revokedOtherSessions: revoked.count, passwordChangedAt: now }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Replace the Argon2id hash of the normalised recovery answer. */
export async function setRecoveryAnswerHash(
  prisma: PrismaClient,
  userId: string,
  foodAnswerHash: string,
): Promise<void> {
  try {
    await prisma.user.update({ where: { id: userId }, data: { foodAnswerHash } })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Change the date of birth (reauth happens in the route, validation in the caller). */
export async function setDateOfBirth(
  prisma: PrismaClient,
  userId: string,
  dateOfBirth: string,
): Promise<SelfProfile> {
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { dateOfBirth: new Date(`${dateOfBirth}T00:00:00.000Z`) },
    })
    return requireSelf(prisma, userId)
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Account deletion request (staged in Phase 08; removal runs in Phase 22)
// ---------------------------------------------------------------------------

export async function getPendingDeletionRequest(
  prisma: Db,
  userId: string,
): Promise<DeletionRequest | null> {
  const row = await prisma.accountDeletionRequest.findFirst({
    where: { userId, status: 'PENDING' },
    orderBy: { requestedAt: 'desc' },
    select: { requestedAt: true },
  })
  return row ? { status: 'PENDING', requestedAt: row.requestedAt.toISOString() } : null
}

/** Record a deletion request. Idempotent: an existing pending request is returned as is. */
export async function createDeletionRequest(
  prisma: PrismaClient,
  userId: string,
  reason: string | undefined,
  now: Date,
): Promise<DeletionRequest> {
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.accountDeletionRequest.findFirst({
        where: { userId, status: 'PENDING' },
        orderBy: { requestedAt: 'desc' },
        select: { requestedAt: true },
      })
      if (existing)
        return { status: 'PENDING' as const, requestedAt: existing.requestedAt.toISOString() }
      const created = await tx.accountDeletionRequest.create({
        data: { userId, reason: reason ?? null, requestedAt: now },
        select: { requestedAt: true },
      })
      return { status: 'PENDING' as const, requestedAt: created.requestedAt.toISOString() }
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Withdraw a pending deletion request. Returns how many requests were withdrawn. */
export async function withdrawDeletionRequest(
  prisma: PrismaClient,
  userId: string,
  now: Date,
): Promise<number> {
  try {
    const result = await prisma.accountDeletionRequest.updateMany({
      where: { userId, status: 'PENDING' },
      data: { status: 'WITHDRAWN', resolvedAt: now },
    })
    return result.count
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

// ---------------------------------------------------------------------------
// Dashboard (reference 13)
// ---------------------------------------------------------------------------

/**
 * Signed-in home: own profile, friends count and up to three real recent chats.
 * `isOnline` reports whether a chat partner currently holds a live session;
 * when it is omitted (or the partner switched presence sharing off) the chat
 * row carries `presence: null` instead of an invented dot.
 */
export async function getDashboard(
  prisma: Db,
  userId: string,
  isOnline?: (userId: string) => Promise<boolean>,
): Promise<DashboardResponse> {
  const [profile, friends, conversations] = await Promise.all([
    requireSelf(prisma, userId),
    prisma.friendship.count({ where: { OR: [{ userOneId: userId }, { userTwoId: userId }] } }),
    prisma.conversation.findMany({
      where: {
        kind: 'DIRECT',
        OR: [{ userOneId: userId }, { userTwoId: userId }],
        messages: { some: {} },
      },
      orderBy: { updatedAt: 'desc' },
      take: 6,
      select: {
        publicRef: true,
        userOneId: true,
        userTwoId: true,
        messages: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { body: true, createdAt: true, senderId: true },
        },
      },
    }),
  ])

  const otherIds = conversations
    .map((row) => (row.userOneId === userId ? row.userTwoId : row.userOneId))
    .filter((id): id is string => typeof id === 'string')
  const others =
    otherIds.length === 0
      ? []
      : await prisma.user.findMany({
          where: { id: { in: otherIds }, status: { not: 'BANNED' } },
          select: {
            id: true,
            publicRef: true,
            nickname: true,
            tag: true,
            profile: { select: { avatarKey: true } },
            university: { select: { shortName: true } },
            settings: { select: { showPresence: true } },
          },
        })
  const otherById = new Map(others.map((row) => [row.id, row]))
  const presenceById = new Map<string, 'ONLINE' | 'OFFLINE' | null>()
  for (const other of others) {
    const shares = other.settings?.showPresence ?? true
    presenceById.set(
      other.id,
      shares && isOnline ? ((await isOnline(other.id)) ? 'ONLINE' : 'OFFLINE') : null,
    )
  }

  const recentChats = []
  for (const row of conversations) {
    const otherId = row.userOneId === userId ? row.userTwoId : row.userOneId
    const other = otherId ? otherById.get(otherId) : undefined
    const last = row.messages[0]
    if (!other || !last) continue
    const body = last.body.length > 200 ? `${last.body.slice(0, 199)}…` : last.body
    recentChats.push({
      conversationRef: row.publicRef,
      other: {
        ...toMemberSummary({
          publicRef: other.publicRef,
          nickname: other.nickname,
          tag: other.tag,
          avatarKey: other.profile?.avatarKey ?? null,
        }),
        universityShortName: other.university?.shortName ?? null,
        presence: presenceById.get(other.id) ?? null,
      },
      preview: body,
      lastMessageAt: last.createdAt.toISOString(),
    })
    if (recentChats.length >= 3) break
  }

  return dashboardResponseSchema.parse({ profile, recentChats, stats: { friends } })
}
