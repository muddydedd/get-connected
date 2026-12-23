# Local load measurement (Phase 23, P23.04)

Raw data: [`artifacts/phase23/load.json`](../artifacts/phase23/load.json) (written by `tools/measure-load.mjs`).
This is a **local baseline on one development machine**, not capacity planning, not a service-level
target and not evidence about production hardware, networks or multiple API processes.

## Environment

| Item         | Value                                                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Measured at  | 2026-12-22T00:40:24.527Z (single run)                                                                                                                                                                |
| Tool         | `tools/measure-load.mjs` (`node tools/measure-load.mjs`, about 45 s)                                                                                                                                 |
| Host         | Windows development machine, `win32 x64`, Node v26.15.1                                                                                                                                              |
| Topology     | One API process on loopback: the built `apps/api/dist/server.js`, free port, no gateway or browser in the path                                                                                       |
| Live state   | `REDIS_URL` empty: in-process `MemoryLiveState` (single process); no Redis binary exists on this host                                                                                                |
| Database     | Isolated PostgreSQL 19 database created, migrated and seeded by `tools/isolated-db.mjs`, then dropped; the development database is never touched                                                     |
| API settings | `NODE_ENV=test`, `LOG_LEVEL=error`, `MATCH_TICK_MS=120`, `MATCH_WIDEN_AFTER_SECONDS=20`, `PRESENCE_LEASE_SECONDS=30`, `PRESENCE_GRACE_SECONDS=5`, `WEB_ORIGIN=http://localhost:8080`                 |
| Clients      | `socket.io-client` 4.8.4 from Node: WebSocket transport only, `reconnection: false`, one socket per account                                                                                          |
| Accounts     | 26 real accounts registered and signed in through the public HTTP API (deterministic profile data, server-generated unique tags). 26 logins stay below the product's 60 logins / 15 min per-IP limit |
| Clock        | Wall clock on one host (no clock offset); latencies are `performance.now()` deltas on the client process                                                                                             |

## Documented workload

1. **Baseline** - one Duo pair matched, then 12 sequential chat messages alternating sender, one every 0.7 s, with no other load. This isolates the idle cost of `room:send` -> ack, `message:created` at the peer and the sender echo.
2. **Chat load** - 8 Duo rooms (16 senders) matched, then every sender paces a message every 1.7 s for 19 s (192 messages). Pacing is chosen below the product's own spam budget (6 messages per 10 s per sender) so the measurement reflects normal delivery, not `SPAM_THROTTLED` refusals.
3. **Matching under load** - 3.5 s into the chat load, 8 fresh accounts issue `queue:join` simultaneously without awaiting acks: 4 for Duo (results in 2 rooms) and 4 for Squad (1 room). Latency is measured from the client's `queue:join` call to its `match:found` event, which is what a member experiences as "search time" beyond the server tick.

Every message is a real `room:send` frame with `requestId`, `idempotencyKey`, `clientMessageId` and a short body; peer delivery is the `message:created` event carrying that message, matched back by message id.

## Results

### Baseline, one Duo pair

| Measure                                       | Count | min      | p50            | p95      | max      | mean    |
| --------------------------------------------- | ----- | -------- | -------------- | -------- | -------- | ------- |
| Match latency (`queue:join` -> `match:found`) | 2     | 70.23 ms | 71.67 ms (max) | -        | 71.67 ms | -       |
| `room:send` acknowledgement                   | 12    | 3.01 ms  | 3.20 ms        | 63.03 ms | 63.03 ms | 8.92 ms |
| Peer delivery (`message:created`)             | 12    | 2.68 ms  | 2.92 ms        | 62.69 ms | 62.69 ms | 8.57 ms |
| Sender echo (`message:created`)               | 12    | 2.70 ms  | 2.88 ms        | 62.64 ms | 62.64 ms | 8.57 ms |

12 of 12 messages acknowledged and delivered; 0 missing deliveries; both members matched into the same room.
The 63 ms tail is the first message after room creation (cold path); every later baseline message is a few milliseconds.

### Chat load, 8 Duo rooms / 16 senders

| Measure                           | Count | min     | p50      | p95      | p99      | max      | mean     |
| --------------------------------- | ----- | ------- | -------- | -------- | -------- | -------- | -------- |
| `room:send` acknowledgement       | 192   | 7.52 ms | 11.66 ms | 15.61 ms | 16.53 ms | 16.99 ms | 11.82 ms |
| Peer delivery (`message:created`) | 192   | 7.25 ms | 11.49 ms | 15.36 ms | 16.32 ms | 16.74 ms | 11.61 ms |
| Sender echo (`message:created`)   | 192   | 7.27 ms | 11.48 ms | 15.38 ms | 16.34 ms | 16.76 ms | 11.60 ms |

- 192 of 192 messages acknowledged (8.76 acknowledged messages per second across the 21.9 s window including setup and drain), **0 errors**, **0 missing deliveries**, no spam refusals.
- Setup before the load: all 16 members joined and matched into 8 rooms of exactly two; setup match latency 115.67-152.77 ms (p50 134.46 ms), join ack p50 53.05 ms.

### Matching while chat load is running

| Wave           | Members | Rooms formed | Match latency min | p50      | p95      | max      |
| -------------- | ------- | ------------ | ----------------- | -------- | -------- | -------- |
| Duo (2 rooms)  | 4       | 2            | 70.54 ms          | 71.52 ms | 76.15 ms | 76.15 ms |
| Squad (1 room) | 4       | 1            | 79.14 ms          | 80.31 ms | 82.53 ms | 82.53 ms |
| Combined       | 8       | 3            | 70.54 ms          | 76.15 ms | 82.53 ms | 82.53 ms |

All 8 joins succeeded (`allErrors: []`), every Duo member landed in one of two rooms and all four Squad members in the one Squad room.
Match latency sits just above one 120 ms server tick (optimal tick alignment is ~60 ms on average, up to ~120 ms plus join handling), so adding 8 concurrent queue joins under chat load did not visibly slow matching on this host.

## What this measurement does and does not show

- **Shown:** on one loopback host with one API process and in-process live state, 16 simultaneous senders at 1.7 s pacing and a mixed Duo/Squad queue wave were all served without errors, with chat acknowledgement and peer delivery p99 under 17 ms and matching p99 at 83 ms.
- **Not shown:** production capacity, multi-process fan-out (unverified because no Redis binary or Docker exists on this host), behaviour over a real network or TLS, database write throughput under sustained load, game move traffic, browser rendering cost, memory growth, or long-duration stability. A single run on a development machine has run-to-run variance (the baseline's first-message tail is one example).
- No product latency target exists in the kit that these numbers are compared against; they are recorded as a reproducible baseline for later environments.

## Defect found and fixed while measuring (P23.05)

The first measurement run failed while registering accounts concurrently: registrations choosing the same catalog major (and the same never-before-seen typed hobby) at the same moment raced on `departments_university_id_slug_key` / `hobbies_slug_key` - Prisma's nested `upsert` reads then inserts - and some callers received a spurious `409 CONFLICT`.
`packages/db/src/repositories/registration.ts` now materialises department and hobby rows with single atomic `INSERT ... ON CONFLICT DO UPDATE` statements (`upsertDepartment`, `upsertHobby`), still inside the registration transaction, and keeps the existing row (and catalog spelling) on conflict. Regression test: `tests/integration/registration.test.ts` > "registers concurrent accounts sharing a brand-new department and typed hobby without a spurious conflict (Phase 23 regression)".
The measurement above is from the run after that fix.

## Reproduce

```powershell
pnpm build
node tools/measure-load.mjs
```

The script creates its own isolated database (`getconnected_load_*`), starts the built API on a free loopback port, registers and signs in 26 accounts through the HTTP API, runs the baseline, the chat load and the matching wave, stops the API, drops only its isolated database and rewrites `artifacts/phase23/load.json`. It needs PostgreSQL reachable with the root `.env` credentials and ports free; nothing else from the app has to be running.
