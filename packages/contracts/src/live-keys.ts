/**
 * Live-state key registry (P02.03).
 *
 * Redis (or the development in-process adapter) holds ONLY ephemeral state:
 * guest sessions, queues, presence leases, live room membership, temporary
 * chat buffers, active games, invitation state, rate limits and short-lived
 * guest penalties/blocks. Durable records live in PostgreSQL.
 *
 * Rules for every key below (documented in docs/CONTRACTS.md §5):
 *  - Namespace `gc:<domain>:<id>`; segments are URI-encoded so ':' cannot
 *    smuggle extra levels.
 *  - Every key has a TTL. Access checks use the same principal model as the
 *    API: member = internal user id (never put in a client-visible key),
 *    guest = random `guestId` from the browser-session cookie.
 *  - Transitions that touch several keys (queue reservation/commit, room
 *    seat claims) run as Redis Lua scripts or equivalent single-step
 *    transactions in the owner phase (12, 14, 17). Nothing multi-step here.
 *  - Cleanup: on leave (DEL), on expiry (TTL), on disconnect (presence lease
 *    expires unless renewed by heartbeat; room membership has a grace TTL),
 *    and on crash (all state is TTL-bounded; queues filter expired entries).
 *  - Opaque guest references (`guestRef`, `browserRef`) are keyed hashes
 *    (HMAC with APP_SECRET) — never nicknames, session ids or IP addresses.
 */

export const LIVE_STATE_PREFIX = 'gc'

export const ROOM_TYPES = ['duo', 'squad'] as const
export type RoomType = (typeof ROOM_TYPES)[number]

function segment(value: string): string {
  if (value.length === 0) throw new Error('Live-state key segments must not be empty')
  return encodeURIComponent(value)
}

export const liveKeys = {
  /** Guest identity for one browser session: JSON { nickname, createdAt, lastSeenAt }. */
  guestSession: (guestId: string) => `${LIVE_STATE_PREFIX}:guest:session:${segment(guestId)}`,
  /** Short-lived anonymous browser enforcement for guests (lifelines + penalty deadline), keyed by browserRef. */
  guestEnforcement: (browserRef: string) =>
    `${LIVE_STATE_PREFIX}:guest:enforce:${segment(browserRef)}`,
  /** Active 600-second guest penalty deadline, keyed by browserRef; separate from the session TTL. */
  guestPenalty: (browserRef: string) => `${LIVE_STATE_PREFIX}:guest:penalty:${segment(browserRef)}`,
  /** Temporary guest block reference (blocked account ids), keyed by browserRef. */
  guestBlock: (browserRef: string) => `${LIVE_STATE_PREFIX}:guest:block:${segment(browserRef)}`,
  /**
   * Mutual-exclusion lock serialising one principal's moderation transitions
   * (Phase 13). `principalRef` is `m:<userId>` for members and
   * `b:<browserRef>` for guests / anonymous browsers.
   */
  moderationLock: (principalRef: string) =>
    `${LIVE_STATE_PREFIX}:lock:moderation:${segment(principalRef)}`,
  /**
   * Dedupe record of one client message id: JSON outcome of the first
   * moderation decision, so a retried send never deducts a second lifeline.
   */
  moderationDedupe: (principalRef: string, messageId: string) =>
    `${LIVE_STATE_PREFIX}:mod:dedupe:${segment(principalRef)}:${segment(messageId)}`,
  /** Presence lease for one socket connection; renewed by heartbeat. */
  presence: (connectionId: string) => `${LIVE_STATE_PREFIX}:presence:${segment(connectionId)}`,
  /** Last published aggregate site presence (count only, never member lists). */
  presenceSite: () => `${LIVE_STATE_PREFIX}:site:presence`,
  /**
   * Aggregate non-content realtime telemetry counter for one UTC day
   * (`YYYYMMDD`), e.g. socket connects, rejected origins, rate-limited events.
   * Never carries payloads, identifiers or messages.
   */
  telemetry: (metric: string, day: string) =>
    `${LIVE_STATE_PREFIX}:telemetry:${segment(metric)}:${segment(day)}`,
  /** Waiting queue for a room type (JSON list ordered by enqueue time, oldest first). */
  queue: (roomType: RoomType) => `${LIVE_STATE_PREFIX}:queue:${segment(roomType)}`,
  /**
   * One entry per principal (the principal's live matchmaking state):
   * JSON { principalRef, kind, roomType, state, joinedAt, expiresAt, reservationId?, roomId? }.
   */
  queueEntry: (principalRef: string) => `${LIVE_STATE_PREFIX}:queue:entry:${segment(principalRef)}`,
  /** Expiring match reservation holding seats before commit. */
  reservation: (reservationId: string) => `${LIVE_STATE_PREFIX}:reserve:${segment(reservationId)}`,
  /** Mutual-exclusion lock serialising matchmaking transitions (Redis: SET NX PX + compare-delete). */
  matchLock: () => `${LIVE_STATE_PREFIX}:lock:matchmaking`,
  /** Per-member recent partner refs used to avoid immediate repeats (short TTL, members only). */
  recentPartners: (principalRef: string) =>
    `${LIVE_STATE_PREFIX}:match:recent:${segment(principalRef)}`,
  /** Minimal per-member match history (room refs, type, partners, time); guests never stored. */
  matchHistory: (principalRef: string) =>
    `${LIVE_STATE_PREFIX}:match:history:${segment(principalRef)}`,
  /** Live room metadata (state, roomType, member refs, createdAt). */
  room: (roomId: string) => `${LIVE_STATE_PREFIX}:room:${segment(roomId)}`,
  /** Live room membership with per-member grace TTL after disconnect. */
  roomMembers: (roomId: string) => `${LIVE_STATE_PREFIX}:room:${segment(roomId)}:members`,
  /** Temporary chat ring buffer for a stranger room — never persisted to SQL. */
  roomChat: (roomId: string) => `${LIVE_STATE_PREFIX}:room:${segment(roomId)}:chat`,
  /**
   * Short mutual-exclusion lock serialising appends to one room's chat ring
   * buffer, so sequence numbers stay strictly ordered (Phase 14, P14.03).
   */
  roomChatLock: (roomId: string) => `${LIVE_STATE_PREFIX}:lock:roomchat:${segment(roomId)}`,
  /**
   * Per-room map of principalRef -> epoch ms since which that member has held
   * no presence lease. Drives the reconnect timeout that ends the room
   * (Phase 14, P14.05); deleted when the member returns or the room ends.
   */
  roomAbsent: (roomId: string) => `${LIVE_STATE_PREFIX}:room:${segment(roomId)}:absent`,
  /**
   * Short-lived recent-room reporting reference for one principal (Phase 15,
   * P15.02): JSON { roomId, roomType, members, closedAt } with no transcript.
   * Written when a room closes or a member disconnects so a report about that
   * room can still be filed afterwards; the evidence itself stays in the
   * temporary room chat buffer and is never copied here.
   */
  recentRoom: (principalRef: string) =>
    `${LIVE_STATE_PREFIX}:report:recent:${segment(principalRef)}`,
  /** Active game state (turn, version, seats) keyed by the live game key. */
  game: (gameKey: string) => `${LIVE_STATE_PREFIX}:game:${segment(gameKey)}`,
  /** Mutual-exclusion lock serialising one room's game lifecycle transitions (Phase 17). */
  gameLock: (roomId: string) => `${LIVE_STATE_PREFIX}:lock:game:${segment(roomId)}`,
  /** Pending friend/game invitation state. */
  invitation: (invitationId: string) => `${LIVE_STATE_PREFIX}:invite:${segment(invitationId)}`,
  /** Fixed-window rate-limit or throttling counter for a bucket and principal. */
  rateLimit: (bucket: string, principalRef: string) =>
    `${LIVE_STATE_PREFIX}:ratelimit:${segment(bucket)}:${segment(principalRef)}`,
  /**
   * Short-lived, one-use password reset session (Phase 07): JSON
   * { userId, epoch, createdAt }, keyed by the SHA-256 hash of the opaque
   * reset token that travels in the HttpOnly reset cookie.
   */
  resetSession: (tokenHash: string) => `${LIVE_STATE_PREFIX}:reset:session:${segment(tokenHash)}`,
  /** Per-account reset epoch; incrementing it invalidates every outstanding reset session. */
  resetEpoch: (userId: string) => `${LIVE_STATE_PREFIX}:reset:epoch:${segment(userId)}`,
} as const

/** Prefix shared by every per-socket presence lease (scanned by the presence service). */
export const PRESENCE_KEY_PREFIX = `${LIVE_STATE_PREFIX}:presence:`

/** Prefix shared by every expiring match reservation (swept by the matchmaking worker). */
export const RESERVATION_KEY_PREFIX = `${LIVE_STATE_PREFIX}:reserve:`

/** Prefix shared by every queue entry (scanned for crash recovery). */
export const QUEUE_ENTRY_KEY_PREFIX = `${LIVE_STATE_PREFIX}:queue:entry:`

/** Prefix shared by live room metadata keys (exact depth: gc:room:<roomId>). */
export const ROOM_KEY_PREFIX = `${LIVE_STATE_PREFIX}:room:`

/**
 * Prefix of every guest dedupe record of one principal (`moderationDedupe`
 * keys, Phase 13). Used to clear stale message ids when a penalty resets a
 * guest's enforcement cycle. `principalRef` is encodeURIComponent-encoded the
 * same way `liveKeys.moderationDedupe` encodes its first segment.
 */
export function moderationDedupePrefix(principalRef: string): string {
  if (principalRef.length === 0) throw new Error('Live-state key segments must not be empty')
  return `${LIVE_STATE_PREFIX}:mod:dedupe:${encodeURIComponent(principalRef)}:`
}

/** Allowlisted aggregate realtime telemetry metrics (Phase 11; reported in Phase 21). */
export const REALTIME_TELEMETRY_METRICS = [
  'socket_connect',
  'socket_disconnect',
  'socket_heartbeat',
  'socket_rejected_origin',
  'socket_rejected_guard',
  'socket_rate_limited',
  'socket_invalid_payload',
  'socket_revoked',
  'presence_updates',
] as const
export type RealtimeTelemetryMetric = (typeof REALTIME_TELEMETRY_METRICS)[number]

/** Proposed TTLs in seconds (documented; refined by the owning phase). */
export const LIVE_TTL_SECONDS = {
  /** Guest session: sliding renewal on activity, hard cap enforced by the owner phase (07). */
  guestSession: 2 * 60 * 60,
  /** Anonymous guest enforcement window (lifelines reset after a quiet day). */
  guestEnforcement: 24 * 60 * 60,
  /** Ten-minute moderation penalty (P13.03). */
  guestPenalty: 600,
  /** Guest moderation lock (held only for one short transition, Phase 13). */
  moderationLock: 5,
  /** Guest moderation dedupe record per browser + client message id (Phase 13). */
  moderationDedupe: 60 * 60,
  /** Temporary guest block reference. */
  guestBlock: 24 * 60 * 60,
  /** Presence lease; renewed by heartbeat, gone shortly after a crash. */
  presence: 60,
  /** Aggregate site presence snapshot; stays live only while presence is publishing. */
  presenceSite: 120,
  /** Aggregate realtime telemetry day bucket (48 h keeps one full day plus grace). */
  telemetry: 48 * 60 * 60,
  /** Queue entry; abandoned entries expire. */
  queueEntry: 10 * 60,
  /** Match reservation before commit (P12.05). */
  reservation: 15,
  /** Matchmaking mutual-exclusion lock (held only for one short transition). */
  matchLock: 5,
  /** Recent-partner memory for repeat avoidance (members only, short-lived). */
  recentPartners: 6 * 60 * 60,
  /** Minimal member match history; expires with the room lifetime. */
  matchHistory: 12 * 60 * 60,
  /** Live room metadata (stranger rooms are ephemeral by design). */
  room: 24 * 60 * 60,
  /** Room membership after all sockets disconnect (reconnect grace). */
  roomGrace: 120,
  /**
   * Temporary chat ring buffer for current-member reconnection (Phase 14): TTL
   * refreshed on every appended message, DEL when the room ends.
   */
  roomChat: 30 * 60,
  /** Room chat buffer lock (held only for one short append). */
  roomChatLock: 5,
  /** Game lifecycle lock per room (held only for one transition, Phase 17). */
  gameLock: 5,
  /** Room absence markers: must outlive the longest reconnect grace (600 s). */
  roomAbsent: 15 * 60,
  /** Recent-room reporting reference after a room closes or a member disconnects (P15.02). */
  recentRoom: 15 * 60,
  /** Active game state; settled results go to PostgreSQL once. */
  game: 2 * 60 * 60,
  /** Invitation expiry (P16.04). */
  invitation: 60,
  /** General rate-limit window. */
  rateLimit: 60,
  /** Login/recovery throttling window. */
  authWindow: 15 * 60,
  /** One-use password reset session exchanged after recovery verification (Phase 07). */
  resetSession: 10 * 60,
  /** Reset epoch marker: kept as long as the longest reset session could live. */
  resetEpoch: 60 * 60,
} as const

export type LiveTtlName = keyof typeof LIVE_TTL_SECONDS

export interface LiveKeyLifecycle {
  readonly key: keyof typeof liveKeys
  readonly pattern: string
  readonly purpose: string
  readonly ttlSeconds: number
  readonly renew: string
  readonly cleanup: string
}

/**
 * Machine-readable lifecycle table rendered into docs/CONTRACTS.md and checked
 * by unit tests so code and documentation stay in sync.
 */
export const LIVE_KEY_LIFECYCLE: readonly LiveKeyLifecycle[] = [
  {
    key: 'guestSession',
    pattern: 'gc:guest:session:<guestId>',
    purpose: 'One-time guest identity (random guestId + nickname) behind a browser-session cookie',
    ttlSeconds: LIVE_TTL_SECONDS.guestSession,
    renew: 'On each authenticated guest socket/HTTP action (sliding), capped by owner phase 07',
    cleanup: 'DEL on End session; expiry for abandoned sessions; never written to SQL',
  },
  {
    key: 'guestEnforcement',
    pattern: 'gc:guest:enforce:<browserRef>',
    purpose: 'Anonymous guest lifelines + violation window (4 lifelines, 5th violation → penalty)',
    ttlSeconds: LIVE_TTL_SECONDS.guestEnforcement,
    renew: 'On each confirmed violation',
    cleanup: 'Expiry; DEL when lifelines reset; independent of nickname and session',
  },
  {
    key: 'guestPenalty',
    pattern: 'gc:guest:penalty:<browserRef>',
    purpose: 'Server deadline of a 600-second guest penalty',
    ttlSeconds: LIVE_TTL_SECONDS.guestPenalty,
    renew: 'Not renewed',
    cleanup: 'Expiry exactly matches the penalty deadline; separate from ordinary session cleanup',
  },
  {
    key: 'guestBlock',
    pattern: 'gc:guest:block:<browserRef>',
    purpose: 'Temporary block references created by a guest session',
    ttlSeconds: LIVE_TTL_SECONDS.guestBlock,
    renew: 'Not renewed',
    cleanup: 'Expiry; DEL on guest session end (P10.04)',
  },
  {
    key: 'moderationLock',
    pattern: 'gc:lock:moderation:<principalRef>',
    purpose:
      'Mutual-exclusion lock serialising one principal’s (m:<userId> or b:<browserRef>) lifeline, penalty and dedupe writes',
    ttlSeconds: LIVE_TTL_SECONDS.moderationLock,
    renew: 'Acquired with SET NX PX and released only by its owner token (compare-and-delete)',
    cleanup: 'Released in finally; TTL bounds a crashed holder to a few seconds',
  },
  {
    key: 'moderationDedupe',
    pattern: 'gc:mod:dedupe:<principalRef>:<clientMessageId>',
    purpose:
      'First moderation outcome for one client message id; a retried send returns it without a second lifeline deduction or a second delivery',
    ttlSeconds: LIVE_TTL_SECONDS.moderationDedupe,
    renew: 'Not renewed',
    cleanup:
      'Expiry (one hour); DEL when a guest reaches the penalty so the next cycle starts with a clean dedupe set',
  },
  {
    key: 'presence',
    pattern: 'gc:presence:<connectionId>',
    purpose: 'Presence lease of one live socket connection (member or guest)',
    ttlSeconds: LIVE_TTL_SECONDS.presence,
    renew: 'Heartbeat while connected (presence:heartbeat); server sweep ignores expired leases',
    cleanup:
      'Last-tab clean disconnect shortens the lease to the reconnect grace period; revocation DELs it at once; expiry after abrupt loss within one TTL',
  },
  {
    key: 'presenceSite',
    pattern: 'gc:site:presence',
    purpose:
      'Last published aggregate site presence (distinct online principal count and timestamp only)',
    ttlSeconds: LIVE_TTL_SECONDS.presenceSite,
    renew: 'Rewritten on every presence change or sweep by the presence service',
    cleanup: 'Expiry (two lease TTLs) when no process publishes any more; never holds member lists',
  },
  {
    key: 'telemetry',
    pattern: 'gc:telemetry:<metric>:<yyyymmdd>',
    purpose:
      'Aggregate non-content realtime counters for Phase 21 (connects, disconnects, heartbeats, rejected origins/guards/rate limits, invalid payloads, revocations)',
    ttlSeconds: LIVE_TTL_SECONDS.telemetry,
    renew: 'INCR on each event with the TTL set on first write',
    cleanup: 'Expiry after two days; keys carry only allowlisted metric names and a UTC day',
  },
  {
    key: 'queue',
    pattern: 'gc:queue:<duo|squad>',
    purpose:
      'Waiting queue per room type: JSON list of queued principal refs ordered by enqueue time',
    ttlSeconds: LIVE_TTL_SECONDS.queueEntry,
    renew: 'Rewritten under the matchmaking lock on join/cancel/match; stale refs filtered on scan',
    cleanup: 'Removed on cancel, match, presence loss or penalty; list expires with the entry TTL',
  },
  {
    key: 'queueEntry',
    pattern: 'gc:queue:entry:<principalRef>',
    purpose:
      'One entry per principal holding its live matchmaking state (queued/reserved/in_room, room type, timers, room or reservation id)',
    ttlSeconds: LIVE_TTL_SECONDS.queueEntry,
    renew:
      'TTL becomes the room lifetime while in_room; moved back to queued on reservation release',
    cleanup:
      'State moves to idle (DEL) on cancel, leave, timeout, disconnect or revocation; expiry while queued',
  },
  {
    key: 'reservation',
    pattern: 'gc:reserve:<reservationId>',
    purpose: 'Expiring seat reservation holding the participant set while a match commits',
    ttlSeconds: LIVE_TTL_SECONDS.reservation,
    renew: 'Not renewed',
    cleanup:
      'DEL on commit, race failure or timeout; the sweep releases held seats back to the queue (or idle if gone)',
  },
  {
    key: 'matchLock',
    pattern: 'gc:lock:matchmaking',
    purpose:
      'Mutual-exclusion lock serialising queue joins, cancels, reservations, commits and the matching worker',
    ttlSeconds: LIVE_TTL_SECONDS.matchLock,
    renew: 'Acquired with SET NX PX and released only by its owner token (compare-and-delete)',
    cleanup: 'Released in finally; TTL bounds a crashed holder to a few seconds',
  },
  {
    key: 'recentPartners',
    pattern: 'gc:match:recent:<principalRef>',
    purpose:
      'Recent partner refs per member so matching avoids immediate repeats when alternatives exist',
    ttlSeconds: LIVE_TTL_SECONDS.recentPartners,
    renew: 'Rewritten on each committed match (capped list)',
    cleanup: 'Expiry; never created for guests',
  },
  {
    key: 'matchHistory',
    pattern: 'gc:match:history:<principalRef>',
    purpose:
      'Minimal member match history (room id, room type, partners, matchedAt); never stored for guests',
    ttlSeconds: LIVE_TTL_SECONDS.matchHistory,
    renew: 'Appended on each committed match (capped list)',
    cleanup: 'Expiry with the room lifetime window; no durable guest identity',
  },
  {
    key: 'room',
    pattern: 'gc:room:<roomId>',
    purpose: 'Live stranger-room metadata (Duo/Squad, state, members)',
    ttlSeconds: LIVE_TTL_SECONDS.room,
    renew: 'On room activity',
    cleanup: 'DEL when the last member leaves or grace expires',
  },
  {
    key: 'roomMembers',
    pattern: 'gc:room:<roomId>:members',
    purpose: 'Live membership with reconnect grace after disconnect',
    ttlSeconds: LIVE_TTL_SECONDS.roomGrace,
    renew: 'Reconnect within grace',
    cleanup: 'Removed on leave; grace expiry removes the member; empty room deletes the room keys',
  },
  {
    key: 'roomChat',
    pattern: 'gc:room:<roomId>:chat',
    purpose:
      'Temporary chat ring buffer for stranger rooms (capped list, Phase 14): JSON { nextSeq, messages } replayed only to current members after a reconnect',
    ttlSeconds: LIVE_TTL_SECONDS.roomChat,
    renew: 'On each appended message (TTL refreshed)',
    cleanup:
      'DEL with the room (leave, penalty, block, timeout, teardown); expiry after 30 quiet minutes; never written to SQL',
  },
  {
    key: 'roomChatLock',
    pattern: 'gc:lock:roomchat:<roomId>',
    purpose:
      'Mutual-exclusion lock serialising appends to one room chat buffer so server sequence numbers stay strictly ordered',
    ttlSeconds: LIVE_TTL_SECONDS.roomChatLock,
    renew: 'Acquired with SET NX PX and released only by its owner token (compare-and-delete)',
    cleanup: 'Released in finally; TTL bounds a crashed holder to a few seconds',
  },
  {
    key: 'roomAbsent',
    pattern: 'gc:room:<roomId>:absent',
    purpose:
      'JSON map principalRef -> absence start (epoch ms) for members without a presence lease; drives the room reconnect timeout (P14.05)',
    ttlSeconds: LIVE_TTL_SECONDS.roomAbsent,
    renew:
      'Refreshed whenever an absent-member marker changes; a member returning deletes its entry',
    cleanup: 'DEL when the room ends or no member is absent; never written to SQL',
  },
  {
    key: 'recentRoom',
    pattern: 'gc:report:recent:<principalRef>',
    purpose:
      'Short-lived recent-room reporting reference per principal (room id, type, member identities, closedAt) so a report can still be filed after a room closes or a member disconnects; never holds messages or transcripts',
    ttlSeconds: LIVE_TTL_SECONDS.recentRoom,
    renew:
      'Rewritten whenever one of the principal’s rooms closes or the principal disconnects from a room',
    cleanup: 'Expiry (15 minutes); overwritten by the next room; never written to SQL',
  },
  {
    key: 'game',
    pattern: 'gc:game:<gameKey>',
    purpose: 'Active game state (turn, version, seats) for Ludo/Chess',
    ttlSeconds: LIVE_TTL_SECONDS.game,
    renew: 'On each legal action',
    cleanup: 'Settlement writes GameResult once, then DEL; expiry aborts abandoned games',
  },
  {
    key: 'invitation',
    pattern: 'gc:invite:<invitationId>',
    purpose: 'Pending friend/game invitation state',
    ttlSeconds: LIVE_TTL_SECONDS.invitation,
    renew: 'Not renewed',
    cleanup: 'DEL on accept/decline/cancel; expiry',
  },
  {
    key: 'rateLimit',
    pattern: 'gc:ratelimit:<bucket>:<principalRef>',
    purpose: 'Throttling counters (auth, reports, feedback, matching)',
    ttlSeconds: LIVE_TTL_SECONDS.rateLimit,
    renew: 'Fixed window from first hit (INCR + EXPIRE)',
    cleanup: 'Expiry',
  },
  {
    key: 'resetSession',
    pattern: 'gc:reset:session:<sha256(token)>',
    purpose:
      'One-use password reset session exchanged after identity verification (Phase 07); hashed token only',
    ttlSeconds: LIVE_TTL_SECONDS.resetSession,
    renew: 'Not renewed; short-lived by design',
    cleanup: 'DEL on successful reset or after the failed-code limit; expiry; epoch bump on reset',
  },
  {
    key: 'resetEpoch',
    pattern: 'gc:reset:epoch:<userId>',
    purpose: 'Per-account epoch that invalidates every outstanding reset session after a reset',
    ttlSeconds: LIVE_TTL_SECONDS.resetEpoch,
    renew: 'INCR on each successful password reset',
    cleanup: 'Expiry (longer than any reset session could live)',
  },
]
