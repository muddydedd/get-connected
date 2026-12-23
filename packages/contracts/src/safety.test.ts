import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_OPTIONS,
  FEEDBACK_TRANSITIONS,
  REPORT_CATEGORIES,
  REPORT_CATEGORY_LABELS,
  REPORT_CATEGORY_OPTIONS,
  REPORT_TRANSITIONS,
  canTransitionFeedback,
  canTransitionReport,
  feedbackCreateRequestSchema,
  guestBlockRequestSchema,
  ownerQueueQuerySchema,
  ownerReportTransitionRequestSchema,
  ownerFeedbackTransitionRequestSchema,
  reportBlockLabel,
  reportCreateRequestSchema,
  reportReceiptSchema,
  feedbackReceiptSchema,
} from './safety.js'

/**
 * Phase 15 unit tests: report/feedback wire schemas, category vocabularies
 * and the owner review transition tables.
 */

const SUBMISSION_ID = 'sub-00000001'

function validReport(overrides: Record<string, unknown> = {}) {
  return {
    submissionId: SUBMISSION_ID,
    roomId: 'room-abc123',
    target: { kind: 'member', ref: 'rafi-public-ref' },
    category: 'HARASSMENT',
    reason: 'They kept sending personal insults after I asked them to stop.',
    evidence: [{ messageId: 'msg-00000001' }],
    block: false,
    ...overrides,
  }
}

function validFeedback(overrides: Record<string, unknown> = {}) {
  return {
    submissionId: SUBMISSION_ID,
    nickname: 'Muddy',
    rating: 4,
    category: 'MATCHMAKING',
    body: 'I\u2019d love to see more suggested hobbies.',
    ...overrides,
  }
}

describe('report and feedback vocabularies', () => {
  it('matches the contract category lists exactly and in order', () => {
    expect(REPORT_CATEGORIES).toEqual([
      'HARASSMENT',
      'ABUSIVE_LANGUAGE',
      'BULLYING',
      'HATE_SPEECH',
      'SEXUAL_MISCONDUCT',
      'SPAM',
      'IMPERSONATION',
      'THREATS',
      'INAPPROPRIATE_BEHAVIOR',
      'OTHER',
    ])
    expect(REPORT_CATEGORY_OPTIONS.map((option) => option.label)).toEqual([
      'Harassment',
      'Abusive Language',
      'Bullying',
      'Hate Speech',
      'Sexual Misconduct',
      'Spam',
      'Impersonation',
      'Threats',
      'Inappropriate Behavior',
      'Other',
    ])
    expect(FEEDBACK_CATEGORIES).toEqual([
      'GENERAL_FEEDBACK',
      'BUG_REPORT',
      'FEATURE_REQUEST',
      'UI_UX',
      'MATCHMAKING',
      'GAMES',
      'SAFETY_MODERATION',
      'OTHER',
    ])
    expect(FEEDBACK_CATEGORY_OPTIONS.map((option) => option.label)).toEqual([
      'General Feedback',
      'Bug Report',
      'Feature Request',
      'UI/UX',
      'Matchmaking',
      'Games',
      'Safety and Moderation',
      'Other',
    ])
    for (const category of REPORT_CATEGORIES) {
      expect(REPORT_CATEGORY_LABELS[category].length).toBeGreaterThan(2)
    }
  })

  it('uses the privacy copy and block labels from the references', () => {
    expect(reportBlockLabel('Rafi')).toBe('Also block Rafi')
  })
})

describe('report create request', () => {
  it('accepts a complete report and trims the reason', () => {
    const parsed = reportCreateRequestSchema.parse(
      validReport({ reason: '   They kept insulting me.   ' }),
    )
    expect(parsed.reason).toBe('They kept insulting me.')
    expect(parsed.evidence).toEqual([{ messageId: 'msg-00000001' }])
    expect(parsed.block).toBe(false)
  })

  it('defaults evidence to empty and block to false', () => {
    const parsed = reportCreateRequestSchema.parse({
      submissionId: SUBMISSION_ID,
      roomId: 'room-1',
      target: { kind: 'guest', ref: 'guest_opaque_id_123456' },
      category: 'SPAM',
      reason: 'Posting the same advert repeatedly.',
    })
    expect(parsed.evidence).toEqual([])
    expect(parsed.block).toBe(false)
  })

  it('requires a non-blank reason', () => {
    expect(reportCreateRequestSchema.safeParse(validReport({ reason: '' })).success).toBe(false)
    expect(reportCreateRequestSchema.safeParse(validReport({ reason: '   \n\t ' })).success).toBe(
      false,
    )
    expect(
      reportCreateRequestSchema.safeParse(validReport({ reason: 'x'.repeat(2001) })).success,
    ).toBe(false)
    expect(
      reportCreateRequestSchema.safeParse(validReport({ reason: 'x'.repeat(2000) })).success,
    ).toBe(true)
  })

  it('requires a known category and a valid target', () => {
    expect(reportCreateRequestSchema.safeParse(validReport({ category: 'PRIVACY' })).success).toBe(
      false,
    )
    expect(reportCreateRequestSchema.safeParse(validReport({ category: 'Other' })).success).toBe(
      false,
    )
    expect(
      reportCreateRequestSchema.safeParse(validReport({ target: { kind: 'robot', ref: 'x' } }))
        .success,
    ).toBe(false)
    expect(
      reportCreateRequestSchema.safeParse(validReport({ target: { kind: 'member', ref: ' ' } }))
        .success,
    ).toBe(false)
  })

  it('rejects duplicate and oversized evidence lists and unknown keys', () => {
    const duplicate = validReport({
      evidence: [{ messageId: 'msg-00000001' }, { messageId: 'msg-00000001' }],
    })
    expect(reportCreateRequestSchema.safeParse(duplicate).success).toBe(false)
    const tooMany = validReport({
      evidence: Array.from({ length: 21 }, (_, i) => ({
        messageId: `msg-${String(i).padStart(8, '0')}`,
      })),
    })
    expect(reportCreateRequestSchema.safeParse(tooMany).success).toBe(false)
    expect(reportCreateRequestSchema.safeParse(validReport({ reporterUserId: 'u1' })).success).toBe(
      false,
    )
  })

  it('parses a receipt', () => {
    const receipt = reportReceiptSchema.parse({
      publicRef: '00000000-0000-4000-8000-000000000000',
      status: 'PENDING',
      category: 'HARASSMENT',
      evidenceCount: 1,
      createdAt: '2026-12-21T10:00:00.000Z',
      duplicate: false,
      blocked: true,
    })
    expect(receipt.status).toBe('PENDING')
    expect(receipt.blocked).toBe(true)
  })
})

describe('feedback create request', () => {
  it('accepts 1 to 5 whole stars and trims nickname and body', () => {
    for (const rating of [1, 2, 3, 4, 5]) {
      const parsed = feedbackCreateRequestSchema.parse(validFeedback({ rating }))
      expect(parsed.rating).toBe(rating)
    }
    const parsed = feedbackCreateRequestSchema.parse(
      validFeedback({ nickname: '  Muddy  ', body: '  Great rooms.  ' }),
    )
    expect(parsed.nickname).toBe('Muddy')
    expect(parsed.body).toBe('Great rooms.')
  })

  it('treats the nickname as optional', () => {
    expect(
      feedbackCreateRequestSchema.safeParse(validFeedback({ nickname: undefined })).success,
    ).toBe(true)
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ nickname: '   ' })).success).toBe(
      true,
    )
  })

  it('rejects ratings outside 1-5, fractions and missing stars', () => {
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ rating: 0 })).success).toBe(false)
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ rating: 6 })).success).toBe(false)
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ rating: 3.5 })).success).toBe(
      false,
    )
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ rating: null })).success).toBe(
      false,
    )
    expect(
      feedbackCreateRequestSchema.safeParse(validFeedback({ rating: undefined })).success,
    ).toBe(false)
  })

  it('requires non-blank feedback text, a known category and bounded nickname', () => {
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ body: '  ' })).success).toBe(false)
    expect(
      feedbackCreateRequestSchema.safeParse(validFeedback({ body: 'x'.repeat(2001) })).success,
    ).toBe(false)
    expect(
      feedbackCreateRequestSchema.safeParse(validFeedback({ category: 'PRIVACY' })).success,
    ).toBe(false)
    expect(
      feedbackCreateRequestSchema.safeParse(validFeedback({ nickname: 'n'.repeat(41) })).success,
    ).toBe(false)
    expect(feedbackCreateRequestSchema.safeParse(validFeedback({ userId: 'u1' })).success).toBe(
      false,
    )
  })

  it('parses a feedback receipt', () => {
    const receipt = feedbackReceiptSchema.parse({
      publicRef: '00000000-0000-4000-8000-000000000000',
      status: 'NEW',
      rating: 4,
      category: 'MATCHMAKING',
      createdAt: '2026-12-21T10:00:00.000Z',
      duplicate: false,
    })
    expect(receipt.rating).toBe(4)
  })
})

describe('guest block and owner review schemas', () => {
  it('validates a guest block request', () => {
    expect(guestBlockRequestSchema.parse({ ref: 'mbr_123' })).toEqual({ ref: 'mbr_123' })
    expect(guestBlockRequestSchema.safeParse({ ref: '' }).success).toBe(false)
    expect(guestBlockRequestSchema.safeParse({ ref: 'a', extra: 1 }).success).toBe(false)
  })

  it('allows only forward report transitions', () => {
    expect(REPORT_TRANSITIONS.PENDING).toEqual(['UNDER_REVIEW', 'DISMISSED'])
    expect(REPORT_TRANSITIONS.UNDER_REVIEW).toEqual(['RESOLVED', 'DISMISSED'])
    expect(REPORT_TRANSITIONS.RESOLVED).toEqual([])
    expect(REPORT_TRANSITIONS.DISMISSED).toEqual([])
    expect(canTransitionReport('PENDING', 'UNDER_REVIEW')).toBe(true)
    expect(canTransitionReport('PENDING', 'RESOLVED')).toBe(false)
    expect(canTransitionReport('PENDING', 'PENDING')).toBe(false)
    expect(canTransitionReport('UNDER_REVIEW', 'RESOLVED')).toBe(true)
    expect(canTransitionReport('UNDER_REVIEW', 'DISMISSED')).toBe(true)
    expect(canTransitionReport('UNDER_REVIEW', 'UNDER_REVIEW')).toBe(false)
    expect(canTransitionReport('RESOLVED', 'DISMISSED')).toBe(false)
    expect(canTransitionReport('DISMISSED', 'RESOLVED')).toBe(false)
  })

  it('allows only forward feedback transitions', () => {
    expect(FEEDBACK_TRANSITIONS.NEW).toEqual(['REVIEWED', 'ARCHIVED'])
    expect(FEEDBACK_TRANSITIONS.REVIEWED).toEqual(['ARCHIVED'])
    expect(FEEDBACK_TRANSITIONS.ARCHIVED).toEqual([])
    expect(canTransitionFeedback('NEW', 'REVIEWED')).toBe(true)
    expect(canTransitionFeedback('NEW', 'ARCHIVED')).toBe(true)
    expect(canTransitionFeedback('NEW', 'NEW')).toBe(false)
    expect(canTransitionFeedback('REVIEWED', 'ARCHIVED')).toBe(true)
    expect(canTransitionFeedback('REVIEWED', 'REVIEWED')).toBe(false)
    expect(canTransitionFeedback('ARCHIVED', 'REVIEWED')).toBe(false)
  })

  it('parses owner transition requests and queue queries', () => {
    expect(ownerReportTransitionRequestSchema.parse({ status: 'UNDER_REVIEW' })).toEqual({
      status: 'UNDER_REVIEW',
    })
    expect(ownerReportTransitionRequestSchema.safeParse({ status: 'PENDING' }).success).toBe(false)
    expect(
      ownerReportTransitionRequestSchema.safeParse({ status: 'RESOLVED', ownerNotes: '  Done  ' })
        .success,
    ).toBe(true)
    expect(ownerFeedbackTransitionRequestSchema.safeParse({ status: 'NEW' }).success).toBe(false)
    expect(ownerFeedbackTransitionRequestSchema.safeParse({ status: 'ARCHIVED' }).success).toBe(
      true,
    )
    expect(ownerQueueQuerySchema.parse({ status: 'NEW', limit: '25' })).toEqual({
      status: 'NEW',
      limit: 25,
    })
    expect(ownerQueueQuerySchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(ownerQueueQuerySchema.safeParse({ limit: 101 }).success).toBe(false)
  })
})
