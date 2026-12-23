import {
  accountTagSchema,
  appearancePatchSchema,
  avatarKeySchema,
  decodeCursor,
  dateOnlySchema,
  encodeCursor,
  initialAppearanceForGender,
  nicknameSchema,
  normalizeLookupKey,
  paginationQuerySchema,
  toMemberSummary,
  toPublicDetails,
  toPublicProfile,
  toSelfProfile,
  buildPage,
  type AccountStatus,
  type AppearancePatch,
  type Gender,
  type MemberSummary,
  type Page,
  type PaginationQuery,
  type PublicDetails,
  type PublicProfile,
  type SelfProfile,
} from '@getconnected/contracts'
import { DbError, rethrowDatabaseError } from '../errors.js'
import type { Prisma, PrismaClient } from '../generated/prisma/client.js'

/**
 * Account, profile, settings and session repository (P02.01, P02.02, P02.05, UI02).
 *
 * Every read that crosses the trust boundary goes through one of the DTO
 * projections in @getconnected/contracts; password hashes, dates of birth,
 * recovery codes, session hashes and settings never leave via the public or
 * summary projections.
 *
 * `Db` is either the root client or an interactive transaction client, so the
 * same functions compose inside `prisma.$transaction`.
 */
export type Db = PrismaClient | Prisma.TransactionClient

/** Flatten a user row with its profile into the member summary projection. */
export function memberSummaryOf(user: {
  publicRef: string
  nickname: string
  tag: string
  profile?: { avatarKey: string } | null
}): MemberSummary {
  return toMemberSummary({
    publicRef: user.publicRef,
    nickname: user.nickname,
    tag: user.tag,
    avatarKey: user.profile?.avatarKey ?? null,
  })
}

export interface CreateAccountInput {
  nickname: string
  tag: string
  passwordHash: string
  gender: Gender
  /** Date-only string YYYY-MM-DD. */
  dateOfBirth: string
  universityId?: string | null
  departmentId?: string | null
}

export interface AccountRef {
  id: string
  publicRef: string
}

/**
 * Create the account plus its one-to-one profile and settings rows in one
 * transaction. The initial effect collection follows the account gender while
 * the site theme stays independent (UI02).
 */
export async function createAccount(
  prisma: PrismaClient,
  input: CreateAccountInput,
): Promise<AccountRef> {
  const nickname = nicknameSchema.parse(input.nickname)
  const tag = accountTagSchema.parse(input.tag)
  const dateOfBirth = dateOnlySchema.parse(input.dateOfBirth)
  const appearance = initialAppearanceForGender(input.gender)

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          nickname,
          tag,
          nicknameLookup: normalizeLookupKey(nickname),
          passwordHash: input.passwordHash,
          gender: input.gender,
          dateOfBirth: new Date(`${dateOfBirth}T00:00:00.000Z`),
          universityId: input.universityId ?? null,
          departmentId: input.departmentId ?? null,
          profile: { create: {} },
          settings: {
            create: {
              theme: appearance.theme,
              profileCollection: appearance.profileCollection,
              effectsEnabled: appearance.effectsEnabled,
              reduceMotion: appearance.reduceMotion,
            },
          },
        },
        select: { id: true, publicRef: true },
      })
      return user
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Full account view for the signed-in owner only (never returned for another member). */
export async function getSelfProfile(prisma: Db, userId: string): Promise<SelfProfile | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      publicRef: true,
      nickname: true,
      tag: true,
      gender: true,
      dateOfBirth: true,
      status: true,
      universityId: true,
      departmentId: true,
      createdAt: true,
      profile: { select: { avatarKey: true, bio: true } },
      settings: {
        select: {
          theme: true,
          profileCollection: true,
          effectsEnabled: true,
          reduceMotion: true,
          ageVisibility: true,
          discoverable: true,
          showPresence: true,
          shareCommonInterests: true,
        },
      },
      deletionRequests: {
        where: { status: 'PENDING' },
        orderBy: { requestedAt: 'desc' },
        take: 1,
        select: { requestedAt: true },
      },
      university: { select: { slug: true, name: true, shortName: true } },
      department: { select: { slug: true, name: true, isCustom: true } },
      interests: { select: { interest: { select: { label: true } } } },
      hobbies: { select: { hobby: { select: { label: true } } } },
    },
  })
  if (!user) return null
  const settings = user.settings
  if (!settings) throw new DbError('NOT_FOUND', 'Account settings are missing')

  // Catalog majors borrow the shared subject abbreviation ("CSE"); custom
  // majors and missing subjects fall back to the stored department name.
  const subject =
    user.department && !user.department.isCustom
      ? await prisma.subject.findUnique({
          where: { slug: user.department.slug },
          select: { shortName: true },
        })
      : null

  return toSelfProfile({
    publicRef: user.publicRef,
    nickname: user.nickname,
    tag: user.tag,
    avatarKey: user.profile?.avatarKey ?? null,
    bio: user.profile?.bio ?? null,
    gender: user.gender,
    universityShortName: user.university?.shortName ?? null,
    departmentName: user.department?.name ?? null,
    interests: user.interests.map((row) => row.interest.label),
    profileCollection: settings.profileCollection,
    effectsEnabled: settings.effectsEnabled,
    // The caller is the signed-in owner reading their own profile.
    presence: user.status === 'ACTIVE' ? 'ONLINE' : 'OFFLINE',
    dateOfBirth: user.dateOfBirth.toISOString().slice(0, 10),
    status: user.status,
    universityId: user.universityId,
    departmentId: user.departmentId,
    academic: {
      university: user.university
        ? {
            slug: user.university.slug,
            name: user.university.name,
            shortName: user.university.shortName,
          }
        : null,
      department: user.department
        ? {
            slug: user.department.slug,
            name: user.department.name,
            shortName: subject?.shortName ?? user.department.name,
            isCustom: user.department.isCustom,
          }
        : null,
    },
    hobbies: user.hobbies.map((row) => row.hobby.label),
    joinedAt: user.createdAt,
    deletionRequestedAt: user.deletionRequests[0]?.requestedAt ?? null,
    settings: {
      theme: settings.theme,
      profileCollection: settings.profileCollection,
      effectsEnabled: settings.effectsEnabled,
      reduceMotion: settings.reduceMotion,
      ageVisibility: settings.ageVisibility,
      discoverable: settings.discoverable,
      showPresence: settings.showPresence,
      shareCommonInterests: settings.shareCommonInterests,
    },
  })
}

/** Compact public profile keyed by the opaque public reference (reference 14). */
export async function getPublicProfile(
  prisma: Db,
  publicRef: string,
): Promise<PublicProfile | null> {
  const user = await prisma.user.findUnique({
    where: { publicRef },
    select: {
      publicRef: true,
      nickname: true,
      tag: true,
      gender: true,
      status: true,
      profile: { select: { avatarKey: true, bio: true } },
      settings: { select: { profileCollection: true, effectsEnabled: true } },
      university: { select: { shortName: true } },
      department: { select: { name: true } },
      interests: { select: { interest: { select: { label: true } } } },
    },
  })
  if (!user || user.status === 'BANNED') return null

  return toPublicProfile({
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
  })
}

export interface PublicDetailsViewer {
  /** Internal id of the signed-in member viewer, if any. */
  viewerUserId?: string | null
  /** True for the single owner account (owner-only administration). */
  viewerIsOwnerAccount?: boolean
}

async function blockedEitherWay(prisma: Db, first: string, second: string): Promise<boolean> {
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: first, blockedId: second },
        { blockerId: second, blockedId: first },
      ],
    },
    select: { id: true },
  })
  return row !== null
}

async function friendIds(prisma: Db, userId: string): Promise<string[]> {
  const rows = await prisma.friendship.findMany({
    where: { OR: [{ userOneId: userId }, { userTwoId: userId }] },
    select: { userOneId: true, userTwoId: true },
  })
  return rows.map((row) => (row.userOneId === userId ? row.userTwoId : row.userOneId))
}

function ageFromDob(dateOfBirth: Date, now: Date): number {
  let age = now.getUTCFullYear() - dateOfBirth.getUTCFullYear()
  const monthDelta = now.getUTCMonth() - dateOfBirth.getUTCMonth()
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < dateOfBirth.getUTCDate())) age -= 1
  return age
}

/**
 * Authorized "More about" details (P08.02). Returns null when the viewer may
 * not see them: a hidden (non-discoverable) profile is visible only to its
 * owner and to the owner account, and blocks hide details in either direction.
 * The date of birth itself is never projected — only `age`, and only when the
 * member chose ageVisibility = SHOWN.
 */
export async function getPublicDetails(
  prisma: Db,
  publicRef: string,
  viewer: PublicDetailsViewer = {},
  now: Date = new Date(),
): Promise<PublicDetails | null> {
  const user = await prisma.user.findUnique({
    where: { publicRef },
    select: {
      id: true,
      publicRef: true,
      dateOfBirth: true,
      createdAt: true,
      profile: { select: { avatarKey: true } },
      settings: {
        select: {
          ageVisibility: true,
          discoverable: true,
          shareCommonInterests: true,
        },
      },
      university: { select: { slug: true, name: true, shortName: true, type: true, city: true } },
      department: { select: { name: true, isCustom: true } },
      interests: { select: { interest: { select: { label: true } } } },
      hobbies: { select: { hobby: { select: { label: true } } } },
    },
  })
  if (!user) return null

  const viewerUserId = viewer.viewerUserId ?? null
  const isSelf = viewerUserId !== null && viewerUserId === user.id
  const ownerAccount = viewer.viewerIsOwnerAccount === true
  const discoverable = user.settings?.discoverable ?? true
  const blocked =
    viewerUserId !== null && !isSelf ? await blockedEitherWay(prisma, viewerUserId, user.id) : false
  const authorized = isSelf || ownerAccount || (discoverable && viewerUserId !== null && !blocked)
  if (!authorized) return null

  const [targetFriends, viewerFriends, connector, gamesPlayed, wins] = await Promise.all([
    friendIds(prisma, user.id),
    viewerUserId !== null && !isSelf ? friendIds(prisma, viewerUserId) : Promise.resolve(null),
    prisma.friendship.count({ where: { OR: [{ userOneId: user.id }, { userTwoId: user.id }] } }),
    prisma.matchHistory.count({ where: { userId: user.id } }),
    prisma.matchHistory.count({ where: { userId: user.id, outcome: 'WIN' } }),
  ])

  let mutualFriends: number | null = null
  let mutualFriendAvatars: string[] = []
  if (viewerFriends !== null) {
    const viewerSet = new Set(viewerFriends)
    const mutualIds = targetFriends.filter((id) => viewerSet.has(id))
    mutualFriends = mutualIds.length
    // Phone profile row (Phase 09): up to three real mutual friends, projected
    // as allowlisted avatar keys only - never names, handles or account ids.
    if (mutualIds.length > 0) {
      const sample = mutualIds.slice(0, 3)
      const rows = await prisma.user.findMany({
        where: { id: { in: sample }, status: 'ACTIVE' },
        select: { id: true, profile: { select: { avatarKey: true } } },
      })
      const avatarById = new Map(rows.map((row) => [row.id, row.profile?.avatarKey ?? null]))
      mutualFriendAvatars = sample
        .filter((id) => avatarById.has(id))
        .map((id) => avatarById.get(id))
        .filter((key): key is NonNullable<typeof key> => key !== null && key !== undefined)
    }
  }

  // Common interests (Phase 08): only when the owner shares them and the
  // viewer is another signed-in member. The owner viewing herself gets null.
  let commonInterests: string[] | null = null
  if (
    viewerUserId !== null &&
    !isSelf &&
    (user.settings?.shareCommonInterests ?? true) &&
    user.interests.length > 0
  ) {
    const viewerInterests = await prisma.userInterest.findMany({
      where: { userId: viewerUserId },
      select: { interest: { select: { label: true } } },
    })
    const viewerLabels = new Set(viewerInterests.map((row) => row.interest.label))
    commonInterests = user.interests
      .map((row) => row.interest.label)
      .filter((label) => viewerLabels.has(label))
  }

  const ageVisibility = user.settings?.ageVisibility ?? 'HIDDEN'
  return toPublicDetails({
    publicRef: user.publicRef,
    academic: {
      university: user.university
        ? {
            slug: user.university.slug,
            name: user.university.name,
            shortName: user.university.shortName,
            type: user.university.type,
            city: user.university.city,
          }
        : null,
      department: user.department
        ? { name: user.department.name, isCustom: user.department.isCustom }
        : null,
    },
    age: ageVisibility === 'SHOWN' ? ageFromDob(user.dateOfBirth, now) : null,
    hobbies: user.hobbies.map((row) => row.hobby.label),
    joinedAt: user.createdAt,
    connections: connector,
    mutualFriends,
    mutualFriendAvatars,
    gamesPlayed,
    wins,
    commonInterests,
  })
}

/**
 * Update the independent appearance preferences (UI02). Theme, collection,
 * effects and motion may be changed in any combination; unknown keys and
 * presentation-only flags (hover, previews) are rejected by the strict schema.
 */
export async function updateAppearance(
  prisma: Db,
  userId: string,
  patch: AppearancePatch,
): Promise<SelfProfile['settings']> {
  const parsed = appearancePatchSchema.parse(patch)
  const settings = await prisma.settings.update({
    where: { userId },
    data: parsed,
    select: {
      theme: true,
      profileCollection: true,
      effectsEnabled: true,
      reduceMotion: true,
      ageVisibility: true,
      discoverable: true,
      showPresence: true,
      shareCommonInterests: true,
    },
  })
  return settings
}

/** Store an opaque, allowlisted avatar key (never a URL or file path). */
export async function setAvatar(prisma: Db, userId: string, avatarKey: string): Promise<string> {
  const key = avatarKeySchema.parse(avatarKey)
  const profile = await prisma.profile.update({
    where: { userId },
    data: { avatarKey: key },
    select: { avatarKey: true },
  })
  return profile.avatarKey
}

/**
 * Make `userId` the one owner account. The unique `owner_slot` column (TRUE
 * only on the owner row) plus a check constraint guarantee at most one owner
 * at the database level; this transaction clears the previous owner first.
 */
export async function setOwnerAccount(prisma: PrismaClient, userId: string): Promise<AccountRef> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { role: 'OWNER', NOT: { id: userId } },
        data: { role: 'MEMBER', ownerSlot: null },
      })
      return await tx.user.update({
        where: { id: userId },
        data: { role: 'OWNER', ownerSlot: true },
        select: { id: true, publicRef: true },
      })
    })
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/** Look up an account by its exact `nickname#TAG` handle. */
export async function findAccountByHandle(
  prisma: Db,
  nickname: string,
  tag: string,
): Promise<(MemberSummary & { status: AccountStatus }) | null> {
  const user = await prisma.user.findUnique({
    where: { tag: accountTagSchema.parse(tag) },
    select: {
      publicRef: true,
      nickname: true,
      tag: true,
      status: true,
      nicknameLookup: true,
      profile: { select: { avatarKey: true } },
    },
  })
  if (!user) return null
  if (user.nicknameLookup !== normalizeLookupKey(nickname)) return null
  return { ...memberSummaryOf(user), status: user.status }
}

/** Search active accounts by normalized nickname (uses the nickname_lookup index). */
export async function searchAccountsByNickname(
  prisma: Db,
  nickname: string,
  query: Partial<PaginationQuery> = {},
): Promise<Page<MemberSummary>> {
  const { limit, cursor } = paginationQuerySchema.parse(query)
  let afterId: string | null = null
  if (cursor) {
    const decoded = decodeCursor(cursor)
    if (!decoded || decoded.key.length !== 1)
      throw new DbError('CONFLICT', 'Invalid pagination cursor')
    afterId = decoded.key[0] ?? null
  }
  const rows = await prisma.user.findMany({
    where: {
      nicknameLookup: normalizeLookupKey(nickname),
      status: 'ACTIVE',
      ...(afterId ? { id: { gt: afterId } } : {}),
    },
    orderBy: { id: 'asc' },
    take: limit + 1,
    select: {
      id: true,
      publicRef: true,
      nickname: true,
      tag: true,
      profile: { select: { avatarKey: true } },
    },
  })
  const page = buildPage(rows, limit, (row) => encodeCursor([row.id], 'asc'))
  return { items: page.items.map((row) => memberSummaryOf(row)), nextCursor: page.nextCursor }
}

// ---------------------------------------------------------------------------
// Sessions and recovery codes
// ---------------------------------------------------------------------------

export interface CreateSessionInput {
  userId: string
  tokenHash: string
  expiresAt: Date
  userAgentLabel?: string | null
  locationLabel?: string | null
  ipHash?: string | null
}

export async function createSession(
  prisma: Db,
  input: CreateSessionInput,
): Promise<{ id: string }> {
  try {
    const session = await prisma.session.create({
      data: {
        userId: input.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        userAgentLabel: input.userAgentLabel ?? null,
        locationLabel: input.locationLabel ?? null,
        ipHash: input.ipHash ?? null,
      },
      select: { id: true },
    })
    return session
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

/**
 * Rotate a session token. The update is conditional on the previous hash still
 * being current, so two concurrent rotations cannot both succeed.
 */
export async function rotateSession(
  prisma: Db,
  sessionId: string,
  currentTokenHash: string,
  nextTokenHash: string,
  nextExpiresAt: Date,
): Promise<void> {
  try {
    const result = await prisma.session.updateMany({
      where: { id: sessionId, tokenHash: currentTokenHash, revokedAt: null },
      data: { tokenHash: nextTokenHash, expiresAt: nextExpiresAt, lastUsedAt: new Date() },
    })
    if (result.count !== 1)
      throw new DbError('CONFLICT', 'Session token was already rotated or revoked')
  } catch (error) {
    rethrowDatabaseError(error)
  }
}

export async function revokeSession(prisma: Db, sessionId: string, reason: string): Promise<void> {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason.slice(0, 32) },
  })
}
