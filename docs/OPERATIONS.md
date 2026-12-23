# getconnected — operations runbook (Phase 24, P24.01 / P24.03)

How to run, watch, back up, restore and roll back getconnected. Deployment to Render and GitHub, secrets and the go-live checklist are in `docs/DEPLOYMENT.md`; the architecture and contract references are in `docs/ARCHITECTURE.md` and `docs/CONTRACTS.md`.

> **What has actually been executed** (2026-12-22 build session on Windows 11, Node 26.15.1, pnpm 12.30.1, PostgreSQL 19, no Docker, no Redis, no Git; updated 2026-12-23): clean local start, migrations, repeated seed, production build, full-stack smoke, release artifact validation, the 54-screen visual sweep, an encrypted backup → restore drill on throw-away databases, and the GitHub push + Linux GitHub Actions CI run #3 (commit `7910028`, all four jobs green — P24.02 PASS). **Not executed yet:** `docker build`, `docker compose`, Caddy TLS termination, a live Redis server and the Render deploy. Those steps were written from the contracts and checked statically; they are marked PARTIAL in `docs/ACCEPTANCE.md` and must be confirmed once on the target host (`docs/DEPLOYMENT.md` §7).

---

## 1. Runtime topology

```
                        public https origin (Render TLS, or Caddy in compose.release.yaml)
                                             |
                                  +----------v-----------+
                                  |  gateway             |   one port: PORT (Render), 10000 (compose), 8080 (default)
                                  |  apps/gateway        |   GET /__gateway/health
                                  +----+------------+----+
                       /api/*, /socket.io/*          everything else
                          (HTTP + WebSocket upgrade)
                              |                              |
                    +---------v---------+          +---------v---------+
                    |  API 127.0.0.1:4000|         | Next.js 127.0.0.1:3000
                    |  Express + Socket.IO|         |  next start (production)
                    +----+---------+----+          +-------------------+
                         |         |
              PostgreSQL |         | Redis (REDIS_URL)
              durable data          live state only (TTL keys, queues, rooms, games, rate limits)
```

- One container image (`Dockerfile`, `compose.release.yaml`) runs all three Node processes through `docker/start-stack.mjs`; they share the loopback interface, so the API and Next.js are never exposed directly.
- **The API is a long-running process with in-memory timers and WebSocket connections.** Never deploy it to a short-lived/serverless function runtime. Render's Docker web service, a VM or Compose are the supported shapes.
- Scaling beyond one instance requires **sticky sessions** for Socket.IO's HTTP long-polling handshake (or a websocket-only client transport), in addition to the Redis adapter. The client currently uses the default polling→upgrade transport, so multi-instance scale-out without session affinity is not supported. One instance with the Redis live-state driver is the tested design.
- PostgreSQL is the only durable store. Redis holds **only** ephemeral, TTL-bounded state (live-state contract, `docs/CONTRACTS.md` §5). The container needs no persistent disk.

### Ports and environment

| Variable                      | Compose release                                          | Render                             | Local `.env.example`    | Notes                                                                                                      |
| ----------------------------- | -------------------------------------------------------- | ---------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `PORT`                        | `10000`                                                  | set by Render (default 10000)      | —                       | Public gateway port when `GATEWAY_PORT` is unset (`apps/gateway/src/port.ts`). `GATEWAY_PORT` always wins. |
| `GATEWAY_PORT`                | —                                                        | —                                  | `8080`                  | Explicit override of the gateway port.                                                                     |
| `GATEWAY_HOST`                | `0.0.0.0`                                                | `0.0.0.0` (image default)          | —                       | Bind address of the gateway.                                                                               |
| `API_PORT` / `WEB_PORT`       | `4000` / `3000` (image defaults)                         | same                               | `4000` / `3000`         | Loopback upstream ports.                                                                                   |
| `API_INTERNAL_URL`            | `http://127.0.0.1:4000`                                  | same                               | same                    | Gateway → API target.                                                                                      |
| `WEB_ORIGIN`                  | `https://localhost:8443`                                 | derived from `RENDER_EXTERNAL_URL` | `http://localhost:8080` | The browser origin. Must be `https://` in production.                                                      |
| `NEXT_PUBLIC_APP_ORIGIN`      | same as `WEB_ORIGIN`                                     | derived from `RENDER_EXTERNAL_URL` | same                    | Second trusted origin; normally identical.                                                                 |
| `SOCKET_ALLOWED_ORIGINS`      | —                                                        | —                                  | —                       | Optional comma-separated extra Socket.IO origins.                                                          |
| `DATABASE_URL`                | `postgresql://getconnected:…@postgres:5432/getconnected` | from `getconnected-db`             | local                   | `pg` pool: max 10 connections, 2 s connect timeout, 30 s idle timeout (`packages/db/src/client.ts`).       |
| `REDIS_URL`                   | `redis://:…@redis:6379`                                  | from `getconnected-kv`             | local or empty          | Required when `NODE_ENV=production`; empty uses the in-process adapter (development only).                 |
| `APP_SECRET`                  | from `.env.release`                                      | generated by Render                | example value           | ≥ 32 chars; signs sessions, encrypts the owner TOTP secret.                                                |
| `NODE_ENV`                    | `production`                                             | `production`                       | `development`           | Production enables secure cookies and strict env validation.                                               |
| `LOG_LEVEL`                   | `info`                                                   | `info`                             | `info`                  | `fatal`…`silent`.                                                                                          |
| `RUN_MIGRATIONS` / `RUN_SEED` | `true` / `true`                                          | `true` / `true`                    | —                       | Entrypoint: `prisma migrate deploy` (retried) then the idempotent catalog seed.                            |

Rule choices (`AGE_GROUP_MIXING_APPROVED`, `RETENTION_SWEEP_SECONDS`, `SIGNUP_MIN_AGE_YEARS`, tuning values) are listed with defaults in `docs/ARCHITECTURE.md` §6.

---

## 2. Clean start

### 2.1 Release-like stack with Docker Compose (TLS proxy + Redis + PostgreSQL)

Files: `Dockerfile`, `docker/entrypoint.sh`, `docker/preflight.mjs`, `docker/start-stack.mjs`, `docker/healthcheck.mjs`, `docker/Caddyfile`, `compose.release.yaml`.

```sh
node tools/generate-secrets.mjs --release-env > .env.release    # APP_SECRET, POSTGRES_PASSWORD, REDIS_PASSWORD (git-ignored)
docker compose --env-file .env.release -f compose.release.yaml up -d --build
docker compose --env-file .env.release -f compose.release.yaml ps      # app and caddy become healthy/running
curl -k https://localhost:8443/__gateway/health                        # {"status":"ok",...}
curl -k https://localhost:8443/api/health/ready                        # status "ready", driver "redis"
```

- Open **https://localhost:8443**. Caddy uses its internal CA, so the browser warns until you trust Caddy's local root (`docker compose … exec caddy cat /data/caddy/pki/authorities/local/root.crt`).
- Tear down with `docker compose --env-file .env.release -f compose.release.yaml down` (add `-v` to delete the `pgdata`, `redisdata` and `caddy_*` volumes — destructive).
- For a real DNS name: set `GC_SITE_ADDRESS=social.example.edu` and `GC_TLS_MODE=you@example.edu` on the `caddy` service in `compose.release.yaml` (and `PUBLIC_ORIGIN=https://social.example.edu`) so Caddy obtains a public certificate automatically. The `tls` line in `docker/Caddyfile` documents the alternatives.
- Image details (`Dockerfile`): multi-stage build on `node:26-bookworm-slim`; pnpm 12.30.1 installed from npm at the pinned version (Node 26 no longer bundles Corepack); `pnpm install --frozen-lockfile` in a cached dependency layer; `pnpm db:generate && pnpm build`; runtime copies the built workspace without `design/`, `tests/`, `docs/`, `phases/`, `.env`, artifacts, `.git` (`.dockerignore`); runs as the unprivileged `node` user; container health check calls `docker/healthcheck.mjs` against `/__gateway/health`; `read_only: true` with tmpfs for `/tmp` and the Next.js image cache.
- **Persistent volume boundaries:** `pgdata` → `/var/lib/postgresql/data` is the only durable data; `redisdata` → `/data` is disposable; `caddy_data`/`caddy_config` hold the TLS key/certificate and are needed across restarts; the `app` container has no volume and no durable writes.

### 2.2 Local machine without Docker

```powershell
pnpm install --frozen-lockfile
Copy-Item .env.example .env
pnpm local:pg            # embedded PostgreSQL 19 in .local/pg on 127.0.0.1:5432
pnpm db:migrate
pnpm db:seed
pnpm dev                 # http://localhost:8080
```

No-Redis mode is for development and demos only; `NODE_ENV=production` refuses to start without `REDIS_URL`, an `https://` origin and non-example secrets (`packages/contracts/src/env.ts`).

### 2.3 Built stack without a dev server (single origin)

```powershell
pnpm build
pnpm smoke               # builds nothing; starts API + web + gateway on free loopback ports, 6 checks, stops them
pnpm release:verify      # static artifact validation of the build
```

`pnpm stack:start` runs the built API, Next.js and gateway as one process group with the environment you supply (`NODE_ENV`, `DATABASE_URL`, `REDIS_URL`, `APP_SECRET`, `WEB_ORIGIN`, `NEXT_PUBLIC_APP_ORIGIN`, `PORT`/`GATEWAY_PORT`). It is what the container entrypoint uses; on a workstation with `NODE_ENV=production` it needs a real Redis and an `https://` origin, otherwise run it with development values as `tools/smoke.mjs` does.

### 2.4 Academic data: migrations, repeatable seed, idempotent updates

- **Migration order** is the folder order in `packages/db/prisma/migrations` (applied by `pnpm db:migrate` = `prisma migrate deploy`; never edit or reorder an applied migration):

  | #   | Migration                                     | #   | Migration                                     |
  | --- | --------------------------------------------- | --- | --------------------------------------------- |
  | 1   | `20261218162550_phase_01_system_metadata`     | 8   | `20261221090000_phase_15_reporting`           |
  | 2   | `20261218230000_phase_02_domain_model`        | 9   | `20261221110628_phase_20_owner_admin`         |
  | 3   | `20261219000000_phase_03_catalog`             | 10  | `20261221120000_phase_16_messaging`           |
  | 4   | `20261219000100_phase_03_unicode_major_slugs` | 11  | `20261222100000_phase_21_metrics`             |
  | 5   | `20261219000200_phase_06_registration`        | 12  | `20261222110000_phase_22_deletion_support`    |
  | 6   | `20261219000300_phase_08_profile_settings`    | 13  | `20261222110100_phase_22_report_target_check` |
  | 7   | `20261219000400_phase_08_session_location`    |     |                                               |

- `pnpm db:seed` (`packages/db/prisma/seed.ts`) upserts the academic catalog by natural key and is safe to run on every boot; verified by running it twice in CI, then `pnpm catalog:check` (no drift).
- Refreshing the catalog from new source files: `docs/DATA-COVERAGE.md` §14 (`pnpm catalog:import`, `pnpm catalog:coverage`, `pnpm catalog:check`). The import reconciles by slug and never deletes user-linked rows.

---

## 3. Monitoring and health

| Probe         | URL                 | Healthy                                                                                                                     | Meaning                                                                                                                                                                                                |
| ------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gateway       | `/__gateway/health` | HTTP 200, `status: "ok"`, `checks.api.ok && checks.web.ok`                                                                  | Public entry point; probes API liveness and web `/` with a 2 s timeout. Returns 503 `degraded` when either upstream fails. **This is the Render health check path and the Docker HEALTHCHECK target.** |
| API liveness  | `/api/health/live`  | HTTP 200                                                                                                                    | Process is answering; no dependencies touched.                                                                                                                                                         |
| API readiness | `/api/health/ready` | HTTP 200, `status: "ready"`, `checks.database.ok`, `checks.liveState.ok`, `checks.liveState.driver` = `redis` in production | PostgreSQL ping (2 s timeout) and live-state ping. HTTP 503 `not_ready` when either fails. **A production deployment reporting `driver: "memory"` is misconfigured.**                                  |

- **Logs:** every process writes one-line JSON to stdout (info/debug) or stderr (warn/error): `level`, `time`, `service`, `msg`, plus safe fields. Request logs carry a request id; secrets, cookies, tokens, passwords and message bodies are never logged (integration tests assert rejected message text never reaches the API logs). Render captures stdout/stderr in the service's Logs tab; `docker compose logs -f app` locally.
- **Platform metrics:** watch Render's CPU, memory, response time and 5xx charts for the web service, and storage/connections for `getconnected-db` and `getconnected-kv`. The owner console (`/admin/login` → overview and analytics) shows live online counts, room waits and feedback; it is not a replacement for infrastructure monitoring.
- **There is no Prometheus/metrics scrape endpoint.** Alerts are configured on the platform using the probes and logs below.
- **PostgreSQL pooling:** each API process holds at most 10 pooled connections. One instance therefore uses ≤ 10; the free Render database allows 100 connections.

### Suggested alerts

| Alert                                  | Condition                                                                                  | First response                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Site down                              | `/__gateway/health` non-200 for 2 consecutive checks (or Render deploy health check fails) | Open the service logs; check whether the DB or Key Value is suspended/expired; check `app` or Render status.         |
| Readiness degraded                     | `/api/health/ready` returns 503 for 2 min                                                  | `checks.database.ok=false` → database unreachable/expired; `checks.liveState.ok=false` → Redis unreachable (see §8). |
| 5xx rate                               | > 2 % of requests or > 10 responses in 5 min                                               | Search logs for `error`/`fatal`; recent deploy? roll back (§9).                                                      |
| Memory / restarts                      | Instance restarts more than twice in an hour                                               | Look for `graceful shutdown timed out`; check the last deploy.                                                       |
| Redis connection errors                | Repeated `redis adapter connection error` or `live state` warnings                         | Key Value instance down, password rotated without env update, or memory limit reached.                               |
| Retention failures                     | `retention` errors in logs                                                                 | Database connectivity; retention is best-effort and re-runs every interval.                                          |
| Certificate expiry (self-hosted Caddy) | < 14 days to expiry                                                                        | Caddy renews automatically; check port 80/443 reachability and DNS.                                                  |
| Storage                                | Database storage > 80 % or free Key Value memory near limit                                | Free Render Postgres expires at 30 days regardless; upgrade or archive.                                              |

---

## 4. Logs, retention jobs and account deletion

- **Log retention:** this repository does not ship logs anywhere. Render keeps service logs according to the workspace plan (Hobby: short rolling window; paid plans allow log streams). Shipping logs to an external store, access control and the proposed 30-day retention are owner decisions (LB-09). Do not paste logs containing request bodies into tickets.
- **Automatic retention sweep:** the API process runs `createRetentionService` every `RETENTION_SWEEP_SECONDS` (default 21600 s = 6 h; `0` disables). One bounded pass removes expired sessions and recovery artifacts, old notifications, closed safety records, raw analytics rows, expired invitations and similar entries as specified in `docs/DATA-RETENTION.md` §4. It is started at boot after migrations and stopped gracefully on SIGTERM.
  - On a sleeping free Render instance the sweep only runs while the instance is awake; use an always-on plan for dependable retention timing.
  - Account deletion (`DELETE /api/account`, confirmed with the password) is immediate for the account and revokes its sockets. Backups taken before deletion keep the deleted rows until they expire — LB-08.
- **Scheduler ownership:** invitations and retention run inside the API process, so run exactly one API replica until sweeper leadership is added (a second replica would run its own sweeps; they are idempotent, but not coordinated).

---

## 5. Owner provisioning and MFA

The owner cannot be created through any public route. Use the out-of-band CLI against the database with the deployment's `APP_SECRET`:

```sh
node tools/owner-cli.mjs provision <nickname#TAG>   # existing active member becomes the single owner
node tools/owner-cli.mjs status                     # account + MFA state, never secrets
node tools/owner-cli.mjs rotate <nickname#TAG>      # new TOTP secret + 10 new recovery codes
node tools/owner-cli.mjs recover <nickname#TAG>     # password + one unused recovery code → re-enrol
```

- Commands in this workspace assume the root `.env`; for another database export `DATABASE_URL` and `APP_SECRET` in the shell (they win over `.env`). On Render: see `docs/DEPLOYMENT.md` §3.3 (Shell tab on paid instances, or the External Database URL on free instances).
- MFA enrolment happens inside `provision`/`rotate`/`recover`: the CLI prints the authenticator key **once**, asks for a current 6-digit code to confirm, then prints 10 single-use recovery codes **once**. Store recovery codes offline, separate from the password.
- The owner signs in at `/admin/login` with account ID, password and TOTP (or one recovery code). High-impact actions ask for a fresh code. The owner session is a separate 30-minute `gc_admin` cookie; ordinary member recovery flows refuse the owner account.
- Full policy and edge cases: `docs/OWNER-ADMIN.md`.

---

## 6. Encrypted backups

`tools/backup.mjs` writes a complete **logical backup** of every public table (45 tables including `_prisma_migrations`) without needing `pg_dump`:

```sh
BACKUP_PASSPHRASE='<long passphrase from your secret store>' \
  node tools/backup.mjs --out backups/getconnected-$(date +%F).gcbak
# → {"out":"…","tables":45,"rows":…,"plaintextBytes":…,"encryptedBytes":…,"encryption":"aes-256-gcm/scrypt"}
```

- **Format:** line 1 `getconnected-backup-v1`, line 2 base64(`salt[16] || iv[12] || authTag[16] || ciphertext`). Key = scrypt (N=16384, r=8, p=1, 32 bytes); cipher AES-256-GCM with AAD `getconnected-backup-v1`. A wrong passphrase or a modified byte fails authentication; nothing is restored.
- **Contents are sensitive** (password hashes, private messages, reports): the file is encrypted, the passphrase must live in a secret manager separately from the file, and both must be off the database host. The script prints no secret material.
- **Passphrase environment variable:** `BACKUP_PASSPHRASE` (or `GCBAK_PASSPHRASE`; `--passphrase-env NAME` selects another name). Minimum 12 characters; use ≥ 32 random characters in production. Losing the passphrase makes the backup unrecoverable.
- **Default source:** `DATABASE_URL` from the environment or `.env`; override with `--database-url` (Render: the **External** Database URL from the database's Connect panel, which includes `?sslmode=require`).
- **Schedule suggestion:** daily on an operator machine or CI cron outside the database host, e.g. `0 3 * * *`; keep 7 daily + 4 weekly copies off-site. Render's paid PostgreSQL plans add platform backups / point-in-time recovery; free databases have **no backups** and expire after 30 days.
- **Restore rules and privacy:** backups keep deleted accounts/messages until they expire (LB-08). Record the backup date in the privacy notice when one is adopted.
- Keep backups out of the repository: `backups/`, `*.gcbak` are not committed (store them in your own encrypted storage; add `backups/` and `*.gcbak` to `.gitignore` if you create them in-tree).

## 7. Restore drill (executed) and production restore

**Restore script:** `tools/restore.mjs` restores a backup into a database whose schema is already migrated (same release). It refuses by design:

- without an explicit `--database-url`;
- when the target database name equals the database named in `.env` (`DATABASE_URL`) — the working database cannot be overwritten by accident;
- when the target has no `_prisma_migrations` table (run migrations first);
- when the target already contains rows, unless `--replace` is given (which truncates the backed-up tables inside the transaction);
- when any table's restored row count differs from the backup manifest (transaction rolls back).

Rows are inserted parents-first (foreign keys from `information_schema`), JSON/JSONB values are sent as JSON text, serial sequences are reset to the restored maximum, and the whole restore is one transaction.

**Drill performed on 2026-12-22** (isolated databases, development database untouched):

```powershell
$src = (node tools/isolated-db.mjs create --prefix drill | Select-Object -Last 1) | ConvertFrom-Json
$dst = (node tools/isolated-db.mjs create --prefix drill --no-seed | Select-Object -Last 1) | ConvertFrom-Json
$env:BACKUP_PASSPHRASE = '<drill passphrase>'
node tools/backup.mjs --out artifacts/tmp/backup-drill.gcbak --database-url $src.url
node tools/restore.mjs --in artifacts/tmp/backup-drill.gcbak --database-url $dst.url --replace
node tools/isolated-db.mjs drop $src.name
node tools/isolated-db.mjs drop $dst.name
Remove-Item Env:BACKUP_PASSPHRASE, artifacts/tmp/backup-drill.gcbak
```

Observed: backup `45` tables / `333` rows (132 784 encrypted bytes); restore `45` tables / `333` rows, `replacedExistingRows: 13` (the seed rows created by `isolated-db create`), row counts verified against the manifest for every table, exit 0. Negative checks: wrong passphrase → exit 1 (`decryption failed`); target with rows and no `--replace` → exit 1; `--database-url` naming the `.env` database → exit 1 (`refusing to restore into "getconnected"`). The backup file was deleted after the drill.

**Production restore procedure** (never over the live database):

1. Create a new PostgreSQL instance/database (same major version or newer) and restrict access to the operator.
2. Apply the matching release's migrations: `DATABASE_URL=<new> pnpm db:migrate` (use `node tools/isolated-db.mjs create --no-seed` only on the local server).
3. Restore: `BACKUP_PASSPHRASE='…' node tools/restore.mjs --in <file> --database-url <new url>`. The script verifies row counts; exit code must be 0.
4. Point the service at the new database (Render: update `DATABASE_URL` / promote the new instance), redeploy or restart, then confirm `/api/health/ready` is `ready`, run the release smoke checks (§10) and sign in with a test member.
5. Keep the old database read-only until sign-off, then delete it according to the retention policy.

---

## 8. Redis failure behaviour, lost ephemeral rooms, session recovery

What lives where (`docs/DATA-RETENTION.md` §1, `docs/CONTRACTS.md` §5): PostgreSQL holds accounts, sessions, catalog, friendships, DMs, notifications, reports, moderation records, owner data, analytics rollups. Redis (or the development memory adapter) holds only TTL-bounded live state: guest identities, presence leases, matchmaking queues and reservations, open rooms and their chat buffers, live game state, typing indicators, rate-limit counters, login/socket tickets, invitations, penalty windows.

**When Redis is unreachable while the process runs**

- `GET /api/health/ready` returns HTTP 503 with `checks.liveState.ok=false`, `reason: "live state unreachable"`; `/__gateway/health` still probes only the API process and web `/`, so it can stay `ok` — alert on readiness too.
- Actions that need live state fail cleanly (typed error / refusal) rather than falling back to memory: matchmaking `queue:join`, room and game events, guest sign-in, rate-limited actions. Read-only durable pages (catalog, public pages, profiles, DMs, notifications) continue as long as the database is reachable.
- Socket.IO's Redis adapter logs `redis adapter connection error` and keeps retrying; presence heartbeats cannot renew leases, so after the presence grace period other users see those members offline and open rooms can end with a timeout.
- ioredis is configured with lazy reconnect, no offline queue and `maxRetriesPerRequest: 1`, so callers fail fast instead of hanging on a dead Redis.

**When Redis restarts or is wiped (memory-only free Key Value, crash, eviction)**

- **No durable data is lost.** Accounts, sessions, friendships, DMs, notifications, reports and catalog are in PostgreSQL.
- **Lost ephemeral state:** every matchmaking queue entry and reservation, open stranger/friend rooms and their in-memory chat buffers, typing indicators, live game boards, guest identities (`gc:guest:session:*` — a one-time guest must start again from the landing page), penalty/rate-limit windows and pending login/socket tickets. Nothing tries to reconstruct a lost room.
- **What users see:** sockets reconnect (the client reconnects with backoff and re-syncs presence); a member whose room vanished gets "room ended / no room" on the next sync or send and returns to Rooms to search again. Members keep their sign-in because sessions are database rows with secure cookies; if a session was revoked or expired meanwhile, the socket receives `session:revoked` and the app returns to sign-in.
- **Guest blocks** are held in live state in this version (P10.04 partial), so a guest's browser block is forgotten when Redis is wiped.
- **After Redis returns:** presence leases are re-created by connected sockets' heartbeats, matchmaking resumes on the next tick, and the readiness probe turns `ready` with `driver: "redis"`. No manual action is needed.

**Session recovery checklist for operators:** confirm `/api/health/ready` is `ready` with `driver: "redis"`; ask affected users to refresh once (reconnect + presence sync); users in a lost room choose Duo/Squad again; verify sign-in still works (DB sessions survive); if sign-in fails for everyone, check whether `APP_SECRET` was changed (§5 of `docs/DEPLOYMENT.md`).

---

## 9. Release, rollback and migration compatibility

- **Release smoke tests:** before exposing a release run `pnpm build && pnpm release:verify && pnpm smoke` and, for UI changes, the browser suites. After deploying, run the public checks in §10.
- **Rollback (Render):** the web service's **Deploys** tab keeps previous deploys; choose **Rollback** on the last good one. `APP_SECRET` stays the same (a Render-generated value), so sessions and the owner TOTP secret remain valid.
- **Rollback (Compose / VM):** the image is tagged `getconnected:release` by `compose.release.yaml`; tag each release explicitly (`docker tag getconnected:release getconnected:release-2026-12-22`) before updating, then start the previous tag with the same env and volumes.
- **Migration compatibility:** migrations are forward-only and applied at container start. Keep changes expand/contract:
  1. expand (nullable columns, new tables, new indexes) — deploy;
  2. deploy code that writes both shapes;
  3. contract (drop old columns) only after the previous release can no longer be rolled back to.
     A release whose migration is additive is safe to roll back by redeploying the previous image. A destructive migration is not: roll back with a fresh database restored from backup (§7), not by reverting code alone.
- **Config rollback:** if a deploy fails its health check (`/__gateway/health`), Render keeps the previous live deploy; fix env vars (most failures here are `DATABASE_URL`/`REDIS_URL` wiring, an `http://` origin or a missing `APP_SECRET`) and redeploy.
- **Data rollback:** for accidental data loss use the latest encrypted backup (§6–7). Never "fix" production by editing migrations that were already applied.

## 10. Post-deploy verification (any host)

```sh
BASE=https://<host>
curl -fsS $BASE/__gateway/health            # {"status":"ok",...,"checks":{"api":{"ok":true},"web":{"ok":true}}}
curl -fsS $BASE/api/health/ready            # {"status":"ready",...,"checks":{"liveState":{"ok":true,"driver":"redis"}}}
curl -fsS -o /dev/null -w '%{http_code}\n' $BASE/       # 200
curl -sS -o /dev/null -w '%{http_code}\n' $BASE/api/nope # 404 JSON envelope {"error":{"code":"NOT_FOUND",...}}
curl -sS -o /dev/null -w '%{http_code}\n' $BASE/lab      # 404 (dev-only lab is not served in production)
```

Then in a browser: create a member, open Rooms → Duo from two sessions and exchange one message; sign in at `/admin/login` with the owner and confirm the overview loads. If the `liveState.driver` is not `redis`, stop: production configuration is wrong.

---

## 11. Troubleshooting

| Symptom                                                                                                                     | Likely cause                                                                                                                                       | Fix                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid environment configuration: …` on start                                                                             | Missing/short `APP_SECRET`; no `REDIS_URL` in production; `WEB_ORIGIN` not `https://`; example DB password                                         | Provide real values (`docs/DEPLOYMENT.md` §5). The message lists variable names only.                                                                                                                                                                                                                          |
| `[entrypoint] missing required environment variable(s): …` on start                                                         | The container has no `DATABASE_URL` / `APP_SECRET` (or, in production, no `REDIS_URL` or https origin)                                             | `docker/preflight.mjs` stops before migrations. Add the named variables to the service environment; on Render a manual Web Service does not read `render.yaml` (§3.7).                                                                                                                                         |
| `The datasource.url property is required in your Prisma config file` during container start                                 | `DATABASE_URL` is not in the container environment (the Prisma config file itself is fine)                                                         | Wire `DATABASE_URL` (and `REDIS_URL`); on Render apply the Blueprint or follow `docs/DEPLOYMENT.md` §3.7. Newer images print the preflight message above instead.                                                                                                                                              |
| `[entrypoint] database not ready for migrations; retry N/10 in 3s` repeating with the Prisma `datasource.url` error above   | The retry loop treats a missing `DATABASE_URL` as a slow database; each attempt fails in about 9 s                                                 | Same cause as the row above - read the first error line, not "database not ready"; current images stop at the preflight message before the loop starts.                                                                                                                                                        |
| `[entrypoint] catalog seed failed after 5 attempts` with `expired transaction … timeout for this transaction was 5000 ms`   | Seed transaction exceeded Prisma's 5 s default on a slow managed database (commits before `83f324d`)                                               | Deploy current `main` (`SEED_TRANSACTION_OPTIONS` = 180 s in `packages/db/src/seed.ts`). The failed transaction rolled back; the seed is idempotent.                                                                                                                                                           |
| `Error: Cannot find module '/app/tools/start-stack.mjs'` right after `[entrypoint] catalog seed complete`                   | Old `docker/entrypoint.sh` launched the wrong path (commits before `e3a0f86`)                                                                      | Deploy current `main` (`exec node docker/start-stack.mjs`).                                                                                                                                                                                                                                                    |
| `web upstream error` … `ECONNREFUSED` for `/` or `matchmaking cycle failed` … `Stream is not writeable` logged once at boot | Gateway opened the public port while Next.js was still booting, or the first matchmaking sweep ran before the Redis live-state socket was writable | Deploy current `main`: `docker/start-stack.mjs` starts the gateway only after API and web answer on loopback, `apps/api/src/server.ts` waits up to 8 s for the Redis ping, and the gateway child runs with `--disable-warning=DEP0060` to silence the one-line `util._extend` notice from `http-proxy@1.18.1`. |
| `ERR_PNPM_IGNORED_BUILDS` at image build                                                                                    | Old commit whose `allowBuilds` listed only the Windows `@embedded-postgres` binary                                                                 | Deploy current `main` (all eight `@embedded-postgres/*` platform packages are allow-listed).                                                                                                                                                                                                                   |
| `/api/health/ready` 503, `driver: "memory"` in production                                                                   | `REDIS_URL` not wired                                                                                                                              | Attach Key Value / Redis and set `REDIS_URL`; restart.                                                                                                                                                                                                                                                         |
| Login or POST works in curl but returns `403 FORBIDDEN` "origin is not allowed" in a browser                                | Browser origin differs from `WEB_ORIGIN` / `NEXT_PUBLIC_APP_ORIGIN` (custom domain, `www`, port)                                                   | Set both to the exact browser origin; on Render they follow `RENDER_EXTERNAL_URL` unless overridden.                                                                                                                                                                                                           |
| Socket.IO fails the handshake with 400/403                                                                                  | Origin not allowlisted                                                                                                                             | Same as above; or add the origin to `SOCKET_ALLOWED_ORIGINS`.                                                                                                                                                                                                                                                  |
| WebSocket upgrades fail with 502 behind a proxy                                                                             | Proxy not forwarding `Upgrade`/`Connection` headers                                                                                                | Caddy and Render do this automatically; a custom nginx needs `proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`.                                                                                                                                         |
| Cookies not stored after sign-in on a real domain                                                                           | `WEB_ORIGIN` is `https://` but the site is opened over plain `http://` (production cookies are `Secure`)                                           | Serve everything through HTTPS only.                                                                                                                                                                                                                                                                           |
| First request after idle takes ~1 minute on Render                                                                          | Free instance slept after 15 idle minutes                                                                                                          | Expected on the free plan; upgrade for always-on. Live rooms may end with `timeout` — see §8.                                                                                                                                                                                                                  |
| Render database unreachable / gone after ~30 days                                                                           | Free PostgreSQL expired (14-day upgrade grace)                                                                                                     | Upgrade before expiry or create a new database and restore the latest backup (§7).                                                                                                                                                                                                                             |
| Port already in use locally (3000/3100/4000/8080)                                                                           | A previous dev/E2E process is still running                                                                                                        | Stop it (`Get-NetTCPConnection -State Listen -LocalPort 8080,3000,4000,3100`) before running builds or E2E.                                                                                                                                                                                                    |
| `E2E`/integration test failures about `getconnected_test_*` or DB                                                           | Stale throw-away databases or a long-running server reusing ports                                                                                  | Drop leftovers with `node tools/isolated-db.mjs drop <name>`; set `CI=1` so Playwright does not reuse existing servers.                                                                                                                                                                                        |
| Visual capture fails: "browser channel msedge not found"                                                                    | Microsoft Edge missing                                                                                                                             | Install Edge 159+, or run with `--channel chromium` after `pnpm exec playwright install chromium` (results can differ by anti-aliasing; record the channel).                                                                                                                                                   |
| `pnpm smoke` fails at readiness                                                                                             | `DATABASE_URL` in `.env` points at a stopped PostgreSQL                                                                                            | `pnpm local:pg` (or Compose PostgreSQL), then retry.                                                                                                                                                                                                                                                           |
| Docker build runs out of memory on a small builder                                                                          | Next.js build needs headroom                                                                                                                       | Build on the host with ≥ 2 GB free, or let Render build it.                                                                                                                                                                                                                                                    |
| Backup restore says `target schema is not migrated`                                                                         | Target database never had migrations                                                                                                               | `DATABASE_URL=<target> pnpm db:migrate`, then restore.                                                                                                                                                                                                                                                         |
| Restore says `target already holds N row(s)`                                                                                | Target already has data (seed/prior restore)                                                                                                       | Pass `--replace` if overwriting is intended, or use a fresh database.                                                                                                                                                                                                                                          |
| Owner TOTP codes rejected after changing `APP_SECRET`                                                                       | Stored TOTP secret is encrypted with the old `APP_SECRET`                                                                                          | Run `node tools/owner-cli.mjs recover <nickname#TAG>` with a recovery code to re-enrol.                                                                                                                                                                                                                        |

---

## 12. Contacts and ownership (to be completed before go-live)

This repository defines no real people. Before a public launch the owner must record, outside source control if preferred: operations contact (name, channel, hours), on-call/backup responder, security contact, privacy/data-subject contact (LB-07), safeguarding escalation contact (LB-04), hosting/billing owner, and certificate/DNS owner. The go-live checklist in `docs/DEPLOYMENT.md` §6 repeats these as checkboxes.
