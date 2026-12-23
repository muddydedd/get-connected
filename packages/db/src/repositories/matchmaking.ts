import { ageGroupFor, calendarDateOf, type AgeGroup } from '@getconnected/contracts'
import type { PrismaClient } from '../generated/prisma/client.js'
import type { Db } from './accounts.js'

/**
 * Matchmaking repository (Phase 12, P12.03-P12.05).
 *
 * Read-only inputs for the matchmaking service plus the few durable checks
 * made before a match commits. Everything live (queues, reservations, rooms,
 * recent partners) stays in live state; this repository only answers:
 *   - which normalized interest / hobby slug sets a member has;
 *   - whether a member is in the eligible pool right now (ACTIVE,
 *     discoverable, no active sanction);
 *   - which pairs of members have a block in either direction;
 *   - the safe display fields of room members (publicRef, nickname, avatarKey).
 */

export interface MatchProfileRow {
  readonly userId: string
  readonly publicRef: string
  readonly nickname: string
  readonly avatarKey: string
  /** Four-character public tag (`Nadia#Y82A`), shown in the room member list (Phase 14). */
  readonly tag: string
  /** Shorthand `'M' | 'F'` for the compact room label (`BRACU · F`). */
  readonly gender: 'M' | 'F'
  /** University shorthand (`BRACU`) or null when the member has not chosen one. */
  readonly universityShort: string | null
  /** Department / major name or null. */
  readonly departmentName: string | null
  /** Whether the member shares online presence with others (Phase 08 setting). */
  readonly showPresence: boolean
  readonly status: 'ACTIVE' | 'SUSPENDED' | 'BANNED'
  readonly discoverable: boolean
  /** True while an unlifted, started, unexpired penalty applies to the account. */
  readonly sanctioned: boolean
  /**
   * Matching pool by age at load time (Phase 22, P22.02): `minor` below 18,
   * `adult` from 18. Kept apart unless mixing is approved.
   */
  readonly ageGroup: AgeGroup
  /** Normalized, de-duplicated interest slugs. */
  readonly interests: readonly string[]
  /** Normalized, de-duplicated hobby slugs. */
  readonly hobbies: readonly string[]
}

export interface EligibilityResult {
  readonly eligible: boolean
  readonly reason: 'ACCOUNT_INACTIVE' | 'NOT_DISCOVERABLE' | 'SANCTIONED' | null
}

/** Order-independent key for a pair of member ids (used for block lookups). */
export function memberPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

function normalizeSlugs(values: readonly (string | null | undefined)[]): string[] {
  const set = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const slug = value.trim().toLowerCase()
    if (slug.length > 0) set.add(slug)
  }
  return [...set].sort()
}

/**
 * Loads matchmaking inputs for the given members in one query. Members that do
 * not exist are simply absent from the returned map.
 */
export async function loadMatchProfiles(
  prisma: Db | PrismaClient,
  userIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, MatchProfileRow>> {
  const ids = [...new Set(userIds)]
  const result = new Map<string, MatchProfileRow>()
  if (ids.length === 0) return result

  const users = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      publicRef: true,
      nickname: true,
      tag: true,
      gender: true,
      status: true,
      dateOfBirth: true,
      profile: { select: { avatarKey: true } },
      university: { select: { shortName: true } },
      department: { select: { name: true } },
      settings: { select: { discoverable: true, showPresence: true } },
      interests: { select: { interest: { select: { slug: true } } } },
      hobbies: { select: { hobby: { select: { slug: true } } } },
    },
  })
  const sanctions = await prisma.penalty.findMany({
    where: {
      userId: { in: ids },
      liftedAt: null,
      startsAt: { lte: now },
      expiresAt: { gt: now },
    },
    select: { userId: true },
  })
  const sanctioned = new Set(sanctions.map((row) => row.userId).filter((id): id is string => !!id))

  for (const user of users) {
    result.set(user.id, {
      userId: user.id,
      publicRef: user.publicRef,
      nickname: user.nickname,
      avatarKey: user.profile?.avatarKey ?? 'av-01',
      tag: user.tag,
      gender: user.gender === 'FEMALE' ? 'F' : 'M',
      universityShort: user.university?.shortName ?? null,
      departmentName: user.department?.name ?? null,
      showPresence: user.settings?.showPresence ?? true,
      status: user.status,
      discoverable: user.settings?.discoverable ?? true,
      sanctioned: sanctioned.has(user.id),
      ageGroup: ageGroupFor(user.dateOfBirth ? calendarDateOf(user.dateOfBirth) : null, now),
      interests: normalizeSlugs(user.interests.map((row) => row.interest.slug)),
      hobbies: normalizeSlugs(user.hobbies.map((row) => row.hobby.slug)),
    })
  }
  return result
}

/** Eligibility of one member for the matchmaking pool at `now`. */
export async function checkMemberEligible(
  prisma: Db | PrismaClient,
  userId: string,
  now: Date = new Date(),
): Promise<EligibilityResult> {
  const profiles = await loadMatchProfiles(prisma, [userId], now)
  const profile = profiles.get(userId)
  if (!profile || profile.status !== 'ACTIVE') {
    return { eligible: false, reason: 'ACCOUNT_INACTIVE' }
  }
  if (!profile.discoverable) return { eligible: false, reason: 'NOT_DISCOVERABLE' }
  if (profile.sanctioned) return { eligible: false, reason: 'SANCTIONED' }
  return { eligible: true, reason: null }
}

/**
 * Returns every pair of the given members that has a block in either
 * direction, keyed with `memberPairKey`. Pairs without a block are absent.
 */
export async function listBlockedPairs(
  prisma: Db | PrismaClient,
  userIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(userIds)]
  const blocked = new Set<string>()
  if (ids.length < 2) return blocked
  const rows = await prisma.block.findMany({
    where: { blockerId: { in: ids }, blockedId: { in: ids } },
    select: { blockerId: true, blockedId: true },
  })
  for (const row of rows) blocked.add(memberPairKey(row.blockerId, row.blockedId))
  return blocked
}

/**
 * True when any pair of the given members has a block in either direction.
 * Used before a room commits: a Squad commits only when every one of its six
 * pairs is clear (P12.03).
 */
export async function anyBlockedPair(
  prisma: Db | PrismaClient,
  userIds: readonly string[],
): Promise<boolean> {
  const pairs = await listBlockedPairs(prisma, userIds)
  return pairs.size > 0
}
