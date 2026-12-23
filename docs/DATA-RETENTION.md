# docs/DATA-RETENTION.md — durable vs temporary data, deletion and retention

Phase 02 (P02.03 / P02.04) defined the boundary; **Phase 22 (P22.01)** turned
the time limits into an implemented policy: `deleteMemberAccount` and
`runRetentionCleanup` in `packages/db/src/repositories/cleanup.ts`, the
sweeper `createRetentionService` in `apps/api/src/cleanup/service.ts`, and the
public wording in `apps/web/src/lib/public-content.ts` (see `docs/POLICY.md`).
No test or development command deletes data from the development database.

## 1. Durable vs temporary boundary

| Store                                                | Holds                                                                                                                                                                                                                                                                                                                                            | Never holds                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **PostgreSQL** (durable)                             | Accounts, profiles, settings, sessions/recovery hashes, catalog, friend requests/friendships/blocks, **member** conversations/messages/read cursors, notifications, reports + selected evidence, moderation events, penalties, appeals, feedback, settled game results + match history, anonymous daily analytics buckets, append-only audit log | Routine stranger-room chat, guest nicknames/session ids/IPs, live game state, queues, presence, rate-limit counters |
| **Live state (`gc:` keys)** (temporary, TTL-bounded) | Guest sessions, guest enforcement (lifelines), guest penalty deadlines, temporary guest blocks, presence leases, matchmaking queues/entries, seat reservations, live room metadata + membership, stranger-room chat ring buffer, active games, invitations in flight, rate-limit counters (exact keys: `docs/CONTRACTS.md` §5)                   | Anything that must survive a restart or be auditable; any durable account record                                    |
| **Logs** (stdout/stderr JSON)                        | Timestamp, level, service, message, request id, safe fields — secret-looking keys and connection URLs are redacted (incl. Prisma error messages in the request error log — see `apps/api/src/app.ts`)                                                                                                                                            | Passwords, tokens, cookies, recovery answers, request bodies, chat content, connection URLs with credentials        |
| **Analytics buckets**                                | Integers per day/metric/dimension only — **no identifier columns** (asserted by the integration suite)                                                                                                                                                                                                                                           | Any user id, guest ref, nickname or IP                                                                              |

## 2. Guest data and temporary chat

Guests are anonymous by design. Apart from the TTL-bounded live-state keys,
the only places a guest can appear in PostgreSQL are records a guest or a
moderator explicitly created:

- `reports` (`reporter_guest_ref`, `target_guest_ref`) and their `evidence` — only content the reporter selected;
- `moderation_events` / `penalties` / `appeals` (`guest_ref`) — automated or owner-issued safety records;
- `feedback` (`guest_ref`, optional self-entered nickname);
- `game_participants` rows with `user_id = NULL` — an anonymous seat in a settled game (no identifier of any kind).

`guest_ref` / `browser_ref` are opaque, keyed HMAC references, never a
nickname, session id or IP address. There is no `guests` table; an integration
assertion checks that no table name contains `guest` and that the only
nickname columns in the schema are `users.nickname`, `users.nickname_lookup`
and `feedback.nickname`.

**Temporary (stranger-room) chat** lives only in the live-state ring buffer
with its key TTL and is never written to PostgreSQL. Messages sent inside a
member conversation (`conversations` / `messages`) are durable; guest room chat
is not. Pending `room_invites` rows are durable (to survive a restart and show
in the inbox) and are expired by the sweep once `expiresAt` has passed
(`status = EXPIRED`, `pendingKey = null`, `resolvedAt = now`).

## 3. Account deletion (P22.01) — implemented

The member flow is `POST /api/settings/account/delete` with password
re-authentication and an explicit typed confirmation of the account ID (the
owner equivalent is `DELETE /api/admin/users/:publicRef` with fresh MFA).
Contract details are in `docs/CONTRACTS.md` §27; the owner view is in
`docs/OWNER-ADMIN.md`.

`deleteMemberAccount` runs in **one transaction** and is permanent — there is
no staged wait for a confirmed deletion. The staged `account_deletion_requests`
rows (`PENDING`, withdrawable) remain a separate, non-destructive request
record; a confirmed deletion closes a pending request as `COMPLETED`.

What happens to each class of data:

| Data                                                                                                                                                                                       | Treatment on confirmed deletion                                                                                                                                                                                                                                                              | Mechanism                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Profile, settings, interests/hobbies, sessions, recovery codes, admin sessions, friendships, friend requests, blocks, notifications (own), penalties, active-timer and daily-activity rows | Deleted with the account                                                                                                                                                                                                                                                                     | `ON DELETE CASCADE`                                        |
| Direct conversations, their messages and read cursors                                                                                                                                      | Deleted; messages the member sent in other conversations go too                                                                                                                                                                                                                              | `ON DELETE CASCADE`                                        |
| Room invitations the member sent or held seats in                                                                                                                                          | Deleted; pending invitations addressed _only_ to this member are first marked `CANCELLED` (`pendingKey = null`, `resolvedAt`) so an inviter is not left with an unanswerable prompt                                                                                                          | `room_invites` seat rows cascade; explicit cancel step     |
| Appeals the member filed                                                                                                                                                                   | Deleted                                                                                                                                                                                                                                                                                      | `ON DELETE CASCADE` (`appeals.user_id`)                    |
| Reports (reporter or target)                                                                                                                                                               | Kept; `reporter_user_id` / `target_user_id` cleared, `target_type`, `target_ref`, category, status and owner notes stay                                                                                                                                                                      | `ON DELETE SET NULL`                                       |
| Evidence selected with a report                                                                                                                                                            | Kept with its report until the evidence retention limit (180 days after the report closed)                                                                                                                                                                                                   | `ON DELETE SET NULL` on reporter; cascades with the report |
| Moderation events                                                                                                                                                                          | Kept; the member link is cleared (an event may then carry neither member nor guest reference)                                                                                                                                                                                                | `ON DELETE SET NULL`                                       |
| Penalties, feedback, settled game participation, reviewed-by / lifted-by references, other members' notifications pointing at this member                                                  | Kept without the account link                                                                                                                                                                                                                                                                | `ON DELETE SET NULL`                                       |
| `admin_audit_logs`                                                                                                                                                                         | Never loses rows; one content-free row is appended in the same transaction: `account.self_deleted` (actor `NULL`, reason `Member confirmed account deletion`; any optional note the member typed is **not** stored) or `admin.user.delete` (actor = owner, reason = owner's note or default) | Append-only insert                                         |
| Owner account                                                                                                                                                                              | Cannot be deleted (self-service `409 OWNER_PROTECTED`, owner console removes the delete control and the API refuses it)                                                                                                                                                                      | Guard before delete                                        |
| Sessions and live sockets                                                                                                                                                                  | Every session is revoked by the cascade; the API emits `auth.notifyUserRevoked(userId, 'deleted')` so held sockets are evicted and the session cookie is cleared                                                                                                                             | Endpoint + `socket.ts`                                     |

## 4. Retention limits (P22.01) — implemented

Constants live in `RETENTION_POLICY` (`packages/db/src/repositories/cleanup.ts`).
The limits below are the **applied defaults**; the owner can override single
limits in `runRetentionCleanup({ policy })` (used by tests), and the public
copy (`docs/POLICY.md`) must be updated if a limit changes.

| Data class                                              | Table                                       | Applied limit                                                                                                                                    | Sweep action                                                                                   |
| ------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Reports                                                 | `reports`                                   | Open reports: kept until resolved. Closed (`RESOLVED`/`DISMISSED`): **730 days (24 months)** after `resolvedAt`                                  | Delete                                                                                         |
| Selected evidence                                       | `evidence`                                  | **180 days** after the report closed (stricter than the report limit)                                                                            | Delete                                                                                         |
| Appeals                                                 | `appeals`                                   | Resolved (`GRANTED`/`DENIED`): **730 days** after `reviewedAt`                                                                                   | Delete                                                                                         |
| Moderation events                                       | `moderation_events`                         | **730 days** old, and only when no surviving penalty points at them (`penaltyId = null`); an active or permanent penalty keeps its event         | Delete                                                                                         |
| Penalties                                               | `penalties`                                 | **365 days** after `expiresAt` or `liftedAt`                                                                                                     | Delete (appeals/events referencing it have their FK set to `NULL`)                             |
| Feedback                                                | `feedback`                                  | `ARCHIVED` **730 days** after `archivedAt`, `REVIEWED` **730 days** after `reviewedAt`. `NEW` feedback is never swept until the owner reviews it | Delete                                                                                         |
| Notifications                                           | `notifications`                             | Expired (`expiresAt < now`); read/dismissed **90 days** after `readAt`/`dismissedAt`; any state **180 days** after creation                      | Delete                                                                                         |
| Sessions                                                | `sessions`                                  | **30 days** after `expiresAt` or `revokedAt`                                                                                                     | Delete                                                                                         |
| Owner sessions                                          | `admin_sessions`                            | **30 days** after `expiresAt` or `revokedAt`                                                                                                     | Delete                                                                                         |
| Recovery codes                                          | `recovery_codes`                            | Used: **90 days** after `usedAt`                                                                                                                 | Delete                                                                                         |
| Staged deletion requests                                | `account_deletion_requests`                 | `WITHDRAWN`: **90 days** after `resolvedAt`. Pending requests stay until withdrawn or completed by an account deletion                           | Delete                                                                                         |
| Pending room invitations                                | `room_invites`                              | Expired once `expiresAt < now`                                                                                                                   | Update to `EXPIRED`, `pendingKey = null`, `resolvedAt = now`                                   |
| Raw metric rows (Phase 21)                              | `metric_events`                             | **90 days** by default (`pruneMetricEvents({ retentionDays })`)                                                                                  | Delete                                                                                         |
| Daily analytics rollups                                 | `analytics_*` aggregate tables              | Indefinite (aggregate only, no identifiers)                                                                                                      | Never swept                                                                                    |
| Audit log                                               | `admin_audit_logs`                          | **Never swept.** Append-only: trigger rejects UPDATE and DELETE                                                                                  | Only an owner-approved maintenance procedure (Phase 24) with the trigger deliberately disabled |
| Member conversations and messages                       | `conversations`, `messages`, `read_cursors` | Lifetime of the conversation/account; no silent auto-expiry                                                                                      | Removed only by account deletion or the member leaving/deleting                                |
| Accounts, profiles, social graph, game results, catalog | see schema                                  | Lifetime of the account / indefinite for catalog (`is_active` instead of delete)                                                                 | Account deletion; catalog rows are deactivated, not deleted                                    |

Sweep order inside one transaction: evidence → reports → appeals → moderation
events → penalties → feedback → notifications → sessions / admin sessions /
recovery codes / withdrawn deletion requests → expire pending invitations;
then, outside the transaction, the raw metric prune. Every delete is limited
to rows older than its cut-off; open reports, open appeals, `NEW` feedback,
active penalties, pending invitations that have not expired and the audit log
are never pruned. The raw metric prune is additive and re-runs safely.

### Scheduler

`createRetentionService` (`apps/api/src/cleanup/service.ts`) runs one bounded
`runRetentionCleanup` per `RETENTION_SWEEP_SECONDS` (env, default `21600` = 6
hours; `0` disables the scheduler). The first sweep runs 15 seconds after
`start()`. Sweeps never overlap; a failing sweep is logged with the same
redacted logger shape and retried on the next interval. Unit tests:
`apps/api/src/cleanup/service.test.ts`; repository behaviour is covered by
`tests/integration/account-cleanup.test.ts`.

## 5. Public-launch policy decisions still open

These are recorded as blockers in `docs/POLICY.md` (LB-01 … LB-13) and are
**not** silently decided here:

- final retention durations against Bangladeshi legal requirements (LB-05 legal review; LB-07 privacy contact and data-subject requests) and the owner's approval of the table above;
- backup retention and restoration policy (below);
- the owner's decision on limited evidence and audit records beyond the limits above (LB-05).

## 6. Backups policy (proposed — no backup tooling exists in this workspace)

This workspace runs a single local PostgreSQL database and has **no backup
job, snapshot script or restore procedure**; nothing here pretends otherwise.
For deployment (Phase 24) the policy is:

1. Backups are encrypted at rest and restored only by the owner.
2. Backup retention: **35 days** of daily snapshots, **12 weeks** of weekly snapshots; then destroyed.
3. A deletion is permanent in the live database at once. A snapshot taken _before_ the deletion keeps the deleted rows only until that snapshot ages out under the limits above; a restore must be followed by a retention sweep immediately and must not be treated as an undo of a confirmed deletion request.
4. Restores never re-enable revoked sessions: session cookies are invalidated by the restore only after the sweep, so the restore runbook must revoke all sessions (`sessions`, `admin_sessions`) before traffic resumes.
5. Append-only audit rows restored from a backup stay append-only.

Owner sign-off (LB-08) is required before launch.

## 7. Live-state retention review (P02.03)

- Every product key carries a TTL from `LIVE_TTL_SECONDS` (registry: `packages/contracts/src/live-keys.ts`, lifecycle table: `docs/CONTRACTS.md` §5). The longest-lived temporary data is a guest session (2 h sliding, hard cap set by Phase 07), guest enforcement/blocks (24 h), stranger-room metadata and chat buffer (24 h), active game (2 h), penalty (600 s).
- `set`, `setIfAbsent` and `incr` accept an optional TTL only for low-level tests; product code must always pass one. A key without expiry must never be written by a feature.
- `MemoryLiveState` sweeps expired keys every 30 s and clears everything on process exit — nothing survives a restart.
- Redis persistence review: because every key is TTL-bounded, a snapshot can retain temporary data only until its TTL elapses after restore. Never store anything in live state that must not survive a restart; live state is not used for durable records. (No Redis service is installed in this workspace; the in-memory adapter is used.)

## 8. Log retention review (P02.04)

- The API logger (`apps/api/src/logger.ts`) writes one JSON line per event, redacts values of keys matching `pass|secret|token|cookie|authorization|session|answer|otp|code` and connection URLs (`postgres://`, `redis://`, `rediss://`), truncates long strings (2000 chars) and serialises `Error` objects as `name` + message.
- The central error handler (`apps/api/src/app.ts`) answers recognised database integrity failures with safe text from `apps/api/src/db-errors.ts` — never the driver message or constraint name — and does not log them. Unrecognised errors are logged through the redacting logger as `name` + message with method, path (no query string) and request id, and answered with a generic `INTERNAL_ERROR`.
- Log lines never include request bodies, cookies, chat content or nicknames.
- Log retention: 14 days on local/development machines, 30 days in production log storage (owner approval pending, LB-09); access limited to the owner. Log shipping is a Phase 24 concern.
