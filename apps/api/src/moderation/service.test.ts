import { describe, expect, it } from 'vitest'
import {
  LIFELINES_MAX,
  MODERATION_RULES_VERSION,
  PENALTY_SECONDS,
  moderationStateSchema,
  moderationWarningSchema,
} from '@getconnected/contracts'
import type { PrismaClient } from '@getconnected/db'
import { MemoryLiveState, type LiveState } from '../live-state.js'
import type { Logger } from '../logger.js'
import { formatCountdown } from '@getconnected/contracts'
import {
  createModerationService,
  moderationRefOf,
  toModerationStatePayload,
  toWarningPayload,
  type ModerationPrincipal,
} from './service.js'

interface LogLine {
  readonly level: string
  readonly message: string
  readonly fields?: Record<string, unknown>
}

function captureLogger(): { logger: Logger; lines: LogLine[] } {
  const lines: LogLine[] = []
  const push = (level: string) => (message: string, fields?: Record<string, unknown>) => {
    lines.push({ level, message, ...(fields ? { fields } : {}) })
  }
  const logger: Logger = {
    trace: push('trace'),
    debug: push('debug'),
    info: push('info'),
    warn: push('warn'),
    error: push('error'),
    fatal: push('fatal'),
    child: () => logger,
  }
  return { logger, lines }
}

function setup(options: { penaltySeconds?: number; prisma?: PrismaClient } = {}) {
  const liveState = new MemoryLiveState()
  const { logger, lines } = captureLogger()
  let clockMs = Date.parse('2026-12-21T10:00:00.000Z')
  const now = () => new Date(clockMs)
  const service = createModerationService({
    liveState,
    prisma: options.prisma ?? ({} as unknown as PrismaClient),
    logger,
    now,
    ...(options.penaltySeconds ? { penaltySeconds: options.penaltySeconds } : {}),
  })
  return {
    liveState,
    logger,
    lines,
    service,
    now,
    setClock: (ms: number) => {
      clockMs = ms
    },
    advanceSeconds: (seconds: number) => {
      clockMs += seconds * 1000
    },
  }
}

let messageCounter = 0
function messageId(): string {
  messageCounter += 1
  return `msg-${String(messageCounter).padStart(8, '0')}`
}

const guest: ModerationPrincipal = { kind: 'browser', browserRef: 'browser-ref-guest-1' }

describe('moderation service: guest lifelines and penalties (Phase 13, P13.03)', () => {
  it('deducts four lifelines (3, 2, 1, 0) then applies the 600 s penalty on the fifth violation', async () => {
    const t = setup()
    const start = t.now().getTime()
    const expected = [
      { remaining: 3, final: false },
      { remaining: 2, final: false },
      { remaining: 1, final: false },
      { remaining: 0, final: true },
    ]
    for (const step of expected) {
      const outcome = await t.service.moderateAndAuthorize({
        principal: guest,
        messageId: messageId(),
        text: 'fuck you',
        surface: 'room',
        channelRef: 'room-1',
      })
      expect(outcome.kind).toBe('blocked')
      if (outcome.kind !== 'blocked') return
      expect(outcome.lifelinesRemaining).toBe(step.remaining)
      expect(outcome.finalWarning).toBe(step.final)
      expect(outcome.ruleCode).toBe('abusive_language')
      expect(outcome.replayed).toBe(false)
      expect(outcome.text).toBeUndefined()
      const state = await t.service.getState(guest)
      expect(state?.lifelinesRemaining).toBe(step.remaining)
      expect(state?.finalWarning).toBe(step.final)
      expect(state?.status).toBe('warned')
    }

    const fifth = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'fuck you',
      surface: 'room',
      channelRef: 'room-1',
    })
    expect(fifth.kind).toBe('penalty_applied')
    if (fifth.kind !== 'penalty_applied') return
    expect(fifth.penalty.expiresAt.getTime()).toBe(start + PENALTY_SECONDS * 1000)
    expect(fifth.penalty.ruleCode).toBe('abusive_language')
    expect(fifth.state.status).toBe('penalized')
    expect(fifth.state.lifelinesRemaining).toBe(0)

    const payload = toModerationStatePayload(fifth.state, t.service.penaltySeconds)
    expect(moderationStateSchema.safeParse(payload).success).toBe(true)
    expect(payload.penalty?.remainingSeconds).toBe(600)

    // While the penalty runs, even a benign message is refused and the
    // classifier never runs a new lifeline deduction.
    t.advanceSeconds(18)
    const during = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'Hello everyone',
      surface: 'room',
    })
    expect(during.kind).toBe('penalty_active')
    if (during.kind !== 'penalty_active') return
    const duringPayload = toModerationStatePayload(during.state, t.service.penaltySeconds)
    expect(formatCountdown(duringPayload.penalty?.remainingSeconds ?? 0)).toBe('09:42')
    expect(await t.service.isPenalized(guest)).toBe(true)
    await t.liveState.close()
  })

  it('stays blocked at 599 s and restores four lifelines at exactly 600 s', async () => {
    const t = setup()
    for (let i = 0; i < 4; i += 1) {
      const outcome = await t.service.moderateAndAuthorize({
        principal: guest,
        messageId: messageId(),
        text: 'kill yourself',
        surface: 'room',
      })
      expect(outcome.kind).toBe('blocked')
    }
    const fifth = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'kill yourself',
      surface: 'room',
    })
    expect(fifth.kind).toBe('penalty_applied')

    t.advanceSeconds(599)
    const blockedAt599 = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'Hello everyone',
      surface: 'room',
    })
    expect(blockedAt599.kind).toBe('penalty_active')
    const stateAt599 = await t.service.getState(guest)
    expect(stateAt599?.penalty).not.toBeNull()
    expect(toModerationStatePayload(stateAt599!, 600).penalty?.remainingSeconds).toBe(1)
    expect(await t.service.isPenalized(guest)).toBe(true)

    t.advanceSeconds(1)
    const stateAt600 = await t.service.getState(guest)
    expect(stateAt600?.status).toBe('clear')
    expect(stateAt600?.lifelinesRemaining).toBe(LIFELINES_MAX)
    expect(stateAt600?.penalty).toBeNull()
    expect(await t.service.isPenalized(guest)).toBe(false)

    const allowed = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'Hello everyone',
      surface: 'room',
    })
    expect(allowed.kind).toBe('allowed')
    if (allowed.kind !== 'allowed') return
    expect(allowed.text).toBe('Hello everyone')
    await t.liveState.close()
  })

  it('honours a shorter configured penalty length (test knob) and records history', async () => {
    const t = setup({ penaltySeconds: 5 })
    for (let i = 0; i < 4; i += 1) {
      await t.service.moderateAndAuthorize({
        principal: guest,
        messageId: messageId(),
        text: 'send nudes',
        surface: 'room',
      })
    }
    const fifth = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text: 'send nudes',
      surface: 'room',
    })
    expect(fifth.kind).toBe('penalty_applied')
    if (fifth.kind !== 'penalty_applied') return
    expect(fifth.penalty.expiresAt.getTime() - t.now().getTime()).toBe(5000)
    t.advanceSeconds(5)
    expect(await t.service.isPenalized(guest)).toBe(false)
    await t.liveState.close()
  })

  it('deduplicates retries by principal + message id (no second lifeline, no second penalty)', async () => {
    const t = setup()
    const first = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-retry-0001',
      text: 'fuck you',
      surface: 'room',
    })
    expect(first.kind).toBe('blocked')
    const retry = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-retry-0001',
      text: 'fuck you',
      surface: 'room',
    })
    expect(retry.kind).toBe('blocked')
    if (retry.kind !== 'blocked') return
    expect(retry.replayed).toBe(true)
    expect(retry.lifelinesRemaining).toBe(3)
    expect((await t.service.getState(guest))?.lifelinesRemaining).toBe(3)

    // Same message id from a DIFFERENT principal is evaluated independently.
    const other = await t.service.moderateAndAuthorize({
      principal: { kind: 'browser', browserRef: 'browser-ref-guest-2' },
      messageId: 'msg-retry-0001',
      text: 'fuck you',
      surface: 'room',
    })
    expect(other.kind).toBe('blocked')
    if (other.kind === 'blocked') expect(other.replayed).toBe(false)

    // Fifth violation retried: still one penalty, no extra lifeline movement.
    for (let i = 0; i < 3; i += 1) {
      await t.service.moderateAndAuthorize({
        principal: guest,
        messageId: messageId(),
        text: 'fuck you',
        surface: 'room',
      })
    }
    const fifth = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-penalty-0001',
      text: 'fuck you',
      surface: 'room',
    })
    expect(fifth.kind).toBe('penalty_applied')
    const penaltyRetry = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-penalty-0001',
      text: 'fuck you',
      surface: 'room',
    })
    expect(penaltyRetry.kind).toBe('penalty_applied')
    if (penaltyRetry.kind === 'penalty_applied' && fifth.kind === 'penalty_applied') {
      expect(penaltyRetry.replayed).toBe(true)
      expect(penaltyRetry.penalty.expiresAt.getTime()).toBe(fifth.penalty.expiresAt.getTime())
    }
    await t.liveState.close()
  })

  it('serialises simultaneous tabs: concurrent sends each count once and a shared id counts once', async () => {
    const t = setup()
    const [a, b] = await Promise.all([
      t.service.moderateAndAuthorize({
        principal: guest,
        messageId: 'msg-tab-a-0001',
        text: 'fuck you',
        surface: 'room',
      }),
      t.service.moderateAndAuthorize({
        principal: guest,
        messageId: 'msg-tab-b-0001',
        text: 'fuck you',
        surface: 'room',
      }),
    ])
    expect([a.kind, b.kind]).toEqual(['blocked', 'blocked'])
    const remaining = (await t.service.getState(guest))?.lifelinesRemaining
    expect(remaining).toBe(2)

    // Two tabs retrying the SAME client message id: one deduction in total.
    const [c, d] = await Promise.all([
      t.service.moderateAndAuthorize({
        principal: guest,
        messageId: 'msg-shared-0001',
        text: 'fuck you',
        surface: 'room',
      }),
      t.service.moderateAndAuthorize({
        principal: guest,
        messageId: 'msg-shared-0001',
        text: 'fuck you',
        surface: 'room',
      }),
    ])
    expect(c.kind).toBe('blocked')
    expect(d.kind).toBe('blocked')
    const replayedFlags = [c.kind === 'blocked' && c.replayed, d.kind === 'blocked' && d.replayed]
    expect(replayedFlags.filter(Boolean)).toHaveLength(1)
    expect((await t.service.getState(guest))?.lifelinesRemaining).toBe(1)
    await t.liveState.close()
  })

  it('allows benign text, preserves the original display text and records allowed dedupe', async () => {
    const t = setup()
    const original = '  চলো   ক্লাসে   দেখা হবে!  See you 😊 '
    const outcome = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-allowed-0001',
      text: original,
      surface: 'room',
    })
    expect(outcome.kind).toBe('allowed')
    if (outcome.kind !== 'allowed') return
    expect(outcome.text).toBe(original)
    expect(outcome.replayed).toBe(false)
    expect(outcome.sentAt).toBe('2026-12-21T10:00:00.000Z')

    const replay = await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-allowed-0001',
      text: original,
      surface: 'room',
    })
    expect(replay.kind).toBe('allowed')
    if (replay.kind !== 'allowed') return
    expect(replay.replayed).toBe(true)
    expect(replay.sentAt).toBe(outcome.sentAt)
    await t.liveState.close()
  })
})

describe('moderation service: spam throttling is separate from abuse (P13.02)', () => {
  it('throttles a burst without deducting a lifeline or naming a rule', async () => {
    const t = setup()
    let throttled = null as Awaited<ReturnType<typeof t.service.moderateAndAuthorize>> | null
    for (let i = 0; i < 8; i += 1) {
      const outcome = await t.service.moderateAndAuthorize({
        principal: guest,
        messageId: messageId(),
        text: `hello number ${i}`,
        surface: 'room',
      })
      if (outcome.kind === 'spam_throttled') {
        throttled = outcome
        break
      }
      expect(outcome.kind).toBe('allowed')
    }
    expect(throttled?.kind).toBe('spam_throttled')
    if (throttled?.kind === 'spam_throttled') {
      expect(throttled.retryAfterSeconds).toBeGreaterThan(0)
      expect(throttled.retryAfterSeconds).toBeLessThanOrEqual(10)
    }
    const state = await t.service.getState(guest)
    expect(state?.status).toBe('clear')
    expect(state?.lifelinesRemaining).toBe(4)
    await t.liveState.close()
  })
})

describe('moderation service: safe failure behaviour (P13.05)', () => {
  it('fails closed when moderation storage throws and logs no message text', async () => {
    const base = new MemoryLiveState()
    const { logger, lines } = captureLogger()
    const broken: LiveState = Object.assign(Object.create(base) as LiveState, {
      get: async () => {
        throw new Error('store down')
      },
      withLock: async () => {
        throw new Error('store down')
      },
    })
    const service = createModerationService({
      liveState: broken,
      prisma: {} as unknown as PrismaClient,
      logger,
      now: () => new Date('2026-12-21T10:00:00.000Z'),
    })
    const secretText = 'fuck you, kill yourself'
    const outcome = await service.moderateAndAuthorize({
      principal: guest,
      messageId: 'msg-broken-0001',
      text: secretText,
      surface: 'room',
    })
    expect(outcome.kind).toBe('unavailable')
    expect(await service.getState(guest)).toBeNull()
    // isPenalized fails closed: an unavailable store blocks queueing/matching.
    expect(await service.isPenalized(guest)).toBe(true)
    expect(lines.some((line) => line.level === 'warn')).toBe(true)
    expect(JSON.stringify(lines)).not.toContain('fuck you')
    expect(JSON.stringify(lines)).not.toContain('kill yourself')
    expect(JSON.stringify(lines)).not.toContain('msg-broken-0001')
    await base.close()
  })

  it('refuses to authorise a guest message without any browser reference', async () => {
    const t = setup()
    const outcome = await t.service.moderateAndAuthorize({
      principal: { kind: 'browser', browserRef: null },
      messageId: 'msg-noref-0001',
      text: 'hello',
      surface: 'room',
    })
    expect(outcome.kind).toBe('unavailable')
    await t.liveState.close()
  })

  it('never logs rejected text in the normal blocked path', async () => {
    const t = setup()
    const text = 'send nudes you stupid whore'
    await t.service.moderateAndAuthorize({
      principal: guest,
      messageId: messageId(),
      text,
      surface: 'room',
    })
    await t.service.getState(guest)
    expect(JSON.stringify(t.lines)).not.toContain('nudes')
    expect(JSON.stringify(t.lines)).not.toContain('whore')
    expect(t.lines).toHaveLength(0)
    await t.liveState.close()
  })
})

describe('moderation service: payload builders and references', () => {
  it('builds strict socket payloads and never includes message text', () => {
    const at = new Date('2026-12-21T10:00:00.000Z')
    const warning = toWarningPayload({
      messageId: 'msg-00000001',
      ruleCode: 'abusive_language',
      lifelinesRemaining: 0,
      finalWarning: true,
      penaltySeconds: 600,
      at,
    })
    expect(moderationWarningSchema.safeParse(warning).success).toBe(true)
    expect(warning.ruleLabel).toBe('Abusive language')
    expect(JSON.stringify(warning)).not.toContain('text')
    expect(warning.at).toBe(at.toISOString())
  })

  it('derives server-only principal refs and omits identity data', () => {
    expect(moderationRefOf({ kind: 'member', userId: 'user-1' })).toBe('m:user-1')
    expect(moderationRefOf({ kind: 'browser', browserRef: 'abc' })).toBe('b:abc')
    expect(moderationRefOf({ kind: 'browser', browserRef: null })).toBe('b:none')
    expect(MODERATION_RULES_VERSION.length).toBeLessThanOrEqual(16)
  })
})
