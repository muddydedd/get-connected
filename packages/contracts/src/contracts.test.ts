import { describe, expect, it } from 'vitest'
import {
  AVATAR_CATALOG,
  AVATAR_KEYS,
  AVATAR_KEY_KEYS,
  DEFAULT_AVATAR_KEY,
  LIVE_KEY_LIFECYCLE,
  LIVE_TTL_SECONDS,
  PRIVATE_ACCOUNT_FIELDS,
  appearancePatchSchema,
  appearanceSettingsSchema,
  avatarBackgroundStyle,
  avatarCell,
  avatarKeySchema,
  buildPage,
  canonicalPairKey,
  decodeCursor,
  defaultCollectionForGender,
  encodeCursor,
  initialAppearanceForGender,
  isAvatarKey,
  liveKeys,
  memberSummarySchema,
  paginationQuerySchema,
  parsePairKey,
  profileEntitlementForRole,
  profileRelationshipSchema,
  profileViewSchema,
  publicProfileSchema,
  selfProfileSchema,
  toBasicPublicProfile,
  toEntitledPublicProfile,
  toMemberSummary,
  toPublicDetails,
  toPublicProfile,
  toSelfProfile,
  type PublicProfileSource,
} from './index.js'

const UUID_A = '11111111-1111-4111-8111-111111111111'
const UUID_B = '22222222-2222-4222-8222-222222222222'

describe('appearance contract (UI02)', () => {
  it('keeps theme, collection, effects and motion as four independent settings', () => {
    const combos = [
      { theme: 'CRIMSON_NIGHT', profileCollection: 'CRIMSON_SAMURAI' },
      { theme: 'CRIMSON_NIGHT', profileCollection: 'SAKURA_CASSETTE' },
      { theme: 'SAKURA_PINK', profileCollection: 'CRIMSON_SAMURAI' },
      { theme: 'PURE_LIGHT', profileCollection: 'SAKURA_CASSETTE' },
      { theme: 'MONOCHROME', profileCollection: 'CRIMSON_SAMURAI' },
    ] as const
    for (const combo of combos) {
      const parsed = appearanceSettingsSchema.parse({
        ...combo,
        effectsEnabled: false,
        reduceMotion: true,
      })
      expect(parsed.theme).toBe(combo.theme)
      expect(parsed.profileCollection).toBe(combo.profileCollection)
      expect(parsed.effectsEnabled).toBe(false)
      expect(parsed.reduceMotion).toBe(true)
    }
  })

  it('gives each gender its initial collection without tying the site theme to it', () => {
    expect(defaultCollectionForGender('FEMALE')).toBe('SAKURA_CASSETTE')
    expect(defaultCollectionForGender('MALE')).toBe('CRIMSON_SAMURAI')
    expect(initialAppearanceForGender('FEMALE').theme).toBe('CRIMSON_NIGHT')
    expect(initialAppearanceForGender('MALE').theme).toBe('CRIMSON_NIGHT')
  })

  it('rejects unknown themes, collections and presentation-only flags', () => {
    expect(() =>
      appearanceSettingsSchema.parse({ ...initialAppearanceForGender('MALE'), theme: 'NEON' }),
    ).toThrow()
    expect(() => appearancePatchSchema.parse({ hovered: true })).toThrow()
    expect(() => appearancePatchSchema.parse({ previewOpen: true })).toThrow()
    expect(appearancePatchSchema.parse({ theme: 'PURE_LIGHT' })).toEqual({ theme: 'PURE_LIGHT' })
  })
})

describe('avatar contract (UI02)', () => {
  it('allowlists exactly 16 opaque keys with unique gallery positions', () => {
    expect(AVATAR_KEYS).toHaveLength(16)
    expect(Object.keys(AVATAR_CATALOG)).toHaveLength(16)
    const positions = new Set(AVATAR_KEYS.map((key) => AVATAR_CATALOG[key].galleryIndex))
    expect(positions.size).toBe(16)
    expect(
      new Set(
        AVATAR_KEYS.map(
          (key) =>
            `${AVATAR_CATALOG[key].sheet}:${AVATAR_CATALOG[key].position}:${AVATAR_CATALOG[key].size}`,
        ),
      ).size,
    ).toBe(16)
  })

  it('maps opaque keys to sprite cells on the server side', () => {
    expect(avatarCell('av-01')).toMatchObject({
      sheet: 'anime',
      position: '0% 0%',
      size: '300% 300%',
    })
    expect(avatarCell('av-02')).toMatchObject({ sheet: 'kitty', size: 'cover' })
    expect(avatarCell('av-04')).toMatchObject({
      sheet: 'mascots',
      position: '33.333333333333336% 33.333333333333336%',
      size: '400% 400%',
    })
    expect(avatarCell('av-16')).toMatchObject({ sheet: 'mascots', position: '100% 100%' })
    expect(avatarBackgroundStyle('av-02')).toEqual({
      backgroundImage: 'url("/art/kitty.png")',
      backgroundPosition: 'center',
      backgroundSize: 'cover',
    })
  })

  it('rejects anything outside the allowlist and never stores a sprite URL', () => {
    expect(avatarKeySchema.safeParse('av-17').success).toBe(false)
    expect(avatarKeySchema.safeParse('https://example.test/a.png').success).toBe(false)
    expect(avatarKeySchema.safeParse('../anime.png').success).toBe(false)
    expect(isAvatarKey('av-07')).toBe(true)
    expect(isAvatarKey('av-00')).toBe(false)
    const fallback = avatarCell('not-a-key')
    expect(fallback.key).toBe(DEFAULT_AVATAR_KEY)
    expect(AVATAR_KEY_KEYS).toEqual(AVATAR_KEYS)
  })
})

describe('member DTO projections', () => {
  const baseSource = {
    publicRef: UUID_B,
    nickname: 'NaDiA',
    tag: '7K2Q',
    avatarKey: 'av-03',
    bio: 'CSE at NSU',
    gender: 'FEMALE',
    universityShortName: 'NSU',
    departmentName: 'CSE',
    interests: ['Gaming', 'Anime'],
    profileCollection: 'SAKURA_CASSETTE',
    effectsEnabled: true,
  } satisfies PublicProfileSource

  const leakySource = {
    ...baseSource,
    id: UUID_A,
    passwordHash: '$argon2id$secret-hash',
    dateOfBirth: '2004-05-01',
    ownerSlot: null,
    recoveryCodes: ['hashed-code'],
    sessions: [{ tokenHash: 'token-hash', ipHash: 'ip-hash' }],
    settings: { theme: 'PURE_LIGHT' },
    status: 'ACTIVE',
    universityId: UUID_A,
    departmentId: UUID_A,
    joinedAt: new Date('2026-01-02T03:04:05.000Z'),
    hobbies: ['#Gardening'],
  }

  it('drops private and internal fields from the public profile', () => {
    const dto = toPublicProfile(leakySource)
    const serialized = JSON.parse(JSON.stringify(dto)) as Record<string, unknown>
    for (const field of PRIVATE_ACCOUNT_FIELDS) expect(field in serialized).toBe(false)
    for (const field of ['id', 'ownerSlot', 'sessions', 'tokenHash', 'ipHash', 'userId']) {
      expect(field in serialized).toBe(false)
    }
    expect(Object.keys(serialized).sort()).toEqual(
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
    expect(serialized).not.toHaveProperty('dateOfBirth')
    expect(serialized).toMatchObject({
      publicRef: UUID_B,
      nickname: 'NaDiA',
      tag: '7K2Q',
      avatarKey: 'av-03',
    })
  })

  it('strict schemas reject snake-in/hover presentation flags and unknown keys', () => {
    expect(
      publicProfileSchema.safeParse({ ...toPublicProfile(baseSource), hovered: true }).success,
    ).toBe(false)
    expect(
      memberSummarySchema.safeParse({ ...toMemberSummary(baseSource), email: 'a@b.test' }).success,
    ).toBe(false)
  })

  it('separates summary, public profile, authorized details and self profile', () => {
    const summary = toMemberSummary(leakySource)
    expect(Object.keys(summary).sort()).toEqual(['avatarKey', 'nickname', 'publicRef', 'tag'])

    const details = toPublicDetails({
      publicRef: UUID_B,
      academic: {
        university: {
          slug: 'nsu',
          name: 'North South University',
          shortName: 'NSU',
          type: 'PRIVATE',
          city: 'Dhaka',
        },
        department: { name: 'CSE', isCustom: false },
      },
      age: 22,
      hobbies: ['#Gardening'],
      joinedAt: new Date('2026-01-02T03:04:05.000Z'),
      connections: 4,
      mutualFriends: null,
      gamesPlayed: 3,
      wins: 2,
      commonInterests: ['Gaming'],
    })
    expect(details.joinedAt).toBe('2026-01-02T03:04:05.000Z')
    expect(details.mutualFriends).toBeNull()
    expect(details.commonInterests).toEqual(['Gaming'])
    // Without an explicit list (or when sharing is off) the details keep null.
    const hiddenCommon = toPublicDetails({
      publicRef: UUID_B,
      academic: { university: null, department: null },
      age: null,
      hobbies: [],
      joinedAt: '2026-01-02T03:04:05.000Z',
      connections: 0,
      mutualFriends: 0,
      gamesPlayed: 0,
      wins: 0,
      commonInterests: null,
    })
    expect(hiddenCommon.commonInterests).toBeNull()
    expect(hiddenCommon.age).toBeNull()

    const self = toSelfProfile({
      ...leakySource,
      dateOfBirth: '2004-05-01',
      status: 'ACTIVE',
      universityId: UUID_A,
      departmentId: UUID_A,
      joinedAt: '2026-01-02T03:04:05.000Z',
      settings: {
        theme: 'PURE_LIGHT',
        profileCollection: 'SAKURA_CASSETTE',
        effectsEnabled: true,
        reduceMotion: true,
        ageVisibility: 'SHOWN',
        discoverable: false,
        showPresence: false,
        shareCommonInterests: false,
      },
      deletionRequestedAt: null,
    })
    expect(self.dateOfBirth).toBe('2004-05-01')
    expect(self.settings.reduceMotion).toBe(true)
    expect(self.settings.showPresence).toBe(false)
    expect(self.settings.shareCommonInterests).toBe(false)
    expect(self.deletionRequestedAt).toBeNull()
    expect(self.presence).toBeNull()
    expect('passwordHash' in self).toBe(false)
    expect(selfProfileSchema.safeParse({ ...self, tokenHash: 'x' }).success).toBe(false)
    // The self projection is a superset of the public projection only for the owner.
    expect(Object.keys(toPublicProfile(baseSource))).not.toContain('settings')
  })

  it('falls back to the default avatar for an invalid stored key and refuses invalid dates of birth', () => {
    expect(toMemberSummary({ ...baseSource, avatarKey: 'av-99' }).avatarKey).toBe(
      DEFAULT_AVATAR_KEY,
    )
    expect(() =>
      toSelfProfile({ ...leakySource, dateOfBirth: '2004-05-01T00:00:00Z' } as never),
    ).toThrow()
  })

  it('withholds the exclusive collection and effects from basic (guest) viewers (P09.01)', () => {
    const full = toEntitledPublicProfile('FULL', baseSource)
    expect(full.profileCollection).toBe('SAKURA_CASSETTE')
    expect(full.effectsEnabled).toBe(true)

    const basic = toEntitledPublicProfile('BASIC', baseSource)
    expect(basic.profileCollection).toBeNull()
    expect(basic.effectsEnabled).toBe(false)
    expect(basic).toEqual(toBasicPublicProfile(baseSource))
    // The basic projection stays a valid public profile with the same identity fields.
    expect(basic.nickname).toBe('NaDiA')
    expect(basic.tag).toBe('7K2Q')
    expect(publicProfileSchema.safeParse(basic).success).toBe(true)

    expect(profileEntitlementForRole('member')).toBe('FULL')
    expect(profileEntitlementForRole('owner')).toBe('FULL')
    expect(profileEntitlementForRole('guest')).toBe('BASIC')
    expect(profileEntitlementForRole(null)).toBe('BASIC')
    expect(profileEntitlementForRole(undefined)).toBe('BASIC')
  })

  it('carries up to three allowlisted mutual-friend avatar keys and nothing when hidden', () => {
    const base = {
      publicRef: UUID_B,
      academic: { university: null, department: null },
      age: null,
      hobbies: [],
      joinedAt: '2026-01-02T03:04:05.000Z',
      connections: 3,
      gamesPlayed: 0,
      wins: 0,
      commonInterests: null,
    }
    const shown = toPublicDetails({
      ...base,
      mutualFriends: 5,
      mutualFriendAvatars: ['av-04', 'not-an-avatar', 'av-05', 'av-06', 'av-07'],
    })
    expect(shown.mutualFriendAvatars).toEqual(['av-04', 'av-05', 'av-06'])

    const none = toPublicDetails({ ...base, mutualFriends: null, mutualFriendAvatars: ['av-04'] })
    expect(none.mutualFriends).toBeNull()
    expect(none.mutualFriendAvatars).toEqual([])

    const absent = toPublicDetails({ ...base, mutualFriends: 2 })
    expect(absent.mutualFriendAvatars).toEqual([])
  })

  it('accepts only the five profile relationship values in a profile view (P09.01)', () => {
    expect(profileRelationshipSchema.options).toEqual([
      'SELF',
      'FRIENDS',
      'REQUEST_SENT',
      'REQUEST_RECEIVED',
      'NONE',
    ])
    const view = {
      profile: toPublicProfile(baseSource),
      details: null,
      isSelf: false,
      detailsVisible: false,
      relationship: 'NONE' as const,
    }
    expect(profileViewSchema.safeParse(view).success).toBe(true)
    expect(profileViewSchema.safeParse({ ...view, relationship: 'BLOCKED' }).success).toBe(false)
    const { relationship: _dropped, ...withoutRelationship } = view
    expect(profileViewSchema.safeParse(withoutRelationship).success).toBe(false)
  })
})

describe('pagination convention', () => {
  it('uses limit 1..100 with default 20 and coerces query strings', () => {
    expect(paginationQuerySchema.parse({})).toEqual({ limit: 20 })
    expect(paginationQuerySchema.parse({ limit: '50', cursor: 'abc' })).toEqual({
      limit: 50,
      cursor: 'abc',
    })
    expect(() => paginationQuerySchema.parse({ limit: '0' })).toThrow()
    expect(() => paginationQuerySchema.parse({ limit: '101' })).toThrow()
  })

  it('round-trips opaque keyset cursors and rejects malformed tokens', () => {
    const cursor = encodeCursor(['2026-12-18T00:00:00.000Z', UUID_A], 'desc')
    expect(cursor).toBeTruthy()
    expect(decodeCursor(cursor as string)).toEqual({
      key: ['2026-12-18T00:00:00.000Z', UUID_A],
      direction: 'desc',
    })
    expect(decodeCursor('not-a-cursor')).toBeNull()
    expect(
      decodeCursor(Buffer.from('{"v":2,"k":["x"],"d":"asc"}').toString('base64url')),
    ).toBeNull()
    expect(decodeCursor(`${cursor}=`)).toBeNull()
    expect(encodeCursor([], 'asc')).toBeNull()
  })

  it('turns a limit+1 fetch into a page with nextCursor only when more rows exist', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    const page = buildPage(rows, 2, (row) => encodeCursor([row.id]))
    expect(page.items.map((r) => r.id)).toEqual(['a', 'b'])
    expect(page.nextCursor).toBe(encodeCursor(['b']))
    const last = buildPage(rows.slice(0, 2), 2, (row) => encodeCursor([row.id]))
    expect(last.nextCursor).toBeNull()
  })
})

describe('live-state key registry', () => {
  it('keeps every key under the gc: prefix with an encoded segment and a positive TTL', () => {
    const keys = [
      liveKeys.guestSession('g1'),
      liveKeys.guestEnforcement('b1'),
      liveKeys.guestPenalty('b1'),
      liveKeys.guestBlock('b1'),
      liveKeys.moderationLock('b1'),
      liveKeys.moderationDedupe('b1', 'msg-0001'),
      liveKeys.presence('c1'),
      liveKeys.presenceSite(),
      liveKeys.telemetry('socket_connect', '20261219'),
      liveKeys.queue('duo'),
      liveKeys.queueEntry('p1'),
      liveKeys.reservation('r1'),
      liveKeys.matchLock(),
      liveKeys.recentPartners('m:u1'),
      liveKeys.matchHistory('m:u1'),
      liveKeys.room('room1'),
      liveKeys.roomMembers('room1'),
      liveKeys.roomChat('room1'),
      liveKeys.roomChatLock('room1'),
      liveKeys.roomAbsent('room1'),
      liveKeys.recentRoom('m:u1'),
      liveKeys.game('game1'),
      liveKeys.invitation('i1'),
      liveKeys.rateLimit('auth', 'p1'),
      liveKeys.resetSession('a'.repeat(64)),
      liveKeys.resetEpoch('u1'),
    ]
    for (const key of keys) expect(key).toMatch(/^gc:[a-z]+:[A-Za-z0-9%:._-]+$/)
    expect(liveKeys.guestSession('a:b')).toBe('gc:guest:session:a%3Ab')
    for (const ttl of Object.values(LIVE_TTL_SECONDS)) expect(ttl).toBeGreaterThan(0)
  })

  it('documents a lifecycle entry for every documented key', () => {
    const documented = LIVE_KEY_LIFECYCLE.map((entry) => entry.key).sort()
    expect(documented).toEqual(
      [
        'game',
        'guestBlock',
        'guestEnforcement',
        'guestPenalty',
        'guestSession',
        'invitation',
        'matchHistory',
        'matchLock',
        'moderationDedupe',
        'moderationLock',
        'presence',
        'presenceSite',
        'queue',
        'queueEntry',
        'rateLimit',
        'recentPartners',
        'recentRoom',
        'resetEpoch',
        'resetSession',
        'reservation',
        'room',
        'roomAbsent',
        'roomChat',
        'roomChatLock',
        'roomMembers',
        'telemetry',
      ].sort(),
    )
    for (const entry of LIVE_KEY_LIFECYCLE) {
      expect(entry.pattern.startsWith('gc:')).toBe(true)
      expect(entry.purpose.length).toBeGreaterThan(10)
      expect(entry.cleanup.length).toBeGreaterThan(0)
    }
    // Injected guest references are encoded, never allowlisted as raw paths.
    expect(liveKeys.guestPenalty('../x')).not.toContain('/')
  })
})

describe('social pair keys', () => {
  it('orders UUID pairs canonically and rejects self pairs', () => {
    expect(canonicalPairKey(UUID_B, UUID_A)).toBe(`${UUID_A}:${UUID_B}`)
    expect(canonicalPairKey(UUID_A, UUID_B)).toBe(`${UUID_A}:${UUID_B}`)
    expect(() => canonicalPairKey(UUID_A, UUID_A)).toThrow()
    expect(() => canonicalPairKey('not-a-uuid', UUID_A)).toThrow()
    expect(parsePairKey(`${UUID_A}:${UUID_B}`)).toEqual([UUID_A, UUID_B])
    expect(parsePairKey(`${UUID_B}:${UUID_A}`)).toBeNull()
  })
})
