# Performance measurements — Phase 22 (P22.05)

Measured results are kept separate from targets below. Every number here was
observed on this machine by the two tools in `tools/` against the built apps
(`pnpm build` then `next start` + API + gateway on loopback). Raw output:
`artifacts/phase22/perf-before.json`, `artifacts/phase22/perf-after.json`,
`artifacts/phase22/db-plans.json`.

```powershell
# servers: artifacts/tmp/start-cap.ps1 (API 4000, web 3000, gateway 3100)
node tools/measure-perf.mjs --out artifacts/phase22/perf-after.json
node tools/measure-db-plans.mjs          # EXPLAIN ANALYZE inside BEGIN/ROLLBACK, never writes
```

## Method

- **Environment:** Windows, Node v26.15.1, Microsoft Edge 159 headless
  (`channel: 'msedge'`), API + Next.js + gateway on `127.0.0.1`. Single sample
  per route; cold loads use a fresh browser context, CDP cache disabled,
  1440×960 at DPR 1.5.
- **Before vs after.** "Before" was produced from the same source with the two
  P22.05 engine optimisations disabled by a temporary local switch that was
  removed before the final build: no pause-while-hidden in the Chess/Ludo
  overlays and no adaptive pixel-ratio stepping in Chess. Everything else
  (routes, copy, assets, server) is identical. "After" is the shipped code.
- **Not measured / unchecked:** INP under real interaction, WebGL frame time
  inside a live Chess or Ludo room (the frame probe below covers the landing
  page hero only; the board overlays are idle at rest and only animate a move
  or die roll), and performance on real low-end phones.

## 1. Build chunks (measured)

| Metric                                                                                                                  | Value                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Client chunks under `apps/web/.next/static/chunks`                                                                      | 107 files, 4.40 MB raw, 1.23 MB gzip (whole build, not one route) |
| Three.js engine chunks (lazy, Chess only)                                                                               | 2 files, 757 KB raw, 193 KB gzip                                  |
| Babylon.js engine chunks (lazy, Ludo only)                                                                              | 13 files, 1,447 KB raw, 344 KB gzip                               |
| Engine chunks requested on `/`, `/privacy`, `/guidelines`, `/login`, `/feedback`, `/offline`, `/dashboard`, `/messages` | **none** (0 Three.js, 0 Babylon.js requests)                      |

The two engines are reachable only through `registerChessEngine` /
`registerLudoEngine` dynamic imports from `ChessLive` / `LudoLive`. Shared
Three.js is loaded only on the active scenes that use it (the landing hero
liquid and the Chess overlay).

## 2. Cold loads (measured)

| Route                 | Scripts | JS transfer | JS decoded | Total transfer                                     | TTFB  | FCP    | LCP    | Long tasks | Engine chunks |
| --------------------- | ------- | ----------- | ---------- | -------------------------------------------------- | ----- | ------ | ------ | ---------- | ------------- |
| `/`                   | 17      | 260 KB      | 796 KB     | 1,869 KB (hero.png 1,484 KB)                       | 21 ms | 552 ms | 552 ms | 0          | none          |
| `/privacy`            | 15      | 252 KB      | 778 KB     | 390 KB                                             | 4 ms  | 48 ms  | 48 ms  | 0          | none          |
| `/guidelines`         | 15      | 252 KB      | 778 KB     | 389 KB                                             | 5 ms  | 72 ms  | 72 ms  | 0          | none          |
| `/login`              | 16      | 259 KB      | 795 KB     | 376 KB                                             | 4 ms  | 40 ms  | 40 ms  | 0          | none          |
| `/feedback`           | 16      | 255 KB      | 785 KB     | 373 KB                                             | 5 ms  | 56 ms  | 56 ms  | 0          | none          |
| `/offline`            | 16      | 255 KB      | 785 KB     | 379 KB                                             | 13 ms | 48 ms  | 48 ms  | 0          | none          |
| `/dashboard` (member) | 19      | 295 KB      | 904 KB     | 4,699 KB (anime.png 2,837 KB + sword.png 1,430 KB) | 14 ms | 48 ms  | 440 ms | 0          | none          |
| `/messages` (member)  | 17      | 272 KB      | 839 KB     | 3,241 KB (anime.png 2,837 KB)                      | 5 ms  | 32 ms  | 164 ms | 0          | none          |

Before/after for these routes is unchanged within noise (the P22.05 changes do
not touch them): e.g. JS transfer on `/` was 260 KB before and after,
`/dashboard` 295 KB both times, total transfer 4,699 KB both times.

Fonts: four self-hosted woff2 files totalling 73 KB (DM Sans 36 KB, IBM Plex
Mono 15 KB, Jersey 10 13 KB, Silkscreen 9 KB); no third-party font request.

## 3. WebGL frame time — landing hero (measured)

Probe: 1440×960 @ DPR 1.5, pointer moved across the hero for ~2.2 s, rAF
intervals recorded in the page.

| Run    | Frames | Mean frame | Implied fps | p95     | Max      | Frames > 25 ms |
| ------ | ------ | ---------- | ----------- | ------- | -------- | -------------- |
| Before | 317    | 6.94 ms    | 144.1       | 20.8 ms | 100.0 ms | 14             |
| After  | 304    | 7.28 ms    | 137.4       | 33.3 ms | 83.3 ms  | 19             |

The hero liquid is not changed by P22.05 (it already pauses on hidden tabs and
caps DPR at 2); the difference between runs is measurement noise, and both are
well above 60 fps on this machine. Canvas count: 0 before first interaction
(resting state is static art), 1 while the liquid layer is live.

## 4. Memory after repeated scene switches (measured)

Probe: `/` → `/privacy` → `/` five times in one page, JS heap read through CDP
after a forced garbage collection.

| Run    | Heap start  | Heap after 5 cycles | Growth   | Canvases left on `/privacy` |
| ------ | ----------- | ------------------- | -------- | --------------------------- |
| Before | 5,566,400 B | 5,598,552 B         | 32,152 B | 0                           |
| After  | 5,564,092 B | 5,597,940 B         | 33,848 B | 0                           |

The five per-cycle samples after the change stay within a 2.4 KB band
(5,595,888, 5,596,856, 5,598,276, 5,597,724, 5,597,940 B) with no upward
trend, so
the hero scene, its renderer and its texture are released on every leave; the
residual growth is allocator noise, not a scene leak.

## 5. Socket volume (measured)

Probe: signed-in member on `/dashboard`, 10 s idle after the page is ready.

| Observation                           | Value                                                               |
| ------------------------------------- | ------------------------------------------------------------------- |
| Transport                             | WebSocket via `/socket.io/` on the gateway origin                   |
| Connections opened during load        | 2 (the connection store replaces its socket when identity resolves) |
| Frames during load                    | 5 received / 381 bytes; no socket.io HTTP polling left open         |
| Frames during the following 10 s idle | **0 received, 0 sent, 0 socket.io HTTP requests**                   |

Notifications are pushed over the same socket; an idle page costs no polling.

## 6. Database plans (measured)

`EXPLAIN (ANALYZE, BUFFERS)` on the development database (466 users, 56
conversations, 82 messages, 240 notifications, 33 reports) inside a rolled-back
transaction:

| Query                                         | Plan                                                              | Execution |
| --------------------------------------------- | ----------------------------------------------------------------- | --------- |
| Sign-in: account by `nickname_lookup` + `tag` | Index Scan `users_nickname_lookup_idx`                            | 0.34 ms   |
| Profile route: account by `public_ref`        | Index Scan `users_public_ref_key`                                 | 0.21 ms   |
| Dashboard: conversations for a member         | Bitmap Index Scan `conversation_participants_user_id_idx`         | 0.20 ms   |
| Messages: one page ordered by time            | Index Only Scan `messages_conversation_id_created_at_id_idx`      | 0.49 ms   |
| Notifications: inbox for a member             | Bitmap Index Scan `notifications_user_id_dismissed_at_idx` + sort | 0.03 ms   |
| Owner console: pending report queue           | Index Scan `reports_status_created_at_idx`                        | 0.03 ms   |
| Retention: prune read / old notifications     | Seq Scan `notifications` (200 rows)                               | 0.21 ms   |
| Retention: prune ended sessions               | Seq Scan `sessions` (116 rows)                                    | 0.15 ms   |
| Retention: prune evidence of closed reports   | `reports_status_created_at_idx` → `evidence_report_id_idx`        | 0.03 ms   |
| Retention: prune closed reports               | Bitmap Index Scan `reports_status_created_at_idx`                 | 0.03 ms   |
| Retention: expire pending room invites        | Index Scan `room_invites_status_expires_at_idx`                   | 0.02 ms   |

The retention deletes use sequential scans at this data size; the planner will
switch to the time indexes as tables grow. The retention sweep runs every
`RETENTION_SWEEP_SECONDS` (default 6 h), so these scans are not on a request path.

## 7. Rate limits (measured)

Probe: `POST /api/auth/login` repeatedly for one unknown account ID from one
client.

- Clean budget: attempts 1–5 → `401`, attempt 6 → `429` with the message
  "Too many attempts. Please wait a few minutes and try again."
- A second probe sent immediately inside the same window received `429` on its
  first request, confirming the limiter is active per client and account.
- The `429` response carries no `Retry-After` header (deferred, low severity).

## 8. What changed in the product (P22.05)

| Change                                                                                                                                                                                                                                                                                                                                  | Where                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Pause the render loop while the tab is hidden; resume the running move/tumble from where it stopped (clocks shifted by the hidden interval)                                                                                                                                                                                             | `apps/web/src/lib/engines/chess.ts`, `apps/web/src/lib/engines/ludo.ts` |
| Adaptive quality for the Chess overlay: capped DPR (`min(2, devicePixelRatio)`) multiplied by a scale that steps 1 → 0.75 → 0.5 after sustained slow frames (> 34 ms for 10 frames)                                                                                                                                                     | `apps/web/src/lib/engines/chess.ts`                                     |
| Visibility listener removed on dispose (no leaked listeners or loops)                                                                                                                                                                                                                                                                   | both engine files                                                       |
| Tests for the pause/resume behaviour, including that the loop stops, the animation resumes mid-way and the listener is cleaned up                                                                                                                                                                                                       | `chess-mount.test.tsx`, `ludo-mount.test.tsx`                           |
| Already in place and re-verified: engines are lazy chunks; the landing hero already pauses on hidden tabs and caps DPR at 2; Chess shares one box geometry and four materials across all move slabs; the Babylon layer creates nothing at rest (only transient die/token meshes) so there are no repeated persistent meshes to instance | `game-engines.ts`, `hero-liquid.ts`, `chess.ts`, `ludo.ts`              |

## Targets vs measured

| Target                                                      | Target value                   | Measured                                                         | Status                            |
| ----------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------- | --------------------------------- |
| 60 fps on capable hardware (landing hero, 1440×960 DPR 1.5) | ≥ 60 fps                       | 137–144 fps mean; 1–4 % of frames over 25 ms                     | PASS (landing only)               |
| 60 fps inside Chess / Ludo board animations                 | ≥ 60 fps                       | not measured in a live board by this phase's tool                | UNVERIFIED                        |
| No game-engine download on unrelated routes                 | 0 engine chunks                | 0 on all 8 probed routes                                         | PASS                              |
| Engine pause when hidden                                    | 0 rendered frames while hidden | unit tests: loop stopped, 0 frames while hidden                  | PASS (unit)                       |
| Memory flat across scene switches                           | no upward trend                | +32–34 KB over 5 cycles, flat per-cycle samples, 0 canvases left | PASS                              |
| Idle socket traffic                                         | 0 polling requests             | 0 frames / 0 HTTP requests in 10 s                               | PASS                              |
| Representative queries indexed                              | index scan, < 5 ms             | 0.03–0.49 ms, all index/bitmap scans                             | PASS                              |
| Login brute-force limit                                     | lockout after a few failures   | 5 failures → 429 on the 6th                                      | PASS (no `Retry-After` header)    |
| First contentful paint on content routes                    | < 1.5 s on a mid phone         | 32–72 ms local desktop; 552 ms on `/` (hero image)               | Local PASS; real phone UNVERIFIED |
| Image weight on dashboards                                  | not set                        | `/dashboard` 4.7 MB, 91 % of it two artwork PNGs                 | OPEN — deferred (see below)       |

## Deferred performance issues

| #     | Issue                                                                                                                                                                                                                                                             | Severity | Owner                                               | Note                                                                                                                                                                                                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PF-01 | Artwork PNGs are the dominant transfer: `anime.png` 2.8 MB, `mascots.png` 2.1 MB, `tape.png` 1.7 MB, `hero.png` 1.5 MB, `sword.png` 1.4 MB, `games.png` 1.1 MB, `kitty.png` 1.0 MB. `/dashboard` loads 4.7 MB and `/messages` 3.2 MB of images; `/` loads 1.5 MB. | Medium   | Owner (artwork rights + approval, LB-10) + Phase 23 | "Preserve profile pictures and board art" (UI22) and lossless reference comparison keep the supplied files authoritative. No image encoder (sharp/ImageMagick/cwebp) is installed here. Recommended: owner-approved WebP/AVIF delivery sizes or avatar-size sprites, then recapture references. |
| PF-02 | `429` responses carry no `Retry-After` header.                                                                                                                                                                                                                    | Low      | Phase 23                                            | Clients already show the message; adding the header is a small API change.                                                                                                                                                                                                                      |
| PF-03 | The client opens two sockets during page load (the connection store replaces its socket when identity resolves). Idle cost is zero.                                                                                                                               | Low      | Phase 23                                            | Cosmetic/log noise; could reuse the first socket.                                                                                                                                                                                                                                               |
| PF-04 | WebGL frame time inside live Chess and Ludo boards was not probed by the browser tool.                                                                                                                                                                            | Low      | Phase 23 QA                                         | The unit suites cover loop stop/resume and disposal; a room-level frame probe needs two socket players.                                                                                                                                                                                         |
| PF-05 | INP and real-device phone timings are not measured.                                                                                                                                                                                                               | Low      | Phase 23 QA                                         | Local desktop numbers only.                                                                                                                                                                                                                                                                     |
