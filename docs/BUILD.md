# docs/BUILD.md — getconnected build contract

getconnected is a university social platform for students in Bangladesh. Accounts and one-time guests meet in real two- or four-person rooms, talk, play (Ludo, Chess) and make friends. The owner alone administers the service. Visual system: **Minimal Retro v2** (54 approved reference states in `design/`).

This file is the architecture and roadmap of record. Phase status and evidence live in `PROJECT_PROGRESS.md`; API/socket/schema/permission details live in `docs/CONTRACTS.md`; the entity diagram lives in `docs/ER-DIAGRAM.md`; durable-vs-temporary rules and retention live in `docs/DATA-RETENTION.md`; screen-by-screen coverage lives in `docs/UI-COVERAGE.md`; stable requirement text lives in `docs/REQUIREMENTS.md`.

---

## 1. Architecture (compact)

```
                        browser (one origin: http://localhost:8080)
                                        │
                                        ▼
                 ┌──────────────────────────────────────────────┐
                 │ apps/gateway  (Node http + http-proxy)        │
                 │  /api/*, /socket.io/*  ──►  apps/api  :4000   │
                 │  everything else       ──►  apps/web  :3000   │
                 │  /__gateway/health     ──►  upstream probes   │
                 └──────────────────────────────────────────────┘
                     │                                  │
                     ▼                                  ▼
      ┌───────────────────────────────┐    ┌────────────────────────────────┐
      │ apps/api (long-running Node)  │    │ apps/web (Next.js App Router)   │
      │  Express 5  · /api/health/*   │    │  React 19 · TypeScript strict   │
      │  Socket.IO 4.8 (/socket.io)   │    │  Tailwind CSS 4                 │
      │  business rules, validation   │    │  semantic components, real state│
      └───────┬───────────────┬───────┘    └────────────────────────────────┘
              │               │
              ▼               ▼
   ┌──────────────────┐  ┌───────────────────────┐
   │ packages/db      │  │ live state adapter     │
   │ Prisma 7 + pg    │  │ Redis (REDIS_URL)      │
   │ PostgreSQL       │  │ or in-process (dev)    │
   └──────────────────┘  └───────────────────────┘
              ▲
   packages/contracts : Zod DTOs, env schema, error envelope, health DTOs, typed socket events

   design/  : read-only reference kit (54 PNG + HTML + reference.css + assets + fonts + licences + qa/compare.cjs)
              never imported by product code, never part of deploy outputs
```

Key rules:

- One browser origin. The browser never talks to the API port directly; `/api` and `/socket.io` (HTTP + WebSocket upgrade) pass through the gateway.
- Business rules and validation live on the server (`apps/api` + `packages/contracts`).
- PostgreSQL is the durable store; Redis (or the development in-process adapter) holds live/ephemeral state only.
- `design/` is read-only input. Never overwrite it, never render whole-screen PNGs or inject the reference HTML. Reference-only renders never count as product tests.

---

## 2. Proposed file tree (current state after Phase 03)

```
getconnected/
├─ package.json                 workspace scripts (dev, build, start, lint, typecheck, test, test:integration, test:e2e, ...)
├─ pnpm-workspace.yaml          packages: apps/*, packages/*  + allowBuilds (pnpm 12 build-script policy)
├─ pnpm-lock.yaml               committed lockfile
├─ tsconfig.base.json           strict TS base for server-side packages
├─ eslint.config.mjs            ESLint 10 flat config (typescript-eslint)
├─ .prettierrc.json             formatting
├─ .env.example                 non-secret environment examples
├─ compose.yaml                 local PostgreSQL + Redis (health checks, loopback ports, named volumes)
├─ README.md                    setup and commands
├─ PROJECT_PROGRESS.md          phase status, evidence, resume steps
├─ Guide.html, phases/, helpers/, ZIP files/, Archive/, All-prompts.md   original kit (kept for reference)
├─ design/                      READ-ONLY kit: screens.json, png/, html/, assets/, licenses/, qa/compare.cjs
├─ docs/
│  ├─ BUILD.md                  this file
│  ├─ CONTRACTS.md              API / socket / schema / permission contracts
│  ├─ DATA-COVERAGE.md          generated coverage report + open checks for the Phase 03 catalog (tools/catalog-coverage.mjs)
│  ├─ UI-COVERAGE.md            54-row screen ledger (generated from design/screens.json)
│  ├─ REQUIREMENTS.md           all 119 stable requirement IDs with full text
│  └─ KIT-README.md             original kit README (preserved)
├─ apps/
│  ├─ gateway/                  src/server.ts (proxy + /__gateway/health), src/logger.ts
│  ├─ api/
│  │  └─ src/                   server.ts (bootstrap + graceful shutdown), app.ts (Express app),
│  │                            live-state.ts (Redis | memory adapter), socket.ts (Socket.IO skeleton), logger.ts,
│  │                            db-errors.ts (DbError → HTTP envelope), routes/catalog.ts (/api/catalog/*)
│  └─ web/
│     ├─ next.config.ts         security headers, root .env loading
│     └─ src/
│        ├─ app/                layout.tsx, page.tsx (Phase 01 foundation), not-found.tsx, globals.css
│        └─ lib/brand.ts        product identity constants
├─ packages/
│  ├─ contracts/src/            env.ts, errors.ts, health.ts, identity.ts, events.ts, appearance.ts, avatar.ts,
│  │                            pagination.ts, dto.ts, live-keys.ts, social.ts, catalog.ts, index.ts (+ tests)
│  └─ db/
│     ├─ catalog/               universities.json (generated manifest), curated.json (evidenced facts),
│     │                         majors.json, interests.json, hobbies.json, sources/ (dated UGC + ICT snapshots)
│     ├─ prisma/                schema.prisma, migrations/ (4), seed.ts (CLI wrapper), prisma.config.ts
│     └─ src/                   client.ts (PrismaClient + pg adapter, pingDatabase), errors.ts (DbError),
│                               seed.ts (runSeed + seedCatalog), repositories/{accounts,social,messaging,safety,games,admin,catalog}.ts,
│                               index.ts, generated/ (git-ignored)
├─ tests/
│  ├─ integration/              stack.test.ts (built API + gateway through one origin incl. WebSocket),
│  │                            data-model.test.ts (Phase 02 schema/constraints/retention on an isolated DB),
│  │                            catalog.test.ts (Phase 03 import/diff/rename/Unicode + catalog endpoints on an isolated DB),
│  │                            helpers/test-db.ts (create/migrate/seed/drop a throw-away database)
│  ├─ e2e/                      playwright.config.ts, foundation.spec.ts (Edge channel)
│  └─ visual/                   capture.mjs, scenarios.mjs, harness-smoke.mjs
├─ tools/                       local-pg.mjs, local-pg-lib.mjs, smoke.mjs, verify-design-kit.mjs, gen-ui-coverage.mjs, gen-progress.mjs,
│                               catalog-import.mjs (official-source fetch/reconcile/diff), catalog-coverage.mjs (docs/DATA-COVERAGE.md)
└─ artifacts/                   tmp/ (harness smoke output, git-ignored), actual/ (owner phases write real captures here)
```

Planned growth by owner phase (created when that phase runs, never earlier):

- `apps/api/src/routes/*` (started in Phase 03 with `catalog.ts`), `apps/api/src/services/*` — later owner phases (repositories live in `packages/db/src/repositories/*` since Phase 02; `apps/api/src/db-errors.ts` maps `DbError` to the error envelope)
- `apps/web/src/components/*`, `apps/web/src/themes/*`, `apps/web/public/art/*` (copied approved assets) — Phase 04+
- `packages/db/prisma/migrations/<phase>_*` — one migration set per data-bearing phase
- `apps/web/e2e` flows and `tests/visual/scenarios.mjs` registrations — each owner phase

---

## 3. Database ownership

```
 packages/db (Prisma 7 + @prisma/adapter-pg)
 │  owns: connection pool, schema.prisma, migrations, seed, generated client, typed repositories
 │  exports: createPrismaClient(), pingDatabase(), DbError/classifyDatabaseError, runSeed, seedCatalog,
 │           accountRepository, socialRepository, messagingRepository, safetyRepository,
 │           gameRepository, adminRepository, catalogRepository, generated model types
 │
 ├── apps/api        ── ONLY caller of PostgreSQL, always through packages/db repositories. No SQL in apps/web.
 ├── packages/contracts ── no DB access. Defines env/health/error/event/appearance/avatar/pagination/DTO/
 │                         live-key/pair-key/catalog-search shapes shared by all apps.
 └── apps/web        ── no direct DB access; renders server components that call the API through the
                        same-origin gateway (or server-side fetch to API_INTERNAL_URL).
```

Tables (after Phase 03): **33** — `users`, `profiles`, `settings`, `sessions`, `recovery_codes`, `universities`, `university_requests`, `subjects`, `departments`, `interests`, `hobbies`, `user_interests`, `user_hobbies`, `friend_requests`, `friendships`, `blocks`, `conversations`, `conversation_participants`, `messages`, `read_cursors`, `notifications`, `reports`, `evidence`, `moderation_events`, `penalties`, `appeals`, `feedback`, `game_results`, `game_participants`, `match_history`, `analytics_buckets`, `admin_audit_logs`, `system_metadata`. Column reference and ER diagram: `docs/ER-DIAGRAM.md`. Constraints, indexes and repositories: `docs/CONTRACTS.md` §4. Catalog content is owned by `packages/db/catalog/` (traceable to the saved UGC/ICT snapshots; coverage and open checks in `docs/DATA-COVERAGE.md`); seeded counts: 180 universities, 87 subjects, 37 interests, 14 suggested hobbies.

Durable vs temporary (full policy and retention table: `docs/DATA-RETENTION.md`):

- **PostgreSQL** — accounts, profiles, settings, sessions/recovery hashes, catalog, friend requests/friendships/blocks, **member** conversations/messages/read cursors, notifications, reports + selected evidence, moderation events, penalties, appeals, feedback, settled game results + match history, anonymous daily analytics buckets, append-only audit log.
- **Redis / live-state adapter** — guest sessions, guest enforcement/penalties/blocks, matchmaking queues, presence leases, reservations, live room membership, temporary stranger-room chat buffers, active games, invitation state, rate limits. Every key is in the `liveKeys` registry (`gc:<domain>:<id>`, TTL from `LIVE_TTL_SECONDS`); lifecycle table in `docs/CONTRACTS.md` §5.
- Routine stranger chat and guest identities are never persisted in SQL; guests appear only through opaque `guest_ref`s or anonymous NULL seats.

---

## 4. Build order (the supplied roadmap — 24 phases)

| Phase | Build                                                | New screen IDs                 |
| ----- | ---------------------------------------------------- | ------------------------------ |
| 01    | Project foundation and build contract                | Integration                    |
| 02    | Data model, migrations and trust boundaries          | Integration                    |
| 03    | Bangladesh universities, majors and interests        | Integration                    |
| 04    | Minimal Retro components and four themes             | 38, 39                         |
| 05    | Single-screen homepage and public pages              | 01, 28, 29, 30                 |
| 06    | Registration and unique identity                     | 02, 40, 41, 42, 43, 44         |
| 07    | Login, recovery and one-time guests                  | 03, 04, 05, 06, 49             |
| 08    | Dashboard, profile and account settings              | 13, 15, 20, 21, 22, 23, 24, 54 |
| 09    | Anime and Sakura profiles on desktop and mobile      | 14, 45, 46, 47, 52, 53         |
| 10    | Friends, requests and blocking                       | 16, 17                         |
| 11    | Socket transport and live presence                   | 50                             |
| 12    | Room selection and interest-first matchmaking        | 07, 08                         |
| 13    | Multilingual moderation and ten-minute penalties     | 25, 48                         |
| 14    | Duo and Squad real-time chat                         | 09, 10                         |
| 15    | Reporting, evidence and footer feedback              | 26, 27                         |
| 16    | Private messages, notifications and friend rooms     | 18, 19                         |
| 17    | Shared multiplayer runtime and sound                 | 51                             |
| 18    | Multiplayer Ludo for two and four                    | 11                             |
| 19    | Multiplayer Chess for two                            | 12                             |
| 20    | Owner-only administration and review                 | 31, 33, 34, 36, 37             |
| 21    | Live statistics and analytics                        | 32, 35                         |
| 22    | Responsive layouts, accessibility, privacy and speed | All 54                         |
| 23    | Audit all 54 designs and every working feature       | All 54                         |
| 24    | Reproducible deployment and handover                 | All 54                         |

Each phase prompt is self-contained when the checkout is available. Run only the current phase, stop at a complete boundary, update `PROJECT_PROGRESS.md`, and never skip a dependency. Helpers (`helpers/01…05`) cover resume, repair, fresh chat, release recheck and visual-only repair.

---

## 5. Master sections → phases (supplied index)

| #   | Master section                      | Phases                            |
| --- | ----------------------------------- | --------------------------------- |
| 01  | Role and execution rules            | 01–24                             |
| 02  | Project overview and entry journeys | 01, 05–08, 12, 14                 |
| 03  | Technology stack                    | 01, 02, 04, 05, 11, 17–19, 24     |
| 04  | UI/UX and motion                    | 04, 05, 08, 09, 12, 22            |
| 05  | Four themes                         | 04, 08, 09, 22                    |
| 06  | Landing page                        | 05, 07, 11, 15                    |
| 07  | User entry and guests               | 06, 07, 12                        |
| 08  | Registration                        | 03, 06                            |
| 09  | Unique IDs                          | 02, 06, 07                        |
| 10  | Login and recovery                  | 06, 07, 08                        |
| 11  | Interests and hobbies               | 03, 06, 08, 12                    |
| 12  | Matchmaking                         | 11, 12                            |
| 13  | Real-time chat                      | 11, 13, 14                        |
| 14  | Friends                             | 10, 11, 16                        |
| 15  | Dashboard and profiles              | 08, 09, 21                        |
| 16  | Exclusive profile effects           | 09                                |
| 17  | Multiplayer games and sound         | 17–19                             |
| 18  | Moderation and penalties            | 13, 14, 16, 20                    |
| 19  | Reports                             | 15, 20                            |
| 20  | Owner panel                         | 20, 21                            |
| 21  | Feedback and reviews                | 15, 20                            |
| 22  | Database                            | 02, 03, 24                        |
| 23  | Security, privacy and safety        | 02, 06, 07, 10–16, 20, 22, 23     |
| 24  | Performance                         | 04, 05, 11, 12, 17–19, 22, 23     |
| 25  | Required pages                      | 01, 22, 23                        |
| 26  | Development sequence                | 01–24                             |
| 27  | Strict development rules            | 01–24                             |
| 28  | Deliverables                        | 01–24                             |
| 29  | Final design direction              | 04, 05, 08, 09, 12, 14, 17–19, 22 |

---

## 6. Invariants

- TypeScript `strict` everywhere (server packages additionally `noUncheckedIndexedAccess`).
- Validate on the server; never trust client input. Environment is validated once at process start; invalid config fails fast without echoing values.
- No secrets, credentials or personal data in code, docs, handoffs, logs or fixtures. Logs redact secret-looking keys and connection URLs.
- Public DTOs never include credentials or private fields. Four strict projections in `packages/contracts/src/dto.ts`: member summary, public profile, self profile (owner only) and authorized "more about" details; `PRIVATE_ACCOUNT_FIELDS` lists forbidden columns. Avatar keys are opaque (`av-01`…`av-16`) and the sprite cell is mapped server-side in `avatar.ts`; theme, profile collection, effects and motion preference are independent columns; no hover/presentation flags in SQL.
- Accounts display as `nickname#TAG`; TAG is 4 chars `[A-Z0-9]`, globally unique, stored as text, **never** the primary key. Internal IDs are separate.
- No whole-screen PNGs, static HTML injection, iframes, screenshot-specific style switches or fixed overlays to simulate the UI. Real state, real routing, semantic accessible components.
- `design/` files are never modified; reference PNGs are never overwritten.
- Future dependencies stay gated behind their owner phase. Realtime/chat/moderation/admin code is not written early.
- Graceful shutdown in every long-running process. No destructive resets of existing data.
- Every phase stops at a complete boundary and updates `PROJECT_PROGRESS.md`.

---

## 7. Architectural decisions

| #   | Decision                                                                                                                                                                                                                                                                                             | Reason                                                                                                                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | pnpm workspace with `apps/web`, `apps/api`, `apps/gateway`, `packages/contracts`, `packages/db`                                                                                                                                                                                                      | Prescribed by P01.03. The gateway is a small separate process so one browser origin serves `/api` + `/socket.io` with WebSocket upgrade while Next.js stays on its own port.                                                                                                              |
| A2  | Prisma 7 (`prisma-client` generator, ESM output in `src/generated/prisma`) with `@prisma/adapter-pg`                                                                                                                                                                                                 | Prisma 7 requires an explicit driver adapter; generated client is git-ignored and rebuilt by `prisma generate` in `pnpm build`/install.                                                                                                                                                   |
| A3  | Live state behind a small `LiveState` interface: `RedisLiveState` (ioredis) when `REDIS_URL` is set, `MemoryLiveState` otherwise                                                                                                                                                                     | Allows local development on machines without Redis. Readiness exposes `driver: "redis" \| "memory"`; production env validation requires `REDIS_URL`.                                                                                                                                      |
| A4  | Express 5 with a central error envelope `{ error: { code, message, requestId, details? } }` and `x-request-id` header                                                                                                                                                                                | Stable API error contract from Phase 01; codes listed in `packages/contracts/src/errors.ts`.                                                                                                                                                                                              |
| A5  | Socket.IO transport skeleton exposes only `transport:ping`                                                                                                                                                                                                                                           | Phase 11 owns authenticated sockets, presence and room namespaces.                                                                                                                                                                                                                        |
| A6  | `embedded-postgres` helper (`tools/local-pg-lib.mjs`) when Docker is unavailable                                                                                                                                                                                                                     | The machine has no Docker; the bundled PostgreSQL 19 binaries give real PostgreSQL for migrations, tests and the built stack. Docker Compose remains the prescribed path.                                                                                                                 |
| A7  | Built-in `process.loadEnvFile` for the single root `.env`                                                                                                                                                                                                                                            | No dotenv dependency; Node 22+ supports it; existing process variables win.                                                                                                                                                                                                               |
| A8  | Security headers in `next.config.ts` (`nosniff`, `DENY` frame, strict-origin referrer, restrictive Permissions-Policy); `x-powered-by` disabled                                                                                                                                                      | Baseline hardening now; CSP/CSRF/session details belong to owner phases.                                                                                                                                                                                                                  |
| A9  | Visual QA captures via Playwright `channel: "msedge"`                                                                                                                                                                                                                                                | The reference renders used Edge 159.0.4402.55 on Windows; the installed Edge is exactly that version, so no browser download is needed.                                                                                                                                                   |
| A10 | `tools/verify-design-kit.mjs`, `tools/gen-ui-coverage.mjs`, `tools/gen-progress.mjs`                                                                                                                                                                                                                 | Deterministic verification and bootstrap of UI ledger and progress docs from the kit.                                                                                                                                                                                                     |
| A11 | Typed repositories live in `packages/db/src/repositories/*` and accept either the root client or a transaction client (`Db`); they throw `DbError(kind)` which `apps/api/src/db-errors.ts` maps to `CONFLICT` / `VALIDATION_ERROR` / `NOT_FOUND`                                                     | Keeps Prisma/raw driver details inside one package, lets callers compose several repository calls in one `prisma.$transaction`, and guarantees no constraint name or driver message reaches a client.                                                                                     |
| A12 | Social invariants use a canonical text `pair_key` (`"<low uuid>:<high uuid>"`) plus selective unique columns (`friendships.pair_key`, `friend_requests.pending_key` non-NULL only while PENDING, `conversations.pair_key` for DIRECT) and the `users.owner_slot` unique boolean for the single owner | Makes "one friendship per unordered pair", "one pending request per pair", "one DIRECT conversation per pair" and "at most one owner" enforceable by PostgreSQL indexes under concurrency, while keeping request history and allowing the single owner slot to be transferred atomically. |
| A13 | Integration tests create a uniquely named throw-away database on the configured PostgreSQL server (`tests/integration/helpers/test-db.ts`), run `prisma migrate deploy` + seed CLI on it and drop only that database                                                                                 | Satisfies "migrations on an empty test database" and isolated test resources without ever resetting the development database.                                                                                                                                                             |

### Deviations from the prompt (explained once)

1. **pnpm 12.30.1** (prompt text mentions pnpm; registry latest is 12.30.1). pnpm 12 replaced `onlyBuiltDependencies` with `allowBuilds` in `pnpm-workspace.yaml`; install scripts run only for explicitly reviewed packages. All eight `@embedded-postgres/*` platform packages are allow-listed (not only the Windows binary) so Linux CI and the Docker image run the same approved postinstall as Windows development machines — the first Linux CI run failed with `ERR_PNPM_IGNORED_BUILDS` until the Linux package was added, because the Dockerfile runs the same `pnpm install --frozen-lockfile` (`docs/DEPLOYMENT.md` §2.1).
2. **TypeScript 6.0.3** instead of registry-latest 7.1.2: `eslint-config-next@16.5.3` declares peer `typescript >=4.8.4 <6.1.0`, and 6.0.3 is the newest 6.x (upgraded from the Phase 01 pin 5.9.3 at the user's request for latest compatible tooling; root, api, gateway, web and db all use 6.0.3). Prisma stays 7.10.1 (8.0.0 is only a release candidate). `globals` 17.15.0 and `@types/pg` 8.23.1 were refreshed the same way.
3. **Docker unavailable on this machine** → `compose.yaml` is authored but not executed here; real PostgreSQL 19 comes from the bundled `embedded-postgres` helper (`pnpm local:pg`, data in `.local/pg`). Redis is unavailable → the in-process live-state adapter is used locally and reported as `driver: "memory"`. Docker Compose + Redis remain the prescribed/production paths and must be verified on a Docker-capable host.
4. **No git on this machine** → the workspace is not a repository; `pnpm-lock.yaml` exists on disk as the lockfile of record. Initialize and commit the checkpoint when git is available. (Resolved for delivery: a clean copy was pushed to the public GitHub repository `muddydedd/get-connected` with GitHub Desktop's bundled git — `docs/DEPLOYMENT.md` §2.)
5. **TS 7 / Prisma 8 not adopted** (Phase 02 check of `pnpm outdated -r`): TypeScript 7.1.2 violates the `eslint-config-next` peer range above and Prisma 8.0.0 is pre-release only. Both stay pinned until their ecosystems declare support.

---

## 8. Commands

| Command                                           | What it does                                                                                                                                                                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install --frozen-lockfile`                  | Install exactly from the lockfile (fails if package.json and lockfile disagree).                                                                                                                                                     |
| `pnpm local:pg` / `pnpm local:pg:stop`            | Start/stop the detached bundled PostgreSQL 19 on 127.0.0.1:5432 (no Docker needed). Alias: `node tools/local-pg.mjs status`.                                                                                                         |
| `docker compose up -d`                            | Prescribed local PostgreSQL + Redis when Docker is available.                                                                                                                                                                        |
| `pnpm db:generate`                                | Regenerate the Prisma client into `packages/db/src/generated/prisma`.                                                                                                                                                                |
| `pnpm db:migrate`                                 | Apply committed migrations (`prisma migrate deploy`).                                                                                                                                                                                |
| `pnpm db:seed`                                    | Idempotent seed (metadata + the Phase 03 catalog: 180 universities, 87 subjects, 37 interests, 14 hobbies).                                                                                                                          |
| `pnpm catalog:import [--offline] [--check]`       | Fetch (or reuse saved snapshots of) the official UGC/ICT sources, reconcile `packages/db/catalog/universities.json`, print added/renamed/removed + collisions; `--check` fails on drift.                                             |
| `pnpm catalog:check`                              | Offline rebuild + compare of the manifest against the saved source snapshots.                                                                                                                                                        |
| `pnpm catalog:coverage`                           | Regenerate `docs/DATA-COVERAGE.md` from the manifest (`--check` verifies it is current).                                                                                                                                             |
| `pnpm dev`                                        | Gateway :8080 + API :4000 + Next dev :3000 in parallel. Open http://localhost:8080                                                                                                                                                   |
| `pnpm build`                                      | contracts → db → api → gateway `tsc`, then `next build`.                                                                                                                                                                             |
| `pnpm start`                                      | Run built gateway + API + web (`next start`).                                                                                                                                                                                        |
| `pnpm lint` / `pnpm format:check` / `pnpm format` | ESLint 10 / Prettier.                                                                                                                                                                                                                |
| `pnpm typecheck`                                  | `tsc --noEmit` in every workspace package.                                                                                                                                                                                           |
| `pnpm test`                                       | Unit tests per package (contracts, api, db, web, gateway as present).                                                                                                                                                                |
| `pnpm test:integration`                           | Built API + gateway stack test through one origin, the Phase 02 data-model suite and the Phase 03 catalog/import/endpoint suite, each on a throw-away database it creates and drops itself (needs the local PostgreSQL server only). |
| `pnpm test:e2e`                                   | Playwright E2E on the built web app with the Edge channel (starts `next start` itself).                                                                                                                                              |
| `node tools/smoke.mjs`                            | Full-stack smoke of built gateway + API + web against real PostgreSQL (6 checks).                                                                                                                                                    |
| `pnpm verify:design`                              | UI01 kit verification (54 entries, pairs, pixel sizes, assets, licences).                                                                                                                                                            |
| `pnpm test:visual`                                | Capture screens from the running product (`node tests/visual/capture.mjs [IDs] [--out dir] [--base-url url]`).                                                                                                                       |
| `pnpm compare:visual`                             | `node design/qa/compare.cjs artifacts/actual` (supplied comparator; writes `report.json` + overlays).                                                                                                                                |
| `pnpm test:visual:smoke`                          | Harness self-test: built web server → capture 01 → comparator → cleans up. Output in `artifacts/tmp/harness-smoke`.                                                                                                                  |

### Fresh-install / local run sequence

```sh
pnpm install --frozen-lockfile
pnpm local:pg                      # or: docker compose up -d   (then set REDIS_URL in .env to exercise Redis)
pnpm db:migrate
pnpm db:seed
pnpm build
node tools/smoke.mjs               # 6/6 checks
pnpm test && pnpm test:integration && pnpm test:e2e
```

`.env` is git-ignored. Copy `.env.example` to `.env` on a new machine; the example values are local-only.

---

## 9. Visual contract (how screens are verified)

- Resolve IDs with `design/screens.json`. Desktop: 1440×960 CSS px at DPR 1.5. Only 52 and 53 are phones: 430×900 at DPR 3 without mobile emulation. Full-page height may vary.
- Capture **real product screens** with `tests/visual/capture.mjs` (Edge channel, full-page device-scale PNG into `artifacts/actual/<manifest filename>`). Do not capture into `design/`.
- Run `node design/qa/compare.cjs artifacts/actual [IDs]`; `EXACT` only at zero differing pixels; `DIFF`/`SIZE`/`UNVERIFIED` otherwise. Never resize, blur, mask or rewrite fixtures to hide mismatches.
- Register a scenario in `tests/visual/scenarios.mjs` (`status: 'ready'`) only when it drives the real app to the reference state with isolated fixtures. Update the row in `docs/UI-COVERAGE.md`.
- Phase 01 smoke output (`artifacts/tmp/harness-smoke`) is a harness proof only and is never listed as product fidelity.

---

## 10. Local-only status

Everything in this workspace is local development. Nothing is deployed, published or exposed. Legal copy, age-eligibility choices, artwork rights and data-coverage decisions remain open until their owner phases and verification gates close. No phase authorizes public release.
