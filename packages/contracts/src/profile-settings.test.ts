import { describe, expect, it } from 'vitest'
import {
  bioInputSchema,
  changePasswordRequestSchema,
  deletionRequestCreateSchema,
  describeSessionDevice,
  interestsUpdateRequestSchema,
  isPublicRef,
  privacyPatchSchema,
  profileRouteSegment,
  profileUpdateRequestSchema,
  avatarUpdateRequestSchema,
  updateDateOfBirthRequestSchema,
} from './index.js'

const UUID_A = '11111111-1111-4111-8111-111111111111'

describe('profile edit contract (P08.03)', () => {
  const valid = {
    nickname: 'Muddy',
    gender: 'MALE',
    bio: 'Chess after class?',
    universitySlug: 'nsu',
    major: { kind: 'catalog', slug: 'cse' },
  }

  it('accepts a complete edit and never accepts a tag, avatar or settings field', () => {
    expect(profileUpdateRequestSchema.parse(valid)).toEqual(valid)
    for (const extra of [
      { tag: '4Y22' },
      { avatarKey: 'av-02' },
      { settings: { theme: 'PURE_LIGHT' } },
      { role: 'OWNER' },
      { dateOfBirth: '2003-08-14' },
      { userId: UUID_A },
    ]) {
      expect(profileUpdateRequestSchema.safeParse({ ...valid, ...extra }).success).toBe(false)
    }
  })

  it('validates nickname, major and bio bounds', () => {
    expect(profileUpdateRequestSchema.safeParse({ ...valid, nickname: 'Muddy#4Y22' }).success).toBe(
      false,
    )
    expect(profileUpdateRequestSchema.safeParse({ ...valid, nickname: 'M' }).success).toBe(false)
    expect(profileUpdateRequestSchema.safeParse({ ...valid, universitySlug: 'NSU!' }).success).toBe(
      false,
    )
    expect(
      profileUpdateRequestSchema.safeParse({ ...valid, major: { kind: 'custom', name: '  ' } })
        .success,
    ).toBe(false)
    expect(
      profileUpdateRequestSchema.parse({
        ...valid,
        major: { kind: 'custom', name: 'Quantum Computing' },
      }).major,
    ).toEqual({ kind: 'custom', name: 'Quantum Computing' })
    expect(bioInputSchema.parse('   ')).toBeNull()
    expect(bioInputSchema.parse('a'.repeat(300))).toHaveLength(300)
    expect(bioInputSchema.safeParse('a'.repeat(301)).success).toBe(false)
    expect(bioInputSchema.parse('  line one\r\nline two  ')).toBe('line one\nline two')
    expect(bioInputSchema.safeParse('bell\u0007').success).toBe(false)
  })

  it('allows only allowlisted avatar ids', () => {
    expect(avatarUpdateRequestSchema.parse({ avatarKey: 'av-16' })).toEqual({ avatarKey: 'av-16' })
    expect(avatarUpdateRequestSchema.safeParse({ avatarKey: 'av-17' }).success).toBe(false)
    expect(
      avatarUpdateRequestSchema.safeParse({ avatarKey: 'av-01', url: 'https://x.test' }).success,
    ).toBe(false)
    expect(
      avatarUpdateRequestSchema.safeParse({ avatarKey: 'https://evil.test/a.png' }).success,
    ).toBe(false)
  })

  it('dedupes interest slugs, caps the list and normalises hobby tags', () => {
    const parsed = interestsUpdateRequestSchema.parse({
      interests: ['gaming', 'gaming', 'music'],
      hobbies: ['#Coding', 'coding', '#Chess'],
    })
    expect(parsed.interests).toEqual(['gaming', 'music'])
    expect(parsed.hobbies).toHaveLength(2)
    expect(interestsUpdateRequestSchema.parse({ interests: [] })).toEqual({
      interests: [],
      hobbies: [],
    })
    expect(
      interestsUpdateRequestSchema.safeParse({
        interests: Array.from({ length: 33 }, (_, i) => `i${i}`),
      }).success,
    ).toBe(false)
    expect(interestsUpdateRequestSchema.safeParse({ interests: ['Gaming'] }).success).toBe(false)
    expect(
      interestsUpdateRequestSchema.safeParse({ interests: ['gaming'], extra: 1 }).success,
    ).toBe(false)
  })
})

describe('privacy and reauthentication contract (P08.04)', () => {
  it('accepts partial privacy patches and rejects empty or unknown keys', () => {
    expect(privacyPatchSchema.parse({ showPresence: false })).toEqual({ showPresence: false })
    expect(privacyPatchSchema.parse({ ageVisibility: 'SHOWN', discoverable: false })).toEqual({
      ageVisibility: 'SHOWN',
      discoverable: false,
    })
    expect(privacyPatchSchema.safeParse({}).success).toBe(false)
    expect(privacyPatchSchema.safeParse({ theme: 'PURE_LIGHT' }).success).toBe(false)
    expect(privacyPatchSchema.safeParse({ discoverable: 'yes' }).success).toBe(false)
  })

  it('requires the current password and a different strong new password', () => {
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'OldPassw0rd!',
        newPassword: 'NewPassw0rd!',
      }).success,
    ).toBe(true)
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'SamePassw0rd',
        newPassword: 'SamePassw0rd',
      }).success,
    ).toBe(false)
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'OldPassw0rd!',
        newPassword: 'short1',
      }).success,
    ).toBe(false)
    expect(
      changePasswordRequestSchema.safeParse({
        currentPassword: 'OldPassw0rd!',
        newPassword: 'NewPassw0rd!',
        confirmPassword: 'NewPassw0rd!',
      }).success,
    ).toBe(false)
  })

  it('validates date-of-birth edits and password-confirmed deletion requests', () => {
    expect(
      updateDateOfBirthRequestSchema.safeParse({ password: 'x', dateOfBirth: '2003-08-14' })
        .success,
    ).toBe(true)
    expect(
      updateDateOfBirthRequestSchema.safeParse({ password: 'x', dateOfBirth: '2003-02-30' })
        .success,
    ).toBe(false)
    expect(
      updateDateOfBirthRequestSchema.safeParse({ password: 'x', dateOfBirth: '14/08/2003' })
        .success,
    ).toBe(false)
    expect(deletionRequestCreateSchema.parse({ password: 'x' })).toEqual({ password: 'x' })
    expect(deletionRequestCreateSchema.parse({ password: 'x', reason: '   ' })).toEqual({
      password: 'x',
    })
    expect(deletionRequestCreateSchema.safeParse({}).success).toBe(false)
    expect(
      deletionRequestCreateSchema.safeParse({ password: 'x', reason: 'a'.repeat(301) }).success,
    ).toBe(false)
  })
})

describe('profile reference and session device helpers', () => {
  it('keeps the opaque UUID as is and URL-encodes handles', () => {
    expect(isPublicRef(UUID_A)).toBe(true)
    expect(isPublicRef('Muddy#4Y22')).toBe(false)
    expect(profileRouteSegment(UUID_A.toUpperCase())).toBe(UUID_A)
    expect(profileRouteSegment('Muddy#4Y22')).toBe('Muddy%234Y22')
  })

  it('describes devices only from the stored user-agent label, never inventing a location', () => {
    expect(
      describeSessionDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
      ),
    ).toBe('Windows · Edge')
    expect(
      describeSessionDevice(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('Android · Chrome')
    expect(
      describeSessionDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Firefox/141.0'),
    ).toBe('macOS · Firefox')
    expect(describeSessionDevice(null)).toBe('Unknown device')
    expect(describeSessionDevice('curl/8.0')).toBe('Unknown device')
  })
})
