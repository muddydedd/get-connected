# getconnected — deployment to GitHub and Render (Phase 24, P24.02 / P24.05)

This guide covers the repository, CI, Render blueprint, secrets, owner provisioning and the staging/production go-live checklist. Operator procedures (logs, backups, restore drill, rollback, Redis failure behaviour) are in `docs/OPERATIONS.md`.

> **GitHub is done; Render is not.** The public repository [github.com/muddydedd/get-connected](https://github.com/muddydedd/get-connected) exists and its GitHub Actions CI is green (run #3 on commit `7910028`, all four jobs). The build machine still has no Render account and no Docker, so the Render services and the container image have not been created or built here. Everything below is prepared and statically checked; follow §7 to confirm it on the real host. No purchase, external publication, production data change or real owner assignment is performed without the owner's explicit action.

> **Post-handoff owner feature - Google student-email verification.** Member signup now requires a Google OAuth 2.0 **Web application** client ID (`GOOGLE_CLIENT_ID`) and the matching Authorized JavaScript origin for your public URL; §3.6 walks through it. Without the variable the site still runs (guests can browse and join as guests) but account creation is closed: the signup card says verification is unavailable and `POST /api/auth/google` answers `503 GOOGLE_NOT_CONFIGURED`. Only a client ID is needed - there is no client secret and no redirect URI. No real Google client was configured in the build workspace, so live Google sign-in was not exercised there (`tests/integration/student-verification.test.ts` and the E2E signup spec use a local mock key set / stubbed script).

---

## 1. What gets deployed

```
GitHub repository (main branch)
   │  push / pull request ──► GitHub Actions ci.yml (install, static, unit, integration, build, smoke, artifact validation)
   │
   └─ Render Blueprint (render.yaml)
         ├─ getconnected       Docker web service, free plan, singapore
         │     container = gateway (public PORT) + API + Next.js, built from Dockerfile
         │     health check: /__gateway/health
         ├─ getconnected-db    Render PostgreSQL 17, free plan, singapore
         └─ getconnected-kv    Render Key Value (Redis-compatible), free plan, singapore
```

Environment wiring in `render.yaml`:

| Variable                               | Source                             | Notes                                                                                                                                                          |
| -------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                             | `production`                       | Secure cookies, strict env validation, Redis required.                                                                                                         |
| `PORT`                                 | Render (default 10000)             | Gateway listens here when `GATEWAY_PORT` is unset.                                                                                                             |
| `DATABASE_URL`                         | `fromDatabase: getconnected-db`    | Internal connection string.                                                                                                                                    |
| `REDIS_URL`                            | `fromService: getconnected-kv`     | `redis://…` internal URL.                                                                                                                                      |
| `APP_SECRET`                           | `generateValue: true`              | Render generates a 256-bit random secret.                                                                                                                      |
| `WEB_ORIGIN`, `NEXT_PUBLIC_APP_ORIGIN` | derived from `RENDER_EXTERNAL_URL` | No manual copy as long as you use the `onrender.com` URL (see §3.2 for a custom domain).                                                                       |
| `LOG_LEVEL`                            | `info`                             |                                                                                                                                                                |
| `AGE_GROUP_MIXING_APPROVED`            | `false`                            | Owner policy decision LB-02; leave false unless explicitly approved.                                                                                           |
| `RETENTION_SWEEP_SECONDS`              | `21600`                            | 6-hourly retention sweep.                                                                                                                                      |
| `RUN_MIGRATIONS` / `RUN_SEED`          | `true` / `true`                    | Entrypoint applies migrations (retried) and the idempotent catalog seed before starting.                                                                       |
| `GOOGLE_CLIENT_ID`                     | `sync: false` (manual, public)     | Google OAuth 2.0 Web client ID for student-email verification (§3.6). Not a secret. Blank = member signup closed (`GOOGLE_NOT_CONFIGURED`), guests unaffected. |

On first boot the container runs `prisma migrate deploy` (14 migrations) and the catalog seed, then starts API + Next.js + gateway (`docker/entrypoint.sh` → `tools/start-stack.mjs`). Render waits for `/__gateway/health` to return 200 before routing traffic. Compose (`compose.release.yaml`) passes `GOOGLE_CLIENT_ID: ${GOOGLE_CLIENT_ID:-}` from `.env.release` into the `app` service; leave it empty there to keep signup closed.

## 2. Put the project on GitHub

**Done (2026-12-23):** the project is public at [github.com/muddydedd/get-connected](https://github.com/muddydedd/get-connected) on `main` — initial commit `b97c681`, CI fixes `3f5e4ca` and `7910028`. The build workspace itself was not a git checkout; a clean copy was pushed with GitHub Desktop's bundled git. To push a fresh copy or a fork, run on your machine with Git installed:

```sh
cd getconnected
git init -b main
git add .
git status                 # confirm .env, .env.release, node_modules, .next, dist, artifacts/tmp, .local, backups and *.gcbak are NOT staged
git commit -m "getconnected: Minimal Retro v2 university social platform"
git remote add origin https://github.com/<your-account>/<your-repo>.git
git push -u origin main
```

- `.gitignore` excludes `.env*` (except `.env.example`), `node_modules/`, `dist/`, `.next/`, `packages/db/src/generated/` (regenerated by `pnpm db:generate` / `pnpm build` in CI), `.local/`, `artifacts/tmp/`, test output, `backups/`, `*.gcbak` and `.env.release`.
- `.gitattributes` stores every text file with LF line endings whatever your Git `core.autocrlf` setting is, so `docker/entrypoint.sh` stays runnable by `bash` in the Linux container when you commit from Windows. Do not delete it.
- `design/` (≈ 22 MB, 137 files) is committed on purpose: it is the read-only reference kit used by `pnpm verify:design`, the comparator and CI. It is never shipped to browsers and is excluded from the Docker image by `.dockerignore`.
- Private repository is fine; Render can connect to private GitHub repositories.
- If you prefer a fresh repository, create it empty on GitHub (no README/licence) so the first push is not rejected.

### 2.1 Continuous integration (`.github/workflows/ci.yml`)

Every push to `main` and every pull request runs on `ubuntu-latest`:

| Job           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `static`      | `pnpm install --frozen-lockfile`, `pnpm db:generate`, `pnpm format:check`, `pnpm lint`, build `@getconnected/contracts` + `@getconnected/db`, then `pnpm typecheck` (Node from `.node-version`, pnpm 12.30.1)                                                                                                                                                                                                                       |
| `test`        | `pnpm db:generate`, build `@getconnected/contracts` + `@getconnected/db`, then `pnpm test` — unit suites: contracts, db, api, web, gateway. A PostgreSQL 17 service supplies `DATABASE_URL` because the API readiness tests open a real connection                                                                                                                                                                                  |
| `integration` | PostgreSQL 17 + Redis 7 service containers; build contracts + db + API + gateway (the suites launch the built `dist/server.js` processes); `pnpm db:migrate` on a fresh database; `pnpm db:seed` twice (idempotency); `pnpm catalog:check`; `pnpm domains:check` (generated email-domain allow-list drift check); `pnpm test:integration` (each file creates and drops its own database)                                            |
| `release`     | `pnpm build`; migrate + seed; `pnpm smoke` (gateway + API + Next.js production server); `pnpm verify:design`; `pnpm catalog:check`; `pnpm domains:check`; `pnpm test:visual:smoke` (captures screen 01 in the runner's system Google Chrome through `VISUAL_BROWSER_CHANNEL=chrome` and runs the comparator probe — a pipeline check only, never a pixel-fidelity claim); `pnpm release:verify`; production-environment unit checks |

CI uses its own fixture values (`ci_only_password`, `ci-only-app-secret-…`); no repository secrets are required. The workflow **has run on GitHub**: run #3 (2026-12-23) on commit `7910028` passed all four jobs on `ubuntu-latest` — 1,148 unit tests, 257 integration tests in 20 files, production build, smoke 6/6, visual harness self-test in system Google Chrome, `release:verify` 8/8, production env contract 13 tests (see `PROJECT_PROGRESS.md`, Phase 24 evidence row 18). The first two runs failed and were fixed before it: Linux install requires every `@embedded-postgres/*` platform package in `pnpm-workspace.yaml` `allowBuilds` (only the Windows binary was listed, so `ERR_PNPM_IGNORED_BUILDS` stopped Linux installs — the Dockerfile build runs the same `pnpm install --frozen-lockfile`), and the jobs must build the workspace libraries (`@getconnected/contracts`, `@getconnected/db`, plus API + gateway for integration) before their `dist` output is resolved. The Playwright E2E and 54-screen visual capture are not in CI because the references were rendered with Microsoft Edge 159 on Windows; run them locally before a release (`README.md` → Browser tests, `docs/OPERATIONS.md` §10).

To require CI before merging: GitHub → Settings → Branches → add a branch protection rule for `main` with the four checks required.

## 3. Deploy on Render (Blueprint)

> **Create the service from the Blueprint, not with New + → Web Service.** A manually created Web Service does not read `render.yaml`: it starts without `DATABASE_URL` / `REDIS_URL`, and the container stops with Prisma's `The datasource.url property is required in your Prisma config file…`. If you already created one that way (for example a service named `get-connected`), see §3.7.

### 3.1 Steps

1. Sign in to Render and choose **New + → Blueprint**.
2. Connect the GitHub repository and select the branch (`main`). Render shows the resources in `render.yaml`: `getconnected` (Web Service, Docker, Free, Singapore), `getconnected-kv` (Key Value, Free, Singapore, internal only) and `getconnected-db` (PostgreSQL 17, Free, Singapore, internal only).
3. Click **Apply**. Nothing is paid; all three resources use the free plan. Change `plan: free` in `render.yaml` before applying if you want an always-on paid instance.
4. Render builds the `Dockerfile` in the cloud. The first build compiles the Next.js app; expect several minutes on free build capacity. Watch **Logs** for `[entrypoint] migrations applied`, `catalog seed complete`, `gateway listening`, `api listening`.
5. When the deploy reports **Live**, open the service URL shown at the top of the dashboard: `https://getconnected-<suffix>.onrender.com` (Render serves valid TLS and forwards WebSockets to the container automatically).
6. Confirm from any machine:

   ```sh
   BASE=https://getconnected-<suffix>.onrender.com
   curl -fsS $BASE/__gateway/health     # status "ok"
   curl -fsS $BASE/api/health/ready     # status "ready", checks.liveState.driver "redis"
   curl -fsS -o /dev/null -w '%{http_code}\n' $BASE/       # 200
   curl -sS -o /dev/null -w '%{http_code}\n' $BASE/lab     # 404
   ```

7. Register a member in the browser, then provision the owner (§3.3) and sign in at `/admin/login`.

### 3.2 Custom domain and origins

If you attach a custom domain (Render service → Settings → Custom Domains, e.g. `social.example.edu` with a CNAME to the Render hostname), add these environment variables to the `getconnected` service and redeploy:

- `WEB_ORIGIN=https://social.example.edu`
- `NEXT_PUBLIC_APP_ORIGIN=https://social.example.edu`

Otherwise browsers send an origin that does not match, and sign-in, Socket.IO and other state-changing calls are refused with `403` by design. Keep the `onrender.com` hostname working too or redirect it; the app trusts exactly the origins in those two variables (plus the loopback proxy header, which never applies to remote clients). Render manages the TLS certificate for custom domains; do not set `http://` origins in production.

### 3.3 Provision the owner and enrol MFA

The owner is created only out of band (`docs/OWNER-ADMIN.md`). Two ways with Render:

- **Render Shell (Shell tab; available on paid instance types):** open the Shell for `getconnected`, then run `node tools/owner-cli.mjs provision <nickname#TAG>`. The shell already has `DATABASE_URL` and `APP_SECRET` from the service environment.
- **Free plan (no Shell): use the External Database URL.**
  1. In the `getconnected-db` dashboard open **Connect → External Database URL** (it includes `?sslmode=require`).
  2. The database is internal-only by blueprint (`ipAllowList: []`). Temporarily add your current IP under the database's **Access Control** settings; remove it when finished.
  3. In the `getconnected` service → **Environment**, reveal and copy `APP_SECRET` (it must match the running service; the CLI uses it to encrypt the owner TOTP secret).
  4. From your machine in the repository folder (dependencies installed via `pnpm install --frozen-lockfile`):

     ```powershell
     $env:DATABASE_URL = 'postgresql://…external…?sslmode=require'
     $env:APP_SECRET  = '<the value from the Render Environment tab>'
     node tools/owner-cli.mjs status
     node tools/owner-cli.mjs provision <nickname#TAG>
     Remove-Item Env:DATABASE_URL, Env:APP_SECRET
     ```

     Environment variables win over the local `.env`, so the local development database is not touched. Never paste the database URL or `APP_SECRET` into chat, tickets or commits.

  5. Sign in at `https://<host>/admin/login` with the account ID, password and the 6-digit authenticator code. Store the 10 recovery codes offline.
- An isolated owner setup against a throw-away database was exercised locally in Phase 20 and again in Phase 24 validation (`docs/OWNER-ADMIN.md`, `PROJECT_PROGRESS.md`).

### 3.4 Render limits you must know (free plan)

| Limit                                                                                                      | Effect on getconnected                                                                                                                                                                                                                                                                            | What to do                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Free instance is 0.1 CPU / 512 MB RAM                                                                      | One container runs Next.js, the API (with Socket.IO) and the gateway side by side. Expect slow cold starts and modest page loads; many simultaneous rooms/WebGL game boards may exhaust memory and the container restarts                                                                         | Fine for a demo or a small test group; choose a paid compute plan for real traffic.                                                    |
| Free web service sleeps after 15 idle minutes                                                              | First request after idle waits through a cold start (tens of seconds); open sockets drop and reconnect after wake; in-progress rooms/queues are lost as after a Redis wipe (`docs/OPERATIONS.md` §8); the retention sweep pauses while asleep                                                     | Fine for a demo; choose a paid always-on instance for real use.                                                                        |
| One free PostgreSQL and one free Key Value per workspace                                                   | The Blueprint apply fails if the workspace already has another free Postgres database or free Key Value instance                                                                                                                                                                                  | Delete the other free resource or upgrade it before applying the Blueprint.                                                            |
| Free web service cannot receive private traffic; Render may restart or maintain free resources at any time | Render's edge reaches the container over its public HTTPS URL; the container can still call its internal Postgres and Key Value in the same region (that is how `DATABASE_URL` / `REDIS_URL` are wired). Restarts drop sockets; clients reconnect; migrations and seed rerun idempotently at boot | Nothing to configure; users recover as described in `docs/OPERATIONS.md` §8.                                                           |
| Free PostgreSQL expires 30 days after creation; no backups; 1 GB                                           | The database becomes inaccessible at day 30, with a 14-day grace period before deletion. There are no automatic backups                                                                                                                                                                           | Take encrypted backups (`docs/OPERATIONS.md` §6) from day one; upgrade to a paid database before day 30 for anything you want to keep. |
| Free Key Value is memory-only (25 MB)                                                                      | Live state is lost on every restart/wipe — acceptable, Redis is ephemeral by design                                                                                                                                                                                                               | No action; users recover as described in `docs/OPERATIONS.md` §8.                                                                      |
| 750 free instance hours / month, single instance                                                           | One service only; no horizontal scaling                                                                                                                                                                                                                                                           | Multi-instance requires sticky sessions + Redis adapter (not exercised).                                                               |
| Build minutes and bandwidth allowances                                                                     | Large Docker builds consume build minutes                                                                                                                                                                                                                                                         | Builds are cached by layer; no action for a demo.                                                                                      |
| Outbound mail                                                                                              | The app sends no email (recovery is via security questions and owner MFA is local)                                                                                                                                                                                                                | Not required.                                                                                                                          |

### 3.5 Updating and rolling back

- **Deploy a new version:** push to `main`; Render rebuilds and performs a zero-downtime deploy because `autoDeployTrigger: commit` and `healthCheckPath: /__gateway/health` are set. Migrations + seed run at container start. To deploy only when the GitHub Actions workflow passes, change `autoDeployTrigger: commit` to `autoDeployTrigger: checksPass` in `render.yaml` (this depends on CI being green on `main`).
- **Where the client IP comes from:** the API trusts the gateway (loopback) and Render's internal router (private range) when reading `X-Forwarded-For`, so login/guest throttles and recorded attempt addresses use the real visitor IP rather than Render's shared router IP (`docs/CONTRACTS.md` section 1). No environment variable is needed.
- **Roll back:** Render service → **Deploys** → pick the previous successful deploy → **Rollback**. Keep `APP_SECRET` unchanged. Additive migrations are compatible with the previous image; destructive ones need a backup restore (`docs/OPERATIONS.md` §7, §9).
- **Suspected leaked secret:** rotate immediately (§5) and redeploy.

### 3.6 Google student-email verification (post-handoff owner feature)

Creating a member account requires a Google ID token whose verified email is on the domain allow-list of the university chosen on signup step 3 (`docs/CONTRACTS.md` §30). Verification uses **Google Identity Services** in the browser and Google's public JWKS on the API; only a public client ID is needed. No client secret exists, nothing is stored in Google Cloud beyond the OAuth client, and the API never calls a Google API on the member's behalf.

**A. Create the OAuth client (Google Cloud Console, once per deployment origin)**

1. In <https://console.cloud.google.com/> create a project (for example `getconnected`) and select it.
2. **APIs & Services → OAuth consent screen**: choose **External**. App name `getconnected`, support email (the owner's), developer contact. Scopes: the defaults `openid`, `email`, `profile` are all that is used - do not add more. While the app is in **Testing**, add the Google accounts you will test with as test users; for real members, **Publish app** (Google's verification is generally not required for these non-sensitive scopes; the consent screen shows the app name and the "continue" warning only if Google has not verified the app).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**. Name it `getconnected web`.
4. **Authorized JavaScript origins** (not redirect URIs - there is no redirect): add the exact public origin, e.g. `https://getconnected-<suffix>.onrender.com`, and for local testing `http://localhost:8080` (and `http://127.0.0.1:3100` if you capture on that origin). Origins are scheme + host + optional port, no trailing slash, no path. A custom domain needs its own origin added here as well. **Authorized redirect URIs:** none.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`). There is no client secret to store; ignore any "download JSON" step.
6. If the public URL changes, edit this OAuth client's JavaScript origins in the same screen - the ID itself does not change.

**B. Set it on the host**

- **Render:** apply the Blueprint - Render asks for `GOOGLE_CLIENT_ID` on the `getconnected` service only (`sync: false`); or later **getconnected → Environment → Add Environment Variable** `GOOGLE_CLIENT_ID=<client id>` → save (redeploys). The same variable feeds the API (token audience) and the Next.js server (`/signup` is dynamic and reads it per request); the single container means one place to set it. Do not add it to `getconnected-db` or `getconnected-kv`.
- **Compose:** set `GOOGLE_CLIENT_ID=<client id>` in `.env.release`, then `docker compose --env-file .env.release -f compose.release.yaml up -d`.
- **Local (`pnpm dev` / local demo):** add `GOOGLE_CLIENT_ID=<client id>` to your git-ignored `.env` and restart the web and API processes. `.env.example` lists the variable and the two test-only seams below.
- **Never set** `GOOGLE_JWKS_URL` or `GOOGLE_ISSUER` on a deployed host: they exist only for automated tests and are ignored when `NODE_ENV=production`.

**C. Verify on the live origin**

1. Open `https://<host>/signup`, complete steps 1-2 (including a university), and on step 3 confirm the **Verify student email** card shows the Google button (not "verification is unavailable", which appears when the client ID is blank or the page was built before it was set).
2. Sign in with a real Google account on that university's student-email domain (for example `…@iub.edu.bd` for IUB). The card must change to "Verified with Google" with the email and a "Use a different account" button; Continue must stay disabled before verification and enable after.
3. Sign in with a personal Gmail account or another university's address: expect the mismatch message ("That Google account is not a student email for …" / `422 UNIVERSITY_EMAIL_MISMATCH`). If the selected university has no allow-listed domain yet (18 universities, `packages/db/catalog/email-domains.json`), the card explains that student-email verification is not available for it yet.
4. Complete the account. In the database (or via `curl` on `/api/auth/google`), confirm the new `users` row has `email` (normalised lower-case), `email_verified_at` and `google_subject_id`. A second attempt with the same email or the same Google account must answer `409 ACCOUNT_EXISTS`.
5. Unset `GOOGLE_CLIENT_ID` (or use a fresh environment without it) and confirm signup fails closed: the card shows verification unavailable, `POST /api/auth/google` answers `503 GOOGLE_NOT_CONFIGURED`, no account is created; guest browsing still works.
6. If the browser console reports `origin_mismatch` or the Google popup refuses the origin, the Authorized JavaScript origins in step A4 do not match `window.location.origin` of the page - fix the origin, not the app.
7. Owner provisioning (`node tools/owner-cli.mjs provision`) is out of band and does not need Google; the owner row has `email`, `email_verified_at` and `google_subject_id` `NULL`.

**D. Email-domain allow-list**

- The allow-list lives in `packages/db/catalog/email-domains.json`, generated by `tools/gen-email-domains.mjs` from `universities.json` websites and the curated `packages/db/catalog/email-domain-overrides.json` (current: 180 universities - 160 derived, 3 curated, 18 unlisted; 165 domains). `pnpm domains:check` (in CI) fails if the JSON drifts from its sources.
- To add or fix a university's student-email domain(s), edit `email-domain-overrides.json` (`{ "<university-slug>": ["example.edu.bd", "…"] }`), run `pnpm domains:gen`, `pnpm domains:check` and the db unit tests; commit the regenerated JSON with the override. Entries match the domain itself and its subdomains; never list a public suffix or a shared provider (`gmail.com`).
- Adding a domain only affects the running app after the regenerated file is deployed (it is read at runtime by `packages/db/src/email-domains.ts`). Accounts already verified are unaffected.

### 3.7 Troubleshooting the first deploy

**Symptom** (observed on the first real Render deploy, 2026-12-23, commit `c8348c3`, on a service named `get-connected` that had been created manually):

```
[entrypoint] migrations failed after 10 attempts
Error: The datasource.url property is required in your Prisma config file when using prisma migrate deploy.
```

The log shows the sequence below, repeated 10 times at about 9 s each (pnpm and the Prisma CLI start slowly on the free instance); the retry line says "database not ready", but no database is ever contacted:

```
$ prisma migrate deploy
Loaded Prisma config from prisma.config.ts.
Prisma schema loaded from prisma/schema.prisma.
Error: The datasource.url property is required in your Prisma config file when using prisma migrate deploy.
[entrypoint] database not ready for migrations; retry 2/10 in 3s
...
[entrypoint] migrations failed after 10 attempts
==> Exited with status 1
==> Instance … restarted
```

After the tenth attempt Render reports "Exited with status 1 while running your code" and restarts the instance, which starts the same loop again (a crash loop about every 3 minutes; Render also logs `No open ports detected, continuing to scan...` meanwhile). The image built and the container started; the container is simply running **without `DATABASE_URL`**. Images built from current `main` run `docker/preflight.mjs` first, which stops in under a second with `[entrypoint] missing required environment variable(s): DATABASE_URL, …` instead of the loop above.

**Cause.** The service was created with **New + → Web Service** (or as an empty service inside a project) instead of from the Blueprint in `render.yaml`. A manual web service does not create a database or Key Value instance and does not inherit the `envVars:` wiring in `render.yaml`, so `DATABASE_URL` and `REDIS_URL` are absent. The image ships no `.env` (`.dockerignore`), on purpose. Prisma's wording is misleading: `packages/db/prisma.config.ts` passes `process.env.DATABASE_URL` to Prisma, and the CLI reports an absent value as a config error - the file is fine.

- **Option A - use the Blueprint (recommended, one click).**
  1. Delete the manually created web service (it was never live), or leave it unused.
  2. Render Dashboard → **New + → Blueprint** → select `muddydedd/get-connected`, branch `main` → **Apply**.
  3. The Blueprint creates `getconnected` (Web Service, Docker, free, singapore), `getconnected-db` (PostgreSQL 17, free) and `getconnected-kv` (Key Value, free) in the same workspace and region and wires `DATABASE_URL` / `REDIS_URL` from them. `APP_SECRET` is generated; `GOOGLE_CLIENT_ID` is left for you to enter (blank keeps member signup closed).
  4. Watch `getconnected` → **Logs** for `[entrypoint] migrations applied`, `[entrypoint] catalog seed complete`, then follow §3.1 steps 5-7.
  - Limitation: one free PostgreSQL and one free Key Value per workspace (§3.4). If the workspace already holds another free database or Key Value instance, remove/upgrade it first or use Option B.
- **Option B - keep your manual Web Service and add the variables.**
  1. In the same Render workspace and region (Singapore), create a **PostgreSQL** instance (free plan) and a **Key Value** instance (free plan). Keep both internal-only (no external addresses in Access Control) unless you need the external database URL for owner provisioning (§3.3).
  2. Open the Web Service → **Environment** → add:

     | Key                         | Value                                                                                                                                                                             |
     | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
     | `NODE_ENV`                  | `production`                                                                                                                                                                      |
     | `DATABASE_URL`              | PostgreSQL instance → **Connect → Internal Database URL** (same region; `postgresql://…`)                                                                                         |
     | `REDIS_URL`                 | Key Value instance → **Connect → Internal connection string** (`redis://red-…:6379`)                                                                                              |
     | `APP_SECRET`                | 32+ random characters, kept unchanged across deploys (for example generated by `node tools/generate-secrets.mjs` on your machine). Owners' MFA secrets are encrypted with it (§5) |
     | `LOG_LEVEL`                 | `info`                                                                                                                                                                            |
     | `AGE_GROUP_MIXING_APPROVED` | `false`                                                                                                                                                                           |
     | `RETENTION_SWEEP_SECONDS`   | `21600`                                                                                                                                                                           |
     | `RUN_MIGRATIONS`            | `true`                                                                                                                                                                            |
     | `RUN_SEED`                  | `true`                                                                                                                                                                            |
     | `GOOGLE_CLIENT_ID`          | optional (public OAuth client ID, §3.6); leave unset to keep member signup closed                                                                                                 |

     Do **not** set `WEB_ORIGIN` / `NEXT_PUBLIC_APP_ORIGIN` for the `onrender.com` URL - both are derived from Render's `RENDER_EXTERNAL_URL`. Set them only for a custom domain (§3.2).

  3. Save, then **Manual Deploy → Deploy latest commit** (or wait for the auto deploy). The container now runs `node docker/preflight.mjs`, then migrations, the seed and the stack.
  4. If Render asks, the **Dockerfile Path** is `./Dockerfile` and the **Docker Build Context** is `.` (the repository root holds the Dockerfile).
  5. Set `GOOGLE_CLIENT_ID` (§3.6 B), provision the owner (§3.3) and run §7.

Other first-deploy errors:

| Log line                                                                                                                                                                                                           | Cause                                                                                                                                                                | Fix                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `[entrypoint] missing required environment variable(s): …`                                                                                                                                                         | A runtime variable is absent. `docker/preflight.mjs` (added after the deploy above) checks this before migrations and exits once with the variable names only        | Add the listed variable(s) to the service's Environment; the message never prints values                                                                                                                                                               |
| `Error: ERR_PNPM_IGNORED_BUILDS` at build                                                                                                                                                                          | An older commit that allow-listed only the Windows `@embedded-postgres` binary                                                                                       | Deploy current `main` (`pnpm-workspace.yaml` lists all eight `@embedded-postgres/*` platform packages, §2.1)                                                                                                                                           |
| `Invalid environment configuration: REDIS_URL: Redis is required in production`                                                                                                                                    | `REDIS_URL` unset with `NODE_ENV=production`                                                                                                                         | Wire the Key Value internal URL                                                                                                                                                                                                                        |
| `Invalid environment configuration: WEB_ORIGIN` / `must use https in production`                                                                                                                                   | `WEB_ORIGIN` set to plain `http://`, or no `RENDER_EXTERNAL_URL` on a non-Render host                                                                                | Use the `onrender.com` URL or set an `https://` origin (§3.2)                                                                                                                                                                                          |
| `APP_SECRET: must be at least 32 characters` or "example value" rejected                                                                                                                                           | Short or example secret in production                                                                                                                                | Set a real 32+ character secret and keep it stable (§5)                                                                                                                                                                                                |
| `Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms` in `prisma.subject.upsert()`, then `[entrypoint] catalog seed failed after 5 attempts` | The catalog seed is ~320 sequential upserts in one interactive transaction; Prisma's 5 s default is too short on Render's free PostgreSQL (commits before `83f324d`) | Deploy current `main`: `packages/db/src/seed.ts` sets `SEED_TRANSACTION_OPTIONS` (180 s timeout, 15 s maxWait; guarded by `packages/db/src/seed.test.ts`). The failed transaction rolled back and the seed is idempotent, so nothing needs cleaning up |
| `Error: Cannot find module '/app/tools/start-stack.mjs'` right after `[entrypoint] catalog seed complete`                                                                                                          | `docker/entrypoint.sh` launched the wrong path (commits before `e3a0f86`); the launcher is `docker/start-stack.mjs`                                                  | Deploy current `main`                                                                                                                                                                                                                                  |

**First successful deploy (2026-12-23, commit `e3a0f86`).** Applying the Blueprint created `getconnected`, `getconnected-db` (PostgreSQL 17) and `getconnected-kv` (Valkey 8) in Singapore. Two container-only bugs then surfaced on the Blueprint service and were fixed on `main`: the seed transaction timeout (`83f324d`, row above) and the `tools/start-stack.mjs` path (`e3a0f86`). The next automatic deploy went Live at its `onrender.com` URL: logs showed `[entrypoint] migrations applied`, `[entrypoint] catalog seed complete`, `[start-stack] API, web and gateway started`, `gateway listening` on the platform `PORT`, `socket redis adapter attached` and `api listening` with `liveState: redis`; `/__gateway/health` returned 200 (api + web ok), `/api/health/ready` 200 (`database` ok, `liveState` redis ok) and `/` 200. One harmless startup warning (`matchmaking cycle failed … Stream isn't writeable`) appeared about a second before the Redis socket finished connecting; no further warnings followed. The manual `get-connected` service from the first attempts was not needed. Later that morning, at the owner's request, the old manual `get-connected` service, its **GetConnected** project and the first Blueprint instance (web, database, Key Value) were deleted from Render and `render.yaml` was applied again from `aea93a9` as Blueprint `get-connected` (sync `exe-dcln27afngtc73d4b7n0`): new `getconnected` (`srv-dcln2lifngtc73d4ck7g`), `getconnected-db` (`dpg-dcln2c2fngtc73d4bpl0-a`) and `getconnected-kv` (`red-dcln2c2fngtc73d4bp90`). Deploy `dep-dcln2lqfngtc73d4clf0` went Live in 4m 26s (12:59:35 to 01:04:02 GMT+6) with the same clean sequence: 14 migrations applied, catalog seed complete, `[start-stack] API, web and gateway started`, `gateway listening` on port 10000, Next.js Ready in 5.2s, `socket redis adapter attached`, `api listening` with `liveState: redis` and `==> Your service is live`. The runtime log has no error lines; it shows one transient gateway warn (`web upstream error`, path `/`, `ECONNREFUSED` at 07:03:49 UTC, about a second before Next.js finished booting) and Node's `DEP0060` `util._extend` deprecation notice from a dependency. The cached old URL `getconnected-3w1p.onrender.com` now returns 404, and with the old manual service gone the dashboard no longer shows failing auto-deploys.

**Startup cleanup (commit `16d4b60`, deploy `dep-dclna3rncjis73b7f1p0`, Live in 3m 42s).** Two follow-up fixes removed the remaining noise from the startup log: `apps/api/src/server.ts` now waits (bounded to 8 s) for the Redis live-state ping before wiring the services, so the first matchmaking sweep no longer runs against a half-open Redis connection (`enableOfflineQueue` is false) and the transient `matchmaking cycle failed … Stream is not writeable` line is gone; `docker/start-stack.mjs` starts the gateway only after the API and Next.js answer on loopback, so the platform port probe never reaches a booting web app and the transient `web upstream error … ECONNREFUSED` line is gone. The `16d4b60` boot log reads `api listening` with `liveState: redis`, Next.js `Ready in 4.3s`, `[start-stack] API, web and gateway started`, `gateway listening` on the service origin and `==> Your service is live`, with no warn/error lines (the SIGTERM lines at 07:19:09 UTC are the previous instance being retired). The only remaining notice was Node's one-line `DEP0060` `util._extend` deprecation warning, emitted by `http-proxy@1.18.1` (latest) on the first proxied request; the follow-up commit launches the gateway child with `--disable-warning=DEP0060` to silence just that notice. A local stack run through the gateway returned 200 for `/`, `/signup` and `/api/health/live` with empty stderr. `/__gateway/health`, `/api/health/live`, `/api/health/ready` (`database` ok, `liveState` redis ok), `/`, `/signup` and `/rooms` all returned 200 on https://getconnected-mee4.onrender.com at 07:21 UTC (gateway uptime 138 s).

## 4. Local release-like validation (no Render account needed)

| What                                                                                | Command                                                                                                                                                                      | Status from this workspace                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container image build + run                                                         | `docker compose --env-file .env.release -f compose.release.yaml up -d --build`                                                                                               | Not run on this machine (no Docker here) — Compose + Caddy remain PARTIAL / UNVERIFIED; the image was built in Render's builder and the container ran on Render (fresh Blueprint re-apply, commit `16d4b60` Live, §3.7)                                                                                                                         |
| Clean copy of the source, no build artifacts, no `.env`                             | copy to a temp folder → `pnpm install --frozen-lockfile` → `pnpm db:generate` → `pnpm build` → migrate + seed on an isolated database → `pnpm smoke` → `pnpm release:verify` | Executed locally on 2026-12-22 (see `PROJECT_PROGRESS.md`, Phase 24 evidence)                                                                                                                                                                                                                                                                   |
| Production environment contract (https origin, Redis required, non-example secrets) | `pnpm --filter @getconnected/contracts exec vitest run src/env.test.ts`                                                                                                      | Executed; fails fast on unsafe production config                                                                                                                                                                                                                                                                                                |
| Email-domain allow-list drift                                                       | `pnpm domains:check`                                                                                                                                                         | Executed locally (180 universities, 165 domains); also a CI step                                                                                                                                                                                                                                                                                |
| Live Google sign-in                                                                 | §3.6 steps A-C against a real OAuth client                                                                                                                                   | Not executed - no Google Cloud project or client ID in this workspace; mock JWKS + stubbed GIS script only                                                                                                                                                                                                                                      |
| Render blueprint                                                                    | `render.yaml`                                                                                                                                                                | Applied fresh on 2026-12-23 after the old getconnected resources were deleted (`getconnected`, `getconnected-db`, `getconnected-kv`, Singapore); Live on commit `16d4b60` at https://getconnected-mee4.onrender.com after the seed-timeout, entrypoint-path and startup-warning fixes (§3.7). Compose + Caddy on a Docker host still unexecuted |

## 5. Secrets: generation, storage and rotation

**Generate**

- Render: `APP_SECRET` has `generateValue: true` — Render creates a 256-bit random secret. `DATABASE_URL` and `REDIS_URL` come from the managed services.
- Any host / Compose: `node tools/generate-secrets.mjs` prints `APP_SECRET=<64 url-safe chars>`; `node tools/generate-secrets.mjs --release-env` prints `APP_SECRET`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD` for `.env.release`. Output goes to stdout only — redirect it into your secret manager or a git-ignored file, never into source or a ticket.
- Requirements: `APP_SECRET` ≥ 32 characters and not the example value; production rejects example DB passwords and non-`https://` origins (`packages/contracts/src/env.ts`).

**Keep outside source and outputs**

- Never commit `.env`, `.env.release`, backups or `APP_SECRET`. `.gitignore` and `.dockerignore` exclude all of them; `pnpm release:verify` scans browser-served output for server values; `tests/e2e/phase23-audit.spec.ts` checks `.env.example` holds only placeholders and that server-only values never appear in public HTML or scripts.
- Logs are JSON with safe fields only; passwords, tokens and message bodies are never written.
- Store the backup passphrase (`BACKUP_PASSPHRASE`) in a secret manager separate from backup files.

**Rotation**

| Secret                             | How to rotate                                                                                                                                                                                                                                                                                         | Side effects and follow-up                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_SECRET`                       | Generate a new value with `node tools/generate-secrets.mjs`; update the host's environment variable (Render: Environment → Edit → Save; Compose: `.env.release`); restart/redeploy                                                                                                                    | Every member and owner session is signed out (sessions, opaque tokens and encryption keys derive from it). The owner TOTP secret is encrypted with `APP_SECRET` and becomes unreadable: immediately run `node tools/owner-cli.mjs recover <nickname#TAG>` with a recovery code to re-enrol, or `rotate` while still signed in. Existing recovery-code hashes stay valid. Announce a short maintenance window. |
| Database password / `DATABASE_URL` | Render: rotate on the database (or let Render update the internal URL when you change credentials) and update the service's `DATABASE_URL`, then redeploy. Compose: change `POSTGRES_PASSWORD` in `.env.release` (you must also change it inside PostgreSQL with `ALTER ROLE` or recreate the volume) | Brief connection errors during restart; verify `/api/health/ready`.                                                                                                                                                                                                                                                                                                                                           |
| `REDIS_URL` / Key Value password   | Render: rotate in the Key Value dashboard and update `REDIS_URL` on the service. Compose: change `REDIS_PASSWORD` in `.env.release` and restart both services                                                                                                                                         | Live state is wiped by the restart; see `docs/OPERATIONS.md` §8. Durable data is unaffected.                                                                                                                                                                                                                                                                                                                  |
| Owner MFA secret / recovery codes  | `node tools/owner-cli.mjs rotate <nickname#TAG>` (needs DB + `APP_SECRET`)                                                                                                                                                                                                                            | Old authenticator key and unused recovery codes stop working; print and store the new ones once.                                                                                                                                                                                                                                                                                                              |
| Backup passphrase                  | Create new backups with the new passphrase; keep the old passphrase until all backups encrypted with it have expired; verify a restore with the new passphrase                                                                                                                                        | Old backups become unreadable if the old passphrase is discarded early.                                                                                                                                                                                                                                                                                                                                       |
| CI fixtures                        | None are real; rotate nothing. Never reuse the CI strings on a deployed service                                                                                                                                                                                                                       | Production validation refuses example values.                                                                                                                                                                                                                                                                                                                                                                 |
| `GOOGLE_CLIENT_ID`                 | Not a secret (it is public in every browser). No rotation needed for a leak; to replace it, create a new OAuth client (§3.6 A) with the same JavaScript origins and update the service variable + redeploy, or simply edit the existing client's origins if only the URL changed                      | Sign-in through the old client ID is refused after the variable changes (token `aud` mismatch → `401 GOOGLE_TOKEN_INVALID`); members sign in with Google again. Outstanding signup tickets and existing accounts are unaffected.                                                                                                                                                                              |

## 6. Staging and production go-live checklist (P24.05)

Use one copy of this checklist per environment. An item is only checked with evidence (link to the setting, command output or signed decision). **Do not publish publicly while any mandatory item is open.** Public release is currently **BLOCKED** by LB-01…LB-13 (`docs/POLICY.md`).

### 6.1 Domain, HTTPS and transport

- [ ] Domain chosen and DNS points to the host (Render custom domain CNAME or Caddy `GC_SITE_ADDRESS`).
- [ ] HTTPS certificate valid; HTTP redirects to HTTPS or is not served.
- [ ] `WEB_ORIGIN` and `NEXT_PUBLIC_APP_ORIGIN` equal the exact public `https://` origin; `curl /api/health/ready` shows `driver: "redis"` and `status: "ready"`.
- [ ] `NODE_ENV=production` so session/owner cookies carry `Secure`, `HttpOnly` and `SameSite` attributes; verified in a browser devtools check on the live host.
- [ ] HSTS enabled at the TLS layer (Caddyfile sets it; Render sets HTTPS; confirm header present).
- [ ] `SOCKET_ALLOWED_ORIGINS` empty or limited to known origins; a request from an unknown `Origin` is refused (403).
- [ ] WebSocket upgrade verified through the public origin (`wss://<host>/socket.io/`), including one reconnect after a dropped network.
- [ ] `/__gateway/health`, `/api/health/ready`, `/api/health/live` monitored from outside the host; `/lab` returns 404; `design/`, `tests/`, `tools/`, `.env` are not reachable over HTTP.
- [ ] Google student-email verification live on the public origin: `GOOGLE_CLIENT_ID` set on `getconnected` only, its Authorized JavaScript origins include the exact public origin, `/signup` step 3 shows the active Google button, a real campus-domain account verifies and a wrong-domain account is refused (§3.6 C).

### 6.2 Secrets and data services

- [ ] `APP_SECRET` generated for this environment (never the example); stored in the host's secret settings; a copy in the owner's password manager for the CLI and DR.
- [ ] `DATABASE_URL` and `REDIS_URL` point at managed services in the same region; internal-only access lists; no example passwords.
- [ ] Database is a paid/backed-up tier or an owner-approved backup job runs at least daily (free Render PostgreSQL expires at 30 days and has no backups).
- [ ] Encrypted backup produced, stored off-host, and a restore drill into an **isolated** database succeeded on this environment or an identical one (date, operator, result recorded).
- [ ] Backup passphrase stored separately from backups; restore procedure tested by a second person or documented rehearsal.
- [ ] Retention: `RETENTION_SWEEP_SECONDS` set (default 21600; `0` only with an approved manual process); instance is always-on so the sweep runs.
- [ ] Log destination and retention decided (LB-09); access limited to the owner/operators; no secrets in logs.

### 6.3 Owner access and administration

- [ ] The owner has a real member account with a strong unique password; `node tools/owner-cli.mjs provision <nickname#TAG>` executed against the production database only after explicit owner authorization.
- [ ] MFA enrolled (authenticator app) and login to `/admin/login` confirmed on the production HTTPS origin.
- [ ] 10 recovery codes printed once, stored offline in two safe places, never in chat/email/source.
- [ ] A second custodian or documented recovery procedure exists for the owner account (LB-12); `recover` tested on a staging database.
- [ ] No public route can create or promote an owner (verified by integration tests `owner-admin.test.ts`; re-confirm after any route change).

### 6.4 Policy, safety and legal decisions (owner sign-off required)

- [ ] LB-01 Minimum age for Bangladesh confirmed; `SIGNUP_MIN_AGE_YEARS` set accordingly (default 16 is provisional).
- [ ] LB-02 Minor/adult matching decision recorded; `AGE_GROUP_MIXING_APPROVED` left `false` unless explicitly approved in writing.
- [ ] LB-03 Guest eligibility and age assurance decision recorded (guests are placed in the adult pool while mixing is off).
- [ ] LB-04 Safeguarding escalation path, trained responder and response-time commitment documented.
- [ ] LB-05 Privacy Policy, Terms, Community Guidelines and Safety copy legally reviewed; approved versions published and their effective date recorded.
- [ ] LB-06 Appeals and grievance handling staffed with a response-time commitment.
- [ ] LB-07 Privacy/data-subject request channel and identity verification procedure published.
- [ ] LB-08 Backup policy reconciles erasure and retention (deleted accounts in backups).
- [ ] LB-11 Policy versioning/acceptance record decision (current signup does not store which policy version was accepted).
- [ ] LB-13 Hosting location and data-residency decision recorded (e.g. Singapore region hosting data outside Bangladesh).
- [ ] Owner has accepted or mitigated the documented PARTIAL requirements (P15.01 no Report entry on member profiles; P10.04 guest browser block is in live state; Redis wipe forgets it).

### 6.5 University data and catalog

- [ ] `pnpm catalog:check` reports no drift and `pnpm catalog:coverage` output reviewed (`docs/DATA-COVERAGE.md`); reconcile counts are 0 / 0 / 0.
- [ ] `pnpm domains:check` reports no drift; the 18 universities without an allow-listed student-email domain (`packages/db/catalog/email-domains.json`) are reviewed - their students cannot create accounts until a domain is curated in `email-domain-overrides.json` (§3.6 D); the 3 curated entries (AIUB, BRAC University, Brahmaputra International University) are confirmed correct.
- [ ] UGC source acknowledgement and missing-field gaps accepted for launch (city 72/180, verified short names 24, derived 156, Bangla names 1, websites 163 at the time of writing; open items in `docs/DATA-COVERAGE.md` §5, §9, §13).
- [ ] Any refreshed catalog was imported with `pnpm catalog:import`, checked with `pnpm catalog:check`, and verified not to delete user-linked rows.
- [ ] Public-use rights for the design-kit artwork and fonts confirmed (LB-10, `docs/ASSET-PROVENANCE.md`); notices in `apps/web/public/fonts/licenses/` intact (`pnpm release:verify`).

### 6.6 Performance, capacity and operations

- [ ] Performance budget recorded and re-measured on the target host: `docs/PERFORMANCE.md` targets vs measured and the local load baseline in `docs/LOAD.md` (16 senders / 8 rooms, 192/192 acknowledged, 0 errors, ack p95 15.61 ms, matching wave p95 82.53 ms on one loopback API process with in-memory live state). Load the production host with `node tools/measure-load.mjs` only against a non-production environment.
- [ ] Known deferred performance items accepted: PF-01 Medium (PNG artwork weight), PF-02…PF-05 Low (`docs/PERFORMANCE.md`).
- [ ] One API replica (timers and sweepers are per process); no serverless deployment of the socket API. If scaling out: Redis adapter is active via `REDIS_URL`, and sticky sessions/websocket-only transport are configured and tested before adding replicas.
- [ ] Operations contacts recorded: primary operator, backup responder, security contact, privacy contact, safeguarding contact, hosting/billing owner, DNS/TLS owner (`docs/OPERATIONS.md` §12).
- [ ] Alerts configured: gateway health non-200, readiness 503, 5xx rate, instance restarts, Redis connection errors, DB storage 80 %, certificate expiry (§3 of `docs/OPERATIONS.md`).
- [ ] Rollback rehearsed: previous Render deploy / previous image tag identified; migration compatibility of this release confirmed additive or restore path agreed.
- [ ] Release gates green on the release commit: CI workflow passed on GitHub, and locally `pnpm build`, `pnpm release:verify`, `pnpm smoke`, `pnpm test:integration`, E2E and the 54-screen visual sweep (status in `docs/ACCEPTANCE.md`).
- [ ] Post-deploy checks passed (§3.1 step 6) and one two-person Duo session plus one four-person Squad session completed on the production origin with real accounts.

### 6.7 Go / no-go record

| Environment               | Decision                                                 | Date       | Decided by       | Open items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | -------------------------------------------------------- | ---------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local demo                | **GO** with documented deviations (`docs/ACCEPTANCE.md`) | 2026-12-22 | Audit (Phase 23) | visual deviations 28–30 SIZE and the signup verification card, 21 deliberate, sub-visible DIFFs; member signup needs the owner's `GOOGLE_CLIENT_ID` (no Google client in this workspace, so live Google sign-in is UNVERIFIED; owners provision out of band); LB-01…13                                                                                                                                                                                                                                                                                                                                               |
| Private staging on Render | **NO-GO — deploy is Live, checklist still open**         | 2026-12-23 | Owner / operator | Blueprint applied fresh after the old getconnected resources were deleted (`getconnected`, `getconnected-db`, `getconnected-kv`, Singapore); commit `16d4b60` Live at https://getconnected-mee4.onrender.com with migrations, seed, `liveState: redis`, health checks 200 and a runtime log free of warn/error lines (§3.7). Open: Google OAuth client + `GOOGLE_CLIENT_ID` (§3.6), owner provisioning + MFA on the deployed instance, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, alerts, post-deploy checks (§3.1 step 6) and §7 first-run verification, checklist §6.1–6.2, §6.6 |
| Public release            | **NO-GO (blocked)**                                      | —          | Owner            | LB-01…LB-13 owner decisions; staging verification; backup policy; artwork rights; data residency; owner sign-off on the PARTIAL list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## 7. Verifying this guide on the real host (first run)

1. (Done 2026-12-23: the public repository is pushed and CI run #13 passed all four jobs on commit `16d4b60`.) After any new push, confirm the CI workflow passes all four jobs (if a step fails, the log shows the exact command; nothing depends on secrets).
2. (Done 2026-12-23: the Blueprint was applied, then deleted and applied fresh at the owner's request — `getconnected`, `getconnected-db` (PostgreSQL 17) and `getconnected-kv` (Valkey 8) in Singapore; §3.7 records the Live deploys.) If the Blueprint editor reports a schema warning, compare the field with the current Blueprint YAML reference and adjust `plan`, `region` or `autoDeployTrigger` there — the application itself needs no change.
3. (Done 2026-12-23 on the live `16d4b60` deploy: `/api/health/ready` returned 200 with `database` ok and `liveState` ok, `driver: "redis"` — the Redis live-state adapter and the Socket.IO Redis adapter start in production against Render Key Value. Feature-level Redis behaviour and multi-process fan-out on one instance are still unverified, so P11.02/P14.04/P10.04 stay PARTIAL.) Confirm `/api/health/ready` reports `driver: "redis"`.
4. Create the Google OAuth client (§3.6 A), set `GOOGLE_CLIENT_ID` on `getconnected`, redeploy and run §3.6 C with a real campus-domain Google account on the live origin - this is the first live exercise of Google sign-in and of the JWKS fetch against Google's real key set. Before that step, confirm the fail-closed path with the variable unset (signup card shows verification unavailable, `503 GOOGLE_NOT_CONFIGURED`, guests still work).
5. Run the §6 checklist and record the evidence next to it. Update `docs/ACCEPTANCE.md` (P24.01–P24.05, UI24, readiness verdicts, the post-handoff verification limits) and `PROJECT_PROGRESS.md` with the observed outcomes.
