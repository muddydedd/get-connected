# getconnected

University social platform for students in Bangladesh. Accounts and one-time guests meet in real two- or four-person rooms, talk, play (Ludo, Chess) and make friends. The owner alone administers the service. Visual system: **Minimal Retro v2** — 54 approved reference states in `design/` (read-only kit, never edited, never shipped to browsers).

All 24 phases are implemented and **Phase 24 (reproducible deployment and handover)** is complete. Two owner-requested changes followed the handoff: the logo mark (heart replaced by three dots) and **mandatory Google student-email verification at signup** (a student must verify a campus email address issued by their university's domain, e.g. `@iub.edu.bd` for IUB, before a member account can be created; guests are unchanged). The public repository is [github.com/muddydedd/get-connected](https://github.com/muddydedd/get-connected); GitHub Actions CI run #3 passed all four jobs on commit `7910028` (Linux frozen install, static checks, 1,148 unit tests, 257 integration tests on PostgreSQL 17 + Redis 7 services, production build, smoke 6/6, visual harness self-test in system Chrome, release validation 8/8). Status, evidence and open items:

| Where                  | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/ACCEPTANCE.md`   | Acceptance ledger: 119 requirements (112 PASS / 7 PARTIAL / 0 FAIL / 0 UNVERIFIED), 24 UI obligations PASS, all 54 screens (visual: Phase 24 sweep 43 EXACT / 8 DIFF / 3 SIZE; after the owner-requested logo change 2 EXACT / 49 DIFF / 3 SIZE, the DIFFs being the intentional logo mark; after mandatory Google student-email verification the affected screens were re-captured — 41 DIFF from the deliberate verification card, 28 SIZE unchanged, 29 / 30 SIZE from the rewritten policy copy — see `docs/UI-COVERAGE.md`; 54 functional PASS), defects, readiness |
| `docs/OPERATIONS.md`   | Operator runbook: clean start, monitoring, alerts, logs, retention, encrypted backups, restore drill, rollback, Redis failure behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `docs/DEPLOYMENT.md`   | Render blueprint walkthrough, GitHub + CI, secrets and rotation, staging/production go-live checklist                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `docs/ARCHITECTURE.md` | Architecture diagram, API/socket references, dataset manifest, asset credits, configurable rules, testing evidence, limitations                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `docs/CONTRACTS.md`    | Route, socket, schema, permission and live-state contract of record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `docs/UI-COVERAGE.md`  | 54-screen ledger with measured visual and functional status                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PROJECT_PROGRESS.md`  | Phase-by-phase record with per-requirement PASS / PARTIAL / UNVERIFIED and resume steps                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `docs/POLICY.md`       | Draft policies and the open launch blockers LB-01…LB-13                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

> **Release truth.** Local demo: ready, with the deviations in `docs/ACCEPTANCE.md`. Private staging: not ready yet (CI is green on GitHub Actions, but Redis-backed production mode, the Docker image and a managed deployment have not been executed yet). Public release: **blocked** by owner decisions LB-01…LB-13 (legal, age and guest safety, backups, artwork rights, data residency) and by staging verification. See `docs/DEPLOYMENT.md` §6. Nothing is published or purchased by anything in this repository.
>
> **Member signup needs your Google OAuth client.** Student-email verification is mandatory: without `GOOGLE_CLIENT_ID` the site still runs and guests can browse and chat as guests, but nobody can create a member account (the signup card says verification is unavailable). Create a free Google OAuth **Web application** client ID with your site origin as an Authorized JavaScript origin, set `GOOGLE_CLIENT_ID` in `.env` (local) or on the `getconnected` Render service, and restart/redeploy - step-by-step in `docs/DEPLOYMENT.md` §3.6. No client secret is needed. No Google client existed in the build workspace, so live Google sign-in is the one part verified only against a local mock key set and a stubbed script so far.

## Stack

| Piece                | Technology                                                                                                                                                                                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`           | Next.js 16.5.3 (App Router), React 19.3.1, TypeScript 6 strict, Tailwind CSS 4, Zustand 5, three.js / R3F, Babylon.js (Ludo boards)                                                                                                                                                                                                      |
| `apps/api`           | Node.js, Express 5.3.0, Socket.IO 4.8.4, Zod 4, chess.js; long-running process                                                                                                                                                                                                                                                           |
| `apps/gateway`       | Node `http-proxy`: one browser origin for `/api`, `/socket.io` (HTTP + WebSocket upgrade) and the web app                                                                                                                                                                                                                                |
| `packages/contracts` | Shared Zod DTOs, env schema, error envelope, health and socket event types                                                                                                                                                                                                                                                               |
| `packages/db`        | Prisma 7.10.1 + `@prisma/adapter-pg`, PostgreSQL                                                                                                                                                                                                                                                                                         |
| Live state           | Redis (ioredis) when `REDIS_URL` is set; in-process adapter only for local development without Redis                                                                                                                                                                                                                                     |
| Student verification | Google Identity Services (browser) + Google ID-token RS256 verification against Google's JWKS (`node:crypto`, no new dependency); per-university email-domain allow-list in `packages/db/catalog/email-domains.json`; 30-minute HMAC ticket. Proves control of a campus email address only - not enrolment, student status or student ID |

Pins: Node **26.15.1** (`.node-version`; engines `>=22.18.0 <27`), pnpm **12.30.1** (`packageManager`), PostgreSQL **17** (Compose/Render) / embedded 19 locally, Redis 7. Run `node -v` and `pnpm -v` before reporting a problem.

## Clean start (local machine, no Docker)

Requires Node 26, pnpm 12 and a local PostgreSQL (the bundled helper downloads none — it runs an embedded PostgreSQL 19 stored in `.local/pg`).

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env          # local-only example values; .env is git-ignored
pnpm local:pg                        # PostgreSQL 19 on 127.0.0.1:5432 (data in .local/pg)
pnpm db:migrate                      # 14 migrations
pnpm db:seed                         # idempotent academic catalog (safe to repeat)
pnpm dev                             # gateway :8080, web :3000, api :4000
```

Open **http://localhost:8080**. Leave `REDIS_URL` empty in `.env` locally: the API uses the in-process live-state adapter and `GET /api/health/ready` reports `checks.liveState.driver: "memory"`.

**To create a member account on your own machine** you also need a Google OAuth Web client ID in `.env` as `GOOGLE_CLIENT_ID=…apps.googleusercontent.com` with `http://localhost:8080` (and `http://127.0.0.1:3100` if you capture on that origin) added as an Authorized JavaScript origin (`docs/DEPLOYMENT.md` §3.6). Without it the app runs normally, guests can still join as one-time guests, and signup step 3 shows that student-email verification is unavailable. Copying a member account from another database is not supported - every member must verify; only the owner is provisioned out of band (`node tools/owner-cli.mjs provision`).

| URL                                      | Purpose                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------- |
| `http://localhost:8080`                  | The only browser origin: pages, `/api/*`, `/socket.io`                        |
| `http://localhost:8080/api/health/live`  | API liveness (process is answering)                                           |
| `http://localhost:8080/api/health/ready` | API readiness: PostgreSQL + live-state driver (`200` ready / `503` not ready) |
| `http://localhost:8080/__gateway/health` | Gateway + API + web probe (`200` ok / `503` degraded)                         |
| `http://localhost:8080/admin/login`      | Owner console (needs an owner provisioned first, see below)                   |

Stop PostgreSQL with `pnpm local:pg:stop`. Ports 3000, 3100, 4000 and 8080 must be free before builds or E2E runs.

## Clean start with Docker (release-like stack)

```sh
node tools/generate-secrets.mjs --release-env > .env.release   # local secrets, git-ignored
docker compose --env-file .env.release -f compose.release.yaml up -d --build
# open https://localhost:8443  (Caddy internal CA: accept the warning or trust the root)
docker compose --env-file .env.release -f compose.release.yaml ps
curl -k https://localhost:8443/__gateway/health
```

This starts four services: `caddy` (same-origin TLS proxy with WebSocket upgrades, the only published port), `app` (one non-root container running gateway + API + Next.js, applying migrations and the seed on boot), `postgres` (named volume `pgdata`) and `redis` (live state only). Details, image layout and volume boundaries: `docs/OPERATIONS.md` §1–2.

## Start on Render (from GitHub)

1. The code is already on GitHub at `muddydedd/get-connected`; to use a fork or a fresh repository, push a copy as in `docs/DEPLOYMENT.md` §2.
2. Render Dashboard → **New + → Blueprint** → pick the repository. Render reads `render.yaml` and offers one web service (`getconnected`, Docker, Singapore), one PostgreSQL (`getconnected-db`) and one Key Value (`getconnected-kv`), all on the **free** plan.
3. Apply. Render builds the `Dockerfile`; the container applies migrations, seeds the catalog, then starts the stack and answers the health check `/__gateway/health`.
4. Open the `https://getconnected-….onrender.com` URL shown by Render. `WEB_ORIGIN`, `NEXT_PUBLIC_APP_ORIGIN` and `APP_SECRET` need no manual copying — the first two are derived from Render's `RENDER_EXTERNAL_URL`, the secret is generated by Render.
5. Member signup additionally needs `GOOGLE_CLIENT_ID` (Render asks for it when applying the Blueprint) and that exact origin as an Authorized JavaScript origin on the Google OAuth client — `docs/DEPLOYMENT.md` §3.6. Until it is set, account creation is closed and the site runs for guests only.
6. Provision the owner out of band with `node tools/owner-cli.mjs provision <nickname#TAG>` and enrol the authenticator (step-by-step for the free plan in `docs/DEPLOYMENT.md` §3.3). Owner provisioning does not need Google.

Use the **Blueprint** flow, not **New + → Web Service**: a manual web service does not read `render.yaml`, so it starts without `DATABASE_URL` and fails with `The datasource.url property is required in your Prisma config file…`. To repair a service already created that way, see `docs/DEPLOYMENT.md` §3.7.

Render's free tier is for demos only: the web service sleeps after 15 idle minutes, free PostgreSQL **expires 30 days after creation** and has no backups, and free Key Value is memory-only. Read `docs/DEPLOYMENT.md` §3–4 before sharing a URL.

## Your first sessions (two and four people)

**Two-session Duo walkthrough** (two browser profiles, or a normal window plus a private window):

1. Both sessions open `http://localhost:8080`, choose **Sign up** and create a member account (nickname, password, date of birth, university/department, interests, hobbies). On step 3 each must verify their university student email with Google (a Google account on the chosen university's domain - e.g. `@iub.edu.bd` for IUB; needs `GOOGLE_CLIENT_ID`, `docs/DEPLOYMENT.md` §3.6); Continue stays blocked until verified. If you only want to look around without Google, one-time guests are possible from the sign-in page.
2. Both sign in, open **Rooms** and click **Duo**. If the socket is still connecting the row shows a busy state and joins as soon as the channel is ready.
3. Both are queued; when the pair matches, both move to the matchmaking screen and then into the same room.
4. Send a message: each message passes the multilingual moderation gate first; clean messages appear in order for both, blocked ones give the sender a private warning and a lifeline.
5. In the room open the game area and start **Ludo** (Duo seat is 2 players); or **Chess** (Duo). Closing a tab for up to 60 s (`ROOM_RECONNECT_GRACE_SECONDS`) keeps the seat warm; leaving ends the room for both.
6. Owner check: provision yourself (below), sign in at `/admin/login` with account ID + password + authenticator code, and watch the live overview update while both sessions are online.

**Four-session Squad walkthrough** (four browser profiles or four devices):

1. Create four member accounts (use distinct nicknames) and sign each in.
2. Each opens **Rooms** and clicks **Squad**; the room opens when all four are matched.
3. Chat with all four; check the typing indicator and the member count. Start a **Squad** Ludo game — four seats, turns advance per seat.
4. One session leaves: the other three see the room end (`room:ended`) and return to Rooms; a timeout (closed tab for longer than the reconnect grace) does the same.
5. Optional safety checks: report a message from the room (private receipt, peer is never told), block a member, and confirm the blocked member can no longer reach you.

**Owner provisioning and MFA** (local database):

```powershell
node tools/owner-cli.mjs provision nickname#TAG   # makes an existing active member the single owner
node tools/owner-cli.mjs status                   # owner account + MFA state, no secrets
node tools/owner-cli.mjs rotate nickname#TAG      # new authenticator secret + recovery codes
node tools/owner-cli.mjs recover nickname#TAG     # re-enrol with password + one recovery code
```

The CLI asks for the account password, prints the authenticator key once, asks for a current 6-digit code, then prints 10 single-use recovery codes once. The TOTP secret is AES-256-GCM encrypted with `APP_SECRET`; recovery codes are Argon2id hashes. Full runbook: `docs/OWNER-ADMIN.md`.

## Commands

| Command                                                               | Purpose                                                                                                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev` / `pnpm build` / `pnpm start`                              | Develop / production build / run built apps                                                                                                 |
| `pnpm format:check` · `pnpm lint` · `pnpm typecheck`                  | Static checks                                                                                                                               |
| `pnpm test`                                                           | Unit tests (contracts, db, api, web, gateway)                                                                                               |
| `pnpm test:integration`                                               | Integration tests; each file creates and drops its own PostgreSQL database                                                                  |
| `CI=1 pnpm test:e2e`                                                  | Playwright browser suite on the built gateway topology (needs Edge 159+ or `E2E_BROWSER_CHANNEL=chromium`)                                  |
| `pnpm smoke`                                                          | 6-check full-stack smoke of the built gateway + API + Next.js                                                                               |
| `pnpm release:verify`                                                 | Release artifact validation: built files, public asset allowlist, licences, no reference/harness paths, no leaked secrets in browser output |
| `pnpm verify:design` · `pnpm catalog:check`                           | Design-kit integrity · catalog drift check                                                                                                  |
| `pnpm domains:gen` · `pnpm domains:check`                             | Regenerate / drift-check the university student-email domain allow-list (`packages/db/catalog/email-domains.json`)                          |
| `pnpm stack:start`                                                    | Start the built stack as one process group (used by the container entrypoint)                                                               |
| `pnpm secrets:generate`                                               | Print a fresh `APP_SECRET` (see `docs/DEPLOYMENT.md` §5)                                                                                    |
| `pnpm exec node tools/isolated-db.mjs create --prefix e2e`            | Throw-away migrated + seeded database for E2E or drills (`drop <name>` afterwards)                                                          |
| `pnpm backup --out …` · `pnpm restore --in … --database-url …`        | Encrypted logical backup · guarded restore (see `docs/OPERATIONS.md` §6–7)                                                                  |
| `pnpm test:visual` · `pnpm compare:visual` · `pnpm test:visual:smoke` | 54-screen capture harness, supplied comparator, harness self-test                                                                           |
| `pnpm local:pg` · `pnpm local:pg:stop`                                | Bundled PostgreSQL helper (no Docker)                                                                                                       |
| `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:seed`               | Prisma client, migrations (`prisma migrate deploy`), idempotent catalog seed                                                                |
| `pnpm catalog:import` · `pnpm catalog:coverage`                       | Offline academic catalog refresh / coverage report                                                                                          |

### Browser tests

E2E and visual capture start the built apps themselves (`pnpm build` first). Use a throw-away database so the development data is untouched:

```powershell
$db = (node tools/isolated-db.mjs create --prefix e2e | Select-Object -Last 1) | ConvertFrom-Json
$env:DATABASE_URL = $db.url
$env:CI = '1'
pnpm test:e2e
node tools/isolated-db.mjs drop $db.name
Remove-Item Env:DATABASE_URL, Env:CI
```

For the visual capture, start the production-like stack through the gateway first (`pnpm stack:start` after `pnpm build`, gateway on `http://127.0.0.1:8080` unless `GATEWAY_PORT` or `PORT` says otherwise) or `pnpm dev`, then:

```sh
node tests/visual/capture.mjs --base-url http://127.0.0.1:8080 --registered --only 01 02 03
node design/qa/compare.cjs artifacts/actual 01 02 03
```

Method and measured status. Phase 24 release-bundle sweep: 43 EXACT / 8 DIFF / 3 SIZE across all 54 screens, 0 UNVERIFIED. After the owner-requested logo change (heart replaced by three typing dots), the same 54-screen sweep measures 2 EXACT (mobile 52, 53) / 49 DIFF / 3 SIZE, 0 UNVERIFIED — every measured header screen differs from the reference only at the logo mark, and the four dialog screens behind a blurred backdrop differ only by a sub-visible halo; details in `docs/UI-COVERAGE.md` and `artifacts/logo-sweep/visual-report.json`. Mandatory Google student-email verification (post-handoff) added the verification card on signup step 3 and rewrote the policy copy; re-capturing those screens from the rebuilt bundle gives 41 DIFF (321,713 px / 166,755 over 16 — the deliberate card in its verified fixture state, same 2160×1440), 28 SIZE unchanged (pixel-identical to the logo sweep), 29 SIZE 2160×2025 (+163 device px) and 30 SIZE 2160×1943 (+122 device px) from the rewritten policy copy; screens 40, 42, 43 and 44 are pixel-identical to the logo sweep and 02 differs by a sub-visible 26 px. The other 44 screens were not re-captured; `artifacts/verification-sweep/` holds the logs and report.

## Project layout

```
apps/        web · api · gateway
packages/    contracts · db (Prisma schema, 14 migrations, catalog sources, email-domain allow-list, seed)
tests/       integration · e2e · visual
tools/       local-pg, isolated-db, smoke, verify-release, backup/restore, owner-cli,
             measure-load, measure-perf, catalog tools, domain-list generator, ticket helper, generators
docker/      entrypoint.sh, preflight.mjs, start-stack.mjs, healthcheck.mjs, Caddyfile
docs/        ACCEPTANCE · OPERATIONS · DEPLOYMENT · ARCHITECTURE · CONTRACTS · POLICY · …
design/      READ-ONLY Minimal Retro v2 kit (never edited, never shipped)
phases/      the 24 phase prompts · helpers/ helper prompts · Guide.html prompt guide
Dockerfile · compose.yaml (dev: PostgreSQL + Redis) · compose.release.yaml (full TLS stack) · render.yaml
```

## Honest limits

- GitHub Actions CI runs green on the public repository (latest code run #13, commit `16d4b60`, all four jobs). The Render Blueprint from `render.yaml` was applied fresh after the old getconnected resources were deleted, and `getconnected` is Live at https://getconnected-mee4.onrender.com (migrations, seed, health checks 200, `liveState: redis`, runtime log free of warn/error lines after the startup cleanup; `docs/DEPLOYMENT.md` §3.7). This build machine has no Docker or Redis binary, so `docker build` here, the Compose stack and the Caddy TLS proxy have **not** been executed, and the go-live checklist in `docs/DEPLOYMENT.md` §6–7 (Google OAuth client + `GOOGLE_CLIENT_ID`, owner provisioning, backups, custom domain, alerts) is still open. What was executed is listed in `PROJECT_PROGRESS.md` (Phase 24 evidence) and `docs/ARCHITECTURE.md` §8.
- Known PARTIAL requirements: P01.05 / P10.04 / P11.02 / P14.04 (Docker/Redis runtime and feature-level Redis behaviour; the Render deployment runs with `liveState: redis` on Render Key Value) and P15.01 (no Report entry on member profiles). P24 deployment checks that need Compose/Caddy or the go-live checklist are recorded as PARTIAL in the ledger.
- Policy copy (Privacy Policy, Terms, Guidelines, Safety) is an engineering draft, not legal advice. `AGE_GROUP_MIXING_APPROVED=false` keeps members under 18 in their own matching pool; `SIGNUP_MIN_AGE_YEARS=16` is provisional. Public release waits on LB-01…LB-13 (Google Identity Services is now an unavoidable external dependency of member signup, LB-13).
- **Student-email verification limits:** the Google check proves control of a university email address on an allow-listed campus domain; it does **not** check enrolment, student status or student IDs, so an alumnus, staff member or anyone holding a campus Google account would pass. The allow-list is derived from university websites and currently has no domain for 18 of the 180 universities (their students cannot register until a domain is curated in `packages/db/catalog/email-domain-overrides.json`). No real Google OAuth client exists in this workspace, so live Google sign-in is UNVERIFIED until you finish `docs/DEPLOYMENT.md` §3.6; automated tests use a local mock key set and a stubbed Google script. Rotating `APP_SECRET` invalidates in-progress verification tickets; members simply verify again.
- `design/` artwork and fonts must have public-use rights confirmed before any public launch (LB-10, `docs/ASSET-PROVENANCE.md`). Font and icon licences ship in `apps/web/public/fonts/licenses/`.
