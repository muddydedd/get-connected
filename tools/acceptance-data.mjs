// Phase 23 audit data: judgements recorded by the audit after reading the
// source and running the checks in the Phase 23 session. P24.01-P24.05, UI24
// and the gates, deferred items and readiness verdicts were updated in the
// Phase 24 session. `tools/gen-acceptance.mjs` merges this with the requirement
// text (docs/REQUIREMENTS.md), the measured visual report
// (artifacts/phase24/visual-report.json, else artifacts/phase23/visual-report.json)
// and the scenario manifest (tests/visual/scenarios.mjs) to write
// docs/ACCEPTANCE.md.
//
// Status vocabulary
//   Requirement / UI obligation / screen functional: PASS | FAIL | PARTIAL | UNVERIFIED
//   Screen visual (measured, never set here):        EXACT | DIFF | SIZE | UNVERIFIED
//
// Do not edit generated counts by hand: they are computed from these records
// and from the visual report at generation time.

export const AUDIT_DATE = '2026-12-23'

export const ENVIRONMENT =
  'Windows 11 x64, Node v26.15.1, pnpm 12.30.1, TypeScript 6.0.3, Prisma 7.10.1, Edge 159 (msedge channel), PostgreSQL 19 on 127.0.0.1:5432; no Docker, no Redis binary, the build workspace is not a git checkout; a clean copy was pushed to the public GitHub repository muddydedd/get-connected and GitHub Actions CI run #3 passed all four jobs on commit 7910028 (2026-12-23)'

export const CHECK_COMMANDS = {
  unit: 'pnpm test',
  integration: 'pnpm test:integration',
  e2e:
    '$db = (node tools/isolated-db.mjs create --prefix e2e | Select-Object -Last 1 | ConvertFrom-Json); ' +
    '$env:DATABASE_URL = $db.url; $env:CI = "1"; pnpm test:e2e; node tools/isolated-db.mjs drop $db.name',
  static: 'pnpm format:check; pnpm lint; pnpm typecheck',
  build: 'pnpm build',
  migrate: 'node tools/local-pg.mjs status; pnpm db:migrate',
  audit: 'pnpm audit --audit-level moderate; pnpm audit --prod',
  load: 'node tools/measure-load.mjs',
  visual:
    'node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered; ' +
    'node design/qa/compare.cjs artifacts/actual',
  catalog: 'pnpm catalog:check',
  smoke: 'pnpm smoke',
  visualSmoke: 'pnpm test:visual:smoke',
  design: 'pnpm verify:design',
}

// One default verification record per phase; `requirementOverrides` below
// replaces individual rows where the audit found something specific.
export const PHASE_DEFAULTS = {
  '01': {
    evidence:
      'Workspace, lockfile and docs verified by this session: `pnpm build`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`; `docs/BUILD.md`, `docs/CONTRACTS.md`, `PROJECT_PROGRESS.md`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`.',
    check: '`pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`',
    followUp: 'None.',
  },
  '02': {
    evidence:
      '`tests/integration/data-model.test.ts` (23 tests: migrations on an empty database, idempotent seed, constraints, projections, append-only audit log); `packages/db` unit tests (30); `pnpm db:migrate` (14 migrations, no pending, the latest `20261222120000_phase_25_student_verification` adding `User.email`, `emailVerifiedAt`, `googleSubjectId`); `docs/CONTRACTS.md`, `docs/DATA-RETENTION.md`.',
    check:
      '`pnpm test:integration -- tests/integration/data-model.test.ts` (or full `pnpm test:integration`); `pnpm db:migrate`',
    followUp: 'None.',
  },
  '03': {
    evidence:
      '`pnpm catalog:check`; `tests/integration/catalog.test.ts` (29 tests: UGC source manifest, seeded catalogs, search by short/full/Bangla names, majors, custom majors, interests, hobby suggestions, bounded cursors, university requests); `packages/contracts/src/catalog.test.ts`; `docs/DATA-COVERAGE.md`.',
    check: '`pnpm catalog:check`; `pnpm test:integration -- tests/integration/catalog.test.ts`',
    followUp:
      'None for the catalog contract; dataset limits are documented in `docs/DATA-COVERAGE.md`.',
  },
  '04': {
    evidence:
      '`tests/e2e/phase04-design-system.spec.ts` (18 tests: four themes before first paint, keyboard theme menu, 404, offline boundary, no `/lab` in production, 200% zoom, reduced motion, 44px targets, contrast); screens 38 and 39 in the 54-screen sweep; `apps/web/src/components/ui/ui.test.tsx`.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase04-design-system`',
    followUp: 'None.',
  },
  '05': {
    evidence:
      '`tests/e2e/phase05-public-pages.spec.ts` (26 tests: one-viewport landing, header/footer order and real links, tab dialogs, legal pages, mobile 360px, static motif and lazy liquid layer, WebGL/reduced-motion/Data Saver fallbacks, keyboard); screen 01 EXACT in this sweep. Finalised legal copy makes screens 28-30 SIZE (P22.02, documented deviation).',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase05-public-pages`',
    followUp:
      'Policy documents remain drafts until owner review (`docs/POLICY.md`, LB-01 to LB-13).',
  },
  '06': {
    evidence:
      '`tests/e2e/phase06-signup.spec.ts` (10 tests: six steps from the landing page, back navigation clearing password, Dhaka-midnight and leap-day ages, skip interests/hobbies, duplicate-submit guard, 500/400 handling; five student-email verification cases on step 3 - asking for the university first and blocking Continue until Google verification succeeds, discarding verification when the university is edited or a different one is chosen, showing why Google refused an account and letting the member try another Google account, explaining a blocked Google script and offering a retry, returning to step 3 when the account already exists and requiring verification again); `tests/integration/registration.test.ts` (18 tests: `POST /api/auth/register`, uniform tags, atomic transaction, secret handling); `tests/integration/student-verification.test.ts` (13 tests, local mock JWKS/token server); `apps/web/src/components/signup/signup.test.tsx`; screens 02 and 40-44 were EXACT in the Phase 24 sweep before the post-handoff changes (logo mark, then the mandatory Google student-email verification card on step 3; `docs/UI-COVERAGE.md`).',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase06-signup`; `pnpm test:integration -- tests/integration/registration.test.ts`',
    followUp: 'None after the concurrent-registration fix (see P06.04).',
  },
  '07': {
    evidence:
      '`tests/e2e/phase07-auth.spec.ts` (8 tests: login controls and generic failure, case-insensitive login and logout, forgot -> reset -> login, nickname-only guest and end session, guest prompt dialog, anonymous redirect, landing CTA, member entry link); `tests/integration/auth.test.ts` (19 tests: sessions, Remember Me lifetimes, lockouts, recovery, one-time guests, role guards, socket guard, log redaction); screens 03-06 and 49 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase07-auth`; `pnpm test:integration -- tests/integration/auth.test.ts`',
    followUp: 'None.',
  },
  '08': {
    evidence:
      '`tests/e2e/phase08-member.spec.ts` (19 tests: dashboard, theme sync across devices, privacy diff-only save, own/other/hidden profiles, profile edit without the tag, avatar allowlist, interests source of truth, DOB re-entry, account deletion, real sessions, password/answer/code regeneration, anonymous/guest refusals, mobile drawer); `tests/integration/profile-settings.test.ts` (14 tests); screens 13, 15, 20-24 and 54 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase08-member`; `pnpm test:integration -- tests/integration/profile-settings.test.ts`',
    followUp:
      'Deliberate visual deviations on screen 21 (Effects switch) and deliberate per-session revoke on screen 24 (`docs/UI-COVERAGE.md`).',
  },
  '09': {
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts` (13 tests: Sakura and Crimson windows, one lazy scene chunk only, WebGL context loss fallback, reduced motion, independent theme/collection/effects/avatar persistence, relationship actions, keyboard options, phone layouts, anonymous/guest refusals); `tests/integration/profile-settings.test.ts` (entitlement and relationship derivation); screens 14, 45-47 and 52-53 in this sweep (52, 53 EXACT).',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase09-profiles`',
    followUp: 'Public-use rights for the supplied artwork remain an owner decision (LB-10).',
  },
  10: {
    evidence:
      '`tests/e2e/phase10-friends.spec.ts` (10 tests: six-row list, complete-handle add, crossed requests, search preview, accept/decline/cancel, overflow menu remove/block/unblock, chat glyph and invite builder, error retry, guest/anonymous refusals, 430px); `tests/integration/friends.test.ts` (20 tests); `packages/contracts/src/friends.test.ts` (14); `apps/web/src/components/friends/friends.test.tsx` (18); screens 16 and 17 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase10-friends`; `pnpm test:integration -- tests/integration/friends.test.ts`',
    followUp: 'Guest blocks run on the in-process live state here (see P10.04).',
  },
  11: {
    evidence:
      '`tests/e2e/phase11-realtime.spec.ts` (5 tests: service boundary 50 with draft preserved, offline 39 distinct, `/connection`, real aggregate across tabs, live guest-session end); `tests/integration/realtime.test.ts` (12 tests: presence, flood windows, malformed/oversize frames, idempotent replay, revocation on logout/reset/suspend/guest end/expiry); `tests/integration/stack.test.ts` (6 gateway tests); screens 01, 39 and 50 `EXACT` in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase11-realtime`; `pnpm test:integration -- tests/integration/realtime.test.ts tests/integration/stack.test.ts`',
    followUp: 'Redis adapter path is compile-only here (see P11.02).',
  },
  12: {
    evidence:
      '`tests/e2e/phase12-matchmaking.spec.ts` (3 tests: guest chooser and cancel, two real guests matched into one room, shared cross-tab search); `tests/integration/matchmaking.test.ts` (10 tests: Duo matching, conflicts, dissolution, payloads, insufficient supply, shared principals, abrupt loss, revocation, restart recovery); API scoring/service unit tests with seeded RNG and fake clock; screens 07 and 08 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase12-matchmaking`; `pnpm test:integration -- tests/integration/matchmaking.test.ts`',
    followUp: 'In-process live state (no Redis binary here).',
  },
  13: {
    evidence:
      '`tests/e2e/phase13-moderation.spec.ts` (1 long test: four private warnings down to 0 lives, fifth violation lands on `/penalty` with a live server-deadline countdown, reload/second tab/direct entry/queue refusal, appeal review request); `tests/integration/moderation.test.ts` (10 tests: 4 -> 0 lifelines, 600 s penalty, duplicate retry, two tabs, guest cookie keying, real-deadline expiry, appeal storage); API classifier/service unit tests; screens 25 and 48 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase13-moderation`; `pnpm test:integration -- tests/integration/moderation.test.ts`',
    followUp:
      'Guest lifelines are keyed to the short-lived browser cookie and fail closed without it (documented limitation).',
  },
  14: {
    evidence:
      '`tests/e2e/phase14-chat.spec.ts` (3 tests: member + guest Duo conversation with typing, emoji, game picker, keyboard overflow menu, sound preferences, participant sheet, guest prompt, leave; four-person Squad; recruit-then-block ending both rooms without naming the blocker); `tests/integration/chat.test.ts` (8 tests: ordering, reconnection buffer via `room:resume`, duplicate retries, guest labels, typing expiry, moderation in rooms, authorization, Squad and leave policy, reconnect timeout, block separation); screens 09 and 10 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase14-chat`; `pnpm test:integration -- tests/integration/chat.test.ts`',
    followUp: 'Redis-backed buffer is unexercised here (see P14.04).',
  },
  15: {
    evidence:
      '`tests/e2e/phase15-reporting.spec.ts` (3 tests: member report with selected evidence, dropped-connection retry, receipt, peer never told; guest report with browser block and confirmation over the ended room; footer Feedback link, keyboard stars, retry, private confirmation); `tests/integration/reporting.test.ts` (4 tests: evidence binding, wrong-room/own/outsider evidence refused, expired evidence 410, duplicate replay, guest blocks, feedback persistence and rate limiting, owner-only queues); `apps/web/src/components/safety/safety.test.tsx` (29); screens 26 and 27 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase15-reporting`; `pnpm test:integration -- tests/integration/reporting.test.ts`',
    followUp: 'See P15.01 for the profile report entry gap.',
  },
  16: {
    evidence:
      '`tests/e2e/phase16-messages.spec.ts` (5 tests: live friend chat with typing, unread rail markers, notification row and read cursor; Duo invitation from chat header to notifications and both open the same room; decline/cancel/Mark all read/Dismiss; block during chat keeps history and cancels invitations without revealing the block; guest refusal); `tests/integration/messaging.test.ts` (11 tests incl. moderation and reporting from a DM); screens 18 and 19 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase16-messages`; `pnpm test:integration -- tests/integration/messaging.test.ts`',
    followUp: 'In-process live fan-out (no Redis binary here); no email or push delivery.',
  },
  17: {
    evidence:
      '`tests/e2e/phase17-games.spec.ts` (4 tests: Duo invitation overlay, decline notice, accepted Chess played to a settled win with unanimous rematch; Squad Chess Duo-only and Ludo to all four seats; Web Audio silent-before-gesture/unlock/category mute/M key; public Games view for guests and members); `tests/integration/games.test.ts` (10 tests); `apps/web/src/components/games/games.test.tsx`; screen 51 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase17-games`; `pnpm test:integration -- tests/integration/games.test.ts`',
    followUp:
      'No real audio hardware output is assessed (Web Audio calls are counted with a fake AudioContext).',
  },
  18: {
    evidence:
      '`tests/e2e/phase18-ludo.spec.ts` (2 tests: Squad real Ludo on screen 11 with chat beside the board, a played turn and return to chat; Duo two-seat board, reload keeps the pending roll, turn alternates); `tests/integration/ludo.test.ts` (2 long tests: rules, crypto die, refusals, reconnect snapshot, full seeded game to finished, one-time settlement, rematch, four-seat order, abort on leave); `docs/LUDO.md`; Ludo unit/component/engine tests; screen 11 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase18-ludo`; `pnpm test:integration -- tests/integration/ludo.test.ts`',
    followUp: 'Live game state and locks run in-process here; no real-phone frame probe (PF-05).',
  },
  19: {
    evidence:
      '`tests/e2e/phase19-chess.spec.ts` (4 tests: screen 12 agreed clock, rotate, chat, Scholar mate by clicking squares, settled once, Rapid rematch; in-room stage promotion/draw/resign; WebGL blocked DOM fallback; reduced motion with no renderer and no Ludo/Babylon chunk); `tests/integration/chess.test.ts` (6 tests); `apps/api/src/games/chess.test.ts` (33); web Chess suites; screen 12 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase19-chess`; `pnpm test:integration -- tests/integration/chess.test.ts`',
    followUp: 'Board glyphs depend on the host Segoe UI Symbol font (fallback stack documented).',
  },
  20: {
    evidence:
      '`tests/e2e/phase20-owner-admin.spec.ts` (9 tests: deep-link/API refusals and single owner; wrong then correct authenticator; recovery code once from a second context; users pagination/search/masked DOB/audited reveal/warning/suspension ending the member session; reports review flow; feedback review/archive; penalties appeal, ban and early lift; audit rows without secrets; wrong code inside an action dialog and revoked session); `tests/integration/owner-admin.test.ts` (24 tests incl. real `tools/owner-cli.mjs` process); screens 31, 33, 34, 36, 37 in this sweep.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase20-owner-admin`; `pnpm test:integration -- tests/integration/owner-admin.test.ts`',
    followUp:
      'Throttle counters and the admin socket room are in-process here; no WebAuthn/passkey second factor.',
  },
  21: {
    evidence:
      '`tests/e2e/phase21-analytics.spec.ts` (3 tests: anonymous/member refusal; live dashboard moving with a real feedback POST and member socket, keyboard and touch drill-down; analytics from owner navigation with presets, custom dates, invalid-range copy and 92-day limit); `tests/integration/phase21-analytics.test.ts` (13 tests: controlled-clock decay, dedupe, Dhaka day/hour boundary, live overview, degraded, 30-day analytics, cohorts, folding, rollups, prune, HTTP validation); `apps/api/src/analytics/analytics.test.ts` (15); screens 32 and 35 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase21-analytics`; `pnpm test:integration -- tests/integration/phase21-analytics.test.ts`',
    followUp:
      'Rolling rate and live snapshot exist only in the single API process here; no scheduled prune or CSV export.',
  },
  22: {
    evidence:
      '`tests/e2e/phase22-responsive-a11y.spec.ts` (11 tests: no horizontal overflow on public and member routes at 360/390/430/768/1440, real links, four themes, phone keyboard sheet, footer dialogs and labels, reduced motion and 200% zoom, long text and Bangla, loading/error/retry, empty/offline/permission states, live regions); `tests/integration/account-cleanup.test.ts` (5 tests: confirmed deletion and retention cut-offs); `docs/POLICY.md`, `docs/FEATURE-GATES.md`, `docs/PERFORMANCE.md`, `docs/DATA-RETENTION.md`; responsive evidence `artifacts/phase22/responsive/` (95/95, 0 overflow); screens 52 and 53 EXACT.',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase22-responsive-a11y`; `pnpm test:integration -- tests/integration/account-cleanup.test.ts`',
    followUp:
      'Open launch decisions LB-01 to LB-13 (`docs/POLICY.md`); performance carries PF-01 to PF-05 (`docs/PERFORMANCE.md`).',
  },
  23: {
    evidence:
      'This audit: `docs/ACCEPTANCE.md`, `docs/LOAD.md`, `artifacts/phase23/load.json`, `tests/e2e/phase23-audit.spec.ts` (3 tests), `artifacts/tmp/p23-*.log`.',
    check: 'See "Reproduce this audit" in `docs/ACCEPTANCE.md`; `node tools/measure-load.mjs`.',
    followUp: 'None.',
  },
  24: {
    evidence:
      'Phase 24 session: `Dockerfile`, `docker/entrypoint.sh`, `docker/start-stack.mjs`, `docker/healthcheck.mjs`, `docker/Caddyfile`, `compose.release.yaml`, `render.yaml`, `.github/workflows/ci.yml`, `tools/generate-secrets.mjs`, `tools/verify-release.mjs`, `tools/backup.mjs`, `tools/restore.mjs`; `README.md`, `docs/OPERATIONS.md`, `docs/DEPLOYMENT.md`, `docs/ARCHITECTURE.md`.',
    check: 'See the Phase 24 evidence log in `PROJECT_PROGRESS.md` and `docs/DEPLOYMENT.md`.',
    followUp:
      'None for the written deliverables; see the per-requirement rows for what could not be executed here.',
  },
}

// Per-requirement audit findings (status + specific evidence/check/follow-up).
// Everything not listed keeps the phase default evidence and PASS.
export const REQUIREMENT_OVERRIDES = {
  'P01.04': {
    evidence:
      'Versions pinned in workspace manifests and `pnpm-lock.yaml`; toolchain verification: `pnpm install --frozen-lockfile` clean; `pnpm outdated` shows only `typescript 6.0.3 -> 7.1.2` (major, not adopted); `pnpm audit --audit-level moderate` and `pnpm audit --prod` exit 0 after adding `overrides` for `effect` (3.22.6) and `mysql2` (3.27.0) in `pnpm-workspace.yaml` (transitive dev dependencies of `prisma@7.10.1`; two high advisories GHSA-7589-6fvf-x4pw and GHSA-f763-mv98-7rv9).',
    check: '`pnpm install --frozen-lockfile; pnpm audit --audit-level moderate; pnpm audit --prod`',
    followUp: 'Remove the overrides once `prisma` ships patched transitive ranges.',
  },
  'P01.05': {
    status: 'PARTIAL',
    evidence:
      'Re-verified in this session: `compose.yaml` present (PostgreSQL 17 + Redis 7 images, health checks, loopback-only ports, named volumes); validated environment (`packages/contracts/src/env.ts`); `.env.example` placeholders checked by `tests/e2e/phase23-audit.spec.ts`; graceful shutdown in API and gateway; `/api/health/live` and `/api/health/ready` exercised by `tests/integration/stack.test.ts` (6 tests); migrations + seed run on PostgreSQL 19 (`tools/local-pg.mjs`, `pnpm db:migrate`).',
    check:
      '`pnpm test:integration -- tests/integration/stack.test.ts`; `node tools/local-pg.mjs status; pnpm db:migrate`',
    followUp:
      'Genuine external prerequisite: Docker is not installed on this host, so `docker compose up` and a Redis-backed readiness run remain unexecuted here. Post-handoff (2026-12-23): the first successful Render deploy (Blueprint, commit `e3a0f86`, https://getconnected-mee4.onrender.com) ran with `liveState: redis` and the Socket.IO Redis adapter attached against Render Key Value (`/api/health/ready` 200, `liveState` ok, driver `redis`); `docker compose up` on this machine is still unexecuted.',
  },
  'P02.01': {
    evidence:
      '`pnpm db:migrate` (14 migrations, no pending); `tests/integration/data-model.test.ts` (23 tests) + `packages/db` unit tests (30); `packages/db/prisma/schema.prisma`.',
  },
  'P06.04': {
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `tests/integration/registration.test.ts` (18 tests). **Audit defect fixed (P23.05):** concurrent registrations choosing the same catalog major or typing the same brand-new hobby raced on the per-university department row and hobby row (Prisma nested `upsert` read-then-insert) and one caller got a spurious `409 CONFLICT`. `packages/db/src/repositories/registration.ts` now uses atomic `INSERT ... ON CONFLICT DO UPDATE` helpers (`upsertDepartment`, `upsertHobby`) inside the same transaction. Regression: `tests/integration/registration.test.ts` > "registers concurrent accounts sharing a brand-new department and typed hobby without a spurious conflict (Phase 23 regression)". Post-handoff (owner request): registration now also requires a Google student-email `verificationTicket` bound to the same university and email domain; a ticket that is present but forged, expired, wrong-university or wrong-domain is refused with `400 VERIFICATION_REQUIRED`, a body that omits the ticket with `400 VALIDATION_ERROR` at the `verificationTicket` path, and an existing email or Google account with `409 ACCOUNT_EXISTS` (`tests/integration/student-verification.test.ts`, 13 tests against a local mock JWKS/token server; `apps/api/src/routes/auth.test.ts`). Real Google sign-in needs the owner\'s `GOOGLE_CLIENT_ID` (`docs/DEPLOYMENT.md` §3.6).',
    check: '`pnpm test:integration -- tests/integration/registration.test.ts`',
    followUp: 'None.',
  },
  'P06.05': {
    evidence:
      '`tests/integration/registration.test.ts` (uniform 4-character tags with leading zeros, tag-collision retries, atomic rollback on non-tag failure, concurrent four-account regression above); `packages/db/src/security.test.ts`.',
  },
  'P08.04': {
    evidence:
      '**Re-verification:** `tests/e2e/phase08-member.spec.ts` (theme preview + sync across a second device, independent collection/effects/reduced-motion preferences, privacy diff-only save, per-session sign-out, password change re-entry); `tests/integration/profile-settings.test.ts`; `tests/e2e/phase09-profiles.spec.ts` (independent stored preferences).',
    followUp:
      'Screen 24 renders per-session "Sign out" for other sessions rather than one bulk button (deliberate interpretation, `docs/UI-COVERAGE.md`); screen 21 carries the deliberate Effects switch DIFF.',
  },
  'P10.04': {
    status: 'PARTIAL',
    evidence:
      '**Re-verified:** private blocked list from `GET /api/friends` rendered at `/friends?tab=blocked` with working `Unblock` (`tests/e2e/phase10-friends.spec.ts`; `tests/integration/friends.test.ts` blocking both directions); guest block references in `apps/api/src/social/guest-blocks.ts` (TTL expiry, cap 50, corrupt-payload healing, 5 unit tests) and `clear(browserRef)` is now wired into end-guest (`apps/api/src/routes/auth.ts`), closing the Phase 10 wiring gap; room separation hook consumed by Phase 14 (`tests/integration/chat.test.ts` "block separation", `tests/e2e/phase14-chat.spec.ts`).',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase10-friends`; `pnpm test:integration -- tests/integration/friends.test.ts tests/integration/chat.test.ts`',
    followUp:
      'Remaining gap: guest block references run on the in-process live-state adapter here; the Redis implementation of the same keys is not functionally exercised because no Redis binary exists on this host (same carry as P01.05). Post-handoff (2026-12-23): the live Render deployment (commit `e3a0f86`) boots with `liveState: redis` and the Socket.IO Redis adapter attached, and `/api/health/ready` reports the Redis live state ok, but guest-block keys have not been exercised there.',
  },
  'P11.02': {
    status: 'PARTIAL',
    evidence:
      '**Re-verified:** typed events and strict Zod payloads in `packages/contracts/src/events.ts`; flood windows, payload limits, malformed/oversize rejection, idempotent replay and conflict, request-id echo and error envelopes in `tests/integration/realtime.test.ts` (12 tests) and `tests/e2e/phase23-audit.spec.ts` (origin controls); transport affinity documented in `docs/CONTRACTS.md` section 3.3.',
    check:
      '`pnpm test:integration -- tests/integration/realtime.test.ts`; `CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase23-audit`',
    followUp:
      'Genuine external prerequisite: the Redis adapter compiles and builds but is not exercised against a real Redis here, so multi-process fan-out is unverified at runtime. Repeat with Redis before staging. Post-handoff (2026-12-23): on the live Render deployment (commit `e3a0f86`) the API logs `socket redis adapter attached` and `liveState: redis` against Render Key Value (`/api/health/ready` 200, `liveState` ok); the deployment runs a single web instance, so multi-process fan-out is still unverified.',
  },
  'P14.04': {
    status: 'PARTIAL',
    evidence:
      '**Re-verified:** `apps/api/src/chat/room-chat.ts` bounded buffer (50 messages, 30 min TTL) used only for `room:resume`; no transcript rows; random UUID room ids; per-event membership re-check; buffer deleted on room end; leaver replay refused; rematch stream empty (`tests/integration/chat.test.ts` "ordering and reconnection buffer", "room authorization", "Squad of four and the default leave policy"; `tests/integration/moderation.test.ts` penalty eviction; `tests/e2e/phase14-chat.spec.ts`).',
    check:
      '`pnpm test:integration -- tests/integration/chat.test.ts tests/integration/moderation.test.ts`',
    followUp:
      'Genuine external prerequisite: the buffer runs on the in-process live-state adapter here; the Redis-backed implementation of the same interface is compile-only here (same carry as P01.05 / P11.02). Post-handoff (2026-12-23): the live Render deployment (commit `e3a0f86`) runs with `liveState: redis` (health ok), but the room buffer has not been functionally exercised there.',
  },
  'P15.01': {
    status: 'PARTIAL',
    evidence:
      '**Re-verified:** the Report window opens from every other room participant (member and guest) in `RoomLive` (`data-participant-action="report"`), with target identity, ten categories, required non-blank reason, optional incoming-message evidence (none ticked by default), optional block, retry with one submission id, and focus return (`tests/e2e/phase15-reporting.spec.ts`; `tests/integration/reporting.test.ts`; `apps/web/src/components/safety/safety.test.tsx`). A DM now offers `Report <nickname>` in the conversation header through the same dialog and shared pipeline (`tests/integration/messaging.test.ts` > "moderation and reporting from a DM (P16.01)").',
    check:
      '`CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase15-reporting`; `pnpm test:integration -- tests/integration/reporting.test.ts tests/integration/messaging.test.ts`',
    followUp:
      'Remaining gap: no Report action exists on a member profile view (approved Phase 09 profile layout has no overflow entry); reporting is available inside rooms and DMs only. Adding a profile entry needs an owner-approved design decision because it touches the reference profile screens.',
  },
  'P16.01': {
    evidence:
      '**Re-verified:** `tests/e2e/phase16-messages.spec.ts` (5 tests); `tests/integration/messaging.test.ts` (11 tests incl. DM moderation gate and reporting the other participant with their own messages as evidence); `tests/e2e/phase23-audit.spec.ts` (user-authored markup in chat and profile bio never executes).',
  },
  'P22.01': {
    evidence:
      '`tests/e2e/phase08-member.spec.ts` (account deletion after password re-entry and typed account ID, returns home anonymous); `tests/integration/account-cleanup.test.ts` (5 tests: confirmed self-service deletion, sessions/sockets revoked, friendships/DMs/media/queues cleaned, retention cut-offs); owner `DELETE /api/admin/users/:publicRef` covered in `tests/integration/owner-admin.test.ts`.',
    check:
      '`pnpm test:integration -- tests/integration/account-cleanup.test.ts`; `CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase08-member`',
    followUp:
      'Retention timer and live state run in the single API process here; `CLEANUP_NOT_READY` remains reserved.',
  },
  'P23.01': {
    evidence:
      '`docs/ACCEPTANCE.md`, generated by `tools/gen-acceptance.mjs` from `tools/acceptance-data.mjs`, the phase prompts, `tests/visual/scenarios.mjs`, `artifacts/phase23/visual-report.json` and `artifacts/phase23/load.json`; 119 requirement rows, 24 UI obligations, 54 numbered screens in six batches.',
    check: '`node tools/gen-acceptance.mjs`; read `docs/ACCEPTANCE.md`',
  },
  'P23.02': {
    evidence:
      'Isolated databases: every integration test file and the Phase 23 E2E run create throw-away PostgreSQL databases (`tests/integration/helpers/test-db.ts`, `tools/isolated-db.mjs`). Deterministic accounts with unique tags; controlled clock in the matchmaking service tests (`apps/api/src/matchmaking/service.test.ts`, fixed `now`/`advance` helper), fake timers in presence/games/cleanup unit tests, wall-clock produced analytics windows in `phase21-analytics.test.ts`, and Playwright `page.clock.setFixedTime` in `tests/e2e/phase06-signup.spec.ts`; a separate browser context per principal throughout the E2E suite. Journal coverage: entry flows (`phase06-signup`, `phase07-auth`, `phase23-audit`), account collision and recovery (`registration.test.ts`, `auth.test.ts`), university search (`catalog.test.ts`, `phase06-signup`), optional hashtags (`registration.test.ts`, `phase08-member`), four themes/effects/privacy (`phase04-design-system`, `phase08-member`, `phase09-profiles`), two and four real sessions (`phase14-chat`, `phase16-messages`, `phase18-ludo`, `moderation.test.ts`, `chat.test.ts`, `ludo.test.ts`), missing interests and random fallback (`apps/api/src/matchmaking/service.test.ts` "treats missing interests and hobbies as random-fallback eligibility", `scoring.test.ts`), simultaneous queues (`service.test.ts` "keeps one entry per principal: no double joins, no simultaneous queues", `phase12-matchmaking`), dropped sockets and cancel races (`service.test.ts` "cancel racing the commit wins cleanly", "rechecks presence before commit: a stale socket loses its seat", "concurrent workers never double-match a principal", `matchmaking.test.ts` "drops an abruptly lost waiter once its presence lapses", `phase11-realtime`).',
    check:
      'Full `pnpm test:integration` and the isolated E2E run listed under "Gates in this session".',
  },
  'P23.03': {
    evidence:
      'Journeys re-run in this session: chat (`phase14-chat`, `chat.test.ts`); five violations and 600-second penalty (`moderation.test.ts`, `phase13-moderation`); block (`chat.test.ts`, `phase14-chat`, `friends.test.ts`); report with evidence (`phase15-reporting`, `reporting.test.ts`, `messaging.test.ts`); appeal and owner sanctions (`owner-admin.test.ts`, `phase20-owner-admin`); feedback (`phase15-reporting`, `reporting.test.ts`); friendship (`friends.test.ts`, `phase10-friends`); DM and invite (`messaging.test.ts`, `phase16-messages`); two- and four-player Ludo (`ludo.test.ts`, `phase18-ludo`); two-player Chess and rematches (`chess.test.ts`, `phase19-chess`); dashboard totals (`phase21-analytics.test.ts`, `phase21-analytics`); deletion (`account-cleanup.test.ts`, `phase08-member`); owner MFA (`owner-admin.test.ts`, `phase20-owner-admin`); analytics (`phase21-analytics.test.ts`); unauthorized access refusal across `auth.test.ts`, `realtime.test.ts`, `friends.test.ts`, `owner-admin.test.ts`, `profile-settings.test.ts` and E2E role checks. Failure states, mobile layouts (360-430 px), WebGL-blocked and reduced-motion fallbacks: `phase05-public-pages`, `phase09-profiles`, `phase19-chess`, `phase22-responsive-a11y`, `phase10-friends`, `phase18-ludo`.',
    check:
      'Full `pnpm test:integration` and the isolated E2E run; focused: `CI=1 pnpm exec playwright test --config tests/e2e/playwright.config.ts phase18-ludo phase19-chess`',
    followUp:
      'Profile-embedded report entry is absent (P15.01 PARTIAL); no real-device browser pass was run.',
  },
  'P23.04': {
    evidence:
      'Gates (all re-run this session): `pnpm db:migrate`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, isolated `CI=1 pnpm test:e2e`, `pnpm build`, `pnpm audit --audit-level moderate`, `pnpm audit --prod`, `pnpm verify:design`, `pnpm smoke`, `pnpm test:visual:smoke`, `pnpm catalog:check`. Load: `docs/LOAD.md`, `artifacts/phase23/load.json`. Defensive checks in "Defensive verification matrix".',
    check: 'See "Gates in this session" and "Reproduce this audit".',
  },
  'P23.05': {
    evidence:
      'Defects fixed with regression tests: (1) concurrent registration race on department/hobby rows (P06.04, `packages/db/src/repositories/registration.ts` + `tests/integration/registration.test.ts`); (2) two high transitive dev-dependency advisories via pnpm overrides (P01.04, `pnpm-workspace.yaml`); (3) room chooser dropping a Duo/Squad click made while the realtime socket was still connecting or reconnecting, which surfaced a bogus "matching service unavailable" refusal and could stop a penalised member reaching `/penalty` (`apps/web/src/stores/connection-ready.ts`, `apps/web/src/components/rooms/RoomsView.tsx` + `apps/web/src/components/rooms/rooms.test.tsx`). No test was weakened and no expected PNG was updated.',
    check: '`pnpm build`; affected suites re-run after each fix (see "Defects found and fixed").',
    followUp: 'Carried PARTIALs and UNVERIFIED rows are preserved, not hidden.',
  },
  'P24.01': {
    status: 'PARTIAL',
    evidence:
      "Written and statically reviewed: `Dockerfile` (multi-stage `node:26-bookworm-slim`, pnpm 12.30.1 installed from npm, `--frozen-lockfile`, `pnpm db:generate && pnpm build`, runtime as unprivileged `node`, `NODE_ENV=production`, HEALTHCHECK `docker/healthcheck.mjs`, port 10000), `docker/entrypoint.sh` (retried `prisma migrate deploy` and idempotent seed, then `exec node docker/start-stack.mjs`), `docker/start-stack.mjs` (API + Next + gateway process group, signal forwarding gateway-first with 12 s deadline, exit-on-child-failure), `docker/healthcheck.mjs`, `docker/Caddyfile` (same-origin TLS proxy, WebSocket upgrades), `compose.release.yaml` (postgres 17 + redis 7 + read-only app + Caddy 8443, named volumes, no published app port), `.dockerignore` (no design/, tests/, docs/, phases/, .github/, artifacts, .env*). Executed here: the process group from `docker/start-stack.mjs` on native Windows against an isolated database - `PORT` fallback, `/__gateway/health` 200 (api + web ok), `/api/health/ready` 200, `/` 200, `node docker/healthcheck.mjs` exit 0, clean stop with no listeners left; the `pnpm build` + `pnpm smoke` 6/6 stack on PostgreSQL 19. Environment requirements, pins, health checks, graceful drain, transport affinity and Redis adapter notes are in `docs/ARCHITECTURE.md`, `docs/OPERATIONS.md` and `docs/CONTRACTS.md` section 29. Post-handoff (2026-12-23): Render's builder built this Dockerfile from commit `c8348c3` (Linux frozen install with the multi-platform `allowBuilds` list and `pnpm db:generate && pnpm build` completed as cached layers, image exported at 02:02:16 UTC) and the deployed container started and ran `docker/entrypoint.sh`, then failed 10 migration attempts at `prisma migrate deploy` because the manually created Render Web Service had no `DATABASE_URL` (P24.05) - the image build is no longer unexecuted, the Compose/Caddy/Redis runtime still is. `docker/entrypoint.sh` now runs `docker/preflight.mjs` first, which names missing runtime variables (never values) and exits instead of letting Prisma report a config-file error. Re-deployed on Render with commit `2e3b362` (2026-12-23, 09:05 GMT+6): the image was exported from cache and the container started; `docker/preflight.mjs` printed `[entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL` at 03:06:08 UTC and the container exited with status 1 at 03:06:16 UTC (Render restarted the instance into the same message) - the preflight is verified on Render; the manual service still has no environment variables. Blueprint applied from `render.yaml` (2026-12-23): `getconnected` (Docker, free) + `getconnected-db` (PostgreSQL 17, free) + `getconnected-kv` (Valkey 8, free) in Singapore. Two container-only bugs stopped the first Blueprint deploys: commit `1a017d3` failed at the catalog seed with `Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms` in `prisma.subject.upsert()` (`[entrypoint] catalog seed failed after 5 attempts`; fixed in `83f324d` by `SEED_TRANSACTION_OPTIONS` = 180 s timeout / 15 s maxWait in `packages/db/src/seed.ts`, guarded by the new `packages/db/src/seed.test.ts`), and commit `83f324d` seeded completely (`[entrypoint] catalog seed complete`) then failed with `Error: Cannot find module '/app/tools/start-stack.mjs'` because `docker/entrypoint.sh` launched `tools/start-stack.mjs` instead of `docker/start-stack.mjs` (fixed in `e3a0f86`). Commit `e3a0f86` deployed Live at `https://getconnected-mee4.onrender.com` (04:41:39 UTC): logs show `[entrypoint] migrations applied` (14 migrations, no pending), `[entrypoint] catalog seed complete` (universities 180, majors 87, interests 37, hobbies 14), `[start-stack] API, web and gateway started`, `gateway listening` on port 10000, Next.js Ready, `socket redis adapter attached` and `api listening` with `liveState: redis`, `nodeEnv: production`; checked from this machine: `/__gateway/health` 200 (api ok, web ok), `/api/health/live` 200, `/api/health/ready` 200 (`database` ok, `liveState` ok `driver: redis`), `/` 200 (23,766 bytes), `/signup` 200. One transient `matchmaking cycle failed` warning (`Stream is not writeable and enableOfflineQueue options is false`) appeared at 04:41:37 UTC, about a second before the Redis socket finished connecting; no later warnings appeared in the log window and readiness was green. The Render container, entrypoint, `docker/start-stack.mjs` process group, migrations and seed on managed PostgreSQL and the Redis-backed Socket.IO adapter + live state therefore ran on a real host; `docker build` on this machine, `docker compose -f compose.release.yaml up` and Caddy TLS remain unexecuted.",
    check:
      'Static review of the Docker/Compose files; `node docker/start-stack.mjs` with the built apps; on a Docker host: `node tools/generate-secrets.mjs --release-env > .env.release` (or set the three values) then `docker compose -f compose.release.yaml up --build`.',
    followUp:
      'Genuine environment gap: Docker and a Redis binary do not exist on this machine, so `docker compose -f compose.release.yaml up` and Caddy TLS termination remain unexecuted (P01.05 and this row). The Render deployment (commit `e3a0f86`, Live) covered the Dockerfile build, the container entrypoint, migrations, seed, `docker/start-stack.mjs` and the Redis-backed live state on real managed services. Repeat Compose + Caddy on a Docker/Redis-capable host before staging.',
  },
  'P24.02': {
    status: 'PASS',
    evidence:
      "Executed on GitHub Actions: public repository `muddydedd/get-connected`, initial commit `b97c681` (2026-12-23), CI fixes `3f5e4ca` and `7910028`; workflow run #3 (`https://github.com/muddydedd/get-connected/actions/runs/51218038763`) completed **success** with all four jobs green on `ubuntu-latest`: `static` (frozen install, `db:generate`, build contracts + db, `format:check`, `lint`, `typecheck`), `test` (`pnpm test` with a PostgreSQL 17 service), `integration` (PostgreSQL 17 + Redis 7 services; contracts/db/api/gateway build, `db:migrate` on a fresh database, `db:seed` twice, `catalog:check`, `domains:check`, `pnpm test:integration`), `release` (PostgreSQL + Redis; `db:generate`, `pnpm build`, migrate + seed, `pnpm smoke`, `verify:design`, `catalog:check`, `domains:check`, `pnpm test:visual:smoke` on the runner's Google Chrome via `VISUAL_BROWSER_CHANNEL=chrome`, `pnpm release:verify`, production env unit checks). The first two runs failed and were fixed: run #1 failed at install with `ERR_PNPM_IGNORED_BUILDS` for `@embedded-postgres/linux-x64@19.0.0-beta.20` because `pnpm-workspace.yaml` `allowBuilds` listed only the Windows binary - all eight `@embedded-postgres/*` platform packages are now allow-listed (its postinstall only rehydrates symlinks); run #2 failed at `typecheck` because workspace libraries were not compiled - the `static`, `test` and `integration` jobs now build `@getconnected/contracts` / `@getconnected/db` (and API + gateway for integration) before they need them. Provides: `.github/workflows/ci.yml` (push to main, pull requests, manual dispatch; concurrency cancellation; fixture-only values, no repository secrets; Node from `.node-version`, pnpm from `packageManager`), `tools/generate-secrets.mjs` (`pnpm secrets:generate`, `--release-env`), `.env.example`, production secret rotation table and migration order in `docs/DEPLOYMENT.md` / `docs/OPERATIONS.md`, idempotent catalog seed verified by `pnpm db:seed` twice on an isolated database and in CI (universities 180, majors 87, interests 37, hobbies 14; `pnpm catalog:check` no drift), `pnpm release:verify` 8/8 on the rebuilt output and in CI. Owner provisioning + MFA drill executed on an isolated database with the built stack: register HTTP 201, `owner-cli` provision ok (10 recovery codes shown), status reports the owner, `MFA: enrolled` and `Unused recovery codes: 10 of 10` with no secret printed, rotate with a wrong TOTP refused (`ok:false, code 1`) then succeeded, recover with a recovery code accepted, database shows 1 owner row with no plaintext secret.",
    check:
      'GitHub Actions run #3 on commit `7910028` (all four jobs success, 2026-12-23); locally after the CI fix: `pnpm install --frozen-lockfile` (Windows), `pnpm format:check`, `pnpm test:integration -- tests/integration/stack.test.ts tests/integration/student-verification.test.ts` (2 files, 19 tests passed against freshly built `dist` servers); `pnpm secrets:generate`; `pnpm release:verify`; owner provisioning steps in `docs/DEPLOYMENT.md` section 5 and `tools/owner-cli.mjs`.',
    followUp:
      'None for CI. The workflow runs on Linux only (no Windows or macOS runner); `docker build`, the Render Blueprint deploy and the owner drill on a deployed host remain open in P24.01 / P24.05.',
  },
  'P24.03': {
    status: 'PASS',
    evidence:
      '`README.md` rewritten (clean-start commands, URLs, local two- and four-session walkthroughs, troubleshooting, test commands, documentation map) and `docs/OPERATIONS.md` (runbook: service monitoring, health endpoints, alerts, log locations and redaction, retention jobs, encrypted backups with `pnpm backup`, restore drill with `pnpm restore`, release smoke tests, rollback and migration compatibility, Redis failure behaviour). Executed: encrypted backup of an isolated database (45 tables, 333 rows, AES-256-GCM + scrypt) -> restore into a populated isolated target with `--replace` (45/45 tables, 333/333 rows verified, exit 0); wrong passphrase exit 1; populated target without `--replace` exit 1; target named in `.env` refused; `pnpm smoke` 6/6 on an isolated database. Backup file and all isolated databases removed afterwards.',
    check:
      '`pnpm smoke`; backup/restore drill in `docs/OPERATIONS.md` (backup to `backups/`, restore into a fresh isolated database created by `tools/isolated-db.mjs create --no-seed`).',
    followUp:
      'Alert delivery and log shipping are documented as host configuration only (no monitoring service or Render account exists here); backup/restore ran on local PostgreSQL 19, not against Render PostgreSQL 17.',
  },
  'P24.04': {
    status: 'PASS',
    evidence:
      '`docs/ARCHITECTURE.md` (architecture diagram, repository map, HTTP route table, Socket.IO event table, dataset manifest, configurable rule choices, asset credits, testing evidence, known limitations); `docs/ACCEPTANCE.md` remains the audit of record. Fresh isolated copy validation: the project copied to an empty temporary folder (852 files; no `.env`, no `node_modules`, `dist`, `.next`, `.local`, `artifacts` or generated Prisma client) -> `pnpm install --frozen-lockfile` (7.5 s), `pnpm db:generate`, `pnpm build` exit 0; against an isolated database created with `--no-seed`: `pnpm db:migrate` exit 0 (13 migrations), `pnpm db:seed` twice exit 0, `pnpm catalog:check` OK, `pnpm smoke` 6/6, `pnpm release:verify` 8/8; stack started through `docker/start-stack.mjs` on the fresh copy with `PORT` fallback answered `/__gateway/health` 200, `/api/health/ready` 200 and `/` 200. Temporary copy and isolated databases removed afterwards.',
    check:
      'Copy the tracked files (excluding node_modules, dist, .next, .local, artifacts, .env*) to an empty folder; then `pnpm install --frozen-lockfile && pnpm db:generate && pnpm build && pnpm db:migrate && pnpm db:seed && pnpm catalog:check && pnpm smoke && pnpm release:verify`.',
    followUp:
      'None. The fresh-copy run used the local PostgreSQL 19 server; Docker/Redis-backed deployment is covered by P24.01.',
  },
  'P24.05': {
    status: 'PARTIAL',
    evidence:
      '`docs/DEPLOYMENT.md` section 6 contains the staging/production go-live checklist (domain and HTTPS with `WEB_ORIGIN` / `NEXT_PUBLIC_APP_ORIGIN`, secure cookies in production, allowed origins, secret generation and rotation, owner access and MFA, policy review LB-01..LB-13, university data and catalog updates, age `SIGNUP_MIN_AGE_YEARS` 16 provisional / `AGE_GROUP_MIXING_APPROVED=false` and guest safety decisions, performance budget PF-01..PF-05, operations contacts) and section 6.7 the truthful go/no-go table; `render.yaml` declares one free Docker web service, Render PostgreSQL 17 and Key Value with no purchase. Post-handoff (2026-12-23): the first real Render deploy attempt (manually created Web Service `get-connected`, commit `c8348c3`, deployed from the Dashboard) built the image and started the container, then failed at `prisma migrate deploy` with `The datasource.url property is required in your Prisma config file` because that service had no `DATABASE_URL` / `REDIS_URL` (it was not created from `render.yaml`); the entrypoint retried the same error 10 times over ~2.5 minutes, exited with status 1 and Render restarted it into the same loop. `docs/DEPLOYMENT.md` now warns to create the service from the Blueprint and §3.7 documents the repair for both the Blueprint and the manual-service path. Re-deployed on Render with commit `2e3b362` (2026-12-23, 09:05 GMT+6): the same manual service `get-connected` still had no environment variables - `[entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL` at 03:06:08 UTC, `Exited with status 1` at 03:06:16 UTC - so the deploy has not reached Live yet. The service needs `DATABASE_URL` (from a Render PostgreSQL instance), `REDIS_URL` (from a Render Key Value instance) and `APP_SECRET`, or a Blueprint apply of `render.yaml` which creates and wires all three. Then the Blueprint was applied from `render.yaml` (2026-12-23): `getconnected`, `getconnected-db` (PostgreSQL 17, free) and `getconnected-kv` (Valkey 8, free) in Singapore. Two container-only bugs stopped the first Blueprint deploys - the catalog seed exceeding Prisma 5 s interactive-transaction default (commit `1a017d3`; fixed in `83f324d`) and the entrypoint launching `tools/start-stack.mjs` instead of `docker/start-stack.mjs` (commit `83f324d`; fixed in `e3a0f86`) - both recorded in `docs/DEPLOYMENT.md` section 3.7 and `docs/OPERATIONS.md` section 11. Commit `e3a0f86` deployed Live at `https://getconnected-mee4.onrender.com`: migrations applied, seed complete, container started, and health checks from this machine green (`/__gateway/health` 200, `/api/health/live` 200, `/api/health/ready` 200 with `database` ok and `liveState` redis ok, `/` 200, `/signup` 200). Still open for P24.05 - the host-specific checklist in section 6: Google OAuth client and first live Google sign-in (section 3.6 / section 7; `GOOGLE_CLIENT_ID` is not set, so member signup stays closed), owner provisioning and MFA on the deployed instance (section 3.3), backups (free PostgreSQL expires after 30 days and has no backups), custom domain and certificate, monitoring and alerts, and LB-01..LB-13 owner sign-off. Nothing was purchased, no production data was mutated beyond the deploy migrations + idempotent seed, and no owner account was provisioned in this session.',
    check: 'Read `docs/DEPLOYMENT.md` sections 6 and 7; walk the checklist on the staging host.',
    followUp:
      'Not fully verified on a real host: the Blueprint deploy is Live on Render (commit `e3a0f86`, https://getconnected-mee4.onrender.com) with migrations, seed, container start and health checks green, but the go-live checklist in `docs/DEPLOYMENT.md` sections 6-7 has not been walked - Google OAuth client and first live Google sign-in, owner provisioning and MFA on the deployed instance, backups (free PostgreSQL expires after 30 days), custom domain and certificate, alerts, and LB-01..LB-13 owner sign-off remain open.',
  },
}

// UI obligations UI01-UI24 parsed from phases/*.txt. `visual` summarises the
// measured result of the numbered screens the obligation governs.
export const UI_OBLIGATIONS = {
  UI01: {
    status: 'PASS',
    visual:
      'Design kit verified: 54 manifest entries, 54 PNG/HTML pairs; `pnpm verify:design` OK; no file in `design/` modified.',
    evidence:
      '`pnpm verify:design`; `docs/UI-COVERAGE.md`; `design/screens.json`; `tools/verify-design-kit.mjs`.',
    followUp: 'None.',
  },
  UI02: {
    status: 'PASS',
    visual:
      'Screens 14, 45, 46, 47, 52, 53 show independent theme/collection/avatar states (52, 53 EXACT).',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts` ("theme, collection, effects and avatar are independent stored preferences that survive reloads"); `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
  UI03: {
    status: 'PASS',
    visual: 'Screens 04, 41 show catalog comboboxes at rest.',
    evidence:
      '`tests/integration/catalog.test.ts` (29 tests); `packages/contracts/src/catalog.test.ts`; `tests/e2e/phase06-signup.spec.ts` (search and retry); `pnpm catalog:check`.',
    followUp: 'Dataset coverage limits are documented in `docs/DATA-COVERAGE.md`.',
  },
  UI04: {
    status: 'PASS',
    visual: 'Shells, themes and boundary screens 38 and 39 measured in this sweep.',
    evidence:
      '`tests/e2e/phase04-design-system.spec.ts` (18 tests); `tests/e2e/phase22-responsive-a11y.spec.ts`; `apps/web/src/components/ui/ui.test.tsx`.',
    followUp: 'None.',
  },
  UI05: {
    status: 'PASS',
    visual:
      '01 landing EXACT in the Phase 24 sweep (logo mark only in later sweeps); 28, 29, 30 SIZE from the finalised legal copy (P22.02). After the post-handoff student-email verification copy rewrite the recapture measures 29 at 2160x2025 (+163 device px) and 30 at 2160x1943 (+122 device px); 28 is unchanged at 2160x1494 and pixel-identical to the logo sweep (`artifacts/verification-sweep/`).',
    evidence:
      '`tests/e2e/phase05-public-pages.spec.ts` (26 tests); `artifacts/verification-sweep/actual/28-community-guidelines.png`, `29-privacy-policy.png`, `30-terms-and-conditions.png` (earlier sweeps in `artifacts/actual`); `docs/POLICY.md`; `apps/web/src/lib/public-content.test.ts` (verification disclosure wording and explicit limits).',
    followUp:
      'Legal copy is still a draft pending owner review (LB-01 to LB-13); the student-email verification disclosure added post-handoff is part of that review.',
  },
  UI06: {
    status: 'PASS',
    visual:
      'Screens 02, 40, 41, 42, 43, 44 measured in the Phase 24 sweep. Post-handoff student-email verification adds the deliberate `GoogleVerify` card on step 3 (screen 41 recaptured DIFF 321,713 px / 166,755 over 16, same 2160x1440); 40, 42, 43, 44 are pixel-identical to the logo sweep and 02 differs by 26 px / 0 over 16 (`artifacts/verification-sweep/`).',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts` (10 tests: six-step journey incl. back navigation, age recalculation, skip path, failure states, and five student-email verification cases on step 3); `tests/integration/registration.test.ts` (18 tests); `tests/integration/student-verification.test.ts` (13 tests); `apps/web/src/components/signup/signup.test.tsx`.',
    followUp:
      "Member signup requires Google student-email verification: the live Google flow needs the owner's `GOOGLE_CLIENT_ID` (`docs/DEPLOYMENT.md` §3.6), and verification proves control of a university email address only (not enrolment or student status).",
  },
  UI07: {
    status: 'PASS',
    visual:
      'Screens 03-06 measured in this sweep; 49 is the recorded sub-visible overlay-frame DIFF (see its row).',
    evidence:
      '`tests/e2e/phase07-auth.spec.ts` (8 tests); `tests/integration/auth.test.ts` (19 tests).',
    followUp: 'None.',
  },
  UI08: {
    status: 'PASS',
    visual:
      'Screens 13, 15, 20, 22, 23, 24, 54 measured in this sweep; 21 is the deliberate Effects-switch DIFF (2578 px).',
    evidence:
      '`tests/e2e/phase08-member.spec.ts` (19 tests); `tests/integration/profile-settings.test.ts` (14 tests); `docs/UI-COVERAGE.md` Phase 08 notes.',
    followUp: 'Screen 24 uses per-session revoke controls (deliberate interpretation of P08.04).',
  },
  UI09: {
    status: 'PASS',
    visual: 'Screens 14, 45, 46, 47, 52, 53 measured in this sweep; 52 and 53 (430x900 @3x) EXACT.',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts` (13 tests: desktop and phone geometry, one lazy scene chunk, WebGL loss, reduced motion, actions, keyboard).',
    followUp: 'Artwork public-use rights remain an owner decision (LB-10).',
  },
  UI10: {
    status: 'PASS',
    visual: 'Screens 16 and 17 measured in this sweep.',
    evidence:
      '`tests/e2e/phase10-friends.spec.ts` (10 tests); `tests/integration/friends.test.ts` (20 tests).',
    followUp: 'None.',
  },
  UI11: {
    status: 'PASS',
    visual: 'Screens 01, 39, 50 measured in this sweep.',
    evidence:
      '`tests/e2e/phase11-realtime.spec.ts` (5 tests); `tests/integration/realtime.test.ts` (12 tests).',
    followUp: 'Redis-backed multi-process presence is unverified here.',
  },
  UI12: {
    status: 'PASS',
    visual: 'Screens 07 and 08 measured in this sweep.',
    evidence:
      '`tests/e2e/phase12-matchmaking.spec.ts` (3 tests); `tests/integration/matchmaking.test.ts` (10 tests).',
    followUp: 'None.',
  },
  UI13: {
    status: 'PASS',
    visual: 'Screens 25 and 48 measured in this sweep.',
    evidence:
      '`tests/e2e/phase13-moderation.spec.ts`; `tests/integration/moderation.test.ts` (10 tests); `apps/web/src/components/moderation/moderation.test.tsx`.',
    followUp: 'None.',
  },
  UI14: {
    status: 'PASS',
    visual: 'Screens 09 and 10 measured in this sweep.',
    evidence:
      '`tests/e2e/phase14-chat.spec.ts` (3 tests); `tests/integration/chat.test.ts` (8 tests); `tests/e2e/phase23-audit.spec.ts` (chat markup stays literal text).',
    followUp: 'None.',
  },
  UI15: {
    status: 'PASS',
    visual:
      'Screens 26 and 27 measured in this sweep (known anti-aliasing flicker documented on their rows).',
    evidence:
      '`tests/e2e/phase15-reporting.spec.ts` (3 tests); `tests/integration/reporting.test.ts` (4 tests); `apps/web/src/components/safety/safety.test.tsx` (29 tests).',
    followUp: 'See P15.01 for the profile report entry gap.',
  },
  UI16: {
    status: 'PASS',
    visual:
      'Screens 18 and 19 measured in this sweep; 19 differs only on capture-time-relative "Nm ago" labels.',
    evidence:
      '`tests/e2e/phase16-messages.spec.ts` (5 tests); `tests/integration/messaging.test.ts` (11 tests).',
    followUp: 'None.',
  },
  UI17: {
    status: 'PASS',
    visual:
      'Screen 51 measured in this sweep (sub-visible frame anti-aliasing historically 424 px, 0 over 16).',
    evidence:
      '`tests/e2e/phase17-games.spec.ts` (4 tests); `tests/integration/games.test.ts` (10 tests); `apps/web/src/components/games/games.test.tsx`.',
    followUp: 'None.',
  },
  UI18: {
    status: 'PASS',
    visual:
      'Screen 11 measured in this sweep (board art and geometry; historically 0-2 px centre-diamond anti-aliasing).',
    evidence:
      '`tests/e2e/phase18-ludo.spec.ts` (2 tests); `tests/integration/ludo.test.ts` (2 tests); `apps/web/src/lib/engines/ludo-plan.test.ts`, `ludo-mount.test.tsx`; `docs/LUDO.md`; Phase 22 phone overflow fix in `apps/web/src/styles/ludo.css`.',
    followUp: 'Live-board frame time and real-phone INP are unmeasured (PF-04, PF-05, Low).',
  },
  UI19: {
    status: 'PASS',
    visual: 'Screen 12 measured in this sweep (576px board, glyphs, clocks, move pairs).',
    evidence:
      '`tests/e2e/phase19-chess.spec.ts` (4 tests); `tests/integration/chess.test.ts` (6 tests); `apps/api/src/games/chess.test.ts` (33 tests); web Chess suites.',
    followUp:
      'Glyph rendering depends on the host Segoe UI Symbol font (documented fallback stack).',
  },
  UI20: {
    status: 'PASS',
    visual: 'Screens 31, 33, 34, 36, 37 measured in this sweep.',
    evidence:
      '`tests/e2e/phase20-owner-admin.spec.ts` (9 tests); `tests/integration/owner-admin.test.ts` (24 tests).',
    followUp: 'None.',
  },
  UI21: {
    status: 'PASS',
    visual: 'Screens 32 and 35 measured in this sweep.',
    evidence:
      '`tests/e2e/phase21-analytics.spec.ts` (3 tests); `tests/integration/phase21-analytics.test.ts` (13 tests); `apps/api/src/analytics/analytics.test.ts` (15 tests).',
    followUp: 'Rolling rate and live snapshot exist only in the single API process here.',
  },
  UI22: {
    status: 'PASS',
    visual:
      '52 and 53 EXACT; all 54 screens re-measured in this sweep; non-reference breakpoints are inferred layouts checked for overflow only.',
    evidence:
      '`tests/e2e/phase22-responsive-a11y.spec.ts` (11 tests covering 19 responsive cases); `artifacts/phase22/responsive/responsive-report.json` (95/95, 0 overflow); `docs/FEATURE-GATES.md`; `docs/UI-COVERAGE.md` Phase 22 status.',
    followUp: 'Real-phone INP and live-board frame time unmeasured (PF-05, PF-04, Low).',
  },
  UI23: {
    status: 'PASS',
    visual:
      '54 manifest IDs captured in six batches (01-10, 11-20, 21-30, 31-40, 41-48, 49-54), compared per batch and then as a full 54-row report; statuses in the screen table are from this session.',
    evidence:
      '`docs/ACCEPTANCE.md`; `artifacts/phase23/visual-report.json` (copied from `artifacts/actual/comparison/report.json`); `artifacts/phase23/visual-batches.log`; `artifacts/phase23/load.json`; `tests/e2e/phase23-audit.spec.ts`; `docs/LOAD.md`.',
    followUp: 'None.',
  },
  UI24: {
    status: 'PASS',
    visual:
      'Re-captured from the rebuilt release bundle on a clean, throw-away database (`getconnected_ui24_*`, dropped afterwards) through the gateway topology in six batches of nine: **43 EXACT + 8 DIFF + 3 SIZE = 54 captured, 0 UNVERIFIED** (first pass 40 / 11 / 3; screens 15, 18 and 20 re-captured EXACT after a capture-time header flicker). DIFF: 11 (1 px / 0 over 16), 21 (2578 / 2540 - deliberate Effects switch), 26 (959 / 0), 33 (2 / 0), 34 (45 / 0), 38 (6 / 0), 49 (1841 / 0), 51 (424 / 0); SIZE: 28 (2160x1494 vs 2160x1454), 29 (2160x1862), 30 (2160x1821).',
    evidence:
      '`artifacts/phase24/visual-report.json`, `artifacts/phase24/capture-batch1..6.log`, `artifacts/phase24/compare-full.log`, `artifacts/phase24/visual-retakes.log`; `docs/UI-COVERAGE.md` Phase 24 status and per-screen ledger notes; `pnpm release:verify` 8/8 (public allowlist, six licence notices, no reference/harness/prompt markers in `.next/static` or prerendered HTML/RSC, no HTML/scripts/maps/JSON/env in public or static output, no server-only env values in browser output, `__GC_QA__` fixture reader only with its loopback guard, no source maps); `.dockerignore` excludes `design/`, `phases/`, `docs/`, `tests/`, `.github/`, `artifacts/`, `.env*`; the fixture reader is inert on any non-loopback hostname.',
    followUp:
      'The production-like stack for this sweep was the rebuilt bundle on 127.0.0.1 (API 4000 + `next start` 3000 + gateway 3100, local PostgreSQL 19); capture from a deployed container behind Caddy/Render is unverified (P24.01/P24.05).',
  },
}

// 54 numbered states. `hidden` lists the interactions that are NOT visible in
// the resting reference state and where they are verified. The visual status
// is never stored here: it is read from the measured comparison report.
export const SCREENS = {
  '01': {
    functional: 'PASS',
    hidden:
      'Theme menu (keyboard, persistence), How it works / Games / Guidelines tab dialogs, footer legal and Feedback links, live online count from `presence:site`, lazy liquid layer on first interaction with WebGL / reduced-motion / Data Saver fallbacks, skip link.',
    evidence:
      '`tests/e2e/phase05-public-pages.spec.ts`; `tests/e2e/phase04-design-system.spec.ts`; `tests/e2e/phase11-realtime.spec.ts`; `tests/e2e/foundation.spec.ts`.',
    followUp: 'None.',
  },
  '02': {
    functional: 'PASS',
    hidden:
      'Password visibility and strength meter, six-segment progress, Continue validation, back navigation clearing the password.',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `apps/web/src/components/signup/signup.test.tsx`.',
    followUp: 'None.',
  },
  '03': {
    functional: 'PASS',
    hidden:
      'Show/hide password, Remember me, generic failure message, `?reset=1` notice, logout, forgot-password and signup links.',
    evidence:
      '`tests/e2e/phase07-auth.spec.ts`; `tests/integration/auth.test.ts`; `tests/e2e/phase23-audit.spec.ts` (generic refusals without origin/client headers).',
    followUp: 'None.',
  },
  '04': {
    functional: 'PASS',
    hidden:
      'Protection note revealed on focus, university combobox search, verify -> `/reset-password`, throttling and indistinguishable failures.',
    evidence: '`tests/e2e/phase07-auth.spec.ts`; `tests/integration/auth.test.ts`.',
    followUp: 'None.',
  },
  '05': {
    functional: 'PASS',
    hidden:
      'Recovery code required before any call, password/confirmation validation, success -> `/login?reset=1`, other sessions revoked.',
    evidence:
      '`tests/e2e/phase07-auth.spec.ts`; `tests/integration/auth.test.ts` (atomic reset, concurrent resets, reset-session invalidation).',
    followUp: 'None.',
  },
  '06': {
    functional: 'PASS',
    hidden:
      'Nickname-only guest creation (no database row), guest card, End session, live presence counting, single input validation.',
    evidence:
      '`tests/e2e/phase07-auth.spec.ts`; `tests/e2e/phase11-realtime.spec.ts`; `tests/integration/auth.test.ts`.',
    followUp: 'None.',
  },
  '07': {
    functional: 'PASS',
    hidden:
      'Duo / Squad pick -> `/matchmaking`, shared search state across tabs, guests routed through `/guest`, penalty refusal.',
    evidence: '`tests/e2e/phase12-matchmaking.spec.ts`; `tests/e2e/phase13-moderation.spec.ts`.',
    followUp: 'None.',
  },
  '08': {
    functional: 'PASS',
    hidden:
      'Live clock, ring wave, Cancel, real two-guest match with `Open room`, reload recovery, second-tab shared notice, honest idle state.',
    evidence: '`tests/e2e/phase12-matchmaking.spec.ts`; `tests/integration/matchmaking.test.ts`.',
    followUp: 'None.',
  },
  '09': {
    functional: 'PASS',
    hidden:
      'Typing indicator, emoji picker, game picker, keyboard overflow menu, sound preferences, participant sheet and member list, guest signup prompt on member actions, Leave/ended state, literal-text rendering of markup, block ending both rooms neutrally.',
    evidence:
      '`tests/e2e/phase14-chat.spec.ts`; `tests/e2e/phase23-audit.spec.ts`; `tests/integration/chat.test.ts`.',
    followUp: 'None.',
  },
  10: {
    functional: 'PASS',
    hidden:
      'Four-seat membership, ordered labelled incoming rows, group member list, leave/penalty ending the room, Squad game eligibility.',
    evidence:
      '`tests/e2e/phase14-chat.spec.ts`; `tests/e2e/phase17-games.spec.ts`; `tests/integration/chat.test.ts`.',
    followUp: 'None.',
  },
  11: {
    functional: 'PASS',
    hidden:
      'Server crypto die, roll and token-move buttons with legal hints, reload preserving a pending roll, chat from the board, Back to chat, result view, rematch, Three/Babylon engine disposal, WebGL-unavailable DOM-only fallback, reduced motion, phone layout without overflow.',
    evidence:
      '`tests/e2e/phase18-ludo.spec.ts`; `tests/integration/ludo.test.ts`; `tests/e2e/phase22-responsive-a11y.spec.ts`; `apps/web/src/lib/engines/ludo-plan.test.ts`, `ludo-mount.test.tsx`.',
    followUp: 'Live-board frame time unmeasured (PF-04, Low).',
  },
  12: {
    functional: 'PASS',
    hidden:
      'Click, drag and keyboard moves from server `legalActions`, promotion dialog, check and mate tint, rotate, clocks, draw offer, resign confirmation, all moves, result and rematch time control, WebGL-blocked DOM fallback, reduced motion.',
    evidence:
      '`tests/e2e/phase19-chess.spec.ts`; `tests/integration/chess.test.ts`; `apps/api/src/games/chess.test.ts`; web Chess suites.',
    followUp: 'None.',
  },
  13: {
    functional: 'PASS',
    hidden:
      'Rail navigation, account menu, theme preview and save, recent chats from the API, honest empty chats, profile scene preview, staged and live destinations.',
    evidence: '`tests/e2e/phase08-member.spec.ts`; `tests/e2e/phase22-responsive-a11y.spec.ts`.',
    followUp: 'None.',
  },
  14: {
    functional: 'PASS',
    hidden:
      'Options menu (keyboard), Copy account ID, More about details, relationship actions (Add friend / Message / Request sent / Respond / Edit profile), live cover scene and reduced-motion / context-loss fallbacks, anonymous -> `/login`, guest gate and API 403.',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts`; `tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp: 'No profile-embedded Report action (see P15.01).',
  },
  15: {
    functional: 'PASS',
    hidden:
      'Read-only tag never sent, nickname/bio/gender/major save, custom major, avatar gallery (54), owner-only Edit profile link.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`; `tests/e2e/phase23-audit.spec.ts` (bio markup literal).',
    followUp: 'None.',
  },
  16: {
    functional: 'PASS',
    hidden:
      'Tabs with counts, live presence dots, Add friend panel and exact-handle preview, chat glyph -> conversation, Invite -> room builder, keyboard overflow menu, remove, block confirmation, Blocked tab, unblock, loading/error/Try again, guest and anonymous refusals.',
    evidence: '`tests/e2e/phase10-friends.spec.ts`; `tests/integration/friends.test.ts`.',
    followUp: 'None.',
  },
  17: {
    functional: 'PASS',
    hidden:
      'Accept / Decline incoming rows, Cancel outgoing, honest empty state, overflow menu remove/block.',
    evidence: '`tests/e2e/phase10-friends.spec.ts`; `tests/integration/friends.test.ts`.',
    followUp: 'None.',
  },
  18: {
    functional: 'PASS',
    hidden:
      'Typing, delivery/read cursors, unread badge, older-history loader, Report <nick> (shared dialog and pipeline), More options (invite to Duo room / Chess / remove friend / block), read-only composer after unfriend, block keeps history readable.',
    evidence:
      '`tests/e2e/phase16-messages.spec.ts`; `tests/integration/messaging.test.ts` (incl. "moderation and reporting from a DM"); `apps/web/src/components/messages/messages.test.tsx`.',
    followUp: 'None.',
  },
  19: {
    functional: 'PASS',
    hidden:
      'All / Unread tabs, Mark all read (disabled at zero), row navigation to friend / conversation / invitation, hover/focus dismiss glyph, unread rail badges.',
    evidence:
      '`tests/e2e/phase16-messages.spec.ts`; `tests/integration/messaging.test.ts`; `apps/web/src/components/notifications/notifications.test.tsx`.',
    followUp: 'None.',
  },
  20: {
    functional: 'PASS',
    hidden:
      'Interest chips toggle, typed hashtag add with Enter, popular hobby suggestions, remove, `PUT /api/profile/interests` and profile card reflecting saved values.',
    evidence: '`tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
  21: {
    functional: 'PASS',
    hidden:
      'Theme preview and cross-device sync, collection selection, Effects switch on the selected panel, Reduce motion, save payload and reload persistence.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`; `tests/e2e/phase04-design-system.spec.ts`.',
    followUp:
      'Deliberate visual deviation: the Effects switch is the only difference from the reference PNG (P08.04).',
  },
  22: {
    functional: 'PASS',
    hidden:
      'Copy account ID, date-of-birth change after password re-entry (401 on wrong password), confirmed account deletion (password + typed account ID, then anonymous), logout.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts`; `tests/integration/account-cleanup.test.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
  23: {
    functional: 'PASS',
    hidden:
      'Diff-only save ("Nothing to change." sends nothing), reload persistence, Manage blocked users -> private Blocked list, two-member DTO differences.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`; `tests/e2e/phase10-friends.spec.ts`.',
    followUp: 'None.',
  },
  24: {
    functional: 'PASS',
    hidden:
      'Per-session Sign out for other devices, password change after re-entry revoking other sessions (401 on refusal), security answer and regenerated recovery codes only after re-entry, nothing stored on the device.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts`; `tests/integration/auth.test.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp:
      'Deliberate interpretation: per-session revoke replaces a bulk "revoke others" button.',
  },
  25: {
    functional: 'PASS',
    hidden:
      'Server-deadline countdown, reload and second-tab re-sync, direct `/room/:id` and queue refusal redirecting to `/penalty`, review form validation and submission without lifting the pause, expired deadline restoring access.',
    evidence:
      '`tests/e2e/phase13-moderation.spec.ts`; `tests/integration/moderation.test.ts`; `apps/web/src/components/moderation/moderation.test.tsx`.',
    followUp: 'None.',
  },
  26: {
    functional: 'PASS',
    hidden:
      'Open from participant sheet, category and reason validation, evidence limited to the reported person\u2019s incoming messages, block independent of report failure, retry with the same submission id, expired-evidence reset, focus return, peer never notified, guest browser block.',
    evidence:
      '`tests/e2e/phase15-reporting.spec.ts`; `tests/integration/reporting.test.ts`; `apps/web/src/components/safety/safety.test.tsx`.',
    followUp: 'None.',
  },
  27: {
    functional: 'PASS',
    hidden:
      'Star radiogroup keyboard model, unrated start, required note, optional nickname, categories, retry with one submission id, private confirmation, never published, no session cookie created, footer link entry.',
    evidence:
      '`tests/e2e/phase15-reporting.spec.ts`; `tests/integration/reporting.test.ts`; `apps/web/src/components/safety/safety.test.tsx`.',
    followUp: 'None.',
  },
  28: {
    functional: 'PASS',
    hidden:
      'Cross-links to privacy, terms and safety, back navigation, current-page marker, keyboard strip, footer Guidelines dialog entry.',
    evidence:
      '`tests/e2e/phase05-public-pages.spec.ts`; `tests/e2e/phase22-responsive-a11y.spec.ts`.',
    followUp:
      'Visual SIZE: finalised P22.02 copy lengthened the page; policy text awaits owner review (LB-01 to LB-13).',
  },
  29: {
    functional: 'PASS',
    hidden:
      'Same policy-page navigation; no student-verification claims; draft notice and legal links on `/safety`.',
    evidence: '`tests/e2e/phase05-public-pages.spec.ts`; `docs/POLICY.md`.',
    followUp: 'Visual SIZE: finalised P22.02 copy; owner policy review open (LB-01 to LB-13).',
  },
  30: {
    functional: 'PASS',
    hidden:
      'Same policy-page navigation; terms acceptance links overlaid on the signup step 5 sentence; U+2019 apostrophes preserved.',
    evidence: '`tests/e2e/phase05-public-pages.spec.ts`; `tests/e2e/phase06-signup.spec.ts`.',
    followUp: 'Visual SIZE: finalised P22.02 copy; owner legal review open (LB-01 to LB-13).',
  },
  31: {
    functional: 'PASS',
    hidden:
      'Wrong code refused with a generic alert, current TOTP opens `/admin`, recovery code works once from a separate context, sign-out ends the session, throttling and lockout, no role granted on failure.',
    evidence: '`tests/e2e/phase20-owner-admin.spec.ts`; `tests/integration/owner-admin.test.ts`.',
    followUp: 'None.',
  },
  32: {
    functional: 'PASS',
    hidden:
      'Unauthorized visitors redirected/refused; live polling updating with real events; drill-down drawers by keyboard and touch with Escape returning focus; degraded state.',
    evidence:
      '`tests/e2e/phase21-analytics.spec.ts`; `tests/integration/phase21-analytics.test.ts`; `apps/api/src/analytics/analytics.test.ts`.',
    followUp: 'None.',
  },
  33: {
    functional: 'PASS',
    hidden:
      'Pagination, search, filters, masked personal fields, audited reveal requiring fresh MFA and a reason, Warn, Suspend (ends the member session at once), Timed/Permanent ban, Restore, owner protection, audit rows without secrets.',
    evidence: '`tests/e2e/phase20-owner-admin.spec.ts`; `tests/integration/owner-admin.test.ts`.',
    followUp: 'None.',
  },
  34: {
    functional: 'PASS',
    hidden:
      'Evidence view, owner notes, Start review -> Resolve / Dismiss with confirmation, status tabs and empty state after resolving, owner-only access.',
    evidence:
      '`tests/e2e/phase20-owner-admin.spec.ts`; `tests/integration/owner-admin.test.ts`; `tests/integration/reporting.test.ts`.',
    followUp: 'None.',
  },
  35: {
    functional: 'PASS',
    hidden:
      'Presets, custom range, inline reversed-range copy, 92-day validation, drill-down tabs (retention, data quality, matchmaking), unauthorized refusal, figures equal to the API.',
    evidence:
      '`tests/e2e/phase21-analytics.spec.ts`; `tests/integration/phase21-analytics.test.ts`.',
    followUp: 'None.',
  },
  36: {
    functional: 'PASS',
    hidden:
      'Inbox / Reviewed / Archived tabs, rating filter, empty state, Mark reviewed, Archive, drawer with message and details, owner-only access.',
    evidence:
      '`tests/e2e/phase20-owner-admin.spec.ts`; `tests/integration/owner-admin.test.ts`; `tests/integration/reporting.test.ts`.',
    followUp: 'None.',
  },
  37: {
    functional: 'PASS',
    hidden:
      'Active / Appeals / History tabs, appeal Grant (lifts the penalty and restores access) and Deny, Lift penalty early, ban and early lift, remaining time from the server clock.',
    evidence:
      '`tests/e2e/phase20-owner-admin.spec.ts`; `tests/integration/owner-admin.test.ts`; `tests/integration/moderation.test.ts`.',
    followUp: 'None.',
  },
  38: {
    functional: 'PASS',
    hidden:
      'Real HTTP 404 status on unknown routes, keyboard reachable actions, production `/lab` also answers 404.',
    evidence:
      '`tests/e2e/phase04-design-system.spec.ts`; `tests/e2e/foundation.spec.ts`; `tests/e2e/phase22-responsive-a11y.spec.ts`.',
    followUp: 'None.',
  },
  39: {
    functional: 'PASS',
    hidden:
      'Offline boundary replaces any page while the device is offline, Try again reloads when connected, stays distinct from the service-failure boundary (50).',
    evidence:
      '`tests/e2e/phase04-design-system.spec.ts`; `tests/e2e/phase11-realtime.spec.ts`; `tests/e2e/phase22-responsive-a11y.spec.ts`.',
    followUp: 'None.',
  },
  40: {
    functional: 'PASS',
    hidden:
      'Invalid/future date messages, age recalculated at Dhaka midnight and on leap-day birthdays, gender selection, back navigation.',
    evidence: '`tests/e2e/phase06-signup.spec.ts`; `packages/contracts/src/registration.test.ts`.',
    followUp: 'None.',
  },
  41: {
    functional: 'PASS',
    hidden:
      'University and major combobox search, catalog failure and retry, custom major (Bangla), "Can\u2019t find your university?" request dialog.',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `tests/integration/catalog.test.ts`; `tests/integration/registration.test.ts` (concurrent shared department regression).',
    followUp: 'None.',
  },
  42: {
    functional: 'PASS',
    hidden:
      'Interest chips multi-select, typed hashtag hobby with suggestions/paste/Enter/removal, Unicode-aware validation, skip path.',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `tests/integration/registration.test.ts`; `apps/web/src/components/signup/signup.test.tsx`.',
    followUp: 'None.',
  },
  43: {
    functional: 'PASS',
    hidden:
      'Favorite-food answer, terms and privacy links layered over the visible sentence without toggling acceptance, missing input reported, duplicate-submit guard, 500 alert and 400 issue jump.',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `apps/web/src/components/signup/signup.test.tsx`.',
    followUp: 'None.',
  },
  44: {
    functional: 'PASS',
    hidden:
      'Copy account ID, recovery codes revealed and downloadable only on request, codes never in the DOM at rest, staged "Open dashboard" notice.',
    evidence:
      '`tests/e2e/phase06-signup.spec.ts`; `tests/integration/registration.test.ts` (only hashes stored); `tests/e2e/phase23-audit.spec.ts` (secrets never in public HTML or scripts).',
    followUp: 'None.',
  },
  45: {
    functional: 'PASS',
    hidden:
      'Live Sakura cassette scene loading only the Sakura chunk, reduced-motion static cover, context-loss fallback, keyboard options, Copy ID, More about, Back.',
    evidence: '`tests/e2e/phase09-profiles.spec.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
  46: {
    functional: 'PASS',
    hidden:
      'Theme switch desaturates the page while the Crimson Samurai collection stays; collection, effects and theme remain independent; self-view Edit profile link.',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts`; `tests/e2e/phase08-member.spec.ts`; `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
  47: {
    functional: 'PASS',
    hidden:
      'Pure Light cover treatment (`saturate(0)`) with the same live-scene rules; theme toggle before first paint.',
    evidence: '`tests/e2e/phase09-profiles.spec.ts`; `tests/e2e/phase04-design-system.spec.ts`.',
    followUp: 'None.',
  },
  48: {
    functional: 'PASS',
    hidden:
      'Private `alertdialog` only for the offender, hearts with always-readable remaining-lives text, rule and next step, Read the guidelines link, Escape and I understand close only the modal; fifth violation redirects to `/penalty`; peer never sees a dialog.',
    evidence: '`tests/e2e/phase13-moderation.spec.ts`; `tests/integration/moderation.test.ts`.',
    followUp: 'None.',
  },
  49: {
    functional: 'PASS',
    hidden:
      'Create account -> `/signup`, Continue as guest closes and returns focus, Escape, close control; guest gate on member actions in rooms, profile, messages, notifications and friends.',
    evidence:
      '`tests/e2e/phase07-auth.spec.ts`; `tests/e2e/phase14-chat.spec.ts`; `tests/e2e/phase16-messages.spec.ts`; `tests/e2e/phase10-friends.spec.ts`.',
    followUp: 'None.',
  },
  50: {
    functional: 'PASS',
    hidden:
      'Three failed attempts show 50 while preserving the draft in memory, Reconnect creates a fresh socket and restores the page, `/connection` direct entry returns home on success.',
    evidence: '`tests/e2e/phase11-realtime.spec.ts`; `tests/integration/stack.test.ts`.',
    followUp: 'None.',
  },
  51: {
    functional: 'PASS',
    hidden:
      'Overlay Accept focused / Decline / Escape dismisses locally, countdown and waiting rows, decline notice to the inviter, game starts only when every seat accepts, last decline allows re-invite.',
    evidence:
      '`tests/e2e/phase17-games.spec.ts`; `tests/e2e/phase16-messages.spec.ts`; `tests/integration/games.test.ts`.',
    followUp: 'None.',
  },
  52: {
    functional: 'PASS',
    hidden:
      'Phone profile at 430x900: 146px cover, 102px avatar, mutual friends row, More about, bottom bar, live scene inside the banner, no horizontal overflow at 360-430 px.',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts` ("Sakura profile on phone"); `tests/e2e/phase22-responsive-a11y.spec.ts`; `artifacts/phase22/responsive/52-*.png`.',
    followUp: 'None.',
  },
  53: {
    functional: 'PASS',
    hidden:
      'Phone self-view at 430x900: live katana scene, sword badge, Edit profile via bottom bar, no mutual-friends row, no horizontal overflow.',
    evidence:
      '`tests/e2e/phase09-profiles.spec.ts` ("Crimson Samurai self-view on phone"); `tests/e2e/phase22-responsive-a11y.spec.ts`; `artifacts/phase22/responsive/53-*.png`.',
    followUp: 'None.',
  },
  54: {
    functional: 'PASS',
    hidden:
      'Sixteen allowlisted avatars, selection preview, save persists only `avatarKey`, Escape closes, unchanged selection is a no-op.',
    evidence:
      '`tests/e2e/phase08-member.spec.ts` ("the avatar gallery offers the sixteen allowlisted avatars and saves only the chosen id"); `tests/integration/profile-settings.test.ts`.',
    followUp: 'None.',
  },
}

// Extra visual context per screen (numbers come from report.json).
export const VISUAL_NOTES = {
  '01': 'One viewport, no extra scroll.',
  11: 'Centre-diamond conic edge anti-aliasing; historically 0 or 2 px across runs. Not a style difference.',
  12: 'Board, glyphs, clocks and move pairs match the reference.',
  14: 'Scattered anti-aliasing on text and frame corners; EXACT on some sweeps, sub-visible pixels on others.',
  19: 'Only capture-time-relative fixture labels ("Nm ago") differ; the count changes with the wall-clock minute. Not a product difference.',
  21: 'Deliberate deviation: the Effects switch and its label on the selected collection panel (P08.04 / UI08). Pixels over 16 are concentrated there.',
  26: 'Sub-visible anti-aliasing on the 1px frame ring and retrobar hairline of the top-layer modal; interior matches.',
  27: 'Frame bottom-right corner anti-aliasing; alternates between EXACT and a few sub-visible pixels across runs.',
  28: 'SIZE: finalised P22.02 Community Guidelines copy lengthened the page (reference 2160x1454). Not EXACT.',
  29: 'SIZE: finalised P22.02 Privacy Policy copy lengthened the page (reference 2160x1454). Not EXACT.',
  30: 'SIZE: finalised P22.02 Terms copy lengthened the page (reference 2160x1454). Not EXACT.',
  33: 'Single-pixel anti-aliasing at status-badge rounded edges; EXACT on some recaptures.',
  34: 'One or two glyph-edge pixels; EXACT on some recaptures.',
  36: 'Tiny glyph-corner anti-aliasing clusters; EXACT on some sweeps.',
  38: 'Text-raster warm-up is handled by the scenario prepare step (Phase 04 note); EXACT after it.',
  49: 'Sub-visible anti-aliasing of the dialog ring in the top layer (real modal `<dialog>`); 0 pixels over 16.',
  51: 'Sub-visible anti-aliasing on frame rows only; 0 pixels over 16.',
  52: 'Phone reference 430x900 at DPR 3, no mobile emulation.',
  53: 'Phone reference 430x900 at DPR 3, no mobile emulation.',
}

// Entry points verified through real navigation from the public UI.
export const ENTRY_POINTS = [
  [
    'Landing "Sign up" -> six-step signup',
    '`/` header and hero CTA -> `/signup` steps 1-6 -> complete -> staged dashboard notice',
    '`tests/e2e/phase06-signup.spec.ts` "completes all six steps from the landing page..."',
    'PASS',
  ],
  [
    'Landing "Log in" -> member session -> logout',
    '`/` header -> `/login` -> real dashboard session card -> logout -> reload stays signed out',
    '`tests/e2e/phase07-auth.spec.ts`; `tests/e2e/phase23-audit.spec.ts`',
    'PASS',
  ],
  [
    'Landing hero CTA / Start talking -> guest -> rooms',
    '`/` -> `/guest` (nickname only) -> room chooser -> matchmaking -> Open room',
    '`tests/e2e/phase07-auth.spec.ts` "the landing call to action is live and reaches /guest..."; `tests/e2e/phase12-matchmaking.spec.ts`',
    'PASS',
  ],
  [
    'Anonymous restricted actions -> `/login` / guest prompt',
    'Direct visits to member routes and restricted actions',
    '`tests/e2e/phase08-member.spec.ts`; `phase09-profiles.spec.ts`; `phase10-friends.spec.ts`; `phase16-messages.spec.ts`; `phase07-auth.spec.ts`',
    'PASS',
  ],
  [
    'Footer Feedback link -> private form',
    '`/` footer `Feedback` -> `/feedback` -> confirmation -> Done -> home',
    '`tests/e2e/phase15-reporting.spec.ts` "the footer Feedback link opens the private form..."',
    'PASS',
  ],
  [
    'Footer legal links and dialogs',
    'How it works / Games / Guidelines dialogs; Policy pages cross-links and Back',
    '`tests/e2e/phase05-public-pages.spec.ts`',
    'PASS',
  ],
  [
    'Member rail and account menu',
    'Dashboard, rooms, friends, chats, notifications, games, profile, settings, privacy, security (drawer on phone)',
    '`tests/e2e/phase08-member.spec.ts`; `phase22-responsive-a11y.spec.ts` "landing header and footer controls point at real routes and no staged notice remains"',
    'PASS',
  ],
  [
    'Profile actions',
    'Profile card options menu, More about, Add friend / Message, Edit profile',
    '`tests/e2e/phase09-profiles.spec.ts`; `phase08-member.spec.ts`',
    'PASS',
  ],
  [
    'Friends -> chat / invite',
    'Chat glyph opens the friend conversation; Invite opens the prefilled room builder',
    '`tests/e2e/phase10-friends.spec.ts`; `phase16-messages.spec.ts`',
    'PASS',
  ],
  [
    'DM header -> invitation -> notifications',
    'Conversation header invite -> `/notifications` -> Accept -> both open the private room',
    '`tests/e2e/phase16-messages.spec.ts`',
    'PASS',
  ],
  [
    'Room chooser -> matchmaking -> live room',
    'Duo and Squad rows -> search -> Open room -> `/room/:id`',
    '`tests/e2e/phase12-matchmaking.spec.ts`; `phase14-chat.spec.ts`',
    'PASS',
  ],
  [
    'Room gamepad -> invitation -> game stage -> board route',
    'Gamepick -> Accept overlays -> stage -> `/room/:id/ludo` or `/room/:id/chess` -> Back to chat',
    '`tests/e2e/phase17-games.spec.ts`; `phase18-ludo.spec.ts`; `phase19-chess.spec.ts`',
    'PASS',
  ],
  [
    'Room participant sheet -> Report / Block',
    'Participant list -> sheet -> Report window -> receipt; block ends room neutrally',
    '`tests/e2e/phase15-reporting.spec.ts`; `phase14-chat.spec.ts`',
    'PASS',
  ],
  [
    'Offline / connection boundaries -> Reconnect',
    'Failed socket -> screen 50 -> Reconnect -> original page; device offline -> 39 -> back online',
    '`tests/e2e/phase11-realtime.spec.ts`; `phase04-design-system.spec.ts`',
    'PASS',
  ],
  [
    'Owner sign-in -> console pages',
    '`/admin/login` -> overview -> users / reports / feedback / penalties / analytics via owner navigation; no public link to `/admin`',
    '`tests/e2e/phase20-owner-admin.spec.ts`; `phase21-analytics.spec.ts`',
    'PASS',
  ],
  [
    'Guest signup prompt from member-only actions',
    'Room Add friend/Report-less member action -> 49 dialog -> Create account -> `/signup`; Continue as guest keeps room',
    '`tests/e2e/phase07-auth.spec.ts`; `phase14-chat.spec.ts`',
    'PASS',
  ],
]

// P23.04 defensive checks. Existing product tests plus the new browser spec.
export const DEFENSIVE = [
  [
    'User-content escaping (XSS)',
    'Real Duo room: a message with `<img onerror>`, `<b>` and `<script>` arrives as literal text in both browsers, no element is created and no handler runs; profile bio saved through `/settings/profile` renders the same payload literally on `/profile/:id`. Server side, catalog names with `<script>` are stored/returned as data only (`tests/integration/catalog.test.ts`).',
    '`tests/e2e/phase23-audit.spec.ts` (test 1); `tests/integration/catalog.test.ts`',
    'PASS',
  ],
  [
    'Origin controls (CSRF)',
    'Cross-site `Origin` on a state-changing request refused; same-origin request without `x-gc-client` refused; request without `Origin` refused; foreign `Origin` refused on the Socket.IO handshake while the configured browser origin is accepted. Admin mutations enforce the same gate (`owner-admin.test.ts`); socket events enforce `WEB_ORIGIN` (`realtime.test.ts`).',
    '`tests/e2e/phase23-audit.spec.ts` (test 2); `tests/integration/auth.test.ts`; `tests/integration/realtime.test.ts` ("transport hardening"); `tests/integration/owner-admin.test.ts`',
    'PASS',
  ],
  [
    'Replay resistance / idempotency',
    'Socket events: same idempotency key + same fingerprint replays the stored ack, same key + different payload is refused (`realtime.test.ts`). Chat: duplicate `room:send` retries produce one message and one sequence number (`chat.test.ts`). Moderation: a retried fifth message does not deduct twice (`moderation.test.ts`). Reports and feedback: duplicate `submissionId` replays the first receipt (`reporting.test.ts`). Owner admin: TOTP codes are single-use and recovery codes work once (`owner-admin.test.ts`).',
    '`tests/integration/realtime.test.ts`; `tests/integration/chat.test.ts`; `tests/integration/moderation.test.ts`; `tests/integration/reporting.test.ts`; `tests/integration/owner-admin.test.ts`; agent/environment note: the `NEXT_PUBLIC_VISUAL_QA` fixture gate is tested separately',
    'PASS',
  ],
  [
    'Session invalidation',
    'Logout, password reset, password change, suspension, account deletion and owner sign-out revoke sessions and close live sockets; a revoked cookie cannot reconnect (`auth.test.ts`, `realtime.test.ts` "revocation cannot regain access through reconnect", `owner-admin.test.ts` suspension, `account-cleanup.test.ts`, E2E `phase20-owner-admin.spec.ts` "revoked owner session is refused on the next request", `phase08-member.spec.ts`).',
    '`tests/integration/auth.test.ts`; `tests/integration/realtime.test.ts`; `tests/integration/owner-admin.test.ts`; `tests/integration/account-cleanup.test.ts`; `tests/e2e/phase20-owner-admin.spec.ts`',
    'PASS',
  ],
  [
    'Guest expiry',
    'Guests are live-state objects with an expiry; an ended or expired guest cookie cannot reconnect, presence drops, and a new guest session keeps the browser-keyed lifelines only while the short-lived browser cookie is present (`auth.test.ts` one-time guests, `realtime.test.ts` stale-lease expiry and guest end, `moderation.test.ts` guest enforcement, E2E `phase11-realtime.spec.ts` live guest-session end).',
    '`tests/integration/auth.test.ts`; `tests/integration/realtime.test.ts`; `tests/integration/moderation.test.ts`; `tests/e2e/phase11-realtime.spec.ts`',
    'PASS',
  ],
  [
    'Log redaction',
    '`auth.test.ts` secret handling records every submitted password, recovery answer and recovery code and asserts none appears in API logs or database rows; `moderation.test.ts` asserts rejected message text is never logged or sent to peers; `registration.test.ts` secret handling; E2E `phase20-owner-admin.spec.ts` asserts audit rows and detail payloads hold no password, recovery answer, recovery code or MFA secret.',
    '`tests/integration/auth.test.ts` ("secret handling"); `tests/integration/registration.test.ts`; `tests/integration/moderation.test.ts`; `tests/e2e/phase20-owner-admin.spec.ts`',
    'PASS',
  ],
  [
    'Secrets handling',
    '`.env.example` contains only obvious placeholders (database/Redis loopback URLs with "change me" passwords, a "replace-with..." APP_SECRET); server-only values from the local `.env` (signing secret, connection URLs and embedded passwords) never appear in the landing or login HTML, inline scripts, or any loaded script chunk; `APP_SECRET` is at least 32 characters. The shared browser env schema only contains the placeholder denylist strings, never real values. pnpm audit clean for production and (after the overrides) for development dependencies.',
    '`tests/e2e/phase23-audit.spec.ts` (test 3); `pnpm audit --audit-level moderate`; `pnpm audit --prod`',
    'PASS',
  ],
]

export const DEFECTS = [
  {
    id: 'D23-01',
    severity: 'High',
    foundBy:
      '`node tools/measure-load.mjs` first run: concurrent registration batch returned `409 CONFLICT` for 2 of 4 accounts.',
    defect:
      'Two or more first-time registrations choosing the same catalog major (or typing the same brand-new hobby tag) at the same moment raced creating the per-university department row / hobby row. Prisma nested `upsert` performs a read followed by an insert, so the loser hit `departments_university_id_slug_key` (or `hobbies_slug_key`) and the whole registration rolled back with a spurious conflict. Real users could see "already exists" on signup through no fault of their own.',
    fix: '`packages/db/src/repositories/registration.ts`: department and hobby rows are now written with atomic `INSERT ... ON CONFLICT DO UPDATE` statements (`upsertDepartment`, `upsertHobby`) inside the registration transaction; the existing row (and catalog label) wins on conflict. No contract or schema change.',
    regression:
      '`tests/integration/registration.test.ts` > "registers concurrent accounts sharing a brand-new department and typed hobby without a spurious conflict (Phase 23 regression)" (four parallel registrations into a fresh department; asserts all 201, one department row, four users, four distinct tags, one hobby row with four joins).',
    verified:
      '`pnpm build`; `pnpm exec vitest run --config tests/integration/vitest.config.mts tests/integration/registration.test.ts` (18/18); full integration suite re-run; load measurement re-run succeeded.',
  },
  {
    id: 'D23-02',
    severity: 'High (development toolchain advisories)',
    foundBy: '`pnpm audit --audit-level moderate` (P23.04 dependency review).',
    defect:
      'Two high advisories in transitive dev dependencies of `prisma@7.10.1`: `effect@3.20.0` (GHSA-7589-6fvf-x4pw ReDoS, fixed in >=3.22.1) and `mysql2@3.24.4` (GHSA-f763-mv98-7rv9). Production dependencies were already clean.',
    fix: '`pnpm-workspace.yaml`: added `overrides` pinning `effect: 3.22.6` and `mysql2: 3.27.0` (pnpm 12 ignores a `pnpm` field in `package.json`; that attempt was reverted). Lockfile refreshed with `pnpm install`; Prisma client regenerated and rebuilt.',
    regression:
      '`pnpm audit --audit-level moderate` and `pnpm audit --prod` now exit 0; `pnpm db:generate`, `pnpm build`, `pnpm test` and `pnpm test:integration` verified after the override.',
    verified: 'See "Gates in this session".',
  },
  {
    id: 'D23-03',
    severity: 'Medium',
    foundBy:
      'The Phase 23 full E2E run: `tests/e2e/phase13-moderation.spec.ts` > "four violations draw the pause, refuse matchmaking and keep the penalty across reload" timed out waiting for `/penalty` after clicking Duo on `/rooms` (1 failure of 176 tests; the same test then passed twice in a row after the fix).',
    defect:
      '`RoomsView.choose()` emitted `queue:join` immediately on click. If the tab\'s realtime socket was still handshaking after a fresh navigation (or reconnecting), `emitQueueJoin` refused at once with `UNAVAILABLE`, the store showed "matching service unavailable", and the server refusal (`PENALTY_ACTIVE`) was never received, so the caller stayed on `/rooms` instead of being sent to `/penalty`. The same race could hit any member clicking Duo/Squad in the first moments after opening the chooser.',
    fix: '`apps/web/src/stores/connection-ready.ts` adds `waitForConnection(signal)` (resolves when the connection store reaches `connected`; `false` on `unavailable`/`revoked` or abort). `RoomsView.choose()` waits for the channel when it is not yet connected, marks the row busy meanwhile, still routes a `PENALTY_ACTIVE` refusal to `/penalty`, and aborts the wait on unmount. No API, socket or schema change.',
    regression:
      '`apps/web/src/components/rooms/rooms.test.tsx` (4 tests: waits while connecting then joins once; still redirects `PENALTY_ACTIVE` to `/penalty`; drops the click when the channel becomes unavailable; cancels on unmount) and `tests/e2e/phase13-moderation.spec.ts` re-run twice against an isolated database (2/2 passed).',
    verified:
      '`pnpm build`; web unit suite; focused Playwright re-run; full isolated E2E run listed under "Gates in this session".',
  },
]

export const DEFERRED = [
  [
    'P01.05 / P10.04 / P11.02 / P14.04 PARTIAL',
    'Medium (staging prerequisite)',
    'Genuine environment gap: Docker and a Redis binary do not exist on this machine. Compose files and the Redis live-state/transport adapter paths compile and build, but compose startup, Redis-backed readiness, multi-process fan-out and the Redis chat buffer are unverified at runtime. Everything exercised here uses bundled PostgreSQL 19 and the in-process live-state adapter. Owner: whoever provisions staging; repeat the listed checks on a Docker-capable host.',
  ],
  [
    'P15.01 PARTIAL',
    'Medium',
    'No Report action exists on a member profile view (rooms and DMs only). Adding one touches the approved Phase 09 reference profile layout, so it needs an owner-approved design decision. Owner: product/design owner.',
  ],
  [
    'LB-01 to LB-13 (policy and launch decisions)',
    'High for public release',
    'Open owner decisions listed in `docs/POLICY.md`: legal review of finalised Guidelines/Privacy/Terms copy, age-pool mixing (`AGE_GROUP_MIXING_APPROVED=false`), data retention confirmation, backup tooling (LB-08), artwork public-use rights (LB-10), and the rest. Public release stays blocked until these are resolved.',
  ],
  [
    'PF-01 artwork PNG weight',
    'Medium',
    'Artwork PNGs are heavier than necessary; re-encoding needs owner approval and is tied to LB-10 (`docs/PERFORMANCE.md`).',
  ],
  [
    'PF-02 no Retry-After header',
    'Low',
    'Rate-limited responses do not send `Retry-After`; client uses its own backoff copy.',
  ],
  [
    'PF-03 two sockets on first load',
    'Low',
    'A page load can open a second socket during reconnect hand-off; no leak observed.',
  ],
  [
    'PF-04 live board frame time',
    'Low',
    'WebGL frame time of the live Ludo/Chess boards is unmeasured on real hardware.',
  ],
  [
    'PF-05 real-phone INP',
    'Low',
    'Interaction latency on a physical phone is unmeasured; responsive layouts are verified at 360-430 px in emulation without mobile emulation for references 52/53.',
  ],
  [
    'P24.01, P24.05 PARTIAL',
    'Expected (environment gap)',
    'Phase 24 wrote the Dockerfile, `compose.release.yaml` (Caddy TLS proxy, PostgreSQL, Redis, read-only app), `render.yaml`, the GitHub Actions workflow and the staging/production checklist, but no Docker, Redis or Render account exists on this machine: image build, Compose stack, Caddy TLS, Redis-backed runtime and every host-specific checklist item are unexecuted. The GitHub Actions workflow has since run on the public repository (run #3, commit `7910028`, all four jobs green - P24.02 PASS). The process group (`docker/start-stack.mjs`) ran natively against the built apps; backup/restore and the owner provisioning/MFA drill ran on isolated local databases.',
  ],
  [
    'Visual SIZE on 28, 29, 30',
    'Low (documented deviation)',
    'Finalised P22.02 legal copy intentionally lengthened the pages; references still show the earlier draft. Not hidden and not EXACT.',
  ],
  [
    'Visual DIFF on 21 and sub-visible flicker',
    'Low (documented deviation)',
    '21 is a deliberate P08.04 Effects switch; the remaining Phase 24 DIFFs (11, 26, 33, 34, 38, 49, 51) differ only by anti-aliasing or frame-ring pixels (0 pixels over 16). Screen 19, EXACT in the Phase 24 sweep, varies with the minute because its fixture labels are relative ("Nm ago"); screens 15, 18 and 20 flickered in the top icon row on their first Phase 24 capture and came back EXACT on retake.',
  ],
  [
    'Post-handoff logo change (owner request)',
    'Intentional deviation',
    'After the Phase 24 handoff the owner asked for the heart inside the brand mark to be replaced by three round typing dots (`apps/web/src/components/Brand.tsx`, `apps/web/src/app/icon.svg`). The design kit is read-only and still shows the heart, so the 54-screen sweep now measures 2 EXACT (52, 53 mobile) + 49 DIFF + 3 SIZE, 0 UNVERIFIED (`artifacts/logo-sweep/visual-report.json`): every measured header screen differs from the reference only at the 25x14 device-px mark (198 px changed / 192 over 16), the four dialog screens behind a blurred backdrop (26, 48, 49, 51) show a sub-visible 3,376-px halo (max 4/255) from blurring the changed mark, and 21 keeps its deliberate Effects DIFF plus the mark. The Phase 24 visual counts in this ledger record the sweep before the change; see `docs/UI-COVERAGE.md`.',
  ],
  [
    'Post-handoff mandatory Google student-email verification (owner request)',
    'Intentional deviation / external dependency unverified',
    'After the Phase 24 handoff the owner asked that member signup require student-email verification through Google sign-in with the university domain (e.g. `@iub.edu.bd` for IUB), because anyone could otherwise create an account. Signup step 3 now shows a "Verify your student email" card (`GoogleVerify`): Continue is blocked until `POST /api/auth/google` returns a ticket for an email on the chosen university\'s domain, and `POST /api/auth/register` refuses a body without a ticket (`VALIDATION_ERROR`, at the `verificationTicket` path) or with a forged, expired or mis-bound ticket (`VERIFICATION_REQUIRED`), and refuses duplicates (`ACCOUNT_EXISTS`); `UNIVERSITY_EMAIL_MISMATCH` refuses off-domain accounts at the Google step (`docs/CONTRACTS.md` §30). Verification proves control of a university email address only - not enrolment, student status or a student ID - and the rewritten policy copy says so. Visual recapture from the rebuilt bundle (`artifacts/verification-sweep/`): 41 DIFF (321,713 px / 166,755 over 16, ratio 0.103; same 2160x1440 - the deliberate verification card in its verified fixture state between the university and department fields), 28 SIZE unchanged (2160x1494, pixel-identical to the logo sweep), 29 SIZE 2160x2025 (+163 device px, rewritten Privacy copy) and 30 SIZE 2160x1943 (+122 device px, rewritten Terms copy); 40, 42, 43, 44 pixel-identical to the logo sweep, 02 differs by 26 px / 0 over 16. The other 44 screens were not re-captured; last status remains `artifacts/logo-sweep/visual-report.json`. Real Google sign-in is UNVERIFIED here: no Google Cloud project or OAuth client ID exists on this machine; tests use a local mock JWKS/token server and a stubbed GIS script. The owner sets `GOOGLE_CLIENT_ID` (no client secret needed) and an Authorized JavaScript origin for the site (`docs/DEPLOYMENT.md` §3.6); until then signup stays closed. Email-domain allow-list: 165 domains for 162/180 universities (3 curated, 18 unlisted - e.g. Brahmaputra International University - cannot verify until a domain is added to `packages/db/catalog/email-domain-overrides.json`). Google Identity Services is a new external dependency (LB-13).',
  ],
  [
    'Docker/Redis/Render runtime missing',
    'Expected (environment gap)',
    'The GitHub part is done: the public repository `muddydedd/get-connected` holds commits `b97c681`, `3f5e4ca` and `7910028`, and CI run #3 passed all four jobs (P24.02 PASS). No Docker, Redis or Render account exists on this machine, so the image build, Compose stack, Caddy TLS, live Redis runtime and Render Blueprint apply/deploy are authored and statically reviewed only (P24.01, P24.05 PARTIAL); the evidence for them is files and command output, not a run.',
  ],
]

// Filled from the final gate runs of this session (see the Phase 23 evidence
// log in PROJECT_PROGRESS.md). gen-acceptance prints them verbatim.
export const GATES = [
  ['`node tools/local-pg.mjs status`', 'exit 0', 'PostgreSQL 19 reachable at 127.0.0.1:5432'],
  ['`pnpm db:migrate`', 'exit 0', '14 migrations found; no pending migrations to apply'],
  ['`pnpm format:check`', 'exit 0', 'All matched files use Prettier code style'],
  ['`pnpm lint`', 'exit 0', 'ESLint clean across the workspace'],
  ['`pnpm typecheck`', 'exit 0', 'contracts, gateway, db, web, api type checks pass'],
  [
    '`pnpm test`',
    'exit 0',
    'contracts 156 (14 files), gateway 3 (1 file), db 30 (4 files), api 253 (22 files), web 706 (54 files) = 1,148 tests passed (post-handoff student-email verification adds 50 tests across contracts, db, api and web; an earlier post-handoff pass added 1 api trust-proxy case)',
  ],
  [
    '`pnpm test:integration` (full, isolated databases per file)',
    'exit 0',
    '20 files, 257 tests passed (218 s) after the post-handoff student-email verification change, including the new `tests/integration/student-verification.test.ts` (13 tests against a local mock JWKS/token server) and ticket updates in existing suites',
  ],
  [
    '`pnpm build`',
    'exit 0',
    'production build compiled after the post-handoff student-email verification change (Next.js 16.5.3; `/signup` is dynamic, `ƒ /signup`; contracts/db/api/gateway dists)',
  ],
  [
    '`pnpm release:verify`',
    'exit 0',
    '8 of 8 checks passed on the rebuilt output (artifacts, public allowlist, six licence notices, no reference/harness/prompt markers, no HTML/scripts/maps/JSON/env in public or static, no server-only env values in browser output, fixture reader loopback-guarded, no source maps)',
  ],
  [
    '`node tools/backup.mjs` + `node tools/restore.mjs` drill on isolated databases',
    'exit 0',
    'backup 45 tables / 333 rows (132,784 encrypted bytes) -> restore with `--replace`: 45/45 tables, 333/333 rows verified; wrong passphrase, populated target without `--replace` and the .env database name all refused (exit 1)',
  ],
  [
    'Owner provisioning / MFA drill on an isolated database (`artifacts/tmp/owner-drill.mjs`)',
    'exit 0',
    'register 201 -> provision ok (10 recovery codes) -> status: owner, MFA enrolled, 10 of 10 unused codes, no secret printed -> wrong TOTP refused -> rotate ok -> recovery code accepted; database has 1 owner row with no plaintext secret',
  ],
  [
    'Fresh isolated copy: `pnpm install --frozen-lockfile`, `db:generate`, `build`, `db:migrate`, `db:seed` twice, `catalog:check`, `smoke`, `release:verify`',
    'exit 0 each',
    '852 files copied with no .env / node_modules / dist / .next / .local / artifacts / generated client; seed twice: universities 180, majors 87, interests 37, hobbies 14; smoke 6/6; release:verify 8/8; `docker/start-stack.mjs` with `PORT` fallback answered /__gateway/health 200, /api/health/ready 200 and / 200',
  ],
  [
    'Production env fail-fast: `NODE_ENV=production node apps/gateway/dist/server.js` without REDIS_URL / https origin',
    'exit non-zero',
    'EnvValidationError raised at boot with field paths only (no values echoed)',
  ],
  ['`pnpm catalog:check`', 'exit 0', 'OK: manifest matches the saved sources (no drift)'],
  [
    '`pnpm domains:check`',
    'exit 0',
    'OK: email domains match the catalog (165 domains for 162/180 universities)',
  ],
  [
    '`pnpm verify:design`',
    'exit 0',
    '54 manifest entries, 54 PNG/HTML pairs, assets and licences OK',
  ],
  [
    '`pnpm smoke`',
    'exit 0',
    '6/6 checks passed against the built services on an isolated database (driver memory)',
  ],
  [
    '`pnpm test:visual:smoke`',
    'exit 0',
    'HARNESS SMOKE PASS: comparator self-check reported DIFF for a deliberately altered reference copy',
  ],
  [
    'Visual 54-screen sweep in six batches + retakes + full compare on the rebuilt bundle (`artifacts/phase24/visual-retakes.log`)',
    'exit 0 capture / compare exit 1 as expected',
    '43 EXACT, 8 DIFF, 3 SIZE, 0 UNVERIFIED; measured statuses come from `artifacts/phase24/visual-report.json`',
  ],
  [
    'Visual recapture after the student-email verification change: screens 41, 28, 29, 30 and regression screens 02, 40, 42, 43, 44 (`artifacts/verification-sweep/`)',
    'exit 0 capture / compare exit 1 as expected',
    '41 DIFF (321,713 px / 166,755 over 16, ratio 0.103; 2160x1440 - the deliberate verification card in its verified fixture state), 28 SIZE (2160x1494; pixel-identical to the logo-sweep capture), 29 SIZE (2160x2025; +163 device px from the rewritten Privacy copy), 30 SIZE (2160x1943; +122 device px from the rewritten Terms copy); regression 40, 42, 43, 44 pixel-identical to the logo sweep and 02 differs by 26 px / 0 over 16. Logs `artifacts/verification-sweep/capture.log`, `compare.log`, `capture-other.log`; report `artifacts/verification-sweep/actual/comparison/report.json`',
  ],
  [
    '`CI=1 pnpm test:e2e` against a throw-away database',
    'exit 0',
    '181 tests passed (5.5 min) in the post-handoff verification run on an isolated database (Phase 23: 176; `phase06-signup.spec.ts` has 10 tests, 5 of them student-email verification with a stubbed GIS script and stubbed `POST /api/auth/google`; API-registering specs pass a locally minted ticket)',
  ],
  [
    '`node tools/measure-load.mjs`',
    'exit 0 (Phase 23 run)',
    'baseline + 16-sender chat load + 8-member mixed queue wave, 0 errors; `artifacts/phase23/load.json`; not re-run in Phase 24',
  ],
  [
    'GitHub Actions CI run #3 on commit `7910028` (https://github.com/muddydedd/get-connected/actions/runs/51218038763)',
    'completed success (all four jobs, 2026-12-23)',
    'Linux frozen install built 4 dependencies including `@embedded-postgres/linux-x64@19.0.0-beta.20`; `static`: format clean, lint clean, typecheck clean; `test`: 1,148 unit tests passed (contracts 156, gateway 3, db 30, api 253, web 706); `integration` on PostgreSQL 17 + Redis 7 services: migrate, seed twice, catalog + domains drift checks OK, 20 files / 257 tests passed; `release`: production build compiled, smoke 6/6, design kit OK, visual harness self-test HARNESS SMOKE PASS on system Google Chrome, release:verify 8/8, production env contract 13 tests passed. Runs #1 and #2 failed and were fixed before #3.',
  ],
  [
    'GitHub Actions CI run #6 on commit `21f1d5e` (https://github.com/muddydedd/get-connected/actions/runs/51229577554)',
    'completed success (all four jobs, 2026-12-23)',
    'Run #5 on `3673cf5` failed one integration test: the Ludo Duo test filled the per-socket 120-event flood window during the real game and its raw `game:command` calls after the finish did not rotate (`ludo.test.ts:1015` `RATE_LIMITED`). Fixed in `tests/integration/ludo.test.ts` (`swarmEmit`/`swarmCommand`/`swarmCommandOk` rotate the seat socket once on `RATE_LIMITED` for `game:command`, `room:leave` and the Squad-test end calls); reproduced locally with the window forced to 30 events, where the rotation ran and both Ludo tests passed. Run #6 passed all four jobs: static, 1,148 unit tests, 20 files / 257 integration tests, build/smoke/artifact validation.',
  ],
  [
    'Render first deploy attempt: manual Web Service `get-connected`, commit `c8348c3` (2026-12-23, 08:05 GMT+6)',
    'failed at container start (image build succeeded)',
    'Render built the Dockerfile in its builder (all layers cached including the frozen install and `pnpm db:generate && pnpm build`; image exported at 02:02:16 UTC) and the container started; `prisma migrate deploy` then failed on every attempt with `The datasource.url property is required in your Prisma config file` - retried 10 times over ~2.5 minutes (`[entrypoint] database not ready for migrations; retry N/10`), `[entrypoint] migrations failed after 10 attempts`, `Exited with status 1` at 02:05:02 UTC, instance restarted into the same loop - because the manually created service had no `DATABASE_URL` / `REDIS_URL` (never contacted a database). Post-handoff hardening: `docker/preflight.mjs` + `docker/entrypoint.sh` fail once with the missing variable names; `docs/DEPLOYMENT.md` section 3.7 explains Blueprint vs manual service. Re-run on Render with commit `2e3b362` (2026-12-23, 09:05 GMT+6): the image came from cache, the container started, `[entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL` at 03:06:08 UTC, `Exited with status 1` at 03:06:16 UTC, instance restarted into the same message - the preflight is verified on Render; the service still lacks the variables, so the deploy stays failed.',
  ],
  [
    'Render Blueprint deploy Live: `getconnected`, commit `e3a0f86` (2026-12-23, 10:41 GMT+6)',
    'Live - health checks 200 from this machine',
    'Observed through the Render dashboard in the signed-in browser session (the only automation channel available; no secrets were read or printed). The Blueprint from `render.yaml` created `getconnected` (Docker, free), `getconnected-db` (PostgreSQL 17, free) and `getconnected-kv` (Valkey 8, free) in Singapore. Deploy history on `getconnected`: Blueprint deploy of commit `1a017d3` failed at the catalog seed; manual redeploy of `1a017d3` failed the same way; auto-deploy of `83f324d` seeded completely and failed at the start-stack launch; auto-deploy of `e3a0f86` is Live. Failure 1 (commit `1a017d3`, fixed in `83f324d`): `PrismaClientKnownRequestError ... Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms` in `prisma.subject.upsert()`, then `[entrypoint] catalog seed failed after 5 attempts`, `Exited with status 1` - the catalog seed is ~320 sequential upserts in one interactive transaction, which takes about 18 s on Render free PostgreSQL (the successful seed log runs 10:41:03 to 10:41:21 GMT+6), over the Prisma 5 s default. Fixed in `83f324d`: `SEED_TRANSACTION_OPTIONS = { timeout: 180_000, maxWait: 15_000 }` passed to `prisma.$transaction` in `packages/db/src/seed.ts`, plus `packages/db/src/seed.test.ts` (packages/db 31 tests in 5 files); local `pnpm --filter @getconnected/db build` exit 0, `pnpm --filter @getconnected/db test` 31/31, `pnpm --filter @getconnected/db seed` against local PostgreSQL 19 exit 0 (universities 180, majors 87, interests 37, hobbies 14). Failure 2 (commit `83f324d`, fixed in `e3a0f86`): seed succeeded (`Seed complete. system_metadata rows: 2`, `[entrypoint] catalog seed complete` at 10:36:50 GMT+6) then `Error: Cannot find module /app/tools/start-stack.mjs` (`MODULE_NOT_FOUND`), `Exited with status 1` - `docker/entrypoint.sh` had launched `tools/start-stack.mjs` since the initial commit; the launcher is `docker/start-stack.mjs`. Fixed in `e3a0f86` (`exec node docker/start-stack.mjs`, comment updated; `sh -n` exit 0, LF line endings confirmed). Live deploy of `e3a0f86` (2m 28s; log times GMT+6): `[entrypoint] migrations applied` (14 migrations, no pending, 10:41:03), `$ tsx prisma/seed.ts` -> `Seed complete. system_metadata rows: 2`, `Catalog: universities 180, majors 87, interests 37, hobbies 14`, `[entrypoint] catalog seed complete` (10:41:21), `[start-stack] API, web and gateway started`, `gateway listening` origin `https://getconnected-mee4.onrender.com` host `0.0.0.0` port 10000 (10:41:28), Next.js 16.5.3 Ready in 4.5s (10:41:29), `socket redis adapter attached` (10:41:36), `api listening` port 4000 `liveState: redis` `nodeEnv: production` (10:41:36), `==> Your service is live` at 10:41:39 GMT+6 = 04:41:39 UTC, `retention cleanup completed` (10:41:52). One transient warning at 10:41:37: `matchmaking cycle failed ... Stream is not writeable and enableOfflineQueue options is false` (about a second before the Redis socket became writable); no further warn/error lines in the loaded log window. Verified from this machine on 2026-12-23 around 04:42-04:44 UTC: `/__gateway/health` 200 (`status` ok, `service` gateway, checks api ok and web ok), `/api/health/live` 200, `/api/health/ready` 200 (`status` ready, checks database ok and liveState ok with driver redis), `/` 200 23,766 bytes title `getconnected`, `/signup` 200 (`/api/health` is 404, the API exposes `/api/health/live` and `/api/health/ready`). Not walked: the `docs/DEPLOYMENT.md` section 6 go-live checklist (Google OAuth client + `GOOGLE_CLIENT_ID`, owner provisioning + MFA, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, alerts) and LB-01..LB-13; `GOOGLE_CLIENT_ID` is not set, so member signup stays closed. `docker compose -f compose.release.yaml up`, Caddy TLS and `docker build` on this machine remain unexecuted. CI run #10 on `e3a0f86` (https://github.com/muddydedd/get-connected/actions/runs/51248875443): all four jobs green - static 14/14, unit 14/14 (contracts 156, gateway 3, db 31 in 5 files, api 253, web 706 = 1,149), integration 19/19 (20 files, 257 tests), release 21/21. Docs updated: `docs/DEPLOYMENT.md` section 3.7 (two new error rows + first successful deploy note) and section 4 rows, `docs/OPERATIONS.md` section 11 (two rows), `tools/acceptance-data.mjs`, `tools/gen-progress.mjs`. At the owner request everything under getconnected was then deleted from Render (the old manual `get-connected` service whose auto-deploys kept failing for lack of `DATABASE_URL`, its **GetConnected** project, and the first Blueprint instance `exs-dclkhtvlot8c73fj9iog` with web `srv-dclkiqs0916s739hub5g`, its database and Key Value), and `render.yaml` was applied again from GitHub as Blueprint `get-connected` (`exs-dcln272fngtc73d4b6p0`, sync `exe-dcln27afngtc73d4b7n0`, commit `aea93a9`): new `getconnected` (`srv-dcln2lifngtc73d4ck7g`), `getconnected-db` (`dpg-dcln2c2fngtc73d4bpl0-a`) and `getconnected-kv` (`red-dcln2c2fngtc73d4bp90`). Deploy `dep-dcln2lqfngtc73d4clf0` Live in 4m 26s (12:59:35 to 01:04:02 GMT+6): 14 migrations, seed 180/87/37/14, `[start-stack] API, web and gateway started`, gateway on port 10000, Next.js Ready in 5.2s, `socket redis adapter attached`, `api listening` `liveState: redis`, `==> Your service is live`; log clean of error/failed lines (one transient gateway `web upstream error` warn for `/` at 07:03:49.315 UTC about a second before Next.js was Ready, and Node `DEP0060` `util._extend` deprecation notice from a dependency). Verified from this machine: `/__gateway/health` 200, `/api/health/live` 200, `/api/health/ready` 200 (`database` ok, `liveState` ok `driver: redis`), `/`, `/signup`, `/login`, `/rooms` 200; the old URL returns 404.',
  ],
  [
    'Render wipe + fresh Blueprint re-apply: `getconnected`, commit `16d4b60` (2026-12-23, 01:19 PM GMT+6)',
    'Live - health checks 200 from this machine; runtime log free of warn/error lines',
    'At the owner request the old manual `get-connected` service, its **GetConnected** project and the first Blueprint instance (web `srv-dclkiqs0916s739hub5g`, `getconnected-db`, `getconnected-kv`, Blueprint `exs-dclkhtvlot8c73fj9iog`) were deleted in the Render dashboard while the old failing auto-deploys were in progress; the workspace was left empty of getconnected resources and `render.yaml` was applied again from GitHub as Blueprint `get-connected` (`exs-dcln272fngtc73d4b6p0`, sync `exe-dcln27afngtc73d4b7n0`, commit `aea93a9`). New resources in Singapore: `getconnected` (`srv-dcln2lifngtc73d4ck7g`), `getconnected-db` (`dpg-dcln2c2fngtc73d4bpl0-a`), `getconnected-kv` (`red-dcln2c2fngtc73d4bp90`); new URL https://getconnected-mee4.onrender.com (the old `getconnected-3w1p.onrender.com` returns 404). Deploy `dep-dcln2lqfngtc73d4clf0` (commit `aea93a9`) was Live in 4m 26s with 14 migrations, seed 180/87/37/14, gateway on port 10000, Next.js Ready in 5.2s, `socket redis adapter attached`, `api listening` `liveState: redis`, `==> Your service is live`; its log had no error/failed lines but one transient gateway `web upstream error` (`/`, `ECONNREFUSED` at 07:03:49.315 UTC) about a second before Next.js was Ready, plus Node `DEP0060` `util._extend` from `http-proxy@1.18.1`. Startup cleanup in commit `16d4b60` (`apps/api/src/server.ts` waits up to 8 s for the Redis live-state ping before wiring the services; `docker/start-stack.mjs` starts the gateway only after the API and Next.js answer on loopback) deployed as `dep-dclna3rncjis73b7f1p0` and was Live in 3m 42s: `api listening` `liveState: redis` at 07:18:55 UTC, Next.js Ready in 4.3s, `[start-stack] API, web and gateway started`, `gateway listening` origin `https://getconnected-mee4.onrender.com` port 10000 at 07:19:04 UTC, `==> Your service is live`, `retention cleanup completed` at 07:19:11 UTC (the 07:19:09 SIGTERM lines are the previous instance being retired). No warn/error lines from the new instance and no `matchmaking cycle failed` or `web upstream error`; only the one-line `DEP0060` notice from `http-proxy` remained. The follow-up commit adds `--disable-warning=DEP0060` to the gateway child in `docker/start-stack.mjs` (targeted at that single dependency notice); local stack test: `/`, `/signup`, `/api/health/live` returned 200 through the gateway and stderr was empty. Verified from this machine at 07:21 UTC: `/__gateway/health` 200 (uptime 138 s, api ok, web ok), `/api/health/live` 200, `/api/health/ready` 200 (`database` ok 2 ms, `liveState` ok 1 ms `driver: redis`), `/`, `/signup`, `/rooms` 200. CI run #13 on `16d4b60` (https://github.com/muddydedd/get-connected/actions/runs/51274023025): all four jobs green (static 14/14, unit 14/14, integration 19/19, release 21/21). The live site was opened in a new Edge tab for the owner. Not walked: the section 6-7 go-live checklist (Google OAuth client + `GOOGLE_CLIENT_ID`, owner provisioning + MFA, backups, custom domain, alerts), LB-01..LB-13; member signup stays closed until `GOOGLE_CLIENT_ID` is set.',
  ],
]

export const READINESS = [
  {
    target: 'Local demo',
    verdict: 'READY, with documented deviations',
    detail:
      "Every core flow runs end to end on this machine on the built topology (gateway + Next + API + Socket.IO + PostgreSQL 19): unit 1,148 tests, all 257 integration tests in 20 files, the full browser E2E suite (181 passed, 5.5 min, post-handoff verification feature), 14 migrations, production build, design-kit verification and the 54-screen release-bundle capture sweep pass within the documented deviations (Phase 24 sweep: 43 EXACT, visual SIZE on 28-30, deliberate DIFF on 21, sub-visible anti-aliasing DIFFs on 11, 26, 33, 34, 38, 49, 51; after the owner-requested logo change the same sweep measures 2 EXACT (52, 53) + 49 DIFF + 3 SIZE, 0 UNVERIFIED - every measured header screen differs from the reference only at the logo mark and the four blurred-backdrop dialog screens only by a sub-visible halo, report `artifacts/logo-sweep/visual-report.json`; after the owner-requested mandatory Google student-email verification the affected screens were re-captured from the rebuilt bundle: 41 DIFF (deliberate verification card, 321,713 px / 166,755 over 16, same 2160x1440), 28 SIZE unchanged (2160x1494, pixel-identical to the logo sweep), 29 SIZE 2160x2025 and 30 SIZE 2160x1943 (rewritten policy copy), 40/42/43/44 pixel-identical to the logo sweep and 02 differs by 26 px / 0 over 16, report `artifacts/verification-sweep/actual/comparison/report.json`; the other 44 screens were not re-captured; fixture-only captures that are backed by live E2E). Phase 24 additionally verified the release bundle from a fresh isolated copy, the encrypted backup/restore drill, the owner provisioning/MFA drill and the production env fail-fast check. Known local limits: everything live runs in one API process with in-process live state (no Redis), policy copy is still a draft, and member signup needs the owner's `GOOGLE_CLIENT_ID` - real Google sign-in is unverified on this machine (tests use a local mock JWKS/token server and a stubbed GIS script). The public repository `muddydedd/get-connected`, its Linux GitHub Actions CI run #13 (all four jobs green on commit `16d4b60`, 2026-12-23; 1,149 unit tests including the new seed budget test) and the fresh Render Blueprint deployment (Live at https://getconnected-mee4.onrender.com, health checks 200, `liveState: redis`, runtime log without warn/error lines after the startup cleanup; rows 20-21) are additionally verified.",
  },
  {
    target: 'Private staging',
    verdict: 'NOT READY yet - external prerequisites unverified',
    detail:
      "What is ready: Phase 24 authored the deployment packaging - Dockerfile, `docker/start-stack.mjs` process group, `compose.release.yaml` (PostgreSQL 17, Redis 7, read-only app, Caddy TLS proxy with WebSocket upgrades), `render.yaml` (one free Docker web service + Render PostgreSQL 17 + Key Value, singapore), GitHub Actions CI, `pnpm release:verify` 8/8, backup/restore tooling and the operator runbook. What is verified on Render (2026-12-23): after the old getconnected resources were deleted at the owner request, the Blueprint was applied fresh from GitHub (`getconnected`, `getconnected-db` PostgreSQL 17, `getconnected-kv` Valkey 8, Singapore) and commit `16d4b60` is Live at https://getconnected-mee4.onrender.com - the image built in Render's builder, the container ran the preflight, 14 migrations and the idempotent catalog seed (after the seed transaction budget fix in `83f324d`), `docker/start-stack.mjs` started API, web and gateway only once the upstreams answered (after the entrypoint path fix in `e3a0f86` and the startup cleanup in `16d4b60`), and the API runs with `liveState: redis` and the Socket.IO Redis adapter attached; `/__gateway/health`, `/api/health/live`, `/api/health/ready` (database ok, liveState redis ok), `/`, `/signup` and `/rooms` return 200 from this machine and the runtime log has no warn/error lines (after `16d4b60`; the follow-up commit silences only the one-line `DEP0060` notice from `http-proxy`) - rows 20-21. What still blocks it: (1) the go-live checklist in `docs/DEPLOYMENT.md` sections 6-7 has not been walked on the live instance - no Google OAuth client / `GOOGLE_CLIENT_ID` (signup stays closed), no owner provisioned or MFA enrolled on the deployed instance, no backups arranged (free PostgreSQL expires 30 days after creation), no custom domain/certificate, no alerts, LB-01..LB-13 not signed off, first-run verification unexecuted; (2) Compose + Caddy TLS and `docker build` on this machine remain unexecuted (no Docker binary here) and the Redis-backed Socket.IO adapter + live state run on a single web instance, so multi-process fan-out is still unverified; feature-level Redis behaviour (P01.05, P10.04, P11.02, P14.04) has not been functionally exercised there; (3) production-like secret rotation and secure-cookie behaviour beyond the default `onrender.com` HTTPS path are untested; (4) live Google sign-in is unexecuted (tests use a mock JWKS/token server and a stubbed GIS script). Staging becomes READY once the live deployment passes the first-run verification in `docs/DEPLOYMENT.md` section 7 and the section 6 owner items above are closed.",
  },
  {
    target: 'Public release',
    verdict: 'BLOCKED',
    detail:
      'What blocks it (any one is sufficient): (1) open data/safety/legal decisions LB-01 to LB-13 in `docs/POLICY.md` - legal review of the finalised Guidelines, Privacy Policy and Terms; age-pool mixing approval (`AGE_GROUP_MIXING_APPROVED=false`); retention confirmation; backup tooling (LB-08); public-use rights for the supplied artwork (LB-10); (2) staging verification above is incomplete: the Render Blueprint deployment is Live and healthy (rows 20-21) but the section 6-7 go-live checklist, backups (free PostgreSQL expires after 30 days) and LB-01..LB-13 remain open (P24.01, P24.05 PARTIAL; CI is green, P24.02 PASS); (3) unverified at runtime: Redis multi-process fan-out, real-phone interaction latency (PF-05) and live-board frame time (PF-04); (4) P15.01 has no report entry on member profiles. No critical product failure is open in the locally verifiable scope, but release stays blocked until the decisions and prerequisites above are closed.',
  },
]
