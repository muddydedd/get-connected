/**
 * Phase 02 acceptance suite: data model, migrations, constraints, trust
 * boundaries and retention rules, executed against a real PostgreSQL server in
 * a uniquely named, throw-away database (see helpers/test-db.ts). The dev
 * database in DATABASE_URL is never modified.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  accountRepository,
  adminRepository,
  classifyDatabaseError,
  createPrismaClient,
  gameRepository,
  messagingRepository,
  runSeed,
  safetyRepository,
  socialRepository,
  type DbErrorKind,
  type PrismaClient,
} from '@getconnected/db'
import { canonicalPairKey } from '@getconnected/contracts'
import {
  createIsolatedDatabase,
  type CommandResult,
  type IsolatedDatabase,
} from './helpers/test-db.js'

let database: IsolatedDatabase
let prisma: PrismaClient
let migrateResult: CommandResult
let seedFirst: CommandResult
let seedSecond: CommandResult
let nsuId: string
let cseId: string

let tagCounter = 0
function nextTag(): string {
  tagCounter += 1
  return `T${tagCounter.toString(36).toUpperCase().padStart(3, '0')}`
}

const FIXTURE_HASH = '$argon2id$v=19$m=65536,t=3,p=4$fixture-hash-not-a-real-password'

async function createMember(
  overrides: Partial<accountRepository.CreateAccountInput> = {},
): Promise<accountRepository.AccountRef> {
  const tag = overrides.tag ?? nextTag()
  return accountRepository.createAccount(prisma, {
    nickname: `Member ${tag}`,
    passwordHash: FIXTURE_HASH,
    gender: 'MALE',
    dateOfBirth: '2004-05-01',
    ...overrides,
    tag,
  })
}

interface Failure {
  kind: DbErrorKind | undefined
  constraint: string | undefined
  raw: unknown
}

async function captureFailure(operation: Promise<unknown>): Promise<Failure> {
  try {
    await operation
  } catch (error) {
    const classified = classifyDatabaseError(error)
    return { kind: classified?.kind, constraint: classified?.constraint, raw: error }
  }
  throw new Error('Expected the database operation to fail, but it succeeded')
}

async function asFriends(first: string, second: string): Promise<void> {
  const request = await socialRepository.sendFriendRequest(prisma, {
    senderId: first,
    receiverId: second,
  })
  await socialRepository.respondFriendRequest(prisma, {
    requestId: request.id,
    receiverId: second,
    accept: true,
  })
}

beforeAll(async () => {
  database = await createIsolatedDatabase()
  prisma = createPrismaClient({ connectionString: database.url, maxConnections: 6 })
  migrateResult = database.migrate()
  if (migrateResult.status !== 0) throw new Error(`migrate deploy failed:\n${migrateResult.output}`)
  seedFirst = database.seedCli()
  seedSecond = database.seedCli()

  const university = await prisma.university.create({
    data: {
      slug: 'nsu',
      name: 'North South University',
      shortName: 'NSU',
      type: 'PRIVATE',
      city: 'Dhaka',
      departments: { create: [{ slug: 'cse', name: 'CSE' }] },
    },
    include: { departments: true },
  })
  nsuId = university.id
  cseId = university.departments[0]?.id ?? ''
}, 180_000)

afterAll(async () => {
  await prisma.$disconnect()
  await database.drop()
})

// ---------------------------------------------------------------------------
// P02.02 / P02.05 — migrations on an empty database, idempotent seed
// ---------------------------------------------------------------------------

describe('migrations on an empty database and idempotent seed', () => {
  it('applies every migration to an empty database and is safe to re-run', async () => {
    expect(migrateResult.status).toBe(0)
    const applied = await prisma.$queryRawUnsafe<
      Array<{ migration_name: string; finished_at: Date | null }>
    >('SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY migration_name')
    expect(applied.map((row) => row.migration_name)).toEqual([
      '20261218162550_phase_01_system_metadata',
      '20261218230000_phase_02_domain_model',
      '20261219000000_phase_03_catalog',
      '20261219000100_phase_03_unicode_major_slugs',
      // Phase 06 adds the nullable users.food_answer_hash column (no new table).
      '20261219000200_phase_06_registration',
      // Phase 08 adds privacy switches, password_changed_at and staged deletion requests,
      // then the optional session location label.
      '20261219000300_phase_08_profile_settings',
      '20261219000400_phase_08_session_location',
      // Phase 15 adds room refs and dedupe keys to the existing reports and
      // feedback tables (no new tables).
      '20261221090000_phase_15_reporting',
      // Phase 20 adds the single owner slot, owner credentials, one-time recovery
      // codes and short-lived admin sessions (owner_credentials + owner_recovery_codes
      // + admin_sessions). It sorts before Phase 16 by its migration timestamp.
      '20261221110628_phase_20_owner_admin',
      // Phase 16 adds the notification dedupe key and friend-room invitations
      // (room_invites + room_invite_seats).
      '20261221120000_phase_16_messaging',
      // Phase 21 adds owner statistics rows: member_activity_days,
      // member_activity_hours, metric_messages, match_wait_samples and
      // metric_daily_rollups.
      '20261222100000_phase_21_metrics',
      // Phase 22 relaxes the moderation-event principal check and makes member
      // appeals cascade with the account (no new tables).
      '20261222110000_phase_22_deletion_support',
      // Phase 22 lets MEMBER/MESSAGE reports outlive a deleted account (the
      // target user link is cleared; the opaque target_ref stays) while guest
      // reports still require their guest reference.
      '20261222110100_phase_22_report_target_check',
      // Post-handoff owner feature: student-email verification adds nullable
      // users.email / email_verified_at / google_subject_id columns with unique
      // indexes on email and google_subject_id (no new tables).
      '20261222120000_phase_25_student_verification',
    ])
    expect(applied.every((row) => row.finished_at !== null)).toBe(true)

    const tables = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
      "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
    )
    // _prisma_migrations + system_metadata + 30 Phase 02 tables + subjects + university_requests + account_deletion_requests = 35,
    // plus Phase 16's room_invites + room_invite_seats = 37,
    // plus Phase 20's owner_credentials + owner_recovery_codes + admin_sessions = 40,
    // plus Phase 21's member_activity_days + member_activity_hours + metric_messages
    // + match_wait_samples + metric_daily_rollups = 45. Student-email
    // verification (post-handoff owner feature) adds columns and unique
    // indexes on `users` only, so the table count is unchanged.
    expect(tables[0]?.count).toBe(45)
    const identityColumns = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name IN ('email', 'email_verified_at', 'google_subject_id') ORDER BY column_name",
    )
    expect(identityColumns.map((row) => row.column_name)).toEqual([
      'email',
      'email_verified_at',
      'google_subject_id',
    ])

    const rerun = database.migrate()
    expect(rerun.status, rerun.output).toBe(0)
    const status = database.migrateStatus()
    expect(status.status, status.output).toBe(0)
  })

  it('reruns the seed CLI twice with identical results', async () => {
    expect(seedFirst.status, seedFirst.output).toBe(0)
    expect(seedSecond.status, seedSecond.output).toBe(0)
    expect(seedFirst.output).toContain('Seed complete. system_metadata rows: 2')
    expect(seedSecond.output).toContain('Seed complete. system_metadata rows: 2')

    const rows = await prisma.systemMetadata.findMany({ orderBy: { key: 'asc' } })
    expect(rows.map((row) => [row.key, row.value])).toEqual([
      ['app_name', 'getconnected'],
      ['schema_baseline', 'phase-03'],
    ])

    // Running the same body through the library entry point is also a no-op.
    const viaLibrary = await runSeed(prisma)
    expect(viaLibrary).toEqual([
      { key: 'app_name', value: 'getconnected' },
      { key: 'schema_baseline', value: 'phase-03' },
    ])
    expect(await prisma.systemMetadata.count()).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// P02.01 / UI02 — accounts, projections, appearance round-trip
// ---------------------------------------------------------------------------

describe('accounts, DTO projections and appearance overrides', () => {
  it('creates account + profile + settings in one transaction with gender-based initial collection', async () => {
    const female = await createMember({
      nickname: 'Nadia Rahman',
      gender: 'FEMALE',
      universityId: nsuId,
      departmentId: cseId,
    })
    const male = await createMember({ nickname: 'Rafi Hasan', gender: 'MALE' })

    const femaleSelf = await accountRepository.getSelfProfile(prisma, female.id)
    const maleSelf = await accountRepository.getSelfProfile(prisma, male.id)
    expect(femaleSelf?.settings).toMatchObject({
      theme: 'CRIMSON_NIGHT',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: true,
      reduceMotion: false,
      ageVisibility: 'HIDDEN',
      discoverable: true,
    })
    expect(maleSelf?.settings.profileCollection).toBe('CRIMSON_SAMURAI')
    expect(maleSelf?.settings.theme).toBe('CRIMSON_NIGHT')
    expect(femaleSelf?.dateOfBirth).toBe('2004-05-01')
    expect(femaleSelf?.universityShortName).toBe('NSU')
    expect(femaleSelf?.departmentName).toBe('CSE')
    expect(femaleSelf?.avatarKey).toBe('av-01')
  })

  it('round-trips theme, profile collection, effects and motion independently', async () => {
    const member = await createMember({ nickname: 'Settings Tester', gender: 'FEMALE' })
    // Change only the theme: collection must stay as it was.
    let settings = await accountRepository.updateAppearance(prisma, member.id, {
      theme: 'PURE_LIGHT',
    })
    expect(settings).toMatchObject({
      theme: 'PURE_LIGHT',
      profileCollection: 'SAKURA_CASSETTE',
      effectsEnabled: true,
    })
    // Now override the collection and motion; theme stays.
    settings = await accountRepository.updateAppearance(prisma, member.id, {
      profileCollection: 'CRIMSON_SAMURAI',
      reduceMotion: true,
      effectsEnabled: false,
    })
    expect(settings).toMatchObject({
      theme: 'PURE_LIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      reduceMotion: true,
      effectsEnabled: false,
    })
    const self = await accountRepository.getSelfProfile(prisma, member.id)
    expect(self?.settings).toMatchObject({
      theme: 'PURE_LIGHT',
      profileCollection: 'CRIMSON_SAMURAI',
      reduceMotion: true,
      effectsEnabled: false,
    })

    // Presentation-only flags and unknown values never reach the database.
    await expect(
      accountRepository.updateAppearance(prisma, member.id, { hovered: true } as never),
    ).rejects.toThrow()
    await expect(
      accountRepository.updateAppearance(prisma, member.id, { theme: 'NEON' } as never),
    ).rejects.toThrow()
    const afterRejected = await accountRepository.getSelfProfile(prisma, member.id)
    expect(afterRejected?.settings.theme).toBe('PURE_LIGHT')
  })

  it('stores only an allowlisted opaque avatar key', async () => {
    const member = await createMember({ nickname: 'Avatar Tester' })
    expect(await accountRepository.setAvatar(prisma, member.id, 'av-16')).toBe('av-16')
    const self = await accountRepository.getSelfProfile(prisma, member.id)
    expect(self?.avatarKey).toBe('av-16')

    await expect(accountRepository.setAvatar(prisma, member.id, 'av-99')).rejects.toThrow()
    await expect(
      accountRepository.setAvatar(prisma, member.id, 'https://cdn.test/art.png'),
    ).rejects.toThrow()

    const raw = await captureFailure(
      prisma.$executeRawUnsafe(
        "UPDATE profiles SET avatar_key = 'av-99' WHERE user_id = $1::uuid",
        member.id,
      ),
    )
    expect(raw.kind, String(raw.raw)).toBe('CHECK_VIOLATION')
    expect((await accountRepository.getSelfProfile(prisma, member.id))?.avatarKey).toBe('av-16')
  })

  it('keeps private fields out of public DTOs while the self projection keeps them for the owner', async () => {
    const privateTag = nextTag()
    const member = await createMember({
      nickname: 'Private Fields',
      tag: privateTag,
      gender: 'FEMALE',
      universityId: nsuId,
      departmentId: cseId,
    })
    // Fixture-only row: the seeded catalog (Phase 03) already owns slug "gaming".
    const interest = await prisma.interest.create({
      data: { slug: 'gaming-fixture', label: 'Gaming' },
    })
    await prisma.userInterest.create({ data: { userId: member.id, interestId: interest.id } })

    const publicProfile = await accountRepository.getPublicProfile(prisma, member.publicRef)
    expect(publicProfile).not.toBeNull()
    const publicJson = JSON.stringify(publicProfile)
    for (const forbidden of [
      'passwordHash',
      'dateOfBirth',
      'fixture-hash',
      '2004-05-01',
      'theme',
      'reduceMotion',
      'ownerSlot',
      'settings',
      'recovery',
      'tokenHash',
    ]) {
      expect(publicJson, `public profile leaked ${forbidden}`).not.toContain(forbidden)
    }
    expect(Object.keys(publicProfile ?? {}).sort()).toEqual(
      [
        'avatarKey',
        'bio',
        'departmentName',
        'effectsEnabled',
        'gender',
        'interests',
        'nickname',
        'presence',
        'profileCollection',
        'publicRef',
        'tag',
        'universityShortName',
      ].sort(),
    )
    expect(publicProfile?.interests).toEqual(['Gaming'])
    // The plain public DTO never carries presence unless the caller resolved it.
    expect(publicProfile?.presence).toBeNull()

    const summary = await accountRepository.findAccountByHandle(
      prisma,
      'private fields',
      privateTag,
    )
    expect(summary).toMatchObject({
      publicRef: member.publicRef,
      nickname: 'Private Fields',
      avatarKey: 'av-01',
    })
    expect(Object.keys(summary ?? {}).sort()).toEqual([
      'avatarKey',
      'nickname',
      'publicRef',
      'status',
      'tag',
    ])
    expect(
      await accountRepository.findAccountByHandle(prisma, 'someone else', privateTag),
    ).toBeNull()

    const selfJson = JSON.stringify(await accountRepository.getSelfProfile(prisma, member.id))
    expect(selfJson).not.toContain('fixture-hash')
    expect(selfJson).not.toContain('passwordHash')
    expect(selfJson).toContain('2004-05-01')
  })

  it('authorizes "more about" details and only reveals age when the member allows it', async () => {
    const viewer = await createMember({ nickname: 'Details Viewer' })
    const subject = await createMember({
      nickname: 'Details Subject',
      gender: 'FEMALE',
      universityId: nsuId,
      departmentId: cseId,
    })
    // Fixture-only row: the seeded catalog (Phase 03) already owns slug "gardening".
    const hobby = await prisma.hobby.create({
      data: { slug: 'gardening-fixture', label: '#Gardening', isSuggested: true },
    })
    await prisma.userHobby.create({ data: { userId: subject.id, hobbyId: hobby.id } })

    // Default: hidden age, discoverable profile → a signed-in member sees details without DOB.
    const hiddenAge = await accountRepository.getPublicDetails(
      prisma,
      subject.publicRef,
      { viewerUserId: viewer.id },
      new Date('2026-12-18T00:00:00Z'),
    )
    expect(hiddenAge).not.toBeNull()
    expect(hiddenAge?.age).toBeNull()
    expect(hiddenAge?.hobbies).toEqual(['#Gardening'])
    expect(hiddenAge?.academic.university).toMatchObject({
      slug: 'nsu',
      shortName: 'NSU',
      type: 'PRIVATE',
    })
    expect(hiddenAge?.academic.department).toEqual({ name: 'CSE', isCustom: false })
    expect(hiddenAge?.connections).toBe(0)
    expect(hiddenAge?.mutualFriends).toBe(0)

    // Guest (no viewer) and non-discoverable profiles are refused.
    expect(await accountRepository.getPublicDetails(prisma, subject.publicRef)).toBeNull()
    await prisma.settings.update({
      where: { userId: subject.id },
      data: { discoverable: false, ageVisibility: 'SHOWN' },
    })
    expect(
      await accountRepository.getPublicDetails(
        prisma,
        subject.publicRef,
        { viewerUserId: viewer.id },
        new Date('2026-12-18T00:00:00Z'),
      ),
    ).toBeNull()
    // The owner account and the member herself may still see the details.
    const asOwner = await accountRepository.getPublicDetails(
      prisma,
      subject.publicRef,
      { viewerIsOwnerAccount: true },
      new Date('2026-12-18T00:00:00Z'),
    )
    expect(asOwner?.age).toBe(22)
    const asSelf = await accountRepository.getPublicDetails(
      prisma,
      subject.publicRef,
      { viewerUserId: subject.id },
      new Date('2026-12-18T00:00:00Z'),
    )
    expect(asSelf?.age).toBe(22)

    // Make discoverable again: mutual friends and game stats are computed.
    await prisma.settings.update({ where: { userId: subject.id }, data: { discoverable: true } })
    const shared = await createMember({ nickname: 'Mutual Friend' })
    await asFriends(viewer.id, shared.id)
    await asFriends(subject.id, shared.id)
    await gameRepository.settleGame(prisma, {
      gameType: 'CHESS',
      gameKey: 'details-game-1',
      endedAt: new Date('2026-12-10T10:00:00Z'),
      players: [
        { userId: subject.id, seat: 0, outcome: 'WIN', rank: 1 },
        { userId: viewer.id, seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    const withStats = await accountRepository.getPublicDetails(
      prisma,
      subject.publicRef,
      { viewerUserId: viewer.id },
      new Date('2026-12-18T00:00:00Z'),
    )
    // Subject has one connection (the shared friend); the viewer shares that friend.
    expect(withStats).toMatchObject({ connections: 1, mutualFriends: 1, gamesPlayed: 1, wins: 1 })

    // A block removes access to details in either direction.
    await socialRepository.blockUser(prisma, { blockerId: subject.id, blockedId: viewer.id })
    expect(
      await accountRepository.getPublicDetails(
        prisma,
        subject.publicRef,
        { viewerUserId: viewer.id },
        new Date('2026-12-18T00:00:00Z'),
      ),
    ).toBeNull()
    await socialRepository.unblockUser(prisma, { blockerId: subject.id, blockedId: viewer.id })
  })
})

// ---------------------------------------------------------------------------
// P02.02 — unique / check / FK constraints and the single owner rule
// ---------------------------------------------------------------------------

describe('database constraints', () => {
  it('rejects duplicate account tags and malformed tags', async () => {
    const first = await createMember({ nickname: 'Tag Owner', tag: 'AB12' })
    expect(first.publicRef).toBeTruthy()

    const duplicate = await captureFailure(createMember({ nickname: 'Tag Copy', tag: 'AB12' }))
    expect(duplicate.kind, String(duplicate.raw)).toBe('UNIQUE_VIOLATION')

    await expect(createMember({ nickname: 'Bad Tag', tag: 'ab12' })).rejects.toThrow()
    await expect(createMember({ nickname: 'Bad Tag', tag: 'ABCDE' })).rejects.toThrow()

    const rawTag = await captureFailure(
      prisma.$executeRawUnsafe(
        `INSERT INTO users (nickname, tag, nickname_lookup, password_hash, gender, date_of_birth, created_at, updated_at)
         VALUES ('Raw Tag', 'a-b1', 'raw tag', 'x', 'MALE', DATE '2000-01-01', now(), now())`,
      ),
    )
    expect(rawTag.kind, String(rawTag.raw)).toBe('CHECK_VIOLATION')

    // Date of birth is a real DATE column: no time or zone component is stored.
    const stored = await prisma.user.findUniqueOrThrow({
      where: { tag: 'AB12' },
      select: { dateOfBirth: true },
    })
    expect(stored.dateOfBirth.toISOString()).toBe('2004-05-01T00:00:00.000Z')
    const columnType = await prisma.$queryRawUnsafe<Array<{ data_type: string }>>(
      "SELECT data_type FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'date_of_birth'",
    )
    expect(columnType[0]?.data_type).toBe('date')
  })

  it('allows at most one owner account through the unique owner slot and check constraint', async () => {
    const first = await createMember({ nickname: 'Owner One' })
    const second = await createMember({ nickname: 'Owner Two' })

    await accountRepository.setOwnerAccount(prisma, first.id)
    const conflict = await captureFailure(
      prisma.$executeRawUnsafe(
        "UPDATE users SET role = 'OWNER', owner_slot = TRUE WHERE id = $1::uuid",
        second.id,
      ),
    )
    expect(['UNIQUE_VIOLATION', 'CHECK_VIOLATION']).toContain(conflict.kind)
    expect(await prisma.user.count({ where: { role: 'OWNER' } })).toBe(1)

    // OWNER without the slot (or a slot on a member) is rejected by the check constraint.
    const mismatched = await captureFailure(
      prisma.$executeRawUnsafe(
        "UPDATE users SET role = 'OWNER', owner_slot = NULL WHERE id = $1::uuid",
        second.id,
      ),
    )
    expect(mismatched.kind, String(mismatched.raw)).toBe('CHECK_VIOLATION')

    // Transferring ownership is a transaction: the previous owner is cleared.
    await accountRepository.setOwnerAccount(prisma, second.id)
    const owners = await prisma.user.findMany({
      where: { role: 'OWNER' },
      select: { id: true, ownerSlot: true },
    })
    expect(owners).toEqual([{ id: second.id, ownerSlot: true }])
    const previous = await prisma.user.findUniqueOrThrow({
      where: { id: first.id },
      select: { role: true, ownerSlot: true },
    })
    expect(previous).toEqual({ role: 'MEMBER', ownerSlot: null })
  })

  it('enforces one friendship per unordered pair and rejects self links', async () => {
    const a = await createMember({ nickname: 'Friend A' })
    const b = await createMember({ nickname: 'Friend B' })
    await asFriends(a.id, b.id)
    const pairKey = canonicalPairKey(a.id, b.id)
    const [low, high] = pairKey.split(':') as [string, string]

    const duplicate = await captureFailure(
      prisma.$executeRawUnsafe(
        'INSERT INTO friendships (user_one_id, user_two_id, pair_key) VALUES ($1::uuid, $2::uuid, $3)',
        low,
        high,
        pairKey,
      ),
    )
    expect(duplicate.kind, String(duplicate.raw)).toBe('UNIQUE_VIOLATION')

    const reversed = await captureFailure(
      prisma.$executeRawUnsafe(
        'INSERT INTO friendships (user_one_id, user_two_id, pair_key) VALUES ($1::uuid, $2::uuid, $3)',
        high,
        low,
        pairKey,
      ),
    )
    expect(reversed.kind, String(reversed.raw)).toBe('CHECK_VIOLATION')

    const selfLink = await captureFailure(
      prisma.$executeRawUnsafe(
        'INSERT INTO friendships (user_one_id, user_two_id, pair_key) VALUES ($1::uuid, $1::uuid, $2)',
        a.id,
        `${a.id}:${a.id}`,
      ),
    )
    expect(selfLink.kind, String(selfLink.raw)).toBe('CHECK_VIOLATION')

    // Missing referenced account → foreign key violation.
    const ghost = '00000000-0000-4000-8000-000000000001'
    const orphan = await captureFailure(
      prisma.$executeRawUnsafe(
        'INSERT INTO friendships (user_one_id, user_two_id, pair_key) VALUES ($1::uuid, $2::uuid, $3)',
        ghost,
        a.id,
        `${ghost}:${a.id}`,
      ),
    )
    expect(orphan.kind, String(orphan.raw)).toBe('FOREIGN_KEY_VIOLATION')
  })

  it('enforces one pending friend request per pair and no self requests', async () => {
    const a = await createMember({ nickname: 'Request A' })
    const b = await createMember({ nickname: 'Request B' })
    const request = await socialRepository.sendFriendRequest(prisma, {
      senderId: a.id,
      receiverId: b.id,
    })
    expect(request.status).toBe('PENDING')

    const reverse = await captureFailure(
      socialRepository.sendFriendRequest(prisma, { senderId: b.id, receiverId: a.id }),
    )
    expect(reverse.kind, String(reverse.raw)).toBe('CONFLICT')
    const repeat = await captureFailure(
      socialRepository.sendFriendRequest(prisma, { senderId: a.id, receiverId: b.id }),
    )
    expect(repeat.kind).toBe('CONFLICT')
    await expect(
      socialRepository.sendFriendRequest(prisma, { senderId: a.id, receiverId: a.id }),
    ).rejects.toThrow()

    const pairKey = canonicalPairKey(a.id, b.id)
    const rawDuplicate = await captureFailure(
      prisma.$executeRawUnsafe(
        `INSERT INTO friend_requests (sender_id, receiver_id, pair_key, pending_key, status)
         VALUES ($1::uuid, $2::uuid, $3, $3, 'PENDING')`,
        a.id,
        b.id,
        pairKey,
      ),
    )
    expect(rawDuplicate.kind, String(rawDuplicate.raw)).toBe('UNIQUE_VIOLATION')

    const selfRequest = await captureFailure(
      prisma.$executeRawUnsafe(
        `INSERT INTO friend_requests (sender_id, receiver_id, pair_key, pending_key, status)
         VALUES ($1::uuid, $1::uuid, $2, $2, 'PENDING')`,
        a.id,
        `${a.id}:${a.id}`,
      ),
    )
    expect(selfRequest.kind, String(selfRequest.raw)).toBe('CHECK_VIOLATION')

    // Only the receiver may answer, and only once.
    await expect(
      socialRepository.respondFriendRequest(prisma, {
        requestId: request.id,
        receiverId: a.id,
        accept: true,
      }),
    ).rejects.toThrow()
    const accepted = await socialRepository.respondFriendRequest(prisma, {
      requestId: request.id,
      receiverId: b.id,
      accept: true,
    })
    expect(accepted.status).toBe('ACCEPTED')
    expect(accepted.friendshipId).toBeTruthy()
    const secondAnswer = await captureFailure(
      socialRepository.respondFriendRequest(prisma, {
        requestId: request.id,
        receiverId: b.id,
        accept: false,
      }),
    )
    expect(secondAnswer.kind).toBe('CONFLICT')

    // History is kept: the answered request clears its pending slot, so a new
    // request for the same pair would only fail on the friendship rule.
    const stored = await prisma.friendRequest.findUniqueOrThrow({ where: { id: request.id } })
    expect(stored.pendingKey).toBeNull()
    expect(stored.respondedAt).not.toBeNull()
    expect(await prisma.friendRequest.count({ where: { pairKey } })).toBe(1)
  })

  it('rejects self-blocks and removes friendship and pending requests atomically on block', async () => {
    const a = await createMember({ nickname: 'Block A' })
    const b = await createMember({ nickname: 'Block B' })
    const request = await socialRepository.sendFriendRequest(prisma, {
      senderId: a.id,
      receiverId: b.id,
    })

    await expect(
      socialRepository.blockUser(prisma, { blockerId: a.id, blockedId: a.id }),
    ).rejects.toThrow()
    const rawSelfBlock = await captureFailure(
      prisma.$executeRawUnsafe(
        'INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1::uuid, $1::uuid)',
        a.id,
      ),
    )
    expect(rawSelfBlock.kind, String(rawSelfBlock.raw)).toBe('CHECK_VIOLATION')

    await socialRepository.blockUser(prisma, { blockerId: a.id, blockedId: b.id })
    const pending = await prisma.friendRequest.findUniqueOrThrow({ where: { id: request.id } })
    expect(pending.status).toBe('CANCELLED')
    expect(pending.pendingKey).toBeNull()
    expect(await socialRepository.isBlockedEitherWay(prisma, b.id, a.id)).toBe(true)

    const blockedRequest = await captureFailure(
      socialRepository.sendFriendRequest(prisma, { senderId: b.id, receiverId: a.id }),
    )
    expect(blockedRequest.kind).toBe('CONFLICT')
    expect(
      await prisma.friendRequest.count({
        where: { pairKey: canonicalPairKey(a.id, b.id), status: 'PENDING' },
      }),
    ).toBe(0)

    // Existing friendship is removed when a block is created.
    const c = await createMember({ nickname: 'Block C' })
    const d = await createMember({ nickname: 'Block D' })
    await asFriends(c.id, d.id)
    await socialRepository.blockUser(prisma, { blockerId: c.id, blockedId: d.id })
    expect(
      await prisma.friendship.count({ where: { pairKey: canonicalPairKey(c.id, d.id) } }),
    ).toBe(0)
  })

  it('rejects an account referencing a missing university and leaves nothing behind', async () => {
    const usersBefore = await prisma.user.count()
    const profilesBefore = await prisma.profile.count()
    const failed = await captureFailure(
      createMember({
        nickname: 'Orphan Student',
        tag: 'ORP1',
        universityId: '00000000-0000-4000-8000-000000000009',
      }),
    )
    expect(failed.kind, String(failed.raw)).toBe('FOREIGN_KEY_VIOLATION')
    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.profile.count()).toBe(profilesBefore)
    expect(await prisma.user.findUnique({ where: { tag: 'ORP1' } })).toBeNull()
  })

  it('rolls back a transaction that fails after writing', async () => {
    const usersBefore = await prisma.user.count()
    const profilesBefore = await prisma.profile.count()
    const settingsBefore = await prisma.settings.count()

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({
          data: {
            nickname: 'Rollback Person',
            tag: 'RB01',
            nicknameLookup: 'rollback person',
            passwordHash: 'x',
            gender: 'MALE',
            dateOfBirth: new Date('2000-01-01T00:00:00.000Z'),
            profile: { create: {} },
            settings: { create: {} },
          },
        })
        throw new Error('forced rollback')
      }),
    ).rejects.toThrow('forced rollback')

    expect(await prisma.user.count()).toBe(usersBefore)
    expect(await prisma.profile.count()).toBe(profilesBefore)
    expect(await prisma.settings.count()).toBe(settingsBefore)
    expect(await prisma.user.findUnique({ where: { tag: 'RB01' } })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// P02.02 / P02.05 — durable member messaging and game settlement uniqueness
// ---------------------------------------------------------------------------

describe('member messaging and game settlement', () => {
  it('keeps one DIRECT conversation per member pair and paginates messages by cursor', async () => {
    const a = await createMember({ nickname: 'Chat Alpha' })
    const b = await createMember({ nickname: 'Chat Bravo' })

    const first = await messagingRepository.getOrCreateDirectConversation(prisma, a.id, b.id)
    const again = await messagingRepository.getOrCreateDirectConversation(prisma, b.id, a.id)
    expect(again).toEqual(first)
    await expect(
      messagingRepository.getOrCreateDirectConversation(prisma, a.id, a.id),
    ).rejects.toThrow()

    const pairKey = canonicalPairKey(a.id, b.id)
    const duplicate = await captureFailure(
      prisma.$executeRawUnsafe(
        `INSERT INTO conversations (kind, pair_key, user_one_id, user_two_id, updated_at)
         VALUES ('DIRECT', $1, $2::uuid, $3::uuid, now())`,
        pairKey,
        pairKey.split(':')[0],
        pairKey.split(':')[1],
      ),
    )
    expect(duplicate.kind, String(duplicate.raw)).toBe('UNIQUE_VIOLATION')

    for (let i = 1; i <= 5; i += 1) {
      await messagingRepository.sendMessage(prisma, {
        conversationId: first.id,
        senderId: i % 2 === 1 ? a.id : b.id,
        body: `message ${i}`,
      })
    }
    const seen: string[] = []
    const bodies: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const page = await messagingRepository.listMessages(prisma, first.id, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      })
      pages += 1
      expect(page.items.length).toBeLessThanOrEqual(2)
      for (const item of page.items) {
        seen.push(item.publicRef)
        bodies.push(item.body)
      }
      cursor = page.nextCursor
    } while (cursor)
    expect(pages).toBe(3)
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
    expect([...bodies].sort()).toEqual([
      'message 1',
      'message 2',
      'message 3',
      'message 4',
      'message 5',
    ])
    // Keyset order is (created_at DESC, id DESC). Messages written in the same
    // millisecond share created_at and are then ordered by their UUID, so the
    // expected sequence is taken from the same deterministic ordering.
    const expectedOrder = await prisma.message.findMany({
      where: { conversationId: first.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { publicRef: true },
    })
    expect(seen).toEqual(expectedOrder.map((row) => row.publicRef))

    // Idempotent send: the same clientMessageId returns the stored message once.
    const sent = await messagingRepository.sendMessage(prisma, {
      conversationId: first.id,
      senderId: a.id,
      body: 'hello once',
      clientMessageId: 'client-1',
    })
    const retried = await messagingRepository.sendMessage(prisma, {
      conversationId: first.id,
      senderId: a.id,
      body: 'hello once',
      clientMessageId: 'client-1',
    })
    expect(retried.publicRef).toBe(sent.publicRef)
    expect(
      await prisma.message.count({
        where: { conversationId: first.id, clientMessageId: 'client-1' },
      }),
    ).toBe(1)

    const lastMessage = await prisma.message.findFirstOrThrow({
      where: { publicRef: sent.publicRef },
    })
    await messagingRepository.markRead(prisma, {
      conversationId: first.id,
      userId: b.id,
      lastReadMessageId: lastMessage.id,
    })
    const cursorRow = await prisma.readCursor.findUniqueOrThrow({
      where: { conversationId_userId: { conversationId: first.id, userId: b.id } },
    })
    expect(cursorRow.lastReadMessageId).toBe(lastMessage.id)

    const badCursor = await captureFailure(
      messagingRepository.listMessages(prisma, first.id, { cursor: 'not-a-cursor' }),
    )
    expect(badCursor.kind).toBe('CONFLICT')
  })

  it('settles each live game exactly once and records only members in match history', async () => {
    const a = await createMember({ nickname: 'Player One' })
    const b = await createMember({ nickname: 'Player Two' })
    const endedAt = new Date('2026-12-15T12:00:00Z')

    await gameRepository.settleGame(prisma, {
      gameType: 'CHESS',
      gameKey: 'chess-unique-1',
      startedAt: new Date('2026-12-15T11:40:00Z'),
      endedAt,
      players: [
        { userId: a.id, seat: 0, outcome: 'WIN', rank: 1 },
        { userId: b.id, seat: 1, outcome: 'LOSS', rank: 2 },
      ],
    })
    const duplicate = await captureFailure(
      gameRepository.settleGame(prisma, {
        gameType: 'CHESS',
        gameKey: 'chess-unique-1',
        endedAt,
        players: [
          { userId: a.id, seat: 0, outcome: 'WIN', rank: 1 },
          { userId: b.id, seat: 1, outcome: 'LOSS', rank: 2 },
        ],
      }),
    )
    expect(duplicate.kind, String(duplicate.raw)).toBe('UNIQUE_VIOLATION')
    const settled = await prisma.gameResult.findMany({
      where: { gameKey: 'chess-unique-1' },
      include: { participants: true },
    })
    expect(settled).toHaveLength(1)
    expect(settled[0]?.participants).toHaveLength(2)
    expect(await prisma.matchHistory.count({ where: { gameResultId: settled[0]?.id } })).toBe(2)

    // Illegal shape fails before writing: Chess is always two players.
    const chessThree = await captureFailure(
      gameRepository.settleGame(prisma, {
        gameType: 'CHESS',
        gameKey: 'chess-three',
        endedAt,
        players: [
          { userId: a.id, seat: 0, outcome: 'WIN' },
          { userId: b.id, seat: 1, outcome: 'LOSS' },
          { userId: null, seat: 2, outcome: 'LOSS' },
        ],
      }),
    )
    expect(chessThree.kind).toBe('CHECK_VIOLATION')
    expect(await prisma.gameResult.count({ where: { gameKey: 'chess-three' } })).toBe(0)

    // Ludo with two guests: four seats are stored, but only members get match history.
    // Played one hour later than the chess game so newest-first ordering is deterministic.
    const ludo = await gameRepository.settleGame(prisma, {
      gameType: 'LUDO',
      gameKey: 'ludo-guests-1',
      endedAt: new Date('2026-12-15T13:00:00Z'),
      players: [
        { userId: a.id, seat: 0, outcome: 'WIN', rank: 1 },
        { userId: null, seat: 1, outcome: 'LOSS', rank: 2 },
        { userId: null, seat: 2, outcome: 'LOSS', rank: 3 },
        { userId: b.id, seat: 3, outcome: 'LOSS', rank: 4 },
      ],
    })
    expect(ludo.playerCount).toBe(4)
    const ludoRow = await prisma.gameResult.findUniqueOrThrow({
      where: { publicRef: ludo.publicRef },
      include: { participants: true },
    })
    expect(ludoRow.participants).toHaveLength(4)
    expect(ludoRow.participants.filter((seat) => seat.userId === null)).toHaveLength(2)
    expect(await prisma.matchHistory.count({ where: { gameResultId: ludoRow.id } })).toBe(2)

    // Match history cursor pagination for one member (two settled games).
    const firstPage = await gameRepository.listMatchHistory(prisma, a.id, { limit: 1 })
    expect(firstPage.items).toHaveLength(1)
    expect(firstPage.nextCursor).not.toBeNull()
    const secondPage = await gameRepository.listMatchHistory(prisma, a.id, {
      limit: 1,
      cursor: firstPage.nextCursor ?? undefined,
    })
    expect(secondPage.items).toHaveLength(1)
    expect(secondPage.nextCursor).toBeNull()
    const ids = [...firstPage.items, ...secondPage.items].map((row) => row.gameResultPublicRef)
    expect(new Set(ids).size).toBe(2)
    expect(firstPage.items[0]?.gameType).toBe('LUDO')
  })
})

// ---------------------------------------------------------------------------
// P02.04 — retention surfaces: reports/evidence, feedback, analytics, audit
// ---------------------------------------------------------------------------

describe('reports, evidence, feedback, analytics and the append-only audit log', () => {
  it('stores a guest report with only the evidence the reporter selected', async () => {
    const target = await createMember({ nickname: 'Report Target' })
    const reporterGuestRef = 'guest-ref-0123456789abcdef'
    const report = await safetyRepository.createReport(prisma, {
      reporterGuestRef,
      targetType: 'MEMBER',
      targetUserId: target.id,
      targetRef: target.publicRef,
      category: 'HARASSMENT',
      description: 'Repeated unwanted messages in a stranger room.',
      evidence: [
        { kind: 'TEXT', content: 'Selected line one' },
        { kind: 'MESSAGE_REF', content: 'Message visible at report time', sourceRef: 'room-ref' },
      ],
    })
    expect(report.evidenceCount).toBe(2)

    const badGuestRef = await captureFailure(
      safetyRepository.createReport(prisma, {
        reporterGuestRef: 'short',
        targetType: 'MEMBER',
        targetUserId: target.id,
        targetRef: target.publicRef,
        category: 'SPAM',
        description: 'x',
      }),
    )
    expect(badGuestRef.kind).toBe('CHECK_VIOLATION')

    // Phase 22: a MEMBER report survives account deletion. Its target user link
    // is cleared by ON DELETE SET NULL, so the same shape without a target user
    // id (the opaque target_ref kept at report time) is now valid.
    const afterDeletionShape = await safetyRepository.createReport(prisma, {
      reporterGuestRef,
      targetType: 'MEMBER',
      targetRef: target.publicRef,
      category: 'SPAM',
      description: 'Member report kept after the target account was deleted.',
    })
    expect(afterDeletionShape.evidenceCount).toBe(0)

    // A GUEST report still requires its guest reference.
    const missingGuestTarget = await captureFailure(
      safetyRepository.createReport(prisma, {
        reporterGuestRef,
        targetType: 'GUEST',
        targetRef: 'guest-ref-target-0001',
        category: 'SPAM',
        description: 'No guest target reference for a GUEST report.',
      }),
    )
    expect(missingGuestTarget.kind).toBe('CHECK_VIOLATION')
    expect(
      await prisma.evidence.count({ where: { report: { publicRef: report.publicRef } } }),
    ).toBe(2)

    const owner = await createMember({ nickname: 'Report Reviewer' })
    const reviewed = await safetyRepository.reviewReport(prisma, {
      reportPublicRef: report.publicRef,
      reviewerUserId: owner.id,
      status: 'RESOLVED',
      ownerNotes: 'Handled.',
    })
    expect(reviewed.status).toBe('RESOLVED')
    expect(reviewed.resolvedAt).not.toBeNull()
  })

  it('accepts explicitly submitted guest feedback and validates its bounds', async () => {
    const feedback = await safetyRepository.submitFeedback(prisma, {
      guestRef: 'guest-ref-feedback-0123456789',
      nickname: 'Ghost Visitor',
      rating: 5,
      category: 'GAMES',
      body: 'Ludo was fun.',
    })
    expect(feedback.publicRef).toBeTruthy()
    const badRating = await captureFailure(
      safetyRepository.submitFeedback(prisma, {
        guestRef: 'guest-ref-feedback-0123456789',
        rating: 9,
        body: 'x',
      }),
    )
    expect(badRating.kind).toBe('CHECK_VIOLATION')
    const emptyBody = await captureFailure(
      safetyRepository.submitFeedback(prisma, {
        guestRef: 'guest-ref-feedback-0123456789',
        body: '   ',
      }),
    )
    expect(emptyBody.kind).toBe('CHECK_VIOLATION')
  })

  it('keeps analytics buckets anonymous and the audit log append-only', async () => {
    const first = await adminRepository.incrementAnalytics(prisma, {
      day: '2026-12-18',
      metric: 'active_members',
    })
    const second = await adminRepository.incrementAnalytics(prisma, {
      day: '2026-12-18',
      metric: 'active_members',
      delta: 3,
    })
    expect(first.value).toBe(1)
    expect(second.value).toBe(4)
    const other = await adminRepository.incrementAnalytics(prisma, {
      day: '2026-12-18',
      metric: 'active_members',
      dimension: 'duo',
    })
    expect(other.value).toBe(1)
    const bucketColumns = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'analytics_buckets'",
    )
    expect(bucketColumns.map((c) => c.column_name).sort()).toEqual([
      'day',
      'dimension',
      'id',
      'metric',
      'updated_at',
      'value',
    ])

    const actor = await createMember({ nickname: 'Audit Actor' })
    const entry = await adminRepository.recordAuditLog(prisma, {
      actorUserId: actor.id,
      action: 'member.suspended',
      targetType: 'MEMBER',
      targetRef: actor.publicRef,
      reason: 'Fixture audit',
      requestId: 'req-audit-0001',
    })
    const tamperUpdate = await captureFailure(
      prisma.$executeRawUnsafe(
        "UPDATE admin_audit_logs SET action = 'tampered' WHERE id = $1::uuid",
        entry.id,
      ),
    )
    expect(tamperUpdate.raw).toBeDefined()
    const tamperDelete = await captureFailure(
      prisma.$executeRawUnsafe('DELETE FROM admin_audit_logs WHERE id = $1::uuid', entry.id),
    )
    expect(tamperDelete.raw).toBeDefined()
    const stored = await prisma.adminAuditLog.findUniqueOrThrow({ where: { id: entry.id } })
    expect(stored.action).toBe('member.suspended')
  })

  it('has no table for routine stranger chat or guest identities', async () => {
    const guestTables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name ILIKE '%guest%'",
    )
    expect(guestTables).toEqual([])
    const nicknameColumns = await prisma.$queryRawUnsafe<
      Array<{ table_name: string; column_name: string }>
    >(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name ILIKE '%nickname%' ORDER BY table_name, column_name`,
    )
    expect(nicknameColumns.map((c) => `${c.table_name}.${c.column_name}`)).toEqual([
      'feedback.nickname',
      'users.nickname',
      'users.nickname_lookup',
    ])
  })
})

// ---------------------------------------------------------------------------
// P02.05 — indexed lookups and cursor pagination on account search
// ---------------------------------------------------------------------------

describe('indexed lookups and account search pagination', () => {
  beforeAll(async () => {
    const bulk = Array.from({ length: 1500 }, (_, i) => ({
      nickname: `Bulk User ${i}`,
      tag: `B${i.toString(36).toUpperCase().padStart(3, '0')}`,
      nicknameLookup: `bulk user ${i}`,
      passwordHash: 'x',
      gender: 'MALE' as const,
      dateOfBirth: new Date('2000-01-01T00:00:00.000Z'),
    }))
    await prisma.user.createMany({ data: bulk })
    await prisma.$executeRawUnsafe('ANALYZE users')
  })

  it('uses the nickname lookup index and the unique tag index for equality lookups', async () => {
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off')
      const nicknamePlan = await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        "EXPLAIN SELECT id FROM users WHERE nickname_lookup = 'bulk user 777'",
      )
      const tagPlan = await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(
        "EXPLAIN SELECT id FROM users WHERE tag = 'B0L'",
      )
      return {
        nickname: nicknamePlan.map((r) => r['QUERY PLAN']).join('\n'),
        tag: tagPlan.map((r) => r['QUERY PLAN']).join('\n'),
      }
    })
    expect(plan.nickname).toContain('users_nickname_lookup_idx')
    expect(plan.tag).toMatch(/users_tag_key|Index/)

    // The repository lookup resolves through the same indexed column.
    await createMember({ nickname: 'Bulk User 777' })
    const byNickname = await accountRepository.searchAccountsByNickname(prisma, 'bulk user 777', {
      limit: 10,
    })
    expect(byNickname.items.map((item) => item.nickname)).toContain('Bulk User 777')
  })

  it('paginates nickname search through every page without duplicates or gaps', async () => {
    const name = 'Tanvir Ahmed'
    const created: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const member = await createMember({
        nickname: i % 2 === 0 ? 'Tanvir Ahmed' : '  TANVIR   ahmed ',
      })
      created.push(member.publicRef)
    }
    const collected: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const page = await accountRepository.searchAccountsByNickname(prisma, name, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      })
      pages += 1
      for (const item of page.items) collected.push(item.publicRef)
      cursor = page.nextCursor
    } while (cursor)
    expect(pages).toBe(3)
    expect(collected).toHaveLength(5)
    expect(new Set(collected).size).toBe(5)
    expect([...collected].sort()).toEqual([...created].sort())

    const badCursor = await captureFailure(
      accountRepository.searchAccountsByNickname(prisma, name, { cursor: 'garbage' }),
    )
    expect(badCursor.kind).toBe('CONFLICT')
  })

  it('paginates the friends list newest-first', async () => {
    const center = await createMember({ nickname: 'Friends Center' })
    const friendRefs: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const friend = await createMember({ nickname: `Friends Friend ${i}` })
      friendRefs.push(friend.publicRef)
      await asFriends(friend.id, center.id)
      // Distinct timestamps so "newest friendship first" cannot tie on created_at.
      await prisma.$executeRawUnsafe(
        'UPDATE friendships SET created_at = $1::timestamptz WHERE pair_key = $2',
        new Date(Date.UTC(2026, 11, 1, 10, i, 0)).toISOString(),
        canonicalPairKey(friend.id, center.id),
      )
    }
    const page1 = await socialRepository.listFriends(prisma, center.id, { limit: 2 })
    expect(page1.items).toHaveLength(2)
    expect(page1.nextCursor).not.toBeNull()
    // Newest friendship first: Friend 2, Friend 1.
    expect(page1.items.map((item) => item.publicRef)).toEqual([friendRefs[2], friendRefs[1]])
    const page2 = await socialRepository.listFriends(prisma, center.id, {
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    })
    expect(page2.items.map((item) => item.publicRef)).toEqual([friendRefs[0]])
    expect(page2.nextCursor).toBeNull()
  })
})
