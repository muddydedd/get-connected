# Metrics and analytics reference (Phase 21, P21.01)

This document defines every figure the owner sees on `/admin` (screen 32, live
overview) and `/admin/analytics` (screen 35, 30-day analytics and rollups): the
source event behind it, the table or live state it is read from, its unit, how
duplicates are rejected, the time window it covers, the timezone rule, how
anonymous guests are aggregated, who may read it and how long raw rows are kept.

- Contracts: `packages/contracts/src/analytics.ts` (constants, helpers, strict
  response schemas).
- Write path: `packages/db/src/repositories/metrics.ts`,
  `apps/api/src/analytics/tracker.ts`, hooks in `apps/api/src/presence/service.ts`,
  `apps/api/src/matchmaking/service.ts`, `apps/api/src/messaging/service.ts` and
  `apps/api/src/socket.ts`.
- Read path: `apps/api/src/analytics/service.ts`, routes in
  `apps/api/src/routes/admin.ts` (`GET /api/admin/overview`,
  `GET /api/admin/analytics`).
- UI: `apps/web/src/components/admin/AdminOverviewView.tsx` (32) and
  `AdminAnalyticsView.tsx` (35).
- Verification: `apps/api/src/analytics/analytics.test.ts` (unit),
  `tests/integration/phase21-analytics.test.ts` (controlled clock, isolated
  database, real HTTP) and `tests/e2e/phase21-analytics.spec.ts` (browser).

## 1. Ground rules

1. **Server time is UTC.** Every stored instant (`accepted_at`, `created_at`,
   `settled_at`, `generatedAt`, `updatedAt`) is a UTC timestamp from the server
   clock; client clocks are never trusted for a metric.
2. **Reporting days are Asia/Dhaka (UTC+6, no daylight saving).** A day label
   `YYYY-MM-DD` covers `[day 00:00 Dhaka, next day 00:00 Dhaka)`, i.e.
   `[day-1 18:00 UTC, day 18:00 UTC)`. Every `day` column in a metrics table is
   the Dhaka day the event belongs to, stored as `@db.Date` at UTC midnight of
   that label. "Today" always means today in Dhaka.
3. **Unavailable is not zero.** A source that cannot be read reports
   `status: "unavailable"` and the affected figures are `null`, never `0`
   (section 9). A real zero is reported as `0`.
4. **No message bodies, names or handles.** No metrics table, rollup or
   response field contains message text, feedback text, nicknames, handles,
   tags, e-mail addresses, password hashes or guest identities. The one
   owner-only exception is `latestReports` on `/api/admin/overview`: it reuses
   the Phase 20 owner report listing (report reason and target profile summary)
   because the dashboard shows the same "Latest reports" panel as the Reports
   page. It is still owner-only data and never leaves `/api/admin/*`.
5. **Real events only.** There are no seeded or synthetic counters. Test
   fixtures exist only in isolated test databases and in the visual-QA fixture
   mode described in section 12.

## 2. Source events and tables

| Table                   | Row grain (dedupe key)                                                            | Written when                                                                                                                   | Columns used                                                                   | Indexes                                                                       |
| ----------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `member_activity_days`  | one row per `(day, user_id)` (primary key)                                        | a registered member connects or sends a presence heartbeat (never guests, never the owner console)                             | `day`, `user_id`, `first_seen_at`                                              | PK `(day, user_id)`, `(user_id, day)`                                         |
| `member_activity_hours` | one row per `(day, hour, user_id)` (primary key, `hour` 0-23 Dhaka)               | same event as above                                                                                                            | `day`, `hour`, `user_id`                                                       | PK `(day, hour, user_id)`, `(user_id, day)`, `(day, hour)`                    |
| `metric_messages`       | one row per `(channel, subject_id, message_id)` (unique index)                    | an accepted message has been delivered: room message in a Duo/Squad room (`room_duo`, `room_squad`) or a direct message (`dm`) | `channel`, `subject_id`, `message_id`, `day`, `hour`, `accepted_at`            | unique `(channel, subject_id, message_id)`, `(day, channel)`, `(accepted_at)` |
| `match_wait_samples`    | one row per finished queue entry (the queue entry is final: matched or abandoned) | a queue entry ends as **matched** or **abandoned**                                                                             | `room_type` (`duo`/`squad`), `outcome`, `wait_ms`, `day`, `hour`, `created_at` | `(day, room_type, outcome)`, `(created_at)`                                   |
| `metric_daily_rollups`  | one row per `(day, metric, dimension)` (primary key)                              | recomputed by `refreshRollups(days)` and by every `/api/admin/analytics` call                                                  | `day`, `metric`, `dimension`, `value` (`bigint`), `updated_at`                 | PK `(day, metric, dimension)`, `(metric, day)`                                |

Source records read (not written) by analytics:

- `users` - new members and the member body for breakdowns (`role = 'MEMBER'`).
- `reports` - report counts by status and category.
- `penalties` - active, permanent, lifted and issued penalties.
- `feedback` - status counts and ratings.
- `game_results` - settled games (`status <> 'ABORTED'`, `settled_at`), players
  per type.
- `friendships`, `match_history`, `game_participants` - profile reconciliation
  (section 8).
- In-process live state (presence leases, rooms, queue entries, active games)
  and the in-process message-rate ring (section 4).

`subject_id` in `metric_messages` is the internal room id or conversation id
and `message_id` is the client message id (the per-room/per-conversation
idempotency key the messaging layer already uses). Neither is ever returned by
an owner endpoint.

## 3. Write path and duplicate rejection

All writes are fire-and-forget from the request path: delivery, presence and
matchmaking never wait for or fail because of a metrics write. A failed write is
logged as a warning (`metrics write failed`) and **under-counts that one write;
it can never double-count**. `metrics.flush()` runs on graceful shutdown so
queued writes settle.

### 3.1 Member activity

`createMetricsTracker(...).memberActive(userId)` is called by the presence
service on a member socket connect and on each heartbeat (members only). The
tracker keeps an in-memory memo of `(dhaka day, hour, userId)` so repeated
heartbeats inside the same Dhaka hour write nothing. On a miss it writes the
day row and the hour row with `INSERT ... ON CONFLICT DO NOTHING`
(`createMany({ skipDuplicates: true })`), so the primary keys `(day, user_id)`
and `(day, hour, user_id)` are the durable dedupe grain: a second tab, a
reconnect, or a second API process cannot add a second row for the same day or
hour. The memo is reset when the Dhaka day changes and when it reaches 50,000
keys (`MAX_ACTIVITY_KEYS`); losing the memo only costs one duplicate-tolerant
insert.

### 3.2 Accepted messages

A message is counted **once, at acceptance, after delivery succeeds**:

- **Rooms**: `deliverRoomMessage` in `apps/api/src/socket.ts` calls
  `metrics.recordMessage({ channel: 'room_duo' | 'room_squad', subjectId: roomId, messageId })`
  once for the accepted message, independent of how many members, tabs or
  recipients are in the room.
- **Direct messages**: the messaging service calls
  `onMessageAccepted` only for a newly created message row (a replayed
  idempotent request that returns the existing row does not fire it), with
  `channel: 'dm'`, `subjectId: conversationId`.

Rejected messages (validation failure, rate limit, not a room member, blocked,
duplicate client message id rejected before insert) never reach
`recordMessage`. Each call appends the acceptance timestamp to the rate ring
and queues a `metric_messages` insert with the unique key
`(channel, subject_id, message_id)` and `ON CONFLICT DO NOTHING`; the insert
returns `true` only when it created the row. Retries, replays and duplicate
broadcasts therefore count zero extra times.

`messages` is the number of accepted messages. There is no per-recipient
fan-out: a Squad message to four members counts once. Channel breakdown labels:
`room_duo` = "Duo rooms", `room_squad` = "Squad rooms", `dm` = "Direct messages".

### 3.3 Match waits

`matchmaking/service.ts` calls `recordWaitSample({ roomType, outcome, waitMs })`
exactly once when a queue entry finishes:

- `outcome: 'matched'` - the principal was placed in a room; `waitMs` is
  `matchedAt - joinedAt` for that queue entry.
- `outcome: 'abandoned'` - the principal left the queue, was disconnected past
  the grace period, or the entry expired unmatched.

No principal is stored. `completionRatePct` is
`matched / (matched + abandoned)` in percent. Average, p50 and p95 are computed
over **matched waits only** (abandoned entries have no match wait), using
linear interpolation between closest ranks and rounded to whole milliseconds
(`percentile` in `packages/contracts/src/analytics.ts`). Live queue ages
(`liveWaiting`, `waiting.*`) are a different measure: how long the principals
still queued right now have been waiting, read from live queue entries, and are
never mixed into the matched wait statistics.

### 3.4 Daily rollups

`metric_daily_rollups` is an absolute aggregate, not an event log. For each day
in scope `rollupRowsFor` recomputes every row from the event tables and
`writeDailyRollups` upserts them in one statement:
`ON CONFLICT (day, metric, dimension) DO UPDATE SET value = EXCLUDED.value`.
Re-running a day is idempotent (no increments), and duplicate days in a request
are de-duplicated. Rows per day:

| Metric                | Dimensions                            | Value                                |
| --------------------- | ------------------------------------- | ------------------------------------ |
| `active_users`        | `all`                                 | distinct members active that day     |
| `new_members`         | `all`                                 | member accounts created that day     |
| `messages`            | `room_duo`, `room_squad`, `dm`, `all` | accepted messages                    |
| `matches`             | `duo`, `squad`, `all`                 | queues matched that day              |
| `games_settled`       | `CHESS`, `LUDO`, `all`                | non-aborted games settled that day   |
| `reports_created`     | `all`                                 | reports created that day             |
| `penalties_issued`    | `all`                                 | penalties created that day           |
| `feedback_created`    | `all`                                 | feedback created that day            |
| `wait_matched_avg_ms` | `all`                                 | mean matched wait (0 when no sample) |
| `wait_matched_p50_ms` | `all`                                 | p50 matched wait (0 when no sample)  |
| `wait_matched_p95_ms` | `all`                                 | p95 matched wait (0 when no sample)  |

The three wait rollups store `0` when a day has no matched sample (a value
column cannot be null); the API never reads them as an average - it always
recomputes from the event rows, so "no sample" stays `null` in responses.

`GET /api/admin/analytics` rewrites the rollups for the requested range from
the same facts it returns, so the rollup table and the response always agree;
`rollupsUpdatedAt` is the timestamp of that recomputation. `refreshRollups(days)`
exposes the same recomputation for a cleanup or backfill job (it is not yet
wired to a scheduler; the HTTP call is the current trigger).

## 4. Time windows

| Figure                                                     | Window                                                                                                                                                                                                                           |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `messages.perSecond`                                       | accepted messages in the rolling 1 s window `(now - 1000 ms, now]`                                                                                                                                                               |
| `messages.perMinute` (message rate drill-down)             | accepted messages in the rolling 60 s window `(now - 60 s, now]`                                                                                                                                                                 |
| `messages.today`, `byChannel`                              | `metric_messages.day = today (Dhaka)`                                                                                                                                                                                            |
| `activeUsers`, `activeUsersByHour[hour]`                   | `member_activity_days` / `member_activity_hours` for today (Dhaka), hour = Dhaka hour 0-23                                                                                                                                       |
| `totalAccounts` (overview `live`)                          | registered member accounts, all time (`users.role = 'MEMBER'`); the owner console account and guests are excluded                                                                                                                |
| `onlineMembers`, `onlineGuests`                            | live presence leases not yet expired at `now`                                                                                                                                                                                    |
| `activeRooms.duo/squad/total`                              | live rooms not yet expired with at least one member                                                                                                                                                                              |
| `waiting.*`                                                | live queue entries in state `queued`, not expired, distinct principal                                                                                                                                                            |
| `games.inProgress`                                         | live room games in phase `active`, not expired                                                                                                                                                                                   |
| `games.settledToday`                                       | `game_results.settled_at` in today's Dhaka day, `status <> 'ABORTED'`                                                                                                                                                            |
| `reports.receivedToday`                                    | `reports.created_at` in today's Dhaka day                                                                                                                                                                                        |
| `reports.pending`, `inReview`, `total`                     | current status counts (not time-windowed); `open = pending + inReview`                                                                                                                                                           |
| `penalties.active`, `uniqueSanctioned`, `permanentBans`    | penalties with `lifted_at IS NULL AND starts_at <= now AND expires_at > now`; `permanentBans` counts rows with the permanent-ban rule; `uniqueSanctioned` counts distinct sanctioned principals (`u:<userId>` or `g:<guestRef>`) |
| `penalties.issuedToday`                                    | `penalties.created_at` in today's Dhaka day                                                                                                                                                                                      |
| `feedback.total`, `new`, `today`                           | total rows, rows with status `NEW`, rows created in today's Dhaka day                                                                                                                                                            |
| `matchmaking.*` (overview)                                 | `match_wait_samples.day = today (Dhaka)`                                                                                                                                                                                         |
| Analytics `range.from`..`range.to`                         | inclusive Dhaka day labels; events selected by their Dhaka day (`day` column) or by `[rangeStart, rangeEnd)` UTC instants for source records that carry a timestamp (`settled_at`, `created_at`)                                 |
| `daily[]`                                                  | one point per day in the range: `activeUsers`, `newMembers`, `messages`, `matches` (matched only), `gamesSettled`, `reports`, `penalties`, `feedback` created that day                                                           |
| `weeklyActive[]`                                           | for each day `d` in the range: distinct members active on any of the 7 days ending `d`                                                                                                                                           |
| `totals.wau`                                               | distinct members active in the trailing 7 days ending `range.to`                                                                                                                                                                 |
| `totals.mau`                                               | distinct members active in the trailing 30 days ending `range.to`                                                                                                                                                                |
| `headline.dailyActive`                                     | rounded mean of `daily[].activeUsers` across the range                                                                                                                                                                           |
| `headline.newMembers`                                      | sum of `daily[].newMembers`                                                                                                                                                                                                      |
| `headline.avgWaitMs`                                       | mean matched wait over the range (`null` when no matched sample)                                                                                                                                                                 |
| `peakHours[hour]`                                          | distinct members active in that Dhaka hour on any day of the range (a member active at 20:00 on twenty days counts once at 20:00)                                                                                                |
| `games[]`                                                  | `game_results` settled in the range, non-aborted, grouped by `gameType`: `settled`, `players` (sum of `player_count`), `sharePct` of settled games; sorted by settled desc, then type                                            |
| `matchmaking.byRoomType[]`                                 | same matched/abandoned/completion/avg/p50/p95 per `room_type`; `sharePct` = matched of that type / all matched in range; one row per room type (`duo`, `squad`), zeros and `null`s included                                      |
| `matchmaking.liveWaiting`                                  | live queue right now: `total`, `averageWaitMs`, `oldestWaitMs`                                                                                                                                                                   |
| `reports.*` (analytics)                                    | `total`, `pending`, `inReview`, `resolved`, `dismissed` are global current status counts; `byCategory` counts reports **created** in the range                                                                                   |
| `penalties.issued`, `uniqueSanctioned`, `lifted`, `byKind` | penalties **created** in the range; `lifted` = issued in range with `lifted_at` set; `byKind` = "Timed penalty" / "Permanent ban" (zero kinds omitted)                                                                           |
| `penalties.activeNow`, `permanentBans`                     | currently active penalties (same rule as the overview), global not range-windowed                                                                                                                                                |
| `feedback.total`, `new`, `reviewed`, `archived`            | global current status counts; `byCategory` counts feedback **created** in the range; `averageRating` (2 decimals) and `ratingsCount` over all rated feedback                                                                     |
| `retention`                                                | signup cohorts of members created inside the range (section 6)                                                                                                                                                                   |

The rolling rate uses a ring of acceptance timestamps in the API process
(`apps/api/src/analytics/tracker.ts`, cap 20,000 entries). On every read the
ring is trimmed against the server clock to the last 60 seconds, so the rate
decays to `0` on its own once events leave the window - there is no timer and
no decrement call. Both `perSecond` and `perMinute` come from the same ring.
`messages per minute` is the count of accepted messages recorded in the last
60 seconds (not an extrapolation from the one-second figure).

### 4.1 Analytics range rules

- Presets: `today` (1 day), `7d`, `30d` (default), `90d` - each ends on today
  in Dhaka and includes today.
- Custom: `from` and `to` are both required `YYYY-MM-DD` labels. Both must be
  real calendar days, `from <= to`, `to` must not be in the future (Dhaka
  today), and the range may span at most 92 days. The parser rejects an unknown
  preset, an extra or repeated query key, or a malformed date with
  `400 VALIDATION_ERROR` and the exact copy listed in `docs/CONTRACTS.md` §26.

## 5. Retention cohorts

A member's **signup day** is the Dhaka day of `users.created_at`; a **cohort**
is the Monday (Dhaka) of that signup week (`dhakaWeekStart`). Only accounts
with `role = 'MEMBER'` are counted; the range selects members whose signup day
lies between `range.from` and `range.to`.

Activity comes from `member_activity_days`: a member is **retained in week k**
when they were active on at least one day in the window
`signupDay + 7k + 1 .. signupDay + 7k + 7` (`k = 0..4`).

- Week 0 (days 1-7 after signup) is also the **7-day retention** window.
- **30-day retention** is active on any of days 1-30 after signup.
- A window is **eligible** only once it has fully elapsed:
  `signupDay + endOffset <= today (Dhaka)`; the end offset is `7(k+1)` for week
  `k`, `7` for 7-day retention and `30` for 30-day retention. An immature
  window is excluded from the base and its `pct` is `null` (the UI shows a
  dash), while `retained` still shows the members seen so far.
- `pct = round1(retained / eligible * 100)`, `null` when `eligible = 0`.
- A member with no activity row after signup is simply not retained.
- The headline `sevenDayRetentionPct` pools all eligible members in the range
  (`sum retained7 / sum eligible7`); `thirtyDayPct` pools days 1-30 the same
  way. Both are `null` when the pooled base is 0.
- `cohorts` is sorted newest signup week first and capped at 24 cohorts.

## 6. Anonymous aggregation

- **Guests** are never tracked across days. Live guest presence is read from
  ephemeral presence leases and reported only as the distinct count
  `onlineGuests` "right now". Guest queue entries contribute only to the
  current waiting counts; they are not stored in `metric_messages`,
  `member_activity_*` or `match_wait_samples` (wait samples carry no principal
  at all). There is no guest activity history, no guest identifier in any
  metrics table and no long-term guest tracking.
- **Anonymous feedback** enters only as counts and the optional rating.
- **No message bodies**: only the client message id, the room/conversation id
  (internal), the channel and the acceptance time are stored.
- **Small-group suppression** for the profile breakdowns (`interests`,
  `hobbies`, `universities`, `departments`): the member body is
  `users.role = 'MEMBER'` only (a promoted owner is excluded, including from
  interest/hobby picks). The base is the number of members with a value in
  that breakdown (universities and departments are single-valued, so the sum
  of groups; interests and hobbies are multi-select, so the number of distinct
  members with at least one pick). Groups are sorted by size, ties by label.
  - Base below 5 (`ANALYTICS_SMALL_GROUP`): the breakdown collapses to a single
    `{ label: 'Other', users: base, pct: 100, suppressed: true }` row - no
    group is identified.
  - Otherwise groups below 5 are removed and folded into `Other` together with
    any large groups beyond the display limit (4 for interests and hobbies, 3
    for universities and departments). `Other.suppressed` is true only when a
    group below the threshold was folded away; `Other` is omitted when its
    count is 0. `pct = users / base * 100`, one decimal.
  - The threshold is returned as `smallGroupThreshold`.

## 7. Profile reconciliation

Every analytics response includes a reconciliation block comparing profile
figures with their source records:

| Field                                              | Source                                                                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `friendships`                                      | `friendships` rows (one per accepted friendship)                                                                                                          |
| `profileConnections`, `expectedProfileConnections` | connections as shown on profiles = `2 x friendships` (each side counts the other); both values are computed from the same count and reported side by side |
| `profileGamesPlayed`                               | `match_history` rows (written once per settled game participant)                                                                                          |
| `sourceGamesPlayed`                                | `game_participants` with a `user_id` in non-`ABORTED` `game_results`                                                                                      |
| `profileWins`                                      | `match_history` rows with `outcome = 'WIN'`                                                                                                               |
| `sourceWins`                                       | `game_participants` with `user_id`, `outcome = 'WIN'`, non-`ABORTED` game                                                                                 |
| `mismatches`                                       | 1 for each of the three comparisons that differs (connections, games played, wins); 0-3                                                                   |
| `ok`                                               | `mismatches === 0`                                                                                                                                        |

Reconciliation is global (not range-windowed) and is shown on the "Data
quality" tab of the analytics drawer with the timestamps of the response. A
mismatch is surfaced, never "fixed" in the response. In the integration suite
the block reconciles after real fixtures and after a real settled game; the
known profile-counter drift risk (bounded, non-transactional counters) is
reported here rather than hidden.

## 8. Access scope

- Both endpoints sit behind the owner admin router and `requireAdmin`: a
  valid `gc_admin` cookie (owner session created by account id + password +
  TOTP/recovery code at `/admin/login`, `HttpOnly`, `SameSite=Strict`,
  30 minutes). Anonymous, ordinary member and forged sessions receive
  `401 UNAUTHENTICATED` with no metric fields in the body. There is no
  member-facing or public statistics endpoint. When the analytics service is
  not wired the routes answer `503 SERVICE_NOT_READY` ("Statistics are not
  available yet.").
- `/admin` and `/admin/analytics` are client-gated by `AdminConsole`: without
  an owner session the browser is sent to `/admin/login` before any data
  request.
- `GET /api/admin/overview` - no query parameters; returns `AdminOverview`
  (`packages/contracts/src/analytics.ts`, `.strict()`). The `/admin` page polls
  it every 5 seconds while visible, has an explicit "Today" button (opens the
  live drill-down for the current Dhaka day) and a "Refresh live statistics"
  button, and shows the live status and clock time
  of the snapshot (`Live · updated HH:MM`, or `Degraded · updated HH:MM`).
- `GET /api/admin/analytics?preset=30d|7d|90d|today` or
  `?from=YYYY-MM-DD&to=YYYY-MM-DD`; returns `AdminAnalytics` (`.strict()`).
  Repeated or unknown keys are rejected before parsing.
- Every drill-down (drawer) in the UI is reachable by keyboard (Tab to the
  transparent hit button, Enter/Space to open, arrow/tab to a tab, Escape to
  close) and by touch (the same hit layer is a click target), and every chart
  has a table alternative in its drill-down and an accessible table region.

## 9. Unavailable versus zero

| Situation                                         | Response                                                                                                                                                                        | UI                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Rate tracker not wired into the analytics service | `status: 'degraded'`, `messages.perSecond: null`, `messages.perMinute: null`, source `messages` has `status: 'unavailable'`, `updatedAt: null`                                  | "Degraded · updated HH:MM", the Messages / sec tile and the per-second/per-minute rows show `—`; today's delivered count is still shown |
| A source fails to read                            | The request fails as a whole with the standard error envelope (no partial payload is invented)                                                                                  | error banner, last good snapshot kept, retry button                                                                                     |
| No matched wait sample in the window              | `avgWaitMs`, `averageWaitMs`, `p50WaitMs`, `p95WaitMs` are `null`                                                                                                               | `—` with the note that percentiles need samples                                                                                         |
| No queue entries / no matched+abandoned queues    | `averageWaitMs` / `oldestWaitMs` `null`, `completionRatePct` `null`                                                                                                             | `—`                                                                                                                                     |
| No eligible signups for retention                 | `sevenDayRetentionPct` / `thirtyDayPct` / week `pct` `null`                                                                                                                     | `—` (immature weeks also `—`)                                                                                                           |
| No feedback ratings                               | `averageRating: null`, `ratingsCount: 0`                                                                                                                                        | `—`                                                                                                                                     |
| A real zero                                       | `0` (or `0.0%` / `0 ms`)                                                                                                                                                        | shown as `0`, `0.0%`, `0 ms`                                                                                                            |
| Source status list                                | `sources[]` has 8 entries (`live`, `messages`, `activity`, `matchmaking`, `games`, `reports`, `penalties`, `feedback`), each `ok` with `updatedAt` or `unavailable` with `null` | Data quality tab lists every source with its status and label                                                                           |

## 10. Retention and pruning

- Raw metrics rows are kept for **90 days** (`METRICS_RETENTION_DAYS = 90`).
- `pruneMetricEvents(prisma, { now, retentionDays? })` in
  `packages/db/src/repositories/metrics.ts` deletes, in one transaction,
  `metric_messages` with `accepted_at < now - 90 days`,
  `match_wait_samples` with `created_at < now - 90 days`, and
  `member_activity_days` / `member_activity_hours` whose `day` is before the
  Dhaka day of that cutoff. It returns the four deleted counts
  (`messages`, `waitSamples`, `activityDays`, `activityHours`) and is safe to
  run at any time.
- `metric_daily_rollups` are **not** deleted by pruning: daily aggregate
  history survives after the member-level dedupe rows are gone. Activity-based
  windows longer than the raw retention (WAU/MAU trailing windows, retention
  weeks, peak hours) are only as complete as the activity rows that remain, so
  ranges should stay within the 92-day maximum and the 90-day raw window.
- The prune function is ready for a scheduled cleanup job; this repository
  does not run a scheduler or cron for it (a deployment concern, verified by
  `tests/integration/phase21-analytics.test.ts` with two controlled runs).
- The other retention rules (sessions, reports, penalties, audit logs, account
  deletion) are documented in `docs/DATA-RETENTION.md`; metrics contain no
  personal data beyond the member UUID in the dedupe keys, which are removed
  with the user (`onDelete: Cascade`) and by pruning.

## 11. Deduplication limits and known limits

- **Rolling rate is per API process.** The 1 s / 60 s ring lives in the
  analytics tracker of one API process. With several API processes behind a
  load balancer each process reports its own ring and an owner request is
  answered by whichever process served it, so the rolling rate is a
  per-process lower bound on the cluster rate. Durable daily totals
  (`messages.today`, daily points, rollups) are exact across processes because
  the database unique key dedupes them. This deployment runs a single API
  process (no Redis or shared store is part of the stack).
- **Live state is in-process.** Presence, rooms, queues and active games live
  in the single API process's live-state store; `onlineMembers`,
  `onlineGuests`, `activeRooms`, `waiting`, `games.inProgress` and
  `liveWaiting` describe that process. A restart clears them; durable figures
  are unaffected.
- **At-least-once delivery of background writes.** A background insert that
  fails is logged and dropped (under-count, never double-count). A crash
  between accepting a message and the background insert losing the row has the
  same effect. The rate ring still counted that message in-process.
- **Member activity is bounded by the hour memo.** Within one API process a
  member writes at most one day row and one hour row per Dhaka hour; across
  processes or after a memo reset the primary keys still collapse duplicates.
- **Queue wait samples are per finished queue entry (one per queued
  principal).** Every queue entry that is matched or abandoned writes one
  sample carrying that principal's own wait, so a Squad match filled by four
  principals writes four matched samples. `matches` therefore counts matched
  queue entries (principals), not rooms, and `completionRatePct` is the share
  of finished queue entries that matched.
- **Identity for dedupe only.** `member_activity_*` stores a member UUID;
  `metric_messages` stores no principal; `match_wait_samples` stores none.
- **Guest tracking**: none beyond current live leases (section 6).

## 12. Fixtures and tests

- Visual QA fixtures (`tests/visual/scenarios.mjs`, `ADMIN_QA_*`) exist only
  behind the `window.__GC_QA__` fixture mode used by the capture harness; that
  mode renders a visible "Isolated preview fixture" note in every drill-down
  and never calls the API or socket. Real pages never load fixture data.
- `apps/api/src/analytics/analytics.test.ts` (unit) covers the rate ring and
  decay, `foldSmallGroups`, the rollup map and the range parser copy.
- `tests/integration/phase21-analytics.test.ts` (integration) runs the real
  service and repository with a controlled clock against an isolated database:
  rolling-rate decay without new events, two-tab and Squad single-counting,
  duplicate/replayed message zero counts, the Dhaka day boundary, concurrent
  penalties, cohort math, one settled game, small-group folding, rollups
  idempotency, prune counts and, over real HTTP, the access matrix, a real
  feedback submission and a real member socket connect moving the overview.
- `tests/e2e/phase21-analytics.spec.ts` (browser) covers the access redirects,
  a real feedback submission and real member connection moving `/admin`, keyboard
  and touch drill-downs, presets and a custom range on `/admin/analytics`, and
  the invalid-range copy.
