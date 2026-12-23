import { z } from 'zod'
import { roomMemberSchema } from './matchmaking.js'

// Same shapes as the Phase 11 socket envelopes; declared locally so this
// module never imports `events.ts` (which imports these schemas back).
const socketRequestIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'requestId must be 8-64 URL-safe characters')
const socketIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'idempotencyKey must be 8-64 URL-safe characters')
const messageIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{8,64}$/, 'messageId must be 8-64 URL-safe characters')

/**
 * Moderation contract (Phase 13, P13.01-P13.05).
 *
 * One shared vocabulary for the classifier, the API moderation service, the
 * socket transport and the web client:
 *  - the six chat-rule categories (rule code === category) and their labels;
 *  - the lifeline and penalty constants (4 lifelines, 600-second penalty);
 *  - the chat message limits (stranger chat and private messages share them);
 *  - strict payload schemas for `chat:send`, `moderation:sync`,
 *    `moderation:warning`, `moderation:state`, `chat:message` and the appeal
 *    endpoint.
 *
 * Pure: no Node or browser globals, safe to import from both runtimes.
 */

/** Version tag stored with every moderation event (`rule_version`, VarChar 16). */
export const MODERATION_RULES_VERSION = '2026.12-v1'

export const MODERATION_CATEGORIES = [
  'harassment',
  'abusive_language',
  'hate_speech',
  'threats',
  'sexual_misconduct',
  'disrespect',
] as const
export type ModerationCategory = (typeof MODERATION_CATEGORIES)[number]
export const moderationCategorySchema = z.enum(MODERATION_CATEGORIES)

/**
 * Rule code used in events and warnings. One code per rule category: the
 * warning names the rule ("abusive language") and its remaining lifelines.
 */
export const MODERATION_RULE_CODES = MODERATION_CATEGORIES
export type ModerationRuleCode = ModerationCategory

/** Human-readable rule label shown in warnings, the appeal page and docs. */
export const MODERATION_RULE_LABELS: Readonly<Record<ModerationCategory, string>> = {
  harassment: 'Harassment',
  abusive_language: 'Abusive language',
  hate_speech: 'Hate speech',
  threats: 'Threats',
  sexual_misconduct: 'Sexual misconduct',
  disrespect: 'Disrespect',
}

/** Short descriptions of what each rule forbids (guidelines / room rules). */
export const MODERATION_RULE_SUMMARIES: Readonly<Record<ModerationCategory, string>> = {
  harassment: 'Targeting someone with put-downs or telling them to harm themselves.',
  abusive_language: 'Insults, slurs and profanity aimed at another person.',
  hate_speech:
    'Attacks or slurs against a group because of religion, ethnicity, gender or disability.',
  threats: 'Threatening violence, exposure or other harm to someone.',
  sexual_misconduct: 'Sexual comments, requests for images or unwanted sexual attention.',
  disrespect: 'Mocking or belittling room members, including usernames and personal details.',
}

/** Lifelines every principal starts with. */
export const LIFELINES_MAX = 4
/** Automated penalty after the fifth confirmed violation (ten minutes). */
export const PENALTY_SECONDS = 600
/** Lower bound accepted for `MODERATION_PENALTY_SECONDS` (tests use 5 s). */
export const PENALTY_SECONDS_MIN = 5

/** Chat message limits shared by stranger chat and private messages. */
export const CHAT_MESSAGE_MIN_LENGTH = 1
export const CHAT_MESSAGE_MAX_LENGTH = 500

/**
 * Spam throttling is separate from confirmed abuse (P13.02): a burst above
 * this budget is throttled with `SPAM_THROTTLED`, never counted as a
 * violation and never deducts a lifeline.
 */
export const CHAT_SPAM_WINDOW_SECONDS = 10
export const CHAT_SPAM_MAX_MESSAGES = 6

/** Appeal message limits (POST /api/moderation/appeal). */
export const APPEAL_MESSAGE_MIN_LENGTH = 10
export const APPEAL_MESSAGE_MAX_LENGTH = 1000

/**
 * Browser-keyed enforcement reference cookie for guests (Phase 13, P13.05).
 * Random token, HttpOnly, 24h Max-Age; the stored references are HMACs of the
 * token and are never derived from the nickname, guest id or member session.
 */
export const BROWSER_COOKIE = 'gc_browser'
export const BROWSER_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60

export const MODERATION_SURFACES = ['room', 'dm'] as const
export type ModerationSurface = (typeof MODERATION_SURFACES)[number]

// ---------------------------------------------------------------------------
// Client -> server payloads (strict)
// ---------------------------------------------------------------------------

const envelopeFields = {
  requestId: socketRequestIdSchema.optional(),
  idempotencyKey: socketIdempotencyKeySchema.optional(),
}

/**
 * `chat:send` posts one message to the stranger room the caller is currently
 * in. `clientMessageId` is the principal's message id: retries with the same
 * id are deduplicated and never deduct a second lifeline.
 */
export const chatSendPayloadSchema = z
  .object({
    ...envelopeFields,
    roomId: z.string().min(1).max(64),
    clientMessageId: messageIdSchema,
    body: z
      .string()
      .min(CHAT_MESSAGE_MIN_LENGTH)
      .max(CHAT_MESSAGE_MAX_LENGTH)
      .refine((value) => value.trim().length > 0, 'Message must not be blank'),
  })
  .strict()
export type ChatSendPayload = z.infer<typeof chatSendPayloadSchema>

/** `moderation:sync` asks for the caller's own moderation state. */
export const moderationSyncPayloadSchema = z.object(envelopeFields).strict()
export type ModerationSyncPayload = z.infer<typeof moderationSyncPayloadSchema>

// ---------------------------------------------------------------------------
// Server -> client payloads
// ---------------------------------------------------------------------------

/** Private warning sent to the offender's own sockets (all tabs). */
export const moderationWarningSchema = z
  .object({
    /** Client message id that was blocked (echoed so the sender can mark it failed). */
    messageId: z.string().min(1).max(64),
    ruleCode: moderationCategorySchema,
    ruleLabel: z.string().min(1).max(48),
    category: moderationCategorySchema,
    /** Lifelines left after this violation: 3, 2, 1 or 0. */
    lifelinesRemaining: z.number().int().min(0).max(LIFELINES_MAX),
    /** True on the fourth confirmed violation (0 lifelines remaining). */
    finalWarning: z.boolean(),
    /** Penalty applied by the next violation, in seconds. */
    penaltySeconds: z.number().int().positive(),
    at: z.string().min(1).max(40),
  })
  .strict()
export type ModerationWarning = z.infer<typeof moderationWarningSchema>

export const penaltyStateSchema = z
  .object({
    /** Server-clock deadline of the penalty (ISO-8601 UTC). */
    expiresAt: z.string().min(1).max(40),
    /** Whole seconds left at `serverTime` (0 when the penalty just ended). */
    remainingSeconds: z.number().int().min(0).max(PENALTY_SECONDS),
    /** Total length of the penalty in seconds (600). */
    penaltySeconds: z.number().int().positive(),
    ruleCode: moderationCategorySchema,
    ruleLabel: z.string().min(1).max(48),
    /** Public reference of the penalty row (members); opaque for guests. */
    penaltyRef: z.string().min(1).max(64),
  })
  .strict()
export type PenaltyState = z.infer<typeof penaltyStateSchema>

/**
 * The caller's own moderation state. `serverTime` lets the client run the
 * countdown from `expiresAt` without trusting its own clock.
 */
export const moderationStateSchema = z
  .object({
    status: z.enum(['clear', 'warned', 'penalized']),
    lifelinesRemaining: z.number().int().min(0).max(LIFELINES_MAX),
    /** True when lifelines are exhausted: the next violation applies the penalty. */
    finalWarning: z.boolean(),
    penalty: penaltyStateSchema.nullable(),
    serverTime: z.string().min(1).max(40),
    ruleVersion: z.string().min(1).max(16),
  })
  .strict()
export type ModerationState = z.infer<typeof moderationStateSchema>

/** Acknowledgement data of `chat:send` when the message was delivered. */
export const chatSendResultSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    messageId: z.string().min(1).max(64),
    sentAt: z.string().min(1).max(40),
  })
  .strict()
export type ChatSendResult = z.infer<typeof chatSendResultSchema>

/**
 * Delivered stranger-chat message. Emitted only after the moderation gate
 * accepted the text, to every current room member's own server room.
 */
export const chatMessageEventSchema = z
  .object({
    roomId: z.string().min(1).max(64),
    messageId: z.string().min(1).max(64),
    sender: roomMemberSchema,
    /** Original display text of an allowed message (never normalised). */
    body: z.string().min(1).max(CHAT_MESSAGE_MAX_LENGTH),
    sentAt: z.string().min(1).max(40),
  })
  .strict()
export type ChatMessageEvent = z.infer<typeof chatMessageEventSchema>

// ---------------------------------------------------------------------------
// HTTP: moderation state and appeals
// ---------------------------------------------------------------------------

export const moderationStateResponseSchema = moderationStateSchema

export const moderationAppealRequestSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(APPEAL_MESSAGE_MIN_LENGTH, 'Tell the owner what happened in a little more detail')
      .max(APPEAL_MESSAGE_MAX_LENGTH),
  })
  .strict()
export type ModerationAppealRequest = z.infer<typeof moderationAppealRequestSchema>

export const APPEAL_STATUSES = ['OPEN', 'UNDER_REVIEW', 'GRANTED', 'DENIED'] as const
export const appealStatusSchema = z.enum(APPEAL_STATUSES)
export type AppealStatus = (typeof APPEAL_STATUSES)[number]

export const moderationAppealResponseSchema = z
  .object({
    appeal: z
      .object({
        publicRef: z.string().uuid(),
        status: appealStatusSchema,
        createdAt: z.string().min(1).max(40),
      })
      .strict(),
  })
  .strict()
export type ModerationAppealResponse = z.infer<typeof moderationAppealResponseSchema>

/** Anonymous aggregate moderation counters (phase 21 reporting). */
export const MODERATION_ANALYTICS_METRICS = [
  'moderation_messages_blocked',
  'moderation_penalties_applied',
  'moderation_appeals_created',
] as const
export type ModerationAnalyticsMetric = (typeof MODERATION_ANALYTICS_METRICS)[number]

/**
 * Display copy for the warning dialog and the penalty page. Kept here so the
 * client and the tests that assert the accessible copy use the same strings.
 */
export function warningCopy(input: {
  ruleLabel: string
  lifelinesRemaining: number
  finalWarning: boolean
}): { heading: string; body: string; lives: string } {
  const rule = input.ruleLabel.toLowerCase()
  const lives = `${input.lifelinesRemaining} ${input.lifelinesRemaining === 1 ? 'lifeline' : 'lifelines'} remaining`
  if (input.finalWarning) {
    return {
      heading: 'Final warning',
      body: `Your message was blocked for ${rule}. The next violation will disconnect you for 10 minutes.`,
      lives,
    }
  }
  const next =
    input.lifelinesRemaining === 1
      ? 'The next violation will be your final warning.'
      : 'The next violation will use another lifeline.'
  return {
    heading: 'Message blocked',
    body: `Your message was blocked for ${rule}. ${next}`,
    lives,
  }
}

/** `mm:ss` label for a countdown of whole seconds (e.g. 582 -> "09:42"). */
export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
