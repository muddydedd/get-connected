# getconnected · Minimal Retro v2
## DeepSeek Flash V4.1 · 24 build prompts

### Start here

1. Extract the complete kit. Use one project folder for all 24 phases. Place the included **design/** folder at its root with its internal paths intact. Keep it private and outside the deployed public directory. Keep the guide and prompt files wherever convenient.
2. Open **Guide.html** in a browser. Select **Phase 01** and copy its prompt into DeepSeek with project access. Each phase is self-contained when DeepSeek can inspect the checkout. You do not need the earlier master prompt.
3. If work already exists, use **Helper 03** first. Reconcile the current project with v2. Resume at the earliest missing dependency and use the phase prompts as incremental changes. Keep working code and data.
4. For chat-only use, attach the relevant numbered PNGs and matching HTML, reference.css, design/README.md, your latest project ledger and the specific code files needed. Add the actual assets to your project. If the chat cannot read images, use the HTML and CSS and run visual tests in your local project. File paths in a pasted prompt alone do not provide access.
5. Check the new implementation and tests. Carry forward PROJECT_PROGRESS.md, docs/BUILD.md, docs/CONTRACTS.md and docs/UI-COVERAGE.md. Save a checkpoint after each phase. Use the five helper prompts for interruptions, failed tests, fresh chats, release reviews and visual corrections.
6. Phase 23 verifies all 54 states, hidden interactions and original capabilities. Phase 24 prepares deployment. No prompt authorizes public release.

### What controls the design

The 54 approved Minimal Retro images replace older layouts. Each has a matching HTML reference, along with common CSS, original artwork and local fonts. Phase prompts preserve the 119 original requirement IDs and add 24 UI obligations. The minimal resting screen is one state of the feature. Secondary actions must still work.

- Desktop uses 1440 × 960 CSS pixels at 1.5×. Full-page heights may vary. Phones 52 and 53 use 430 × 900 at 3×. Other responsive states are inferred and must be tested.
- The avatars and the Ludo and Chess boards are unchanged. Use subtle retro accents and keep play controls and chat compact. A blurred background in 51 does not relax the Duo-only Chess rule.
- Recovery retains the extra one-time code from the earlier master plan. Guests have temporary profiles and safety state. The fifth confirmed violation triggers a 600-second penalty. Production decisions about age eligibility, data coverage, artwork rights and legal copy remain open until verified.
- The QA tool measures independently captured screens from the implemented app. Re-rendering the references alone cannot pass a product phase.

## Phase index

| Phase | Build | New screen IDs |
|---|---|---|
| 01 | Project foundation and build contract | Integration |
| 02 | Data model, migrations and trust boundaries | Integration |
| 03 | Bangladesh universities, majors and interests | Integration |
| 04 | Minimal Retro components and four themes | 38, 39 |
| 05 | Single-screen homepage and public pages | 01, 28, 29, 30 |
| 06 | Registration and unique identity | 02, 40, 41, 42, 43, 44 |
| 07 | Login, recovery and one-time guests | 03, 04, 05, 06, 49 |
| 08 | Dashboard, profile and account settings | 13, 15, 20, 21, 22, 23, 24, 54 |
| 09 | Anime and Sakura profiles on desktop and mobile | 14, 45, 46, 47, 52, 53 |
| 10 | Friends, requests and blocking | 16, 17 |
| 11 | Socket transport and live presence | 50 |
| 12 | Room selection and interest-first matchmaking | 07, 08 |
| 13 | Multilingual moderation and ten-minute penalties | 25, 48 |
| 14 | Duo and Squad real-time chat | 09, 10 |
| 15 | Reporting, evidence and footer feedback | 26, 27 |
| 16 | Private messages, notifications and friend rooms | 18, 19 |
| 17 | Shared multiplayer runtime and sound | 51 |
| 18 | Multiplayer Ludo for two and four | 11 |
| 19 | Multiplayer Chess for two | 12 |
| 20 | Owner-only administration and review | 31, 33, 34, 36, 37 |
| 21 | Live statistics and analytics | 32, 35 |
| 22 | Responsive layouts, accessibility, privacy and speed | All 54 |
| 23 | Audit all 54 designs and every working feature | All 54 |
| 24 | Reproducible deployment and handover | All 54 |

## Screen index

| File | Phase | Route or context | Reference state |
|---|---|---|---|
| 01-landing-page.png | 05 | / | Anonymous, desktop, subdued hero, 1,284 online only in test. |
| 02-sign-up.png | 06 | /signup | Step 1, nickname Muddy, masked password and confirmation. |
| 03-login.png | 07 | /login | Known full ID and masked password, remember-me selected. |
| 04-forgot-password.png | 07 | /forgot-password | Saved ID, DOB and university, answer field empty. |
| 05-reset-password.png | 07 | /reset-password | After identity check, single-use code and new password form. |
| 06-guest-nickname-entry.png | 07 | /guest | Nickname NightOwl, no other personal fields. |
| 07-room-selection.png | 12 | /rooms | Member, two unselected rows, Duo then Squad. |
| 08-matchmaking.png | 12 | /matchmaking | Duo queue, elapsed 00:08, frozen motif. |
| 09-duo-chat.png | 14 | /room/:id | Duo with Nadia, shared music and gaming, typing visible. |
| 10-squad-chat.png | 14 | /room/:id | Squad of four, named incoming messages and Rafi typing. |
| 11-multiplayer-ludo.png | 18 | /room/:id/ludo | Squad, in progress, local turn and chat open. |
| 12-multiplayer-chess.png | 19 | /room/:id/chess | Blitz after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6, White to play. |
| 13-user-dashboard.png | 08 | /dashboard | Muddy home, katana strip and three recent chats. |
| 14-user-profile.png | 09 | /profile/:id | Viewing Muddy, nonfriend, Crimson Night, desktop. |
| 15-edit-profile.png | 08 | /settings/profile | Own editable profile with stable account tag. |
| 16-friends.png | 10 | /friends | Six visible entries, three pending requests in the tab. |
| 17-friend-requests.png | 10 | /friends/requests | Three incoming requests and decision actions. |
| 18-private-messages.png | 16 | /messages/:id | Friend DM with Nadia, chat list and typing. |
| 19-notifications.png | 16 | /notifications | Mixed events in All activity, unread tab available. |
| 20-interests-and-hobbies.png | 08 | /settings/interests | Interests and typed hobby tags. |
| 21-appearance-settings.png | 08 | /settings/appearance | Crimson Night selected, profile effects and motion setting. |
| 22-account-settings.png | 08 | /settings/account | ID, DOB, sessions and account deletion. |
| 23-privacy-settings.png | 08 | /settings/privacy | Age hidden, discovery, presence and common interests on. |
| 24-security-settings.png | 08 | /settings/security | Password, answer, backup codes and two sessions. |
| 25-penalty-countdown.png | 13 | /penalty | Restriction active, 09:42 remaining, appeal link. |
| 26-report-user.png | 15 | /room/:id | Report Rafi from Squad, category selected, evidence checked. |
| 27-feedback.png | 15 | /feedback | Member review, four stars, Matchmaking, unsent. |
| 28-community-guidelines.png | 05 | /guidelines | Five community rules, back navigation. |
| 29-privacy-policy.png | 05 | /privacy | Privacy policy draft with five sections. |
| 30-terms-and-conditions.png | 05 | /terms | Terms draft with five sections. |
| 31-admin-login.png | 20 | /admin/login | Owner credentials and authenticator challenge. |
| 32-admin-dashboard.png | 21 | /admin | Owner authorized, active users chart and reports. |
| 33-admin-user-management.png | 20 | /admin/users | Owner user directory, first page. |
| 34-admin-report-management.png | 20 | /admin/reports | Owner report queue with status tabs. |
| 35-admin-analytics.png | 21 | /admin/analytics | 30-day owner analytics, rollups and breakdowns. |
| 36-admin-feedback-management.png | 20 | /admin/feedback | Owner inbox with reviews and rating filter. |
| 37-admin-penalty-management.png | 20 | /admin/penalties | Active sanctions and appeals. |
| 38-custom-404.png | 04 | /missing | Custom 404 via unknown route. |
| 39-error-and-offline-states.png | 04 | offline boundary | Network offline, try again. |
| 40-signup-personal-details.png | 06 | /signup | Step 2, gender and date-only DOB with calculated age. |
| 41-signup-university.png | 06 | /signup | Step 3, North South University and CSE. |
| 42-signup-interests.png | 06 | /signup | Step 4, optional interests and hobby hashtags. |
| 43-signup-recovery.png | 06 | /signup | Step 5, security question and terms consent. |
| 44-signup-complete.png | 06 | /signup | Step 6, full handle, copy and recovery codes. |
| 45-sakura-profile.png | 09 | /profile/:id | Viewing Nadia, Sakura Pink cassette profile, desktop. |
| 46-monochrome-profile.png | 09 | /profile/:id | Muddy self-view, Monochrome, Edit profile. |
| 47-pure-light-profile.png | 09 | /profile/:id | Muddy self-view, Pure Light, Edit profile. |
| 48-final-warning.png | 13 | /room/:id | Final warning after fourth violation, zero lives. |
| 49-guest-signup-prompt.png | 07 | /room/:id | Guest tries adding a friend, signup dialog. |
| 50-connection-error.png | 11 | connection boundary | Server unavailable with reconnect action. |
| 51-game-invitation.png | 17 | /room/:id | Chess invitation from Nadia with accept and decline. |
| 52-sakura-mobile.png | 09 | /profile/:id | Nadia’s Sakura profile on phone, mutual friends. |
| 53-samurai-mobile.png | 09 | /profile/:id | Muddy’s anime and katana profile on phone. |
| 54-avatar-gallery.png | 08 | /settings/profile | Avatar picker showing the approved 16 entries. |

## Original feature coverage

1. Role and execution rules → 01–24
2. Project overview and entry journeys → 01,05–08,12,14
3. Technology stack → 01,02,04,05,11,17–19,24
4. UI/UX and motion → 04,05,08,09,12,22
5. Four themes → 04,08,09,22
6. Landing page → 05,07,11,15
7. User entry and guests → 06,07,12
8. Registration → 03,06
9. Unique IDs → 02,06,07
10. Login and recovery → 06,07,08
11. Interests and hobbies → 03,06,08,12
12. Matchmaking → 11,12
13. Real-time chat → 11,13,14
14. Friends → 10,11,16
15. Dashboard and profiles → 08,09,21
16. Exclusive profile effects → 09
17. Multiplayer games and sound → 17–19
18. Moderation and penalties → 13,14,16,20
19. Reports → 15,20
20. Owner panel → 20,21
21. Feedback and reviews → 15,20
22. Database → 02,03,24
23. Security, privacy and safety → 02,06,07,10–16,20,22,23
24. Performance → 04,05,11,12,17–19,22,23
25. Required pages → 01,22,23
26. Development sequence → 01–24
27. Strict development rules → 01–24
28. Deliverables → 01–24
29. Final design direction → 04,05,08,09,12,14,17–19,22


## Phase 01 · Project foundation and build contract

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 01 OF 24
Project foundation and build contract

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Create a runnable TypeScript workspace and a persistent handoff system so each later phase can start in a fresh chat.

Prerequisites
A new project with the design/ folder or the existing getconnected checkout. Inspect it before changing files.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Related references for continuity only • 01 landing page, 13 user dashboard, 14 user profile, 45 sakura profile, 52 sakura mobile, 53 samurai mobile

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI01  Treat design/ as read-only input. Verify the 54 manifest entries, PNG/HTML pairs, assets and licenses. Add a docs/UI-COVERAGE.md ledger keyed by screen ID, owner phase, route/state, trigger, role, fixture, viewport, test, observed result and evidence. Scaffold a visual test command using Playwright, pngjs and the actual product server. Keep design files out of deploy outputs. If an older checkout exists, audit prior phases first and make incremental changes.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P01.01  Act as the lead engineer for getconnected, a social platform for students at different universities in Bangladesh. Accounts and one-time guests meet in real two- or four-person rooms, talk, play and make friends. The owner alone administers the service.

P01.02  Print a compact architecture, proposed file tree, database ownership diagram and build order. Then implement the foundation in this response. Preserve working code in an existing repository. Explain any necessary stack deviation once.

P01.03  Use a pnpm workspace with apps/web (Next.js App Router, React, TypeScript, Tailwind), apps/api (long-running Node.js, Express, Socket.IO), packages/contracts (Zod DTOs and typed events) and packages/db (Prisma, PostgreSQL). Redis holds live state. Serve /api and /socket.io on one browser origin through a WebSocket-capable proxy. Keep business rules on the server.

P01.04  Resolve compatible stable versions from available package metadata, pin Node and pnpm and commit a lockfile to the project files. Never invent latest versions. Use strict TS, ESLint, formatting, Vitest, integration tests and Playwright. Prepare workspace commands for dev, build, start, lint, typecheck, test, test:integration and test:e2e. Empty suites must be reported as pending.

P01.05  Create local Docker Compose services for PostgreSQL and Redis with health checks, protected local defaults and named volumes. Add validated environment loading, .env.example with non-secret examples, .gitignore, README setup steps and graceful shutdown. Provide GET /api/health/live and /api/health/ready with safe dependency status.

P01.06  Write docs/BUILD.md with the supplied roadmap, invariants, architectural decisions, commands, file boundaries and local-only status. Initialize docs/CONTRACTS.md and PROJECT_PROGRESS.md with all 24 phases, stable requirement IDs, dependencies, deferred integrations and evidence fields. Store no secrets or personal data in handoffs.

Acceptance checks
• Prove fresh install from the lockfile, local services healthy, web renders the product name, API liveness succeeds, dependency failure changes readiness and validation rejects an invalid environment. Run initial build, lint, typecheck and smoke tests.
• Show the exact working directory and commands for the next session. List unresolved issues without falsely marking later work complete.
• Check all entries resolve and the ledger has 54 distinct IDs. Smoke-test the visual harness without labeling reference-only renders as product tests.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Save this roadmap and master-section index in docs/BUILD.md. Load all 54 screen records from design/screens.json into the ledger. Later numbered prompts provide each new set of detailed task IDs.
01  Project foundation and build contract
02  Data model, migrations and trust boundaries
03  Bangladesh universities, majors and interests
04  Minimal Retro components and four themes
05  Single-screen homepage and public pages
06  Registration and unique identity
07  Login, recovery and one-time guests
08  Dashboard, profile and account settings
09  Anime and Sakura profiles on desktop and mobile
10  Friends, requests and blocking
11  Socket transport and live presence
12  Room selection and interest-first matchmaking
13  Multilingual moderation and ten-minute penalties
14  Duo and Squad real-time chat
15  Reporting, evidence and footer feedback
16  Private messages, notifications and friend rooms
17  Shared multiplayer runtime and sound
18  Multiplayer Ludo for two and four
19  Multiplayer Chess for two
20  Owner-only administration and review
21  Live statistics and analytics
22  Responsive layouts, accessibility, privacy and speed
23  Audit all 54 designs and every working feature
24  Reproducible deployment and handover

Master sections → phases
01. Role and execution rules → 01–24
02. Project overview and entry journeys → 01,05–08,12,14
03. Technology stack → 01,02,04,05,11,17–19,24
04. UI/UX and motion → 04,05,08,09,12,22
05. Four themes → 04,08,09,22
06. Landing page → 05,07,11,15
07. User entry and guests → 06,07,12
08. Registration → 03,06
09. Unique IDs → 02,06,07
10. Login and recovery → 06,07,08
11. Interests and hobbies → 03,06,08,12
12. Matchmaking → 11,12
13. Real-time chat → 11,13,14
14. Friends → 10,11,16
15. Dashboard and profiles → 08,09,21
16. Exclusive profile effects → 09
17. Multiplayer games and sound → 17–19
18. Moderation and penalties → 13,14,16,20
19. Reports → 15,20
20. Owner panel → 20,21
21. Feedback and reviews → 15,20
22. Database → 02,03,24
23. Security, privacy and safety → 02,06,07,10–16,20,22,23
24. Performance → 04,05,11,12,17–19,22,23
25. Required pages → 01,22,23
26. Development sequence → 01–24
27. Strict development rules → 01–24
28. Deliverables → 01–24
29. Final design direction → 04,05,08,09,12,14,17–19,22

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 02 · Data model, migrations and trust boundaries

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 02 OF 24
Data model, migrations and trust boundaries

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Build the persistence layer, ephemeral state contract and shared validation rules.

Prerequisites
01 workspace, docs/BUILD.md and environment schema.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Related references for continuity only • 13 user dashboard, 14 user profile, 21 appearance settings, 45 sakura profile, 54 avatar gallery

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI02  Store a stable opaque avatar key, profile effect collection, site theme and motion preference independently. Map the selected sprite cell on the server. Never infer the logged-in role from demo artwork. Model separate summary, public profile, self profile and authorized details projections. Keep hover state and presentation-only flags out of SQL.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P02.01  Model User, Profile, Settings, Session, RecoveryCode, University, Department, Interest, Hobby, user joins, FriendRequest, Friendship, Block, Conversation, Message, ReadCursor, Notification, Report, Evidence, ModerationEvent, Penalty, Appeal, Feedback, GameResult, GameParticipant, MatchHistory, AnalyticsBucket and AdminAuditLog. Document equivalent consolidations. Keep credentials and private fields out of public DTOs.

P02.02  Use internal IDs, a globally unique four-character uppercase A–Z/0–9 tag stored as text, a normalized nickname lookup key, a date-only DOB, timestamps in UTC, foreign keys, deletion policies, enum/check constraints and indexes for actual access paths. Enforce one friendship per unordered pair, one pending request per pair, no self-links, unique game settlement and at most one owner. Use transaction-safe writes.

P02.03  Document durable versus temporary records. Redis holds guest sessions, queues, presence leases, live room membership, temporary chat buffers, active games, invitation state, rate limits and short-lived guest penalties. Document key prefixes, access checks, atomic transitions, TTL renewal and cleanup on leave, expiry, disconnect and crash. Never persist routine stranger chat or guest identities in SQL.

P02.04  Add a retention table covering reports, selected evidence, account activity, feedback, login attempts and audit logs. Mark policy durations as proposed where unspecified. Keep only anonymous aggregate metrics for guests apart from explicitly submitted reports/feedback and necessary temporary safety state. Review Redis persistence and logs for accidental retention.

P02.05  Create Prisma migrations, an idempotent seed entry point, typed repository boundaries, API error codes, request IDs, safe logging, pagination conventions and shared validation. Use separate isolated test resources. No destructive reset of existing data.

Acceptance checks
• Apply migrations to an empty test database, rerun seed twice, verify unique and foreign-key failures, transaction rollback, pagination and indexed lookup. Check guest key expiry and public DTO redaction. Include a readable ER diagram and Redis lifecycle table.
• Verify theme and collection overrides round-trip and private fields cannot enter public profiles. Keep this phase backend-only.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 03 · Bangladesh universities, majors and interests

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 03 OF 24
Bangladesh universities, majors and interests

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Deliver searchable, traceable academic and interest datasets with an update process.

Prerequisites
02 schema and seed entry point.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Related references for continuity only • 20 interests and hobbies, 40 signup personal details, 41 signup university, 42 signup interests

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI03  Supply full searchable catalogs behind compact comboboxes. Seed the illustrated labels and examples only when verified. Keep Bengali and Latin names searchable. Put additional categories in an expanded search or scroll state. School abbreviation is display text, never the primary key.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P03.01  Build a source manifest from official Bangladesh UGC and relevant government/regulator directories. Cover all recognized public, private, international, engineering, science and technology, agricultural, medical and specialized universities operating in Bangladesh. Track source URL, retrieval date, recognition status, stable ID, full name, verified short form, aliases, type and location. Handle renames, collisions and inactive entries without breaking existing profiles.

P03.02  Reconcile imported records against dated source totals and lists. Report unmatched names, unsupported sources and missing abbreviations in docs/DATA-COVERAGE.md. If sources are inaccessible, use clearly marked partial data, supply an importer and keep the full-coverage check open. Never fabricate institutions, citations, abbreviations or coverage.

P03.03  Regression examples include NSU, BRACU, DU, BUET, AIUB, IUB, EWU, UIU, DIU and IUBAT. Support queries by short name, full name and available Bangla aliases. Return stable IDs for both signup and recovery. Provide a missing-university request flow without auto-verifying submissions.

P03.04  Seed a comprehensive searchable subject catalog. Include CSE, EEE, CS, SWE, CE, ME, architecture, textiles, BBA, economics, English, law, pharmacy, math, physics, chemistry, biotechnology, microbiology, medicine, accounting, finance, marketing, management, international relations, psychology, sociology, media and communication, data science, AI and cybersecurity. Cover arts, agriculture, education, health and other subjects from source catalogs. Support validated custom majors. Do not invent institution-specific offerings.

P03.05  Seed expandable interest categories for academic discussions, science, mathematics, literature, books, gaming, esports, music, K-pop, movies, anime, manga, entertainment, technology, programming, AI, photography, fashion, sports, football, cricket, fitness, travel, food, art, design, entrepreneurship, business, finance, history, philosophy, psychology, space, cars, motorcycles, memes and content creation.

P03.06  Provide read-only search endpoints with bounded results, validation and accessible labels. Add suggestion data for free-text hobbies such as #Gardening #Gaming #Reading #Photography #Cooking #Drawing #Travelling #Coding #Singing #Football #Chess #Cycling #Writing #WatchingAnime. Preserve Bangla Unicode. Use a shared normalization function for deduplication and matching.

Acceptance checks
• Run a repeatable source import and diff, test a rename, duplicate abbreviations, Unicode search, NSU lookup, a custom major and case-equivalent tags. Show source counts and clearly state which coverage checks remain open.
• Test NSU, CSE, Bangla, long labels and missing records against endpoint contracts. No permanent catalog truncation to the nine visible choices.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 04 · Minimal Retro components and four themes

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 04 OF 24
Minimal Retro components and four themes

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Create the visual system and reusable accessible components before building product pages.

Prerequisites
01–03 workspace, data contracts and catalog endpoints.

Screen ownership
• 38-custom-404.png  |  /missing  |  Custom 404 via unknown route.
• 39-error-and-offline-states.png  |  offline boundary  |  Network offline, try again.
Related references for continuity only • 01 landing page, 03 login, 10 squad chat, 13 user dashboard, 14 user profile, 21 appearance settings, 45 sakura profile, 46 monochrome profile, 47 pure light profile, 52 sakura mobile, 53 samurai mobile

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI04  Build public, member, game, profile and admin shells as composable variants. Match desktop 92px header, 76px side insets, 32px pixel wordmark, 61/49/30px pixel h1/h2/h3, 16px DM Sans body and 13px IBM Plex Mono metadata. Use the final cascade and inline exceptions. Set the custom 404, offline and connection shells now. Provide keyboard labels on icon-only actions. Defer final reconnect integration to 11.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P04.01  Create a typed component library from design/html/reference.css and the markup for the supplied states. Preserve the pixel speech-heart SVG, lowercase getconnected, Jersey 10 display text, DM Sans body, IBM Plex Mono metadata, Silkscreen labels where used, and the matching Pixelarticons SVG paths. Self-host bundled fonts with their licenses. Add a compatible Bengali fallback only for missing glyphs. Use semantic buttons, labels, links and landmarks with accessible names. Keep retro styling subtle.

P04.02  Read the final computed cascade. Crimson Night uses #101013 background, #19191d surface, #222227 soft surface, #ece9e6 text, #a9a6ae muted, #2c2b31 rule, #e5949e accent, #a34956 primary and #9cb7a3 online. Implement the exact .pink, .mono and .light overrides for Sakura Pink, Monochrome and Pure Light. Match the stepped CTA clip path, 6px fields, square presence dot and restrained one-pixel borders. Do not substitute generic framework defaults.

P04.03  Build a keyboard-accessible switcher with no first-paint flash or hydration mismatch. Remember guest theme only on device. Define account sync to wire in 08, with signed-in preference taking precedence. Let WebGL materials inherit theme changes.

P04.04  Create responsive shells, navigation, button/input states, searchable combobox, tags, avatar, dialog, drawer, toast, loading skeletons, empty/error/offline states, 404, error boundaries and focus management. Use Zustand only where useful. Never keep credentials in a persistent client store.

P04.05  Define opt-in, low-amplitude motion for liquid artwork and profile covers. Use short opacity or position transitions for dialog, hover, focus and route changes. Use CSS first, Framer Motion or GSAP only for motion that needs it. Every resting frame must match the reference. Honor reduced motion. No sitewide glow, screen distortion, parallax text or decorative panel stacks. Keep any component gallery private to development.

Acceptance checks
• Check all four themes across reloads and first paint, keyboard navigation, focus return, mobile touch targets, 200% zoom, reduced motion and contrast. Capture desktop and mobile component screenshots if available. Verify no guest personal data is persisted.
• Test focus, keyboard, long Bangla strings and accessible touch targets without enlarging the visible icons. Check computed tokens against the supplied HTML and capture 38 and 39.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 05 · Single-screen homepage and public pages

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 05 OF 24
Single-screen homepage and public pages

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Make the public first impression memorable, quick to load and useful without WebGL.

Prerequisites
04 theme tokens, layout and motion primitives.

Screen ownership
• 01-landing-page.png  |  /  |  Anonymous, desktop, subdued hero, 1,284 online only in test.
• 28-community-guidelines.png  |  /guidelines  |  Five community rules, back navigation.
• 29-privacy-policy.png  |  /privacy  |  Privacy policy draft with five sections.
• 30-terms-and-conditions.png  |  /terms  |  Terms draft with five sections.
Related references for continuity only • 02 sign up, 03 login, 06 guest nickname entry, 27 feedback

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI05  At desktop use the reference 92px header, centered 770px hero and 98px footer. Preserve the exact arrow, lowercase spelling, punctuation and whitespace. Keep extra information behind footer links, overlays or their own routes. Do not stack feature cards under this hero. Include accessible legal links from Guidelines and the signup terms area.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P05.01  Reproduce 01 at /. Desktop is one viewport. Top left opens Home via the exact logo. Top right has the theme icon, “Log in” and “Sign up”. Center the artwork above “Meet beyond your campus.” with “campus.” in muted rose. Use “Chat and play with university students across Bangladesh.”, “Start talking” with arrow, and “No account needed”. Route guests through nickname entry, signed-in members directly to rooms.

P05.02  Use the actual hero.png glass chat bubbles at 169 CSS px in the 295 × 192 centered motif with the supplied sparse pixel stars and screen blend. Keep this exact resting image. Lazy-load a compact Three.js / React Three Fiber scene with a restrained liquid reflection or depth effect on interaction, bound to the motif only. Keep no-motion and first paint identical. No oversized side illustration or extra CTAs.

P05.03  Use a lightweight original static fallback for reduced motion, unsupported WebGL or resource pressure. Keep text and navigation usable while the scene loads. Cap pixel ratio and draw calls, pause when hidden, dispose GPU resources on unmount and handle context loss.

P05.04  Keep the footer online count on the left, then How it works, Games, Guidelines and Feedback on the right. Use secondary accessible views for Duo/Squad explanations, matching rules, profiles and FAQ under How it works, and explain Ludo and Chess under Games. Expose safety, privacy and terms via Guidelines and signup. Build 28–30 as readable single-column policy drafts aligned with actual behavior. Flag policy review. Do not claim student verification.

P05.05  Wire the public views now. Track staged links for signup (06), login and guests (07), real presence (11), rooms (12), feedback (15) and play (17–19). Enable each as it becomes real. Use exact fixture values only during visual QA. Keep production entry points truthful while staged and retest every CTA after integration.

Acceptance checks
• Check navigation and secondary views on desktop and mobile. Confirm no horizontal clipping at 360px, readable hero without canvas, visible motion on supported devices, theme response, keyboard access, paused hidden scenes and clean teardown. Record initial bundle and render measurements.
• Capture 01 and 28–30. Confirm no extra desktop scroll on 01, full-page captures of long policy text and working navigation back. Recheck after 07, 11 and 15.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 06 · Registration and unique identity

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 06 OF 24
Registration and unique identity

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Build the complete six-step signup journey and server-side account creation.

Prerequisites
02–05 data model, catalog endpoints, design system and landing.

Screen ownership
• 02-sign-up.png  |  /signup  |  Step 1, nickname Muddy, masked password and confirmation.
• 40-signup-personal-details.png  |  /signup  |  Step 2, gender and date-only DOB with calculated age.
• 41-signup-university.png  |  /signup  |  Step 3, North South University and CSE.
• 42-signup-interests.png  |  /signup  |  Step 4, optional interests and hobby hashtags.
• 43-signup-recovery.png  |  /signup  |  Step 5, security question and terms consent.
• 44-signup-complete.png  |  /signup  |  Step 6, full handle, copy and recovery codes.
Related references for continuity only • 03 login, 20 interests and hobbies

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI06  Render one 422px centered form column with six thin progress segments, back navigation and the exact 02 → 40 → 41 → 42 → 43 → 44 sequence. Step 4 accepts empty selections via Continue. Wire terms and privacy before acceptance. Step 6 exposes the recovery download once. Keep code contents out of screenshots. Preserve exact success layout and route Open dashboard to 13 when available.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P06.01  Implement /signup with animated progress, inline errors, safe back navigation, password visibility and strength meter. Keep unfinished sensitive input in memory only. Steps are 1 nickname or real name plus password and confirmation, 2 Male/Female and DOB with automatic age, 3 searchable university and major or validated custom major, 4 optional interests and hobbies, 5 “What is your favorite food?”, 6 success with copyable full identity.

P06.02  Compute age on client and server using calendar dates in Asia/Dhaka. Handle leap days, birthdays and invalid/future dates. Make age eligibility configurable and document the owner decision required before public use. Never expose DOB publicly.

P06.03  Use animated multi-select interest chips with icons. Hobbies are typed hashtags with autocomplete suggestions, paste, enter, removal and Unicode-aware duplicate prevention. Allow empty interest and hobby sets. Reuse this editor in 08.

P06.04  Implement POST /api/auth/register. Validate all fields server-side, reject ambiguous # or control characters in names, preserve display spelling and allow repeated nicknames. Use Argon2id with distinct salts for passwords and normalized food answers. Do not log secrets, store confirmation or return hashes.

P06.05  Generate uniformly random four-character tags from uppercase letters and digits using cryptographic randomness, preserving leading zeros. A tag can be numeric, alphabetic or mixed. Enforce global tag uniqueness in SQL, retry only tag conflicts with a bounded limit and handle exhaustion. Complete user, profile, settings and joins atomically. Use a separate internal ID.

P06.06  Show identities such as Muddy#4Y22, Muddy#9280 or Muddy#Y2US. Generate high-entropy single-use recovery codes, store only hashes and display once with copy/download and a clear save reminder. Wire landing signup actions. Until 07, keep completion on a working success view.

Acceptance checks
• Test two identical nicknames, numeric and leading-zero tags, forced concurrent collisions, partial transaction failure, skipped hobbies, Bangla input, invalid form data, answer normalization, birthday edge cases, clipboard fallback and one-time code visibility. Inspect logs and response DTOs for secret leakage.
• Capture all six steps from isolated fixtures. Test backward navigation without password persistence, service errors, age recalculation, copy, recovery download and duplicate submits.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 07 · Login, recovery and one-time guests

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 07 OF 24
Login, recovery and one-time guests

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Finish authentication and give guests a short path to room selection.

Prerequisites
06 registration, recovery codes and public identity rules.

Screen ownership
• 03-login.png  |  /login  |  Known full ID and masked password, remember-me selected.
• 04-forgot-password.png  |  /forgot-password  |  Saved ID, DOB and university, answer field empty.
• 05-reset-password.png  |  /reset-password  |  After identity check, single-use code and new password form.
• 06-guest-nickname-entry.png  |  /guest  |  Nickname NightOwl, no other personal fields.
• 49-guest-signup-prompt.png  |  /room/:id  |  Guest tries adding a friend, signup dialog.
Related references for continuity only • 01 landing page, 02 sign up, 07 room selection, 09 duo chat, 10 squad chat, 13 user dashboard, 25 penalty countdown

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI07  Match 03–06 without side illustrations. Keep Remember me, Forgot password, one-time-code entry and the guest nickname call to action. Open 49 as an accessible guest-only benefits dialog from every restricted feature. Continue as guest restores focus. Create account starts 02. Do not silently retain a guest room after sign-in.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P07.01  Implement /login with case-insensitive complete Name#TAG lookup, password, Remember Me, password visibility, forgot-password link and logout. Use opaque rotating server sessions, hashed session tokens at rest, HttpOnly SameSite cookies, Secure in production, explicit expiries, session revocation, trusted-origin and CSRF checks, validation, generic failures and rate limits. Authenticated pages must not leak through shared caches.

P07.02  Implement /forgot-password and /reset-password. Collect full identity, DOB, university ID and normalized favorite-food answer. Require an unused recovery code from 06 as an additional proof before a real reset. Explain this extra protection in the UI. Never let the four guessable answers alone take over an account.

P07.03  Validate on the server with attempt throttling, temporary lockouts and indistinguishable failure messages. Exchange successful verification for a short-lived, one-use reset session. Atomically change the password, consume proof, revoke old sessions and invalidate outstanding reset tokens and live access. Reissue recovery codes securely after reauthentication.

P07.04  Implement /guest with only a nickname and Continue. Create a random, expiring server-side guest identity in Redis with a browser-session cookie. No database user, durable profile, guest message archive or invented university/gender. Expire abandoned sessions, provide End session and separate temporary penalty enforcement from ordinary session cleanup.

P07.05  Define server guards for anonymous, guest, member and owner access. Reserve exclusive profile effects and friendships for accounts. Restricted guest actions open a concise signup-benefits dialog linking to /signup. Enable entry CTAs now. Send guests to /rooms and members to /dashboard when ready. Use a truthful interim signed-in status view until those phases land.

Acceptance checks
• Exercise registration to login to logout, case-insensitive handles, Remember Me, invalid credentials, CSRF rejection, expiry, duplicate reset use, concurrent recovery, revoked sessions and guest expiry. Verify guest signup prompts and no permanent guest row. Confirm all three landing choices work.
• Test 49 with an isolated chat fixture until 14 connects the real flow. Verify guest users cannot bypass the gate through an API or socket.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 08 · Dashboard, profile and account settings

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 08 OF 24
Dashboard, profile and account settings

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Give members a useful home with editable data and deliberate privacy boundaries.

Prerequisites
06–07 account, guest, session and tag editor components.

Screen ownership
• 13-user-dashboard.png  |  /dashboard  |  Muddy home, katana strip and three recent chats.
• 15-edit-profile.png  |  /settings/profile  |  Own editable profile with stable account tag.
• 20-interests-and-hobbies.png  |  /settings/interests  |  Interests and typed hobby tags.
• 21-appearance-settings.png  |  /settings/appearance  |  Crimson Night selected, profile effects and motion setting.
• 22-account-settings.png  |  /settings/account  |  ID, DOB, sessions and account deletion.
• 23-privacy-settings.png  |  /settings/privacy  |  Age hidden, discovery, presence and common interests on.
• 24-security-settings.png  |  /settings/security  |  Password, answer, backup codes and two sessions.
• 54-avatar-gallery.png  |  /settings/profile  |  Avatar picker showing the approved 16 entries.
Related references for continuity only • 09 duo chat, 14 user profile, 45 sakura profile, 46 monochrome profile, 47 pure light profile, 52 sakura mobile, 53 samurai mobile

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI08  13 uses an 840px central column with profile row, one katana banner, Find a room and three recent chats. View all leads to Messages. Profile/avatar navigation exposes settings, friends, statistics, notifications, privacy, games and logout without new cards. Reuse the six-link settings list on 15 and 20–24 with a 206px rail, 68px gap and 920px shell. Match 54 selection and save. Expose an effects-off control through the selected collection details.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P08.01  Implement /dashboard, /profile/[id], /settings/profile, /settings/interests, /settings/appearance, /settings/account, /settings/privacy and /settings/security. Preserve the compact icon rail and responsive menus. Route via an opaque public reference or URL-encoded full handle. Use 13 for the signed-in home, 14 for another member and 46–47 for self-view. Display only role-appropriate controls.

P08.02  Keep avatar, nickname, copyable tag, university abbreviation, major, gender, presence, bio and selected interests on the compact profile. Put full academic info, permitted age, hobbies, join date, connections, friends, games played and wins behind “More about …”. Show mutual friends where illustrated. Read real data only. Hide private fields and enforce visibility server-side. Never return DOB, recovery details or secrets to peers.

P08.03  Use 54 as the avatar picker. Keep the exact supplied PFP artwork, sprite indices, CSS positions and circular crops. Persist a validated allowlisted avatar ID. Do not offer unused sheet cells. Support bio, nickname, academic information, interests and hashtag edits. Preserve tag and require reauthentication before sensitive changes. Do not regenerate portraits or turn the avatar gallery into an upload-only flow.

P08.04  Sync the four account themes across devices. Add separate profile collection and reduced-motion preferences. Implement privacy controls for age and profile discovery, password change, active session list, revoke other sessions, recovery-code regeneration and logout. Respect field visibility on the server.

P08.05  Prepare working destinations incrementally for matchmaking (12), friends and requests (10), messages and notifications (16), games (17), live status (11), effects (09) and account deletion (22). Track conditional navigation in the ledger.

Acceptance checks
• Test two members with different privacy settings, public versus self DTOs, unauthorized edits, persistence after login on another device, empty stats, guest restrictions and mobile forms. Confirm changing interests updates the matching source of truth without exposing sensitive data.
• Test all seven settings/gallery states and dashboard. Confirm the edit screen is owner-only, pending integrations are tracked and the full user ID can be copied.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 09 · Anime and Sakura profiles on desktop and mobile

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 09 OF 24
Anime and Sakura profiles on desktop and mobile

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Deliver two exclusive, original real-time profile scenes and dashboard previews.

Prerequisites
04–05 rendering budget and fallback system, 08 profile settings.

Screen ownership
• 14-user-profile.png  |  /profile/:id  |  Viewing Muddy, nonfriend, Crimson Night, desktop.
• 45-sakura-profile.png  |  /profile/:id  |  Viewing Nadia, Sakura Pink cassette profile, desktop.
• 46-monochrome-profile.png  |  /profile/:id  |  Muddy self-view, Monochrome, Edit profile.
• 47-pure-light-profile.png  |  /profile/:id  |  Muddy self-view, Pure Light, Edit profile.
• 52-sakura-mobile.png  |  /profile/:id  |  Nadia’s Sakura profile on phone, mutual friends.
• 53-samurai-mobile.png  |  /profile/:id  |  Muddy’s anime and katana profile on phone.
Related references for continuity only • 13 user dashboard, 21 appearance settings, 54 avatar gallery

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI09  Desktop uses a 660px centered profile window with thin 40px title strip, 205px cover and overlapping 111px avatar. Phone uses a 146px cover and 102px avatar. Match the dot, bow or sword, tag, bio, three interest icons and actions. Show Add friend for a nonfriend, Message for existing friends and Edit profile for self. More about opens details. Match layout at both 430px examples. Do not use the older three-panel design.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P09.01  Default female accounts to Sakura and male accounts to Crimson Samurai on initial setup. Members may switch either collection, turn effects off or reduce motion independently of site theme. Persist preferences and enforce entitlement on the server. Guests receive basic profiles only.

P09.02  Match Sakura in 45 and 52. Use tape.png with its getconnected cassette lettering, the supplied kitty.png avatar, the little pixel bow, compact status marker and tinted profile surface. Preserve each asset at rest. Limit liquid highlights, ribbon, petal, heart, sparkle or cloud effects to subtle, transient cover details with a motion-off option. Do not add large floating art or redesign the character.

P09.03  Match Crimson Samurai in 14 and 53. Preserve the approved mature anime avatar from anime.png, small pixel sword, black katana cover from sword.png, red edge, subdued saturation and readable foreground. Add only transient blade glint, restrained embers or subtle response inside the banner. No dragon, samurai kitten, photoreal portraits or changes to profile pictures. Keep 46–47 as the same layout in self-view themes.

P09.04  Build modular React Three Fiber scenes with shared lighting, materials and disposal utilities. Load only the active scene, provide lightweight previews for cards and avoid a full WebGL canvas per participant. Add entrance transitions, hover feedback and a motion-safe static version. Maintain an asset provenance file.

Acceptance checks
• Capture both profiles at phone and desktop widths, test theme independence, stored overrides, guest access denial, keyboard controls, reduced motion, context loss and repeated navigation. Measure GPU/resource cleanup and report any missing assets honestly.
• Capture 14, 45–47, 52–53. Compare crop positions, hair, bow, cassette, katana, typography and header spacing. Verify effect preference and PFP remain independent across reloads.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 10 · Friends, requests and blocking

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 10 OF 24
Friends, requests and blocking

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Implement the durable social graph and enforce relationship constraints before matchmaking.

Prerequisites
02 data constraints, 07 guards and 08 public profiles.

Screen ownership
• 16-friends.png  |  /friends  |  Six visible entries, three pending requests in the tab.
• 17-friend-requests.png  |  /friends/requests  |  Three incoming requests and decision actions.
Related references for continuity only • 13 user dashboard, 14 user profile, 45 sakura profile, 49 guest signup prompt, 52 sakura mobile, 53 samurai mobile

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI10  Use a 736px list view. Friends, Requests and Blocked switch views. Search and Add friend open a compact panel for a full handle. Each overflow menu exposes invite, remove and block where authorized. Put outgoing requests and cancel under Requests. Do not turn rows into a grid of cards.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P10.01  Create a server-authorized social service and responsive /friends and /friends/requests screens. Support exact full-handle lookup including #, profile preview, send, accept, reject, cancel, remove, block and unblock. Show pending, empty, loading and error states. Guest attempts get the signup dialog and API denial.

P10.02  Use transactional operations with unique pair keys. Define a deterministic response to crossed invitations. Prevent duplicates, self-requests and unauthorized acceptance. A block in either direction cancels pending requests, removes friendship, suppresses discovery and invites, denies new messages and disallows future matching. Unblocking must not restore friendships automatically.

P10.03  Create a reusable canInteract policy for later sockets, rooms, games and DMs. Limit account enumeration and apply privacy settings to search results. Do not reveal the blocker. Persist member notifications for requests and decisions. Live delivery and online status follow in 11 and 16.

P10.04  Provide a private blocked-users list. Use temporary Redis block references for guest sessions and cleanup on expiry. Define how active room separation will be invoked in 14.

Acceptance checks
• Test self-request, concurrent duplicate and crossed requests, third-party acceptance, reject, cancel, remove, block both directions, unblock and guest API denial. Verify data and notifications survive member login and do not expose private fields.
• Test request count, reverse requests, removal, unblock and acceptance from a public profile. Keep list states pending live presence and DM integration.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 11 · Socket transport and live presence

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 11 OF 24
Socket transport and live presence

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Establish authenticated realtime infrastructure before building queues and rooms.

Prerequisites
07 session validation, 10 policy service and shared Zod contracts.

Screen ownership
• 50-connection-error.png  |  connection boundary  |  Server unavailable with reconnect action.
Related references for continuity only • 01 landing page, 09 duo chat, 10 squad chat, 13 user dashboard, 16 friends, 18 private messages, 39 error and offline states

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI11  Supply the unobtrusive footer count, small status dots, typing indicator and reconnect state. 39 means the device is offline. 50 means the service connection failed. Preserve draft text in memory and avoid duplicate subscriptions. Never imply availability by showing a placeholder number.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P11.01  Mount Socket.IO on the persistent API, using the existing same-origin proxy. Validate origin and session on connection and revalidate on sensitive actions, expiry, password reset, suspension and logout. Derive principal from the server session. Reject arbitrary client room joins and spoofed sender IDs.

P11.02  Use typed event payloads, schema validation, acknowledgement envelopes, request IDs, idempotency keys, timeouts, bounded retries, flood controls, payload limits and safe error codes. Document events and reconnection behavior in docs/CONTRACTS.md. Use a Redis adapter for multi-process fanout and document transport affinity requirements.

P11.03  Track online members and guests through per-socket leases, heartbeat TTL, multi-tab reference counting and a reconnect grace period. Count distinct eligible principals. Publish aggregate site presence on / and scoped friend/participant status only to authorized recipients. Distinguish zero from unavailable. Avoid leaking raw online lists.

P11.04  Add a client connection provider with reconnect backoff, stale-state indicators, subscription cleanup and snapshot recovery hooks. Ensure revoked, penalized and blocked sessions cannot regain access through reconnect. Instrument aggregate non-content telemetry for 21.

Acceptance checks
• Use independent browser or socket clients to test member and guest presence, two tabs counting once, last-tab closure, abrupt loss, server restart, stale lease expiry, reconnect, forbidden origins, malformed events and live logout. Confirm no duplicate listeners or invented online counts.
• Drop/recover sockets and the network separately. Capture 50 and compare 39. Confirm the counter stays accurate with multiple tabs.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 12 · Room selection and interest-first matchmaking

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 12 OF 24
Room selection and interest-first matchmaking

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Pair real users quickly while making interest priority and random fallback measurable.

Prerequisites
03 normalized interests, 10 block policy and 11 presence/transport.

Screen ownership
• 07-room-selection.png  |  /rooms  |  Member, two unselected rows, Duo then Squad.
• 08-matchmaking.png  |  /matchmaking  |  Duo queue, elapsed 00:08, frozen motif.
Related references for continuity only • 01 landing page, 06 guest nickname entry, 13 user dashboard

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI12  Use the original 640px chooser with two list rows. Preserve the order, crops and group sizes of the illustrated avatars. Decorative examples never claim specific real students are waiting. Scope effects to the original search ring and keep canceled searches immediately dismissible.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P12.01  Reproduce 07 as two clean selectable rows with approved avatar groups and arrows. Duo means exactly two total participants with chat, Chess and Ludo. Squad means exactly four with chat and Ludo. Wire dashboard and guest paths. In 08 show room type, ring, motif, current avatar, search status, elapsed time and Cancel. Keep any 3D/liquid motion and connection waves inside the illustrated ring. Do not add a second illustration or delay matching.

P12.02  Define idle → queued → reserved → in_room → idle with explicit cancel, timeout, disconnect and recovery paths. Implement queue:join, queue:cancel, match:found and room:snapshot with typed acks. Use separate Redis queues, one entry per principal and atomic reservation/commit via Lua or an equivalent transaction. Do not allow simultaneous queues, games or rooms.

P12.03  Use server-side normalized sets. J(A,B) = intersection size / union size. Use 0.60 J(interests) + 0.40 J(hobbies) when both fields are comparable. Omit fields missing on either side and renormalize remaining weights. No comparable fields means random eligibility, not exclusion. Randomize ties fairly. For Squad, score the mean of comparable pairs and check every pair for blocks.

P12.04  Anchor on longest waiting users, prioritize higher similarity, widen the eligible pool on a configurable short schedule and avoid recent repeats when alternatives exist. Sample fairly when inputs are missing. Never relax safety, block, eligibility, room-size or penalty constraints. Prefer a prompt valid room over waiting indefinitely. Do not add artificial animation delays or fake participants.

P12.05  Use bounded candidate scans and expiring reservations. Recheck presence, room exclusivity, sanctions and blocks before commit. Release reservations on races or failure. If too few people exist, show honest waiting and allow immediate cancellation. Store minimal member history and aggregate wait durations. No durable guest identity.

Acceptance checks
• Use seeded RNG and a fake clock for deterministic scoring tests. Gaming/Music/Anime must rank Gaming/Anime/Movies above Business/Finance/History. Test missing data, ties, fairness, starvation, 2 and 4 distinct participants, all-pairs blocks, concurrent workers, cancel versus match, crash recovery and stale sockets. Measure queue-to-match latency separately from insufficient supply.
• Capture 07 and 08 at the fixed test elapsed time. Test real joining, cancellation, insufficient supply and leaving a queue from another tab.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 13 · Multilingual moderation and ten-minute penalties

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 13 OF 24
Multilingual moderation and ten-minute penalties

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Enforce moderation before any chat channel can deliver messages.

Prerequisites
07 sessions, 11 socket authorization and 12 room state.

Screen ownership
• 25-penalty-countdown.png  |  /penalty  |  Restriction active, 09:42 remaining, appeal link.
• 48-final-warning.png  |  /room/:id  |  Final warning after fourth violation, zero lives.
Related references for continuity only • 09 duo chat, 10 squad chat, 34 admin report management, 37 admin penalty management

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI13  Use 48 for the fourth warning and the same modal geometry for strikes 1–3. Offer the rule and remaining count even without color. Put current lifelines under Room rules. Match 25 with review and appeal actions. Prevent closing a warning or countdown from removing a sanction.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P13.01  Create one server-side moderateAndAuthorize path for stranger chat and private messages. Validate type and length, normalize Unicode safely for English, Bangla and Banglish, consider repeated letters, intentional spacing, common substitutions and word boundaries. Preserve original display text for allowed messages. Do not break Bangla graphemes.

P13.02  Implement versioned dictionaries and contextual rules or a vetted classifier for harassment, abusive language, hate, threats, sexual misconduct and disrespect. Separate spam throttling from confirmed abuse. Test benign ambiguous phrases and false positives. Document detection limitations and avoid sending private messages to external providers without an approved data policy.

P13.03  Start at 4 lifelines. On distinct confirmed violations 1, 2, 3 and 4, suppress delivery and show respectively 3, 2, 1 and 0 remaining. The fourth is a final warning. The fifth blocked violation immediately applies a 600-second penalty. Deduplicate retries by principal plus message ID and make updates atomic across devices. Preserve counts across rooms and reconnects. Restore 4 after penalty expiry.

P13.04  Emit a private accessible warning naming the rule and remaining lives. On penalty, evict from the room and queue, terminate game participation using the disconnect hook, deny chatting, game entry and matchmaking until the server deadline and show /penalty with a synchronized countdown. Preserve access to appeal, safety and logout. Enforce on every API and socket path even after refresh.

P13.05  Persist member sanctions, timestamps and minimal moderation events. Use short-lived anonymous browser enforcement for guests, separate from their nickname and ordinary session. Document limitations if identifiers are cleared. Do not claim foolproof anonymous enforcement. Add an appeal action and owner review record. Define safe failure behavior if moderation is unavailable.

Acceptance checks
• Run exact state tests for violations 1–5, duplicate sends, simultaneous tabs, room switch, refresh, blocked queue reentry at 599 seconds and restored eligibility at 600 seconds using a controlled clock. Confirm no rejected text reaches a peer or routine logs. Report language test coverage and false positives.
• Capture 48 and 25 with controlled time. In 14 and 16 repeat the sequence on real chat and DMs. Verify the fifth denied message triggers removal once.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 14 · Duo and Squad real-time chat

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 14 OF 24
Duo and Squad real-time chat

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Turn committed matches into working chat rooms on desktop and mobile.

Prerequisites
11–13 transport, room state and moderation gate.

Screen ownership
• 09-duo-chat.png  |  /room/:id  |  Duo with Nadia, shared music and gaming, typing visible.
• 10-squad-chat.png  |  /room/:id  |  Squad of four, named incoming messages and Rafi typing.
Related references for continuity only • 07 room selection, 08 matchmaking, 16 friends, 25 penalty countdown, 26 report user, 48 final warning, 49 guest signup prompt, 51 game invitation

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI14  Gamepad opens the eligible game picker. The overflow menu supplies participants, current lives, rules, report, block and find another room. Selecting a participant exposes their full ID and friendship actions. Keep these actions reachable by keyboard and touch. After leave show rematch and exit. Preserve the 09/10 resting view with a single message column.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P14.01  Implement /room/[roomId] as the single centered 754px stream in 09 and 10. Keep compact identity/group header, sound, gamepad, overflow menu, Leave room, match context, stream and composer. Open the member list via the group header. Use menus or sheets for shared details, game picker, lifelines, sound preferences and other actions. Keep participants and game drawers closed at rest. Handle mobile keyboard, focus and safe areas.

P14.02  Display member names, university shorthand and M/F as illustrated. Show the full nickname#TAG, avatar, presence and academic labels in the member list or profile when the compact state omits them. Guest users show nickname and Guest only. Expose profile, add friend, block, report (15), leave, next match and games (17). Use 49 for a guest-only feature attempt. Respect sharing settings and provide a fast route to safety controls.

P14.03  Implement room:send, message:created, typing:start/stop, room:leave and room:resume with server-assigned sequence numbers and timestamps, idempotent retries, safe text rendering, moderation before broadcast and recipient membership checks. Add emoji picker, typing expiry, smooth arrivals, pending/failed states, scroll anchoring, unread indicator, mute and reconnection status.

P14.04  Use a bounded short-lived Redis buffer only for current-member reconnection. Never create a permanent stranger transcript. Make room IDs unguessable and verify access independently. Clear buffers when the room ends. Revoke departed users immediately. Never admit a new user into another person's chat history.

P14.05  Document a leave policy. Default to ending a room after a confirmed departure or reconnect timeout, notifying peers and offering a fresh search, never silently replacing a player. A block, ban or penalty must separate affected users immediately. Record completed connections once. Provide a hook for game forfeits.

Acceptance checks
• Test two and four independent clients exchanging real messages, guest labels, blocked text, ordering, duplicate retries, reconnect gaps, scroll position, emoji, typing timeout, unauthorized access, block, leave, rematch search, room teardown and mobile keyboard. Check no guest transcript survives its lifetime.
• Capture both rooms with independent consenting test clients, then test each secondary action. Repeat after reporting, invites and games ship.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 15 · Reporting, evidence and footer feedback

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 15 OF 24
Reporting, evidence and footer feedback

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Connect safety and feedback intake for both guests and registered users.

Prerequisites
13 appeals and 14 room membership and temporary messages.

Screen ownership
• 26-report-user.png  |  /room/:id  |  Report Rafi from Squad, category selected, evidence checked.
• 27-feedback.png  |  /feedback  |  Member review, four stars, Matchmaking, unsent.
Related references for continuity only • 01 landing page, 09 duo chat, 10 squad chat, 18 private messages, 34 admin report management, 36 admin feedback management

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI15  Open 26 from the appropriate member menu. Limit evidence to chosen messages. Reuse the compact window for private 27 from the footer and /feedback, keeping guest nickname optional. Preserve category, rating and cancel. Add validation, pending, success and retry states without inserting permanent notices.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P15.01  Add an accessible Report action to every other participant, eligible DM and relevant profile. Show target identity, required category and nonblank reason, optional evidence preview and optional immediate block. Categories are Harassment, Abusive Language, Bullying, Hate Speech, Sexual Misconduct, Spam, Impersonation, Threats, Inappropriate Behavior and Other.

P15.02  Bind reporter and target using authenticated context. Verify that referenced evidence belongs to the interaction and was visible to this reporter. Save only selected content with notice, scoped references, timestamp, category, description, status and opaque report ID. Use privacy-preserving guest references. Support a short-lived recent-room reporting reference after disconnect without persisting full transcripts.

P15.03  Create protected owner review records with Pending, Under Review, Resolved and Dismissed transitions. Never expose reporter identity to the reported person. Rate-limit abuse, prevent duplicate submission and allow blocking even if submission fails. Keep evidence inaccessible to ordinary users.

P15.04  Make the landing footer Feedback link open the private form at /feedback, styled like 27. Guests and members may send optional nickname, 1–5 stars, category and feedback text. Categories are General Feedback, Bug Report, Feature Request, UI/UX, Matchmaking, Games, Safety and Moderation and Other. Provide validation, spam protection, private storage, retry, animated confirmation and a review/archive state. Do not publish submissions as testimonials.

Acceptance checks
• Test guest and member reports, required reason, wrong-room evidence, expired evidence, target isolation, block and duplicate submit. Verify private feedback persistence, all star boundaries, failed network retry and absence of permanent guest accounts. Confirm both intake sources can be queried through the internal owner service only.
• Capture both form states. Verify focus returns after closing and submissions persist in owner review queues. Do not publish feedback.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 16 · Private messages, notifications and friend rooms

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 16 OF 24
Private messages, notifications and friend rooms

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Let accepted friends communicate, receive updates and form private rooms.

Prerequisites
10 relationships, 11 sockets, 13 moderation, 14 rooms and 15 reports.

Screen ownership
• 18-private-messages.png  |  /messages/:id  |  Friend DM with Nadia, chat list and typing.
• 19-notifications.png  |  /notifications  |  Mixed events in All activity, unread tab available.
Related references for continuity only • 10 squad chat, 13 user dashboard, 16 friends, 17 friend requests, 49 guest signup prompt, 51 game invitation

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI16  Reproduce 18 with the slim 219px list, narrow divider, conversation and composer. Use a secondary searchable or expanded inbox for older threads. Keep chat actions in the header. Reproduce 19 as a list with All activity, Unread and Mark all read. Open decisions from a row. Place room invites in friend and message menus.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P16.01  Create /messages and /notifications and finish dashboard navigation. Use paginated member-only conversations, authorized history, unread badges, read cursors, typing indicators, timestamps, safe rendering, delivery acknowledgements, deduplication and live updates. Persist member DMs separately from temporary stranger messages. Apply the shared moderation and reporting paths.

P16.02  Only accepted, unblocked friends can start or send DMs. Define history handling after removal and block, terminate unauthorized subscriptions immediately and honor privacy settings. Guests must never create persistent conversations.

P16.03  Deliver friend requests, decisions, messages and invites through scoped notifications with read/unread, dismissal, offline catch-up and real presence. Avoid sensitive message previews in logs and unauthorized notifications.

P16.04  Implement friend invitations for Duo and Squad with accept, decline, cancel, expiry and waiting status. Reserve all seats atomically using the same eligibility, block, active-room, queue and penalty rules as public rooms. Use exactly 2 or 4 consenting participants. Never fill a private invite with strangers without consent.

P16.05  Prepare game-intent invitations to use the same private-room path in 17. Preserve the current conversation when an invitation expires.

Acceptance checks
• Test two friends, a nonfriend, a guest and a fourth invitee. Verify offline delivery, read cursors, block during chat, duplicate notifications, concurrent acceptance, expiry, room capacity and no public/private double membership.
• Capture 18 and 19. Verify unread counts and private room decisions across separate devices, including invite cancellation on block.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 17 · Shared multiplayer runtime and sound

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 17 OF 24
Shared multiplayer runtime and sound

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Build a single authoritative game lifecycle for both games while preserving chat.

Prerequisites
12–16 room lifecycle, moderation hooks and invitations.

Screen ownership
• 51-game-invitation.png  |  /room/:id  |  Chess invitation from Nadia with accept and decline.
Related references for continuity only • 09 duo chat, 10 squad chat, 11 multiplayer ludo, 12 multiplayer chess

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI17  Reproduce 51 centered with the chess illustration and typed invite. The template uses a generic blurred Squad backdrop. Keep a valid Duo room behind a real Chess invitation. Use an isolated presentation-only fixture for the exact example backdrop. Never enable four-player Chess to match decorative content. Sound and invitations must stay accessible with panels closed.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P17.01  Create a server-side game adapter with typed initialState, legalActions, applyAction, publicSnapshot and outcome. Share invitation, lobby, turn/version, resume, result, rematch and cleanup logic. Clients submit intentions only. Authenticate every move, validate membership and active seat, reject stale versions, replayed actions and impossible turns. Use atomic state writes.

P17.02  Implement idle → inviting → active → finished/aborted. Handle consent, decline, expiry, reconnect grace, voluntary leave, penalty and forfeit. Starting or restarting requires all required players to agree. One active game per room. Store live state with TTL, settle results once transactionally and update account stats without permanent guest identities.

P17.03  Open the game picker from the gamepad in chat, the public Games view and the dashboard’s existing navigation or invite flow. Keep this panel closed initially. Support invitations to current participants and eligible friends via 16. Keep chat available alongside the game and in a mobile drawer. Show waiting, current turn, connection, result, rematch and return-to-chat controls. Enable each game only when its adapter is ready. Ludo supports Duo and Squad. Chess supports Duo only.

P17.04  Implement Web Audio API sounds for match found, messages, notifications, dice, token moves, captures, chess moves, check and victory. Unlock after a user gesture. Provide per-category and global mute including keyboard controls. Avoid overlapping or duplicated playback on reconnect.

P17.05  Use lazy imports and a shared dispose contract. Plan Babylon.js for Ludo and Three.js for Chess. Never download both engines on the landing page. Use a deterministic test-only adapter to exercise lifecycle until 18–19. Do not expose it in production.

Acceptance checks
• Test decline, expiry, racing invitations, rejection of forged seat or result, duplicate action, reconnect, penalty, one-time settlement, rematch consent and muted playback. Verify mobile chat stays usable, statistics update exactly once and engine chunks stay deferred.
• Capture 51. Test both decline and accept, sound unlock, one active game per room and invalid Squad Chess denial. Retest with both real adapters.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 18 · Multiplayer Ludo for two and four

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 18 OF 24
Multiplayer Ludo for two and four

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Build authoritative Ludo for two and four people with the approved board, pieces and minimal game screen.

Prerequisites
17 shared game adapter, room invitation and audio lifecycle.

Screen ownership
• 11-multiplayer-ludo.png  |  /room/:id/ludo  |  Squad, in progress, local turn and chat open.
Related references for continuity only • 10 squad chat, 51 game invitation

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI18  In 11 preserve the approved board and token art. Only the surrounding UI takes the restrained retro styling. Use a 988px play area with 570px left track and 89px gutter. Show four seat labels, turn strip, roll action, volume, Back to chat and slim conversation on the right. Reuse the board in Duo with two active seats. Keep a clear, dismissible result view.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P18.01  Write docs/LUDO.md and implement the same rule set on the server. Use a 52-cell clockwise shared track, four color starts at offsets 0, 13, 26 and 39, separate home lanes, four tokens per seat and opposite colors in Duo. Define unambiguous relative progress and exact finishing distance with a coordinate table.

P18.02  Default variant unless changed in the ledger: six enters a token on its start or moves a token six. Exact roll to finish, no overshoot. Safe starts and marked stars at offsets 8, 21, 34 and 47 protect occupants. Allow stacking, no blockades, send all opposing tokens on an unsafe landing cell to base. Extra roll on six or capture, no stacking of bonuses. Third consecutive six forfeits that roll and ends turn. Specify no-move and finished-player handling. Rank by completing all four tokens, then continue until the last remaining seat is ranked.

P18.03  Generate uniform 1–6 rolls on the server with cryptographic randomness. Inject deterministic dice for tests only. Use explicit awaiting_roll and awaiting_move states. No client-controlled die, skip or position. Reject an invalid token without losing the valid turn. Preserve pending rolls through reconnect.

P18.04  Preserve 11 exactly. Keep the 570px square 15×15 Ludo board, four color placements, safe stars, home paths, concentric tokens, muted colors and center diamond. Use a lazy Babylon.js orthographic layer for actual rolls and smooth token movement while retaining the approved resting board. Clearly cue turns and legal moves. Supply keyboard, color-independent seat labels, reduced-motion and no-WebGL play from the same state. Include captures, wins, rankings, sounds and both room sizes.

P18.05  Support invitations, restart by unanimous consent, reconnection, departure outcomes, chat, return to room and rematch using 17. Keep seat assignments stable throughout each game.

Acceptance checks
• Test start offsets, all home lanes, six entry, triple six, no legal move, safe square, capture, exact finish, turn order, ranks, replay rejection and rolling twice. Complete seeded 2- and 4-seat games and verify identical state after reconnection on two clients. Check sound and render disposal.
• Check 15×15 geometry, route orientation, safe stars and all token positions in the screenshot fixture. Test two and four players, alternate turns and real reconnect separately.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 19 · Multiplayer Chess for two

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 19 OF 24
Multiplayer Chess for two

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Deliver complete, legal, synchronized Chess including special moves and optional clocks.

Prerequisites
17 shared runtime and 18 existing game integration.

Screen ownership
• 12-multiplayer-chess.png  |  /room/:id/chess  |  Blitz after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6, White to play.
Related references for continuity only • 09 duo chat, 51 game invitation

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI19  Keep the approved flat Chess rendering inside the reference’s minimal surround. Use the 988px play area with 576px board, 89px gutter, player strips, timers and narrow chat. Match the state after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6. White to move, Black 04:42 and White 04:38 in visual tests only. Derive position and history from moves. Match the illustrated piece font and rendering on the reference platform.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P19.01  Use a compatible pinned chess.js version on the server. Assign white and black securely and restrict to exactly two seats in a Duo room. Accept from/to/promotion intentions. Validate game ID, actor, color, turn, version and legal move. Broadcast canonical FEN, move history in SAN, captured pieces, check state, turn, clock and outcome.

P19.02  Preserve start position and full accepted move history across reconnect so repetition remains correct. Implement check, checkmate, stalemate, castling through safe squares only, en passant, promotion with all four choices, insufficient material, repetition, move-count draws, agreed draws and resignation. Document chosen draw semantics and edge cases beyond library defaults.

P19.03  Offer untimed games and mutually selected time control before start. The server owns deadlines and timeout settlement. Resolve move/timeout races atomically, include disconnect policy and test both clocks. Never trust device wall time.

P19.04  Preserve 12 exactly. Use the 576px square with 72px cells, coordinates, approved glyph silhouettes, outlines, board colors and move highlights. Match the reference at rest with a fixed overhead camera. Use Three.js only for lightweight move depth and smooth motion without changing the approved visuals. Allow tap, click, drag, keyboard, rotation, legal move highlights, history, captures, promotion choice, check alerts, audio, rematch and no-WebGL fallback. Keep chat available and free resources.

P19.05  Enable Chess everywhere applicable. Explicitly reject Chess starts in Squad rooms server-side. Keep the separate Ludo engine unloaded on this route.

Acceptance checks
• Use known positions for castling, en passant expiry, pinned pieces, underpromotion, mate, stalemate, insufficient material, draw by repetition after reconnect, resignation and timeouts. Play a complete two-client match, rematch, rotate and verify result persistence exactly once. Confirm Squad rejection.
• Capture 12 with coordinates, counts and last move intact. Compare board separately if the host lacks Segoe UI Symbol. Keep the fallback legal and document any glyph difference.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 20 · Owner-only administration and review

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 20 OF 24
Owner-only administration and review

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Provide one securely provisioned owner with management and moderation capabilities.

Prerequisites
02 owner constraint, 07 sessions, 13 sanctions, 15 reports and feedback, 16 social graph.

Screen ownership
• 31-admin-login.png  |  /admin/login  |  Owner credentials and authenticator challenge.
• 33-admin-user-management.png  |  /admin/users  |  Owner user directory, first page.
• 34-admin-report-management.png  |  /admin/reports  |  Owner report queue with status tabs.
• 36-admin-feedback-management.png  |  /admin/feedback  |  Owner inbox with reviews and rating filter.
• 37-admin-penalty-management.png  |  /admin/penalties  |  Active sanctions and appeals.
Related references for continuity only • 25 penalty countdown, 26 report user, 27 feedback, 32 admin dashboard, 35 admin analytics

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI20  Use the restrained 1170px admin shell with 162px navigation column and 46px gap after owner login. Rows open owner-only detail drawers for evidence, appeals, actions and audit trail. Preserve filters and pagination. 31 is an anonymous sign-in example and grants no role. Handle owner-only metrics in 21.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P20.01  Build separate /admin/login and /admin routes. Provision exactly one owner out of band with a protected interactive CLI, no shipped password or public elevation path. Require MFA, e.g. TOTP with encrypted secret, replay protection and hashed single-use recovery codes. Document enrollment, recovery and rotation without printing secrets. Reject owner recovery via ordinary member reset.

P20.02  Enforce owner authorization on every page, API endpoint, export if any and live subscription. Use dedicated short-lived sessions, reauthentication for high-impact actions, CSRF controls, login throttling and append-only audit events containing actor, action, target, reason and timestamp without sensitive payloads.

P20.03  Build /admin/users with search, filters, pagination, member profile and academic details, interests, hobby tags, creation dates, status and moderation history. Mask sensitive personal fields by default and log justified reveals. Never send passwords, hashes, session tokens, answers, recovery codes or MFA secrets. No blanket access to private chats.

P20.04  Implement warning, suspension, timed and permanent ban, early penalty removal, restoration and confirmed deletion with explicit reasons. Prevent owner lockout or role escalation. Apply changes to HTTP, sockets, queued users, active games and rooms immediately. Reuse the deletion policy prepared in 02 and completed in 22. Keep destructive actions gated until cleanup is verified.

P20.05  Implement /admin/reports, /admin/penalties and /admin/feedback. Review only authorized evidence, filter and transition report status, add owner notes, issue actions, handle appeals, view remaining times, sort member/guest feedback by date, category and rating, mark reviewed and archive. Handle empty, loading, error and confirmation states.

Acceptance checks
• Run an access matrix for anonymous, guest, member, owner without MFA, verified owner and revoked owner on pages, APIs and sockets. Test role-forgery denial, second-owner rejection, MFA replay, warning, active-session ban, appeal reversal, review workflow, audit redaction and feedback archive. Use isolated test accounts only.
• Capture 31, 33, 34, 36 and 37 with sanitized fixtures. Test ordinary accounts against every deep link and detail action.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 21 · Live statistics and analytics

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 21 OF 24
Live statistics and analytics

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Connect owner dashboards and member totals to real events with defined counting rules.

Prerequisites
11 presence, 12 matching, 13 moderation, 14 messaging, 17–20 results and owner permissions.

Screen ownership
• 32-admin-dashboard.png  |  /admin  |  Owner authorized, active users chart and reports.
• 35-admin-analytics.png  |  /admin/analytics  |  30-day owner analytics, rollups and breakdowns.
Related references for continuity only • 01 landing page, 13 user dashboard, 14 user profile, 33 admin user management, 34 admin report management, 36 admin feedback management, 37 admin penalty management

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI21  Match 32 and 35. Keep four headline metrics, supplied chart proportions, restrained axes and compact tables. Additional measures belong in drill-downs, tabs or accessible tables. Put messages per minute and day under message rate, queues under live overview, report and penalty totals behind their rows and cohort, department, game, retention and feedback analyses under analytics details.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P21.01  Create docs/METRICS.md with source events, units, deduplication IDs, time windows, timezone, anonymous aggregation, access scope and retention. Use server UTC time and label reporting days in Asia/Dhaka. Distinguish unavailable from zero. Keep message bodies out of analytics.

P21.02  Implement an owner-only real-time /admin overview showing distinct active users, online registered users, online guests, total registered accounts, active rooms and split by Duo/Squad, waiting users, delivered messages per second and per minute, daily messages, reports received and pending, users currently penalized, unique sanctioned users where measurable, total penalties, active games, feedback count and average matchmaking wait.

P21.03  Count each accepted message once regardless of room size, tabs, retry or recipients. Define whether DMs are included and break down by channel. Measure a rolling one-second window with automatic decay to zero. Show wait distribution with p50 and p95 separately from time waiting for enough users. Keep guest statistics aggregate and describe deduplication limits.

P21.04  Build /admin/analytics with responsive accessible charts, date filters and tabular alternatives for DAU/WAU/MAU, signups, peak hours, universities, departments, popular interests and hobbies, match speed and completion, room size, game popularity, reports, penalties and member cohort retention. Avoid long-term guest tracking and suppress identifying tiny groups where appropriate.

P21.05  Reconcile profile connections, friends, games played and wins with source records. Use bounded counters and idempotent aggregation with indexes, rollups and reconnect snapshots. Show live status, last update and retry. Use the dark dashboard design with readable tables on narrow screens.

Acceptance checks
• Using isolated known events and controlled time, confirm two tabs count once, a Squad message counts once, rejected/duplicate messages count zero, rolling rates decay, day boundaries, concurrent penalties, retention math and one game settlement. Compare dashboard results against raw fixtures and verify unauthorized live metrics are denied.
• Capture both states. Verify each requested metric is reachable with keyboard and by touch, scoped to the selected period and calculated from real events.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 22 · Responsive layouts, accessibility, privacy and speed

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 22 OF 24
Responsive layouts, accessibility, privacy and speed

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Close all deferred integrations and verify the actual experience across devices.

Prerequisites
01–21 implemented features, retention table, feature-gate ledger and asset inventory.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Review the complete manifest, IDs 01–54.

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI22  Audit all 54 illustrated resting states and every secondary action. Preserve the exact phone profiles. For other unpictured breakpoints derive layouts from the same components and record them as inferred. Collapse navigation and chat into accessible sheets, keep boards square and scale without clipping. Confirm legal text, avatar rights and privacy decisions with the owner before public launch.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P22.01  Complete account deletion with reauthentication, explicit confirmation, session revocation, socket eviction, cleanup of queues, friendships, DMs, media and identifiers, plus documented treatment of limited evidence and audit records. Test member and authorized owner paths. Implement scheduled TTL and retention cleanup, including temporary chat, guest references and backups policy. Do not delete live data for testing.

P22.02  Finalize privacy, terms, community guidelines, reporting and appeal copy to match actual data flows. Explain temporary data, optional evidence, feedback, guest limits, account recovery, identity versus verified enrollment and age-sensitive stranger matching. Document a configurable age policy, prevent unapproved age-group mixing, and record unresolved guest eligibility, safeguarding, legal review and owner decisions as public-launch blockers.

P22.03  Check all 39 core screens and 15 variants (01–54), footer, routes, navigation, authentication returns and every CTA. Resolve the feature-gate ledger. Keep genuine restrictions visible with an explanation. Remove demo data, broken links, test-only adapters, development screens, console leaks, unfinished TODOs and nonfunctional controls from production.

P22.04  Test and repair keyboard navigation, focus traps, labels, contrast, touch targets, reduced motion, screen readers, 200% zoom, mobile keyboards, loading, error, offline, reconnection, empty and permission-denied states. Verify all four themes across phone, tablet and desktop. Avoid excessive live-region announcements.

P22.05  Measure build chunks, page responsiveness, WebGL frame time, memory after repeated scene switches, image and font loads, socket volume, database plans and rate limits. Lazy-load assets, compress textures, cap DPR, instance repeated meshes, pause hidden scenes, clean up render loops and use adaptive quality. Aim for 60 fps on capable hardware. Separate measured results from targets.

Acceptance checks
• Run route coverage, deletion and retention tests, accessibility checks and representative screenshots at 360, 768 and 1440px. Compare cold-load and runtime measurements before and after. Verify no game engine download on unrelated routes except shared Three.js for active scenes. List every deferred issue with severity and owner.
• Use 360, 390, 430, 768 and 1440px checks plus reference DPR captures. Verify large text, empty content, long IDs, Bangla, error boundaries and permission failures. Keep screenshots and product test evidence separate.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 23 · Audit all 54 designs and every working feature

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 23 OF 24
Audit all 54 designs and every working feature

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Independently audit every prior requirement and fix verified implementation defects.

Prerequisites
01–22 checkout, docs/BUILD.md, docs/CONTRACTS.md, PROJECT_PROGRESS.md and the coverage index included below.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Review the complete manifest, IDs 01–54.

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI23  Run through all 54 manifest IDs in small batches. Populate docs/ACCEPTANCE.md with the 119 numbered implementation requirements and the 24 phase-specific UI obligations. Maintain individual visual status, functional status, evidence path and follow-up per screen and hidden interaction. Verify all entry points through real navigation from the public UI. Never fill a gap by weakening tests or updating expected PNGs.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P23.01  Read the source and run checks. Do not rely on previous completion claims. Create docs/ACCEPTANCE.md with one row for every phase requirement ID and all 54 numbered states, with independent functional and visual results. Use PASS only for implemented and verified behavior, FAIL for broken or missing, PARTIAL for incomplete and UNVERIFIED for untested. Attach evidence, test command or manual reproduction, environment and remaining action.

P23.02  Use isolated databases, deterministic test accounts, a controlled clock and separate browser contexts. Exercise all three entry flows, account collision and recovery, university search, optional hashtags, all four themes, effects and privacy, two and four real sessions, missing interests, random fallback, simultaneous queues, dropped sockets and cancel races.

P23.03  Run full user journeys for chat, five violations, 600-second penalty, block, report with evidence, appeal, feedback, friendship, DM, invite, two- and four-player Ludo, two-player Chess, rematches, dashboard totals, deletion, owner MFA, sanctions, analytics and rejection of unauthorized access. Include failure states, mobile and no-WebGL fallbacks.

P23.04  Run formatting, lint, type checks, unit and integration suites, browser E2E, migrations, production build and dependency review. Measure local chat latency and matching under a documented synthetic load on isolated infrastructure. Verify user-content escaping, origin controls, replay resistance, session invalidation, guest expiry, log redaction and secrets handling using defensive tests in this project only.

P23.05  Fix reproducible defects in small batches. Add regression tests for each fix. Rerun affected suites and the full build. Preserve genuine blockers, external prerequisites and unavailable commands. Never invent screenshots, command output, data coverage or performance results.

Acceptance checks
• Report per-status counts, remaining severity, evidence locations and exact reproduction steps. Explain whether a local demo, private staging and public release are independently ready. Keep release blocked on critical failures, unresolved data/safety decisions or unverified core workflows.
• Report EXACT, DIFF, SIZE or UNVERIFIED per screenshot separately from functional PASS, FAIL, PARTIAL or UNVERIFIED. State all deviations, including platform fonts and safety-driven changes. A matching screenshot alone does not prove that a feature works.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Master sections → phases
01. Role and execution rules → 01–24
02. Project overview and entry journeys → 01,05–08,12,14
03. Technology stack → 01,02,04,05,11,17–19,24
04. UI/UX and motion → 04,05,08,09,12,22
05. Four themes → 04,08,09,22
06. Landing page → 05,07,11,15
07. User entry and guests → 06,07,12
08. Registration → 03,06
09. Unique IDs → 02,06,07
10. Login and recovery → 06,07,08
11. Interests and hobbies → 03,06,08,12
12. Matchmaking → 11,12
13. Real-time chat → 11,13,14
14. Friends → 10,11,16
15. Dashboard and profiles → 08,09,21
16. Exclusive profile effects → 09
17. Multiplayer games and sound → 17–19
18. Moderation and penalties → 13,14,16,20
19. Reports → 15,20
20. Owner panel → 20,21
21. Feedback and reviews → 15,20
22. Database → 02,03,24
23. Security, privacy and safety → 02,06,07,10–16,20,22,23
24. Performance → 04,05,11,12,17–19,22,23
25. Required pages → 01,22,23
26. Development sequence → 01–24
27. Strict development rules → 01–24
28. Deliverables → 01–24
29. Final design direction → 04,05,08,09,12,14,17–19,22

Screen ID · filename · owner phase · route or state
01-landing-page.png · P05 · /
02-sign-up.png · P06 · /signup
03-login.png · P07 · /login
04-forgot-password.png · P07 · /forgot-password
05-reset-password.png · P07 · /reset-password
06-guest-nickname-entry.png · P07 · /guest
07-room-selection.png · P12 · /rooms
08-matchmaking.png · P12 · /matchmaking
09-duo-chat.png · P14 · /room/:id
10-squad-chat.png · P14 · /room/:id
11-multiplayer-ludo.png · P18 · /room/:id/ludo
12-multiplayer-chess.png · P19 · /room/:id/chess
13-user-dashboard.png · P08 · /dashboard
14-user-profile.png · P09 · /profile/:id
15-edit-profile.png · P08 · /settings/profile
16-friends.png · P10 · /friends
17-friend-requests.png · P10 · /friends/requests
18-private-messages.png · P16 · /messages/:id
19-notifications.png · P16 · /notifications
20-interests-and-hobbies.png · P08 · /settings/interests
21-appearance-settings.png · P08 · /settings/appearance
22-account-settings.png · P08 · /settings/account
23-privacy-settings.png · P08 · /settings/privacy
24-security-settings.png · P08 · /settings/security
25-penalty-countdown.png · P13 · /penalty
26-report-user.png · P15 · /room/:id
27-feedback.png · P15 · /feedback
28-community-guidelines.png · P05 · /guidelines
29-privacy-policy.png · P05 · /privacy
30-terms-and-conditions.png · P05 · /terms
31-admin-login.png · P20 · /admin/login
32-admin-dashboard.png · P21 · /admin
33-admin-user-management.png · P20 · /admin/users
34-admin-report-management.png · P20 · /admin/reports
35-admin-analytics.png · P21 · /admin/analytics
36-admin-feedback-management.png · P20 · /admin/feedback
37-admin-penalty-management.png · P20 · /admin/penalties
38-custom-404.png · P04 · /missing
39-error-and-offline-states.png · P04 · offline boundary
40-signup-personal-details.png · P06 · /signup
41-signup-university.png · P06 · /signup
42-signup-interests.png · P06 · /signup
43-signup-recovery.png · P06 · /signup
44-signup-complete.png · P06 · /signup
45-sakura-profile.png · P09 · /profile/:id
46-monochrome-profile.png · P09 · /profile/:id
47-pure-light-profile.png · P09 · /profile/:id
48-final-warning.png · P13 · /room/:id
49-guest-signup-prompt.png · P07 · /room/:id
50-connection-error.png · P11 · connection boundary
51-game-invitation.png · P17 · /room/:id
52-sakura-mobile.png · P09 · /profile/:id
53-samurai-mobile.png · P09 · /profile/:id
54-avatar-gallery.png · P08 · /settings/profile

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Phase 24 · Reproducible deployment and handover

```text
GETCONNECTED  /  MINIMAL RETRO  /  PHASE 24 OF 24
Reproducible deployment and handover

You are the implementation engineer for getconnected, a university social platform in Bangladesh. Execute ONLY the numbered phase below, then stop. Use the existing project as the source of truth. This prompt is for DeepSeek Flash V4.1 and does not require any earlier chat history when the checkout is available.

Objective
Prepare a clean reproducible release and operator runbook without publishing or spending money.

Prerequisites
23 evidence report and resolved or explicitly documented blockers.

Screen ownership
No new screen. Integrate or verify existing work without redesigning it.
Review the complete manifest, IDs 01–54.

Design contract · Minimal Retro v2
Use design/screens.json to resolve IDs to design/png/ and design/html/. Read design/README.md and the shared design/html/reference.css. Inspect the listed PNGs at native resolution and their same-stem HTML before editing UI. Only this approved Minimal Retro set governs visuals. Prioritize the PNG for appearance, the supplied DOM and computed styles for measurements, and phase requirements for behavior, privacy, authorization and accessibility. Keep older approved features in menus, sheets or detail views if absent from a screenshot. Do not restore the older dense layouts.
Rebuild with responsive semantic components, real state and the exact supplied assets, font files and SVGs. Never use whole-screen PNGs, static HTML injection, screenshot-specific style switches, iframes or fixed overlays to simulate the app. Preserve profile pictures and board art. Keep the default state understated. For missing references, ask for the named files together, do independent engineering and leave fidelity UNVERIFIED.

UI24  Re-run screenshots against the clean production-like build in an isolated environment. Use test-only data setup without shipping fixtures. Include a reproducible visual-test command and crosswalk in the handoff. Exclude references, tools, QA endpoints, secret data and old UI files from public bundles. Serve only licensed runtime fonts, artwork, icons and required code. Keep all asset notices.

Working rules
- Inspect the checkout, git status, docs/BUILD.md, docs/CONTRACTS.md and PROJECT_PROGRESS.md where present. Locate relevant files, existing versions, tests and open gates before editing. Use a separate scaffold directory if the generator requires an empty folder. Preserve user changes, established interfaces and completed behavior. Never reset the workspace or overwrite unrelated files.
- If you cannot see the project, request the smallest missing handoff and files needed for this phase in one message. Phase 01 may start from a project containing only the design kit. Do not pretend to read or execute unavailable files.
- State the plan in up to five bullets, then implement now. With tools, edit files and run commands. In chat-only mode, provide exact paths and complete new files or directly applicable unified diffs, dependencies and commands. Leave checks UNVERIFIED until run. No pseudocode, omitted bodies, fake users or fake counters. Use fixtures only in isolated tests.
- Keep TypeScript strict, validate on the server, use real persistence where required and protect private fields. Ship usable mobile and desktop states. Keep future dependencies gated with an owner phase. Never silently remove scope, expose credentials, publish or perform destructive actions on live data.
- If interrupted, stop at a complete file or patch boundary. Record the next path, task ID and verification command. Do not continue to the next phase automatically.

Implementation requirements
P24.01  Create optimized non-root Docker images, a local Compose path for web, persistent API, PostgreSQL, Redis and a same-origin TLS proxy configuration supporting WebSocket upgrades. Document environment requirements, Node and package-manager pins, health checks, graceful drain, sticky sessions where needed, Redis adapter, database pooling and persistent volume boundaries. Do not deploy a long-lived socket API to an incompatible short-lived runtime.

P24.02  Add CI for frozen install, static checks, isolated migrations and seeds, tests, build and artifact validation. Provide .env.example, production secret generation and rotation instructions, migration order, idempotent academic data updates, owner provisioning and MFA enrollment. Keep credentials outside source and outputs.

P24.03  Write README.md and docs/OPERATIONS.md with exact clean-start commands, URLs, local two- and four-session walkthroughs, troubleshooting, service monitoring, alerts, logs, retention jobs, encrypted backups, restore drill, release smoke tests, rollback and migration compatibility. Explain Redis failure behavior, lost ephemeral rooms and session recovery. Use an isolated restore target.

P24.04  Include an architecture diagram, API/event references, dataset manifest, asset credits, configurable rule choices, testing evidence and known limitations. Validate the release from a fresh isolated copy without relying on installed build artifacts or personal environment files.

P24.05  Prepare a staging and production checklist including domain, HTTPS, secure cookies, allowed origins, secrets, owner access, policy review, university data, age and guest safety decisions, performance budget and operations contacts. Do not purchase, publish externally, mutate production data or assign a real owner without explicit authorization.

Acceptance checks
• Run a clean local production-like stack, migration, repeatable seed, readiness, web and socket smoke checks, isolated owner setup and backup/restore drill where possible. Rerun the acceptance matrix after changes. Report what ran, what remains unverified, exact startup steps and a truthful go/no-go decision. Stop here.
• Verify release and development render parity or document differences. Confirm the 54 references are unchanged and accessible privately. Include the definitive visual report and any remaining blockers.

Visual check
For completed states use isolated fixtures matching the reference copy, avatar, theme, time and data. Test live behavior separately. Desktop uses 1440×960 CSS px at DPR 1.5. Only 52 and 53 use 430×900 at DPR 3, without mobile emulation. Capture full pages at device scale after fonts/assets and settled motion. Save real app captures in artifacts/actual/ under the PNG filenames. Run node design/qa/compare.cjs artifacts/actual with the relevant two-digit IDs, or omit IDs for the full set. Inspect differences, correct the underlying components, repeat, and log results in docs/UI-COVERAGE.md. Reserve EXACT for zero differing pixels. Never overwrite the references. For backend-only work verify related contracts and leave future captures pending.

Completion contract
1. Run the phase checks above, affected regression tests, lint, typecheck and build where applicable. Fix failures you can reproduce. Record exact commands, observed outcomes and unchecked items. Never infer PASS from code inspection alone.
2. Update docs/CONTRACTS.md for API, socket, schema or permission changes. Update PROJECT_PROGRESS.md with each requirement ID and its full text, acceptance checks, PASS / FAIL / PARTIAL / UNVERIFIED, changed paths, gates, evidence, unresolved decisions and exact resume step. In chat-only mode supply this as a copyable patch.
3. Reply with a concise handoff containing implemented behavior, files, run/test commands, observed results, outstanding risks and readiness for the next phase. Stop. If any required check is incomplete, identify the blocker and provide a focused repair or verification step.
```

## Helper 01 · Resume an interrupted phase

```text
Resume the single unfinished getconnected phase identified in PROJECT_PROGRESS.md and the phase prompt I provide. If the two disagree, show the discrepancy before editing. Inspect git status, the current diff, docs/BUILD.md, docs/CONTRACTS.md and the last completed file. If files are unavailable, ask for the minimum missing files and latest handoff together.
List completed and remaining task IDs. Check whether the last file is incomplete. Continue from that exact boundary, retaining the original architecture, security controls, UI and working code. Do not regenerate unrelated files. Apply the phase's original checks and completion contract. Record exact command results, update the ledger and stop before the next phase. If you run out of space, return the next exact file path and task ID.

Use the Minimal Retro v2 contract and docs/UI-COVERAGE.md. Refer to design/screens.json for each state and its owning phase. Retain the compact composition and all features behind secondary controls. Always report functionality and screenshot fidelity independently.
```

## Helper 02 · Repair a failing phase

```text
Repair the current getconnected phase only. Use my error output, failing test or most recent FAIL in PROJECT_PROGRESS.md. Read the matching phase requirements and relevant files. If evidence is missing, ask for the exact failed command, redacted output and relevant file paths in one request.
Reproduce the failure in an isolated environment if possible. Explain the root cause briefly. Add a regression test, implement the smallest correct fix, rerun the failed check and affected suites, then run typecheck and build. Preserve user changes, security and the required behavior. Do not hide failures by disabling checks or substituting fixtures in production. If unable to execute, provide exact commands and keep the result UNVERIFIED. Update the ledger with evidence and stop.

Use the Minimal Retro v2 contract and docs/UI-COVERAGE.md. Refer to design/screens.json for each state and its owning phase. Retain the compact composition and all features behind secondary controls. Always report functionality and screenshot fidelity independently.
```

## Helper 03 · Start a fresh chat with existing work

```text
Reconstruct the current getconnected project state from README.md, docs/BUILD.md, docs/CONTRACTS.md, PROJECT_PROGRESS.md, the current file tree, dependency manifests and working diff. Use only files you can actually inspect. If unavailable, ask for a minimal redacted handoff, including the next phase prompt. Never request live credentials, .env contents, database dumps or private chats.
Report the last verified phase, partial tasks, outstanding gates, architecture constraints, available commands and the next dependency-safe prompt number. Check the actual files for inconsistencies with the ledger. This is a read-only handoff. Do not implement a new phase until I provide its prompt.

Use the Minimal Retro v2 contract and docs/UI-COVERAGE.md. Refer to design/screens.json for each state and its owning phase. Retain the compact composition and all features behind secondary controls. Always report functionality and screenshot fidelity independently.
```

## Helper 04 · Recheck a release after changes

```text
Independently reassess the current getconnected release against docs/ACCEPTANCE.md, PROJECT_PROGRESS.md and the 54-state index from docs/BUILD.md. Identify changed contracts and affected user journeys since the latest evidence. Repeat the relevant Phase 23 checks and Phase 24 clean-start checks using isolated environments. Cover guest expiry, identity, owner access, chat, games, moderation and data boundaries even if the code changes appear unrelated.
Report PASS, FAIL, PARTIAL and UNVERIFIED with evidence per affected item. Fix confirmed defects in scope and add regression tests, then rerun checks. Refresh both records. State remaining public-launch blockers. Do not publish, change real user data or claim that unavailable tests passed.

Use the Minimal Retro v2 contract and docs/UI-COVERAGE.md. Refer to design/screens.json for each state and its owning phase. Retain the compact composition and all features behind secondary controls. Always report functionality and screenshot fidelity independently.
```

## Helper 05 · Repair visual differences only

```text
Act as a frontend engineer repairing a Minimal Retro visual regression in getconnected. Use the failing IDs from artifacts/actual/comparison/report.json. Inspect each approved PNG, its HTML and computed CSS, the application screenshot, the diff, component source and design/screens.json. If inaccessible, request these specific files for one failing screen at a time. Do not rebuild unrelated screens.
Check dimensions and DPR first, then data fixtures, typeface and weight, line wrapping, parent layout, surface colors, spacing, image crop, filters and borders. Fix the earliest shared cause. Preserve real data, all handlers, accessibility and test coverage. Do not edit the reference, suppress changed regions, force-test styles or hardcode a screenshot. Rerun the affected IDs plus sibling states. Compare before/after pixel counts, identify remaining mismatches and update docs/UI-COVERAGE.md. Leave a state UNVERIFIED if you cannot run it. Stop after the repair.
```
