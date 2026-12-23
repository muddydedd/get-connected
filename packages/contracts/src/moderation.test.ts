import { describe, expect, it } from 'vitest'
import {
  CHAT_MESSAGE_MAX_LENGTH,
  LIFELINES_MAX,
  MODERATION_CATEGORIES,
  MODERATION_RULE_LABELS,
  MODERATION_RULE_SUMMARIES,
  MODERATION_RULES_VERSION,
  PENALTY_SECONDS,
  chatMessageEventSchema,
  chatSendPayloadSchema,
  formatCountdown,
  moderationAppealRequestSchema,
  moderationStateSchema,
  moderationWarningSchema,
  warningCopy,
} from './moderation.js'

describe('moderation contract (Phase 13)', () => {
  it('fixes the rule version, lifelines, penalty length and category labels', () => {
    expect(MODERATION_RULES_VERSION.length).toBeLessThanOrEqual(16)
    expect(LIFELINES_MAX).toBe(4)
    expect(PENALTY_SECONDS).toBe(600)
    expect([...MODERATION_CATEGORIES]).toEqual([
      'harassment',
      'abusive_language',
      'hate_speech',
      'threats',
      'sexual_misconduct',
      'disrespect',
    ])
    for (const category of MODERATION_CATEGORIES) {
      expect(MODERATION_RULE_LABELS[category].length).toBeGreaterThan(3)
      expect(MODERATION_RULE_SUMMARIES[category].length).toBeGreaterThan(10)
    }
  })

  it('accepts a valid chat send and rejects blanks, oversize text and extra fields', () => {
    const base = { roomId: 'room-1', clientMessageId: 'msg-00000001', body: 'Hello there' }
    expect(chatSendPayloadSchema.safeParse(base).success).toBe(true)
    expect(chatSendPayloadSchema.safeParse({ ...base, body: '   ' }).success).toBe(false)
    expect(
      chatSendPayloadSchema.safeParse({ ...base, body: 'x'.repeat(CHAT_MESSAGE_MAX_LENGTH + 1) })
        .success,
    ).toBe(false)
    expect(chatSendPayloadSchema.safeParse({ ...base, senderId: 'forged' }).success).toBe(false)
    expect(chatSendPayloadSchema.safeParse({ ...base, clientMessageId: 'short' }).success).toBe(
      false,
    )
    expect(chatSendPayloadSchema.safeParse({ ...base, body: 42 }).success).toBe(false)
  })

  it('keeps warning and state payloads strict and bounded', () => {
    const warning = {
      messageId: 'msg-00000001',
      ruleCode: 'abusive_language',
      ruleLabel: 'Abusive language',
      category: 'abusive_language',
      lifelinesRemaining: 0,
      finalWarning: true,
      penaltySeconds: 600,
      at: '2026-12-21T10:00:00.000Z',
    }
    expect(moderationWarningSchema.safeParse(warning).success).toBe(true)
    expect(moderationWarningSchema.safeParse({ ...warning, lifelinesRemaining: 5 }).success).toBe(
      false,
    )
    expect(moderationWarningSchema.safeParse({ ...warning, text: 'leak' }).success).toBe(false)

    const state = {
      status: 'penalized',
      lifelinesRemaining: 0,
      finalWarning: true,
      penalty: {
        expiresAt: '2026-12-21T10:09:42.000Z',
        remainingSeconds: 582,
        penaltySeconds: 600,
        ruleCode: 'abusive_language',
        ruleLabel: 'Abusive language',
        penaltyRef: 'penalty-ref',
      },
      serverTime: '2026-12-21T10:00:00.000Z',
      ruleVersion: MODERATION_RULES_VERSION,
    }
    expect(moderationStateSchema.safeParse(state).success).toBe(true)
    expect(moderationStateSchema.safeParse({ ...state, status: 'banned' }).success).toBe(false)
    expect(moderationStateSchema.safeParse({ ...state, penalty: null }).success).toBe(true)
    expect(
      moderationStateSchema.safeParse({
        ...state,
        penalty: { ...state.penalty, remainingSeconds: 601 },
      }).success,
    ).toBe(false)
    expect(moderationStateSchema.safeParse({ ...state, serverTime: undefined }).success).toBe(false)
  })

  it('accepts a strict chat message event and a bounded appeal message', () => {
    const message = {
      roomId: 'room-1',
      messageId: 'msg-00000001',
      sender: { kind: 'member', publicRef: 'ref-1', nickname: 'Nadia', avatarKey: 'av-02' },
      body: 'Hello there',
      sentAt: '2026-12-21T10:00:00.000Z',
    }
    expect(chatMessageEventSchema.safeParse(message).success).toBe(true)
    expect(chatMessageEventSchema.safeParse({ ...message, body: '' }).success).toBe(false)
    expect(moderationAppealRequestSchema.safeParse({ message: 'short' }).success).toBe(false)
    expect(
      moderationAppealRequestSchema.safeParse({ message: 'Please review my penalty.' }).success,
    ).toBe(true)
    expect(moderationAppealRequestSchema.safeParse({ message: 'x'.repeat(1001) }).success).toBe(
      false,
    )
  })

  it('formats the countdown as mm:ss and writes the reference warning copy', () => {
    expect(formatCountdown(582)).toBe('09:42')
    expect(formatCountdown(600)).toBe('10:00')
    expect(formatCountdown(0)).toBe('00:00')
    expect(formatCountdown(-4)).toBe('00:00')
    expect(
      warningCopy({ ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true }),
    ).toEqual({
      heading: 'Final warning',
      body: 'Your message was blocked for abusive language. The next violation will disconnect you for 10 minutes.',
      lives: '0 lifelines remaining',
    })
    expect(
      warningCopy({ ruleLabel: 'Threats', lifelinesRemaining: 3, finalWarning: false }),
    ).toEqual({
      heading: 'Message blocked',
      body: 'Your message was blocked for threats. The next violation will use another lifeline.',
      lives: '3 lifelines remaining',
    })
    expect(
      warningCopy({ ruleLabel: 'Harassment', lifelinesRemaining: 1, finalWarning: false }).body,
    ).toContain('final warning')
  })
})
