import { describe, expect, it } from 'vitest'
import {
  FRIEND_ACTIONS,
  FRIEND_LOOKUP_NOT_FOUND,
  FRIENDS_LIST_LIMIT,
  GUEST_BLOCK_LIMIT,
  INTERACTION_DENIALS,
  INTERACTION_DENIAL_MESSAGES,
  blockCreateRequestSchema,
  blockedMemberSchema,
  friendActionResponseSchema,
  friendActionSchema,
  friendHandleRequestSchema,
  friendHandleSchema,
  friendMetaLine,
  friendsOverviewSchema,
  formatFriendHandle,
  interactionAllowed,
  interactionDecisionSchema,
  interactionDenied,
  isFriendsOverviewEmpty,
  sendFriendRequestResponseSchema,
} from './friends.js'

const REF = '00000000-0000-4000-8000-000000000161'

describe('friendHandleSchema (exact full-handle input, P10.01)', () => {
  it('accepts a full Name#TAG, trimming the ends and upper-casing the tag', () => {
    expect(friendHandleSchema.parse('Nadia#Y82A')).toBe('Nadia#Y82A')
    expect(friendHandleSchema.parse('  Nadia#y82a  ')).toBe('Nadia#Y82A')
    expect(friendHandleSchema.parse('tisha#9bc2')).toBe('tisha#9BC2')
    // Nickname casing is preserved for display; the API matches it case-insensitively.
    expect(friendHandleSchema.parse('mUdDy#4y22')).toBe('mUdDy#4Y22')
  })

  it('accepts letters, digits, marks, spaces and . _ - in the nickname', () => {
    expect(friendHandleSchema.parse('Md. Rafi_01#a1b2')).toBe('Md. Rafi_01#A1B2')
    expect(friendHandleSchema.parse('AB#0000')).toBe('AB#0000')
    expect(friendHandleSchema.parse('তুমি#ab12')).toBe('তুমি#AB12')
  })

  it('rejects partial handles, missing or malformed tags and illegal characters', () => {
    for (const value of [
      '',
      '   ',
      'Nadia',
      'Nadia#',
      '#Y82A',
      'Nadia#Y82',
      'Nadia#Y82A1',
      'Nadia#Y82!',
      'Nadia#',
      'A#Y82A',
      'Nadia#Y82A#Z',
      'Nadia@Y82A',
      'Nadia!Y#Y82A',
      `${'N'.repeat(21)}#Y82A`,
      'Nadia#Y82A#',
    ]) {
      expect(friendHandleSchema.safeParse(value).success, JSON.stringify(value)).toBe(false)
    }
    // A hash inside the nickname splits at the first '#': 'Na#dia#Y82A' has an
    // invalid tag after the first separator and must be rejected.
    expect(friendHandleSchema.safeParse('Na#dia#Y82A').success).toBe(false)
    // Surrounding whitespace is always trimmed away, never part of the tag.
    expect(friendHandleSchema.parse('Nadia#Y82A ')).toBe('Nadia#Y82A')
    expect(friendHandleSchema.parse('\tNadia#y82a\n')).toBe('Nadia#Y82A')
  })

  it('friendHandleRequestSchema is a strict { handle } object', () => {
    expect(friendHandleRequestSchema.parse({ handle: ' Nadia#y82a ' })).toEqual({
      handle: 'Nadia#Y82A',
    })
    expect(friendHandleRequestSchema.safeParse({ handle: 'Nadia' }).success).toBe(false)
    expect(friendHandleRequestSchema.safeParse({ handle: 'Nadia#Y82A', ref: REF }).success).toBe(
      false,
    )
    expect(friendHandleRequestSchema.safeParse({}).success).toBe(false)
  })

  it('blockCreateRequestSchema trims the opaque ref and nothing else', () => {
    expect(blockCreateRequestSchema.parse({ ref: `  ${REF}  ` })).toEqual({ ref: REF })
    expect(blockCreateRequestSchema.parse({ ref: 'Nadia#Y82A' })).toEqual({ ref: 'Nadia#Y82A' })
    expect(blockCreateRequestSchema.safeParse({ ref: '   ' }).success).toBe(false)
    expect(blockCreateRequestSchema.safeParse({ ref: REF, reason: 'spam' }).success).toBe(false)
    expect(blockCreateRequestSchema.safeParse({}).success).toBe(false)
  })
})

describe('friends contracts', () => {
  it('keeps the documented limits and the neutral lookup message', () => {
    expect(FRIENDS_LIST_LIMIT).toBe(500)
    expect(GUEST_BLOCK_LIMIT).toBe(50)
    expect(FRIEND_LOOKUP_NOT_FOUND).toBe('No member found with that account ID.')
  })

  it('blocked entries are member summaries only: an extra presence field is rejected', () => {
    const summary = { publicRef: REF, nickname: 'Nadia', tag: 'Y82A', avatarKey: 'av-02' }
    const blocked = { ...summary, blockedAt: '2026-12-19T10:00:00.000Z' }
    expect(blockedMemberSchema.parse(blocked)).toEqual(blocked)
    expect(blockedMemberSchema.safeParse({ ...blocked, presence: 'ONLINE' }).success).toBe(false)
    expect(blockedMemberSchema.safeParse({ ...blocked, gender: 'FEMALE' }).success).toBe(false)
    expect(blockedMemberSchema.safeParse(summary).success).toBe(false)
    expect(blockedMemberSchema.safeParse({ ...blocked, blockedAt: 'yesterday' }).success).toBe(
      false,
    )
  })

  it('overview, action and outcome objects are strict and use the fixed enums', () => {
    const overview = {
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [
        {
          publicRef: REF,
          nickname: 'Nadia',
          tag: 'Y82A',
          avatarKey: 'av-02',
          blockedAt: '2026-12-19T10:00:00.000Z',
        },
      ],
      counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 1 },
    }
    expect(friendsOverviewSchema.parse(overview)).toEqual(overview)
    expect(friendsOverviewSchema.safeParse({ ...overview, extra: true }).success).toBe(false)
    expect(
      friendsOverviewSchema.safeParse({
        ...overview,
        counts: { ...overview.counts, blocked: -1 },
      }).success,
    ).toBe(false)

    expect(FRIEND_ACTIONS).toEqual([
      'ACCEPTED',
      'DECLINED',
      'CANCELLED',
      'REMOVED',
      'BLOCKED',
      'UNBLOCKED',
    ])
    expect(friendActionSchema.safeParse('ACCEPTED').success).toBe(true)
    expect(friendActionSchema.safeParse('SENT').success).toBe(false)
    expect(friendActionResponseSchema.parse({ action: 'BLOCKED', overview }).action).toBe('BLOCKED')
    expect(sendFriendRequestResponseSchema.parse({ outcome: 'PENDING', overview }).outcome).toBe(
      'PENDING',
    )
    expect(sendFriendRequestResponseSchema.parse({ outcome: 'ACCEPTED', overview }).outcome).toBe(
      'ACCEPTED',
    )
    expect(sendFriendRequestResponseSchema.safeParse({ outcome: 'SENT', overview }).success).toBe(
      false,
    )
  })
})

describe('interaction policy contracts (P10.03)', () => {
  it('allowed has no reason; denied always carries one', () => {
    expect(interactionAllowed()).toEqual({ allowed: true, reason: null })
    for (const reason of INTERACTION_DENIALS) {
      expect(interactionDenied(reason)).toEqual({ allowed: false, reason })
    }
    expect(interactionDenied('BLOCKED')).not.toBe(interactionDenied('GUEST_BLOCKED'))
  })

  it('the decision schema enforces the allowed/reason invariant', () => {
    expect(interactionDecisionSchema.parse({ allowed: true, reason: null })).toEqual({
      allowed: true,
      reason: null,
    })
    expect(interactionDecisionSchema.parse({ allowed: false, reason: 'BLOCKED' })).toEqual({
      allowed: false,
      reason: 'BLOCKED',
    })
    expect(interactionDecisionSchema.safeParse({ allowed: true, reason: 'BLOCKED' }).success).toBe(
      false,
    )
    expect(interactionDecisionSchema.safeParse({ allowed: false, reason: null }).success).toBe(
      false,
    )
    expect(interactionDecisionSchema.safeParse({ allowed: false, reason: 'SELF' }).success).toBe(
      true,
    )
    expect(
      interactionDecisionSchema.safeParse({ allowed: false, reason: 'SHADOWBANNED' }).success,
    ).toBe(false)
    expect(
      interactionDecisionSchema.safeParse({ allowed: true, reason: null, extra: 1 }).success,
    ).toBe(false)
  })

  it('every denial has neutral copy and blocked states never name a blocker', () => {
    for (const reason of INTERACTION_DENIALS) {
      const message = INTERACTION_DENIAL_MESSAGES[reason]
      expect(typeof message).toBe('string')
      expect(message.length).toBeGreaterThan(0)
      expect(message).not.toMatch(/block(ed)? you/i)
      expect(message).not.toContain('#')
    }
    // A blocked pair gets the same sentence whichever side is asking, so the
    // policy cannot be used to discover who blocked whom.
    expect(INTERACTION_DENIAL_MESSAGES.BLOCKED).toBe(INTERACTION_DENIAL_MESSAGES.GUEST_BLOCKED)
    expect(INTERACTION_DENIAL_MESSAGES.BLOCKED).toBe(INTERACTION_DENIAL_MESSAGES.ACCOUNT_INACTIVE)
    expect(INTERACTION_DENIAL_MESSAGES.SELF).toBe('You cannot interact with yourself.')
  })
})

describe('friends display helpers', () => {
  it('formatFriendHandle joins nickname and tag with a hash', () => {
    expect(formatFriendHandle('Nadia', 'Y82A')).toBe('Nadia#Y82A')
    expect(formatFriendHandle('Md. Rafi', '0042')).toBe('Md. Rafi#0042')
  })

  it('friendMetaLine joins the present parts with double-spaced middle dots', () => {
    expect(friendMetaLine({ universityShortName: 'BRACU', gender: 'FEMALE' })).toBe(
      'BRACU  \u00b7  F',
    )
    expect(friendMetaLine({ universityShortName: 'BUET', gender: 'MALE' })).toBe('BUET  \u00b7  M')
    expect(friendMetaLine({ universityShortName: 'DU', gender: 'FEMALE' }, 3)).toBe(
      'DU  \u00b7  F  \u00b7  3 shared interests',
    )
    // Zero or unknown shared interests are omitted rather than shown as "0".
    expect(friendMetaLine({ universityShortName: 'DU', gender: 'FEMALE' }, 0)).toBe('DU  \u00b7  F')
    expect(friendMetaLine({ universityShortName: 'DU', gender: 'FEMALE' }, null)).toBe(
      'DU  \u00b7  F',
    )
    // A missing university drops only that part.
    expect(friendMetaLine({ universityShortName: null, gender: 'MALE' })).toBe('M')
    expect(friendMetaLine({ universityShortName: null, gender: 'MALE' }, 1)).toBe(
      'M  \u00b7  1 shared interests',
    )
  })

  it('isFriendsOverviewEmpty is true only when every tab is empty', () => {
    const empty = {
      friends: [],
      incoming: [],
      outgoing: [],
      blocked: [],
      counts: { friends: 0, incoming: 0, outgoing: 0, blocked: 0 },
    }
    expect(isFriendsOverviewEmpty(empty)).toBe(true)
    expect(
      isFriendsOverviewEmpty({
        ...empty,
        friends: [
          {
            publicRef: REF,
            nickname: 'Nadia',
            tag: 'Y82A',
            avatarKey: 'av-02',
            gender: 'FEMALE',
            universityShortName: 'BRACU',
            presence: 'ONLINE',
            friendsSince: '2025-02-14T10:00:00.000Z',
          },
        ],
      }),
    ).toBe(false)
    expect(
      isFriendsOverviewEmpty({
        ...empty,
        outgoing: [
          {
            publicRef: REF,
            nickname: 'Nadia',
            tag: 'Y82A',
            avatarKey: 'av-02',
            gender: 'FEMALE',
            universityShortName: 'BRACU',
            presence: null,
            requestId: '00000000-0000-4000-8000-0000000001b1',
            createdAt: '2026-12-18T09:00:00.000Z',
          },
        ],
      }),
    ).toBe(false)
    expect(
      isFriendsOverviewEmpty({
        ...empty,
        blocked: [
          {
            publicRef: REF,
            nickname: 'Nadia',
            tag: 'Y82A',
            avatarKey: 'av-02',
            blockedAt: '2026-12-19T10:00:00.000Z',
          },
        ],
      }),
    ).toBe(false)
  })
})
