#!/usr/bin/env node
// Builds docs/REQUIREMENTS.md (stable requirement IDs + full text for all 24
// phases) and the initial PROJECT_PROGRESS.md from the phase prompts in
// phases/*.txt. Phases update PROJECT_PROGRESS.md directly afterwards; this
// script is only a bootstrap/reference tool. `--requirements-only` refreshes
// docs/REQUIREMENTS.md without touching PROJECT_PROGRESS.md.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const phasesDir = resolve(repoRoot, 'phases')
const docsDir = resolve(repoRoot, 'docs')

const PHASE_DEPENDENCIES = {
  '01': 'None (may start from a project containing only design/)',
  '02': '01',
  '03': '02',
  '04': '01, 02 (tokens only)',
  '05': '04, 03, 13 (moderation copy), 15 (feedback link)',
  '06': '02, 03, 04, 05',
  '07': '06, 11 (guest sessions touch live state)',
  '08': '07',
  '09': '08',
  10: '08, 11',
  11: '07, 08',
  12: '11, 14 (room chat substrate)',
  13: '11, 14, 20 (appeal side)',
  14: '11, 12, 13, 15 (report entry)',
  15: '14, 20 (owner review)',
  16: '11, 14, 15',
  17: '11, 14, 16',
  18: '17',
  19: '17',
  20: '07, 13, 15',
  21: '20, 11',
  22: '04–21',
  23: '01–22',
  24: '01–23',
}

const PHASE_01_STATUS = {
  UI01: {
    status: 'PASS',
    evidence:
      'node tools/verify-design-kit.mjs → PASS (54 manifest entries, 54 PNG/HTML pairs with pixel sizes matching pngPixels, 14 assets, 8 licence notices, 0 problems). pnpm test:visual:smoke → HARNESS SMOKE PASS (real capture of screen 01 at 2160×1440 device px, comparator DIFF as expected, 0/54 scenarios registered). docs/UI-COVERAGE.md has 54 distinct IDs.',
  },
  'P01.01': {
    status: 'PASS',
    evidence:
      'Product scope recorded in docs/BUILD.md and README.md; no code requirement beyond the architecture below.',
  },
  'P01.02': {
    status: 'PASS',
    evidence:
      'Architecture, file tree, database ownership diagram and build order printed in docs/BUILD.md. Stack deviation (pnpm 12.x instead of 10.x; bundled PostgreSQL helper where Docker is absent; TS 5.9.3 because eslint-config-next <6.1.0) explained once in docs/BUILD.md §Deviations.',
  },
  'P01.03': {
    status: 'PASS',
    evidence:
      'pnpm workspace: apps/web (Next.js 16.5.3 App Router, React 19.3.1, TS, Tailwind 4.3.5), apps/api (Express 5.3.0, Socket.IO 4.8.4), packages/contracts (Zod 4.6.7), packages/db (Prisma 7.10.1 + @prisma/adapter-pg, PostgreSQL 19), apps/gateway (http-proxy, one browser origin for /api and /socket.io). Redis adapter (ioredis) active when REDIS_URL is set.',
  },
  'P01.04': {
    status: 'PASS',
    evidence:
      'Versions pinned from registry metadata; pnpm-lock.yaml committed-form present; pnpm install --frozen-lockfile OK. Strict TS (tsconfig.base.json), ESLint 10 flat config, Prettier 3.10.3, Vitest 5.1.2, integration tests (tests/integration), Playwright 1.66.1 E2E (tests/e2e). Workspace scripts dev/build/start/lint/typecheck/test/test:integration/test:e2e present and each run.',
  },
  'P01.05': {
    status: 'PARTIAL',
    evidence:
      'compose.yaml (postgres:17-alpine, redis:7-alpine, health checks, loopback-only ports, named volumes, protected local defaults). Validated env (packages/contracts/src/env.ts, 9 unit tests). .env.example, .gitignore, README setup, graceful shutdown in API and gateway. GET /api/health/live and /api/health/ready verified (17 API unit tests incl. real PostgreSQL; 6 gateway integration tests). GAP: Docker is not installed on this machine, so `docker compose up` and Redis-backed readiness were NOT executed; exercised instead with bundled PostgreSQL 19 (tools/local-pg-lib.mjs) and the in-process live-state adapter (driver reported as "memory").',
  },
  'P01.06': {
    status: 'PASS',
    evidence:
      'docs/BUILD.md, docs/CONTRACTS.md, PROJECT_PROGRESS.md, docs/UI-COVERAGE.md, docs/REQUIREMENTS.md written; no secrets or personal data in handoffs.',
  },
}

const PHASE_02_STATUS = {
  UI02: {
    status: 'PASS',
    evidence:
      "Avatar: 16 opaque keys av-01..av-16 (packages/contracts/src/avatar.ts AVATAR_KEYS / AVATAR_CATALOG / avatarCell / avatarBackgroundStyle); sprite cell mapped server-side, DB stores only profiles.avatar_key with check ^av-(0[1-9]|1[0-6])$ (default av-01). Appearance: appearance.ts THEME_KEYS (4), PROFILE_COLLECTIONS (2), AGE_VISIBILITY, strict appearanceSettingsSchema + partial-strict appearancePatchSchema, initialAppearanceForGender (FEMALE→SAKURA_CASSETTE, MALE→CRIMSON_SAMURAI, theme CRIMSON_NIGHT). settings.theme / profile_collection / effects_enabled / reduce_motion are independent columns. Four projections in dto.ts (memberSummary, publicProfile, selfProfile, publicDetails) + PRIVATE_ACCOUNT_FIELDS. No hover/presentation columns exist; role comes only from users.role. Tests: contracts 25/25 (avatar map, appearance independence/strictness, DTO redaction, unknown-key rejection); data-model.test.ts 'round-trips theme, profile collection, effects and motion independently' (also rejects {hovered:true} and theme NEON), 'stores only an allowlisted opaque avatar key', 'keeps private fields out of public DTOs…', 'creates account + profile + settings… with gender-based initial collection'.",
  },
  'P02.01': {
    status: 'PASS',
    evidence:
      '30 domain models + system_metadata = 31 tables in packages/db/prisma/schema.prisma and migration 20261218230000_phase_02_domain_model: User, Profile, Settings, Session, RecoveryCode, University, Department, Interest, Hobby, UserInterest, UserHobby, FriendRequest, Friendship, Block, Conversation, ConversationParticipant, Message, ReadCursor, Notification, Report, Evidence, ModerationEvent, Penalty, Appeal, Feedback, GameResult, GameParticipant, MatchHistory, AnalyticsBucket, AdminAuditLog. Consolidations/extras documented in docs/ER-DIAGRAM.md §7 (MatchHistory is a per-member projection of GameResult; ConversationParticipant added for GROUP rooms; system_metadata unchanged). Credentials and private fields excluded from public DTOs by projection schemas + mappers (dto.ts) and checked in data-model.test.ts (public profile JSON contains no passwordHash/dateOfBirth/theme/settings/ownerSlot/recovery/tokenHash; self profile contains DOB but no hashes).',
  },
  'P02.02': {
    status: 'PASS',
    evidence:
      'Internal UUID PKs + separate unique public_ref on 9 client-facing tables; users.tag varchar(4) UNIQUE with check ^[A-Z0-9]{4}$ (never PK); users.nickname_lookup indexed (EXPLAIN shows users_nickname_lookup_idx); users.date_of_birth is a real date column (asserted via information_schema) and all timestamps are timestamptz(3); FKs with Cascade/SetNull/Restrict; enums + CHECK constraints (tag, nickname, owner slot, avatar key, theme/collection allowlists, no self-links, canonical pair keys, pending slot, DIRECT conversation rules, message body/sender, reports/moderation/penalties/appeals/feedback/game rules). Invariants verified in data-model.test.ts: duplicate tag → UNIQUE_VIOLATION; malformed tag, owner without slot, reversed/self friendship, self request, self block → CHECK_VIOLATION; missing FK → FOREIGN_KEY_VIOLATION and failed createAccount leaves no user/profile rows (transaction rollback also tested with a forced throw); second OWNER row rejected, setOwnerAccount transfers the slot in one transaction; one friendship per unordered pair (unique pair_key), one pending request per pair (unique pending_key, cleared on response), one DIRECT conversation per pair, unique game settlement (game_type, game_key), retry-safe message send (client_message_id). Transaction-safe repositories: accounts.ts, social.ts, messaging.ts, safety.ts, games.ts, admin.ts.',
  },
  'P02.03': {
    status: 'PASS',
    evidence:
      'Durable vs temporary boundary documented in docs/DATA-RETENTION.md §1. Live-state key registry packages/contracts/src/live-keys.ts (14 key families under gc:<domain>:<id>, URI-encoded segments, LIVE_TTL_SECONDS) and lifecycle table LIVE_KEY_LIFECYCLE rendered in docs/CONTRACTS.md §5.1 (pattern, purpose, TTL, renewal, cleanup on leave/expiry/disconnect/crash) — completeness asserted by contracts test. Access checks/principal model and atomic-transition rules documented in CONTRACTS §5 (single-key primitives now; multi-key Lua transitions owned by phases 12/14/17). LiveState gained setIfAbsent (SET NX EX on Redis) and expire (EXPIRE); api live-state.test.ts covers atomic claim, TTL renewal, missing-key false, and guest session (7200 s) / penalty (600 s) / presence (60 s) expiring on independent clocks with fake timers (23/23 api tests). No SQL table for routine stranger chat or guest identities: data-model.test.ts asserts no table name contains "guest" and nickname columns are only users.nickname, users.nickname_lookup, feedback.nickname; stranger-room chat lives only at gc:room:<roomId>:chat. Guest-penalty/stranger-room keys are registry + TTL contracts only; their runtime use is owned by phases 07/11–14.',
  },
  'P02.04': {
    status: 'PASS',
    evidence:
      'docs/DATA-RETENTION.md §3 retention table: reports, selected evidence, sessions, recovery codes, notifications, member messages, social graph, feedback, login attempts (no durable table — live counter only, 15 min auth window), moderation events, penalties, appeals, audit logs, game results/match history, anonymous analytics, catalog. Durations not fixed by the brief are explicitly marked PROPOSED; no purge job runs in this phase. Audit log is append-only: trigger admin_audit_logs_append_only rejects UPDATE and DELETE (verified in data-model.test.ts). Anonymous aggregate rule: analytics_buckets columns are exactly day, dimension, id, metric, updated_at, value (asserted via information_schema) and incrementAnalytics upserts atomically; guest safety rows use opaque guest_ref (format-validated, rejected when short) or user_id = NULL game seats. Redis persistence and log retention reviewed in DATA-RETENTION.md §3 (AOF bounded by TTLs; logger redaction; proposed 14/30-day log retention).',
  },
  'P02.05': {
    status: 'PASS',
    evidence:
      'prisma migrate deploy on an EMPTY isolated database applies 20261218162550_phase_01_system_metadata + 20261218230000_phase_02_domain_model (32 base tables incl. _prisma_migrations), re-run and migrate status exit 0; seed CLI run twice gives identical output (Seed complete. system_metadata rows: 2, schema_baseline=phase-02) and library runSeed is idempotent. Typed repositories exported from packages/db (accountRepository, socialRepository, messagingRepository, safetyRepository, gameRepository, adminRepository) + DbError/classifyDatabaseError mapping Prisma 7 driver-adapter SQLSTATEs; apps/api/src/db-errors.ts maps kinds to 409 CONFLICT / 400 VALIDATION_ERROR / 404 NOT_FOUND (db-errors.test.ts); BAD_GATEWAY added to ERROR_CODES. Cursor pagination implemented in packages/contracts/src/pagination.ts (limit 1..100 default 20, opaque base64url cursor, buildPage, malformed cursor → CONFLICT) and exercised by cursor tests for messages (3 pages / 5 items), nickname search (3 pages / 5 items), friends (2 pages, newest first) and match history (2 pages). Shared Zod validation across appearance/avatar/DTO/pagination/live keys. Isolated tests: tests/integration/helpers/test-db.ts creates a uniquely named database, migrates + seeds it, drops only that database; dev DB never reset. Request IDs and safe logging carried from Phase 01 and extended with DB error mapping.',
  },
}

const PHASE_03_STATUS = {
  UI03: {
    status: 'PASS',
    evidence:
      'Backend-only phase: no new screen rendered, related captures 20/40/41/42 left PENDING for their owner phases (08 and 06) as the prompt directs. Catalog contracts ready for the compact comboboxes: full searchable catalogs behind bounded endpoints (limit 1..50, default 20, opaque cursor; 180 universities reached in 4 pages of 50, 87 majors in 2 pages, 37 interests in 20+17, 14 hobbies), no truncation to the nine visible choices; twelve reference interest labels first in order, additional categories reachable via `category` and paging; Bengali + Latin search through the shared normaliser (NFKC so U+09DF and U+09AF U+09BC spellings both match, verified against ঢাকা বিশ্ববিদ্যালয়, ইউআইইউ and the UGC-published শরিয়তপুর কৃষি বিশ্ববিদ্যালয় name); short name is display text (`label = "Name (SHORT)"`) and the stable UGC-derived `slug` is the identifier in every endpoint; evidenced Bangla names/aliases only (docs/DATA-COVERAGE.md §7). docs/UI-COVERAGE.md Phase 03 status records the pending captures and that no compare run was due.',
  },
  'P03.01': {
    status: 'PASS',
    evidence:
      'Source manifest generated by tools/catalog-import.mjs into packages/db/catalog/universities.json from four fetched official sources (UGC public/private/international university directories + UGC ICT Study-in-Bangladesh listing), with dated raw snapshots in packages/db/catalog/sources/. Per entry: sourceId, sourceUrl, sourceList, retrievedAt, recognitionStatus (UGC_RECOGNIZED for every UGC directory row), stable slug (from the UGC slug/name, unchanged across rename/removal), full name (display name with trailing parenthetical abbreviation stripped, raw name kept as alias), shortName + shortNameStatus (verified|derived) + shortNameEvidence, aliases, type (PUBLIC 61 / PRIVATE 116 / INTERNATIONAL 3), city + citySource (ICT portal only), website, status ACTIVE/INACTIVE + inactiveSince. Renames: diffManifests compares previous sourceName vs new source name, keeps the slug, adds the old name to aliases (tested: rename keeps slug and old name searchable, profile FKs unaffected). Duplicate abbreviations reported in shortNameCollisions (28 groups) and never rewritten; both DIU institutions returned by search. Rows missing from a new source become INACTIVE with inactiveSince and return to ACTIVE when they reappear (tested); no row is hard-deleted, profiles keep referencing universities.id/departments.id. curated.json carries hand-verified short names/Bangla aliases with written evidence only.',
  },
  'P03.02': {
    status: 'PASS',
    evidence:
      'Reconciled to dated source totals: 180 UGC rows = 61 public + 116 private + 3 international → 180 manifest entries (active 180, inactive 0); the suite asserts source row counts equal manifest counts per list and that `--offline` rebuild is byte-identical (catalog:check: "OK: manifest matches the saved sources (no drift)."). docs/DATA-COVERAGE.md is generated from the manifest by tools/catalog-coverage.mjs (pnpm catalog:coverage, --check verified) and reports: field coverage (verified short names 24/180, derived 156/180 listed in §5; city 72/180, 108 missing listed in §9; website 163/180, 17 missing listed in §8; Bangla name 1/180 + curated aliases; aliases on 17 institutions), the 28 duplicate-short-name groups, the 117 ICT portal rows not matched to a UGC university (mostly medical/dental colleges and name variants — not imported because the UGC directory does not list them as universities), unsupported sources (UGC /universities 404; institution homepages NSU/BRACU 403, IUB timeout, BUET bad response on 2026-12-18), and the open coverage checks. No institution, abbreviation, citation or coverage number was invented; full Bangla/abbreviation/location/website coverage stays OPEN with the refresh procedure documented (§14).',
  },
  'P03.03': {
    status: 'PASS',
    evidence:
      'Regression fixtures in tests/integration/catalog.test.ts: NSU, BRACU, DU, BUET, AIUB, IUB, EWU, UIU, DIU and IUBAT resolve by short name to their stable slugs (e.g. nsu → north-south-university, BRACU → brac-university, IUBAT → international-university-of-business-agriculture-technology) and by full name (case-insensitive, word-prefix); DIU returns both Daffodil International University (verified) and Dhaka International University (derived) at equal rank; Bangla queries hit ঢাকা বিশ্ববিদ্যালয় (alias), ইউআইইউ (alias) and the UGC nameBn; the UGC name stored in the manifest is returned unchanged. GET /api/catalog/universities/:slug returns the stable slug + aliases + website (for signup and recovery); uppercase NSU → 400, unknown slug → 404, bad cursor → 409. Missing-university flow: POST /api/catalog/university-requests validates {name 2..160, city?, website? http(s)/domain, note? ≤500}, returns 201 with a PENDING receipt (publicRef uuid) and never creates a university row or changes the catalog; invalid payloads → 400 and persist nothing; no approve/review endpoint exists (404) — review is an owner-only later phase; DB checks enforce pending ⇔ reviewed_at IS NULL.',
  },
  'P03.04': {
    status: 'PASS',
    evidence:
      'Generic subject catalog seeded from packages/db/catalog/majors.json: 87 subjects in 9 categories (Engineering & Technology, Computer Science & IT, Business & Economics, Humanities & Social Sciences, Law, Health & Life Sciences, Physical & Mathematical Sciences, Arts & Design, Agriculture & Education, plus interdisciplinary fields such as Data Science, AI, Cybersecurity, Biotechnology, Microbiology, Pharmacy, Medicine, Textiles, Architecture, Media & Communication, International Relations, Psychology, Sociology, Accounting, Finance, Marketing, Management, English, Law, Economics, BBA and the requested short forms CSE, EEE, CS, SWE, CE, ME). No query lists all 87 across 2 pages; CSE/cse/Computer Science and Engineering return the same first result; Bangla alias query works; a query that matches nothing returns an empty page (no invented matches); 9 categories asserted. No department/offering rows are seeded from the subject catalog, and no endpoint claims institution X offers subject Y. Custom majors: catalogRepository.createCustomMajor(db, universitySlug, {name}) accepts validated 2..120-char names incl. Bangla (Unicode slug migration), is idempotent per (university, slug) scoped to that university with isCustom = true, rejects bad input (CHECK_VIOLATION) and unknown/inactive universities (NOT_FOUND) — covered by the suite.',
  },
  'P03.05': {
    status: 'PASS',
    evidence:
      'Interests seeded from packages/db/catalog/interests.json: 37 interests with categories, the twelve illustrated reference labels first in order (Gaming, Music, Anime, Photography, Movies, Technology, Football, Books, Cricket, Art, AI, Travel) and the rest filling the expandable P03.05 categories (academic discussions, science, mathematics, literature, K-pop, esports, manga, entertainment, programming, fashion, sports, fitness, food, design, entrepreneurship, business, finance, history, philosophy, psychology, space, cars, motorcycles, memes, content creation). GET /api/catalog/interests returns 20 + 17 across two pages in reference order; `category` filter (case-insensitive) and alias search (#Gaming → Gaming) tested; limit 500 → 400. Postgres stores the rows with searchText built by the shared normaliser.',
  },
  'P03.06': {
    status: 'PASS',
    evidence:
      'Read-only endpoints mounted at /api/catalog: GET universities, universities/:slug, majors, interests, hobbies (+ POST university-requests as the only write). Bounded results (limit 1..50, default 20, opaque cursor; q ≤ 80; category ≤ 48), strict Zod validation (repeated params, over-long q, bad slug, limit=0/51/500 → 400 VALIDATION_ERROR envelope; malformed cursor → 409 CONFLICT), accessible labels on every option (name + short name, hobby label + normalised tag). Hobbies: 14 suggestions #Gardening #Gaming #Reading #Photography #Cooking #Drawing #Travelling #Coding #Singing #Football #Chess #Cycling #Writing #WatchingAnime seeded from packages/db/catalog/hobbies.json, served suggestions-first; q ignores a leading # and case (#Gardening = #gardening = gardening) and q=anime returns #WatchingAnime; free text stays free. Bangla Unicode preserved end-to-end (NFC and NFD forms of য় both match; Bangla custom major slug stored). Shared normalisation: normalizeCatalogTerm / buildCatalogSearchText / toCatalogSlug / formatHobbyTag in packages/contracts/src/catalog.ts used by importer/coverage, seed, repositories and routes; 11 unit tests in catalog.test.ts (contracts 36/36 pass). All 72-char longest official name and the long names are returned untruncated (q max 80).',
  },
}

const PHASE_04_STATUS = {
  UI04: {
    status: 'PASS',
    evidence:
      'Screens 38 and 39 captured from the production build and registered `ready` in tests/visual/scenarios.mjs: `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 38 39 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 38 39` → 38 EXACT 0 changed pixels 2160×1449, 39 EXACT 0 changed pixels 2160×1449; repeated 3× after the final rebuild, all six captures EXACT (artifacts/actual/comparison/report.json). Shells are composable variants: public, member, game, profile, admin, settings (components/shell/*), sharing the Header, RailNav, MobileNav and one token set; desktop header 92px, 76px side insets, 32px wordmark, h1/h2/h3 61/49/30px Jersey 10, 16px DM Sans body, 13px IBM Plex Mono metadata. Icon-only actions require a `label` prop (IconButton). ConnectionScreen (screen 50) is built with the reference copy and accepts `onReconnect`; reconnection is wired in Phase 11 (recorded in docs/CONTRACTS.md §9).',
  },
  'P04.01': {
    status: 'PASS',
    evidence:
      'Typed components in apps/web/src/components: PixelIcon (inline SVG, Pixelarticons paths copied from the design/html markup; speech-bubble Brand SVG path preserved - the heart inside it was replaced by three round typing dots on the owner request after Phase 24, see the post-handoff owner change in docs/UI-COVERAGE.md), Brand (lowercase `getconnected`, 32px Jersey 10, accessible name `getconnected — home`), ui/* (Button/ButtonLink, IconButton, Tag/TagToggle/Badge, Avatar/AvatarStack, Switch/ToggleRow, Field/Input/Textarea/Select, Combobox, Tabs, Dialog, Drawer, Toaster, Skeleton, EmptyState), theme/* (ThemeBootScript, ThemeProvider, ThemeSwitcher), shell/*, status/*. Fonts self-hosted as woff2 in apps/web/public/fonts with licences (Jersey 10, DM Sans, IBM Plex Mono, Silkscreen) declared in src/styles/fonts.css; `font-family` lists fall back to Noto Sans Bengali / system Bengali fonts only when a glyph is missing; layout.tsx preloads the four woff2 files. Interactive controls are native button/a/input elements; icon-only IconButton requires `label`; landmarks header/nav/main/footer with a skip link. Verified by tests/e2e/phase04-design-system.spec.ts (landmarks, accessible names, keyboard) and apps/web/src/components/ui/ui.test.tsx (20 tests).',
  },
  'P04.02': {
    status: 'PASS',
    evidence:
      'src/styles/tokens.css: `:root` = Crimson Night (#101013 bg, #19191d box, #222227 soft, #ece9e6 txt, #a9a6ae muted, #2c2b31 line, #e5949e accent, #a34956 hot, #9cb7a3 green) and html[data-theme=SAKURA_PINK|MONOCHROME|PURE_LIGHT] carry the exact .pink/.mono/.light override values from design/html/reference.css. Stepped CTA clip-path, 6px fields, square presence dot and 1px borders copied from reference.css (components.css). Computed styles checked against the supplied HTML in tests/e2e/phase04-design-system.spec.ts (`four themes` tests read computed --bg/--box/--soft/--txt/--m/--line/--accent/--hot/green per theme, plus 404/offline screen captures EXACT 0 px which pin the full cascade). Contrast (E2E `contrast of the supplied tokens`, 4 tests, computed colours): text on bg 13.85–15.71:1 (Monochrome main text 17.29:1), muted on bg 5.23–7.92:1, accent on bg 5.11–13.98:1, button text on --hot 5.76 (Crimson) / 6.87 (Sakura) / 12.39 (Pure Light), all ≥ 4.5:1. One deviation from the reference CSS: `.badge--muted` uses var(--box) instead of var(--soft) because the Pure Light reference pair #696970 on #eae9e6 is 4.49:1 (just under AA); on #f2f1f0 it is 4.83:1.',
  },
  'P04.03': {
    status: 'PASS',
    evidence:
      'ThemeSwitcher: native button trigger (aria-expanded, aria-controls; accessible name `Change theme. Current theme: <active theme>`) opening a role=radiogroup with four role=radio options; Enter/Space/Arrow keys/Escape, pointer, click-outside close and focus return tested in ThemeSwitcher.test.tsx (9 tests) and E2E (`theme switcher keyboard flow`). No first-paint flash: inline ThemeBootScript in <head> (src/lib/boot-script.ts) reads localStorage `gc.theme`/`gc.motion` and sets html[data-theme]/[data-motion] before <body> exists (E2E `four themes` records the attribute mutation on <html> with bodyExists=false through a document-level MutationObserver and checks the computed tokens for each theme, including after a reload; `with nothing stored` and `an unknown stored theme` cover the default and fallback); E2E fails the page on any console error, so a hydration mismatch would fail it. Guest device keys: only gc.theme and gc.motion (E2E `guest privacy` walks theme change, menu open/close, 404, back home and asserts localStorage has exactly those keys, sessionStorage is empty and document.cookie is empty). Account sync defined not wired: appearance store `registerAccountThemeSync(fn)` + `setAccountTheme(key|null)` with precedence account > device > Crimson Night documented in docs/CONTRACTS.md §9; Phase 08 supplies the API write. WebGL materials: none exist yet; contract is that they read CSS custom properties defined per theme (docs/CONTRACTS.md §9).',
  },
  'P04.04': {
    status: 'PASS',
    evidence:
      'Shells: PublicShell (Header/PublicFooter), MemberShell (member header + RailNav + mobile drawer), GameShell, ProfileShell, AdminShell, SettingsShell — each built from the shared Header/RailNav/MobileNav primitives and rendered in the development-only gallery `/lab` and `/lab/shells/[variant]` (both return 404 in the production build, asserted in E2E). UI kit covers button/input states, searchable Combobox (ARIA combobox/listbox, keyboard, async options, long Bangla strings test), tags, avatar + stack, Switch/ToggleRow, Dialog and Drawer (shared use-modal-dialog: focus trap, Escape, focus return, scroll lock), Toaster, Skeleton, EmptyState. Status surfaces: NotFoundScreen (app/not-found.tsx + not-found route, HTTP 404), OfflineScreen (/offline), ConnectionScreen (screen 50), OfflineBoundary (root listener swaps any page for the offline screen when navigator.onLine turns false and restores on online; E2E `offline boundary`). Error boundaries app/error.tsx + app/global-error.tsx. Zustand stores only appearance (theme/motion/accountTheme slot) and toast; no credential, token or personal data in a client store; no persistence middleware (localStorage access is limited to gc.theme/gc.motion). Focus management covered: modal/drawer focus trap + return, theme menu focus return, skip link to #main in each shell; route-change focus/scroll restoration is left to the phases that add multi-page flows (recorded as a hand-off note in docs/CONTRACTS.md §9).',
  },
  'P04.05': {
    status: 'PASS',
    evidence:
      "Motion is CSS-first: short opacity/position transitions for dialog, drawer, hover, focus and route content in components.css; decorative loops are gated behind `@media (prefers-reduced-motion: no-preference)` and the opt-in `html[data-motion='on'] .motion-art` selector in base.css (device key gc.motion, off by default). Reduced motion honoured: `prefers-reduced-motion: reduce` forces 0.01ms durations; E2E `reduced motion` (a) with reducedMotion: reduce asserts computed transition/animation durations ≤ 0.02ms on links, buttons, tags and switches and zero running animations, (b) without the preference asserts a `.btn.main` transition is > 0 and ≤ 0.2s while the resting `animationName` is `none` (looping motion is opt-in only). No sitewide glow, distortion, parallax text or panel stacks; no Framer Motion or GSAP added (not needed). Resting frames of 38/39 are EXACT (no motion styles affect them). The gallery `/lab` returns 404 under `next start` (production), asserted in E2E.",
  },
}

const PHASE_05_STATUS = {
  UI05: {
    status: 'PASS',
    evidence:
      'Screens 01 and 28–30 captured from the production build and registered `ready` in tests/visual/scenarios.mjs: `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 01 28 29 30 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 01 28 29 30` → 01 EXACT (0 px, 2160x1440), 28–30 EXACT (0 px, 2160x1454); 38 and 39 re-confirmed EXACT after the Phase 05 styles (2160x1449). Layout: 92px header, centred 770px hero, 98px footer; the 01 page is exactly one 960px viewport (no extra scroll). Reference text is preserved exactly, including the typographic apostrophe (U+2019) in 28 and 30 and the lowercase wordmark.',
  },
  'P05.01': {
    status: 'PASS',
    evidence:
      '`apps/web/src/app/page.tsx` → `PublicShell footer` + `LandingHero` (`components/public/LandingHero.tsx`, `HeroMotif.tsx`, `HeroCta.tsx`, `PixelStar.tsx`). Top-left Brand logo → `/`, top-right ThemeSwitcher + Log in + Sign up (`components/shell/Header.tsx` `PublicHeader`); h1 "Meet beyond your campus." with "campus." in a plain `<i>` styled with `var(--accent)` (rgb(229,148,158)); lede "Chat and play with university students across Bangladesh."; one CTA "Start talking" with the arrow-right pixel icon; "No account needed". `entryHref(role)` in `lib/public-links.ts` sends guests and anonymous visitors to `/guest` (Phase 07) and signed-in members to `/rooms` (Phase 12) via `useEntryStore` (`stores/entry.ts`); both routes are staged (`StagedLink`) so the button keeps the reference pixels and opens an honest "not open yet" notice instead of a 404.',
  },
  'P05.02': {
    status: 'PASS',
    evidence:
      'Resting layer `div.art.hero__art` inside the 295×192 `.hero__plate`: the real `public/art/hero.png` at 169 CSS px (cover, screen blend, `saturate(.33) brightness(.96)`, soft radial mask) with three sparse pixel stars (`#88525c`, `#cc8f99`, `#c4b6a7`) and eight field stars; EXACT at rest. `HeroMotif.tsx` mounts the `canvas.hero-liquid` (aria-hidden, pointer-events none, screen blend, opacity 0 until live) only on the first pointer interaction and dynamic-imports `hero-liquid.ts` (Three.js 0.187 as its own lazy chunk, 132 KB encoded / 532 KB decoded: not in first-load JS). Restrained liquid reflection on interaction: warm key-light glint following the pointer, ring wave, chromatic dispersion, Fresnel rim, accent sheen, caustic pool, film grain and a shader lens-lean (no CSS transform on the plate, which would isolate the screen blend). No oversized side illustration, no extra CTAs (`.hero a, .hero .btn` count 1).',
  },
  'P05.03': {
    status: 'PASS',
    evidence:
      '`LIQUID_BUDGET` in `hero-liquid.ts`: maxPixelRatio 1.5, one mesh / one material (1 draw call), ~30 fps pacing, loop stops below `restFade` 0.012; `uFade` starts at 0 so every visible term is multiplied out at rest. Static fallback for `prefers-reduced-motion: reduce`, `html[data-motion="off"]`, Data Saver (`navigator.connection.saveData`), missing WebGL (`supportsWebGl`) and a failed import: the canvas is removed and the `.hero__art` motif simply stays. `visibilitychange` pauses the loop while the tab is hidden; unmount and `webglcontextlost` dispose geometry, material, texture, renderer (`forceContextLoss`) and the ResizeObserver; text, navigation and the CTA never wait for the canvas. Unit: `HeroMotif.test.tsx` (8 tests), `hero-liquid.budget.test.ts` (3 tests). E2E: `tests/e2e/phase05-public-pages.spec.ts` ("hero motif and liquid layer", 10 tests: rest without canvas/Three.js chunk, lazy load on interaction bound to the plate, WebGL blocked, reduced motion, Data Saver, visibility pause, teardown on navigation, theme retint).',
  },
  'P05.04': {
    status: 'PASS',
    evidence:
      '`PublicFooter.tsx`: online count left (`PixelIcon online` + "Online count coming soon" without a real value at Phase 05; replaced in Phase 11 by the live aggregate `Checking online count...` / `<n> online` / `Online count unavailable`; "1,284 online" only from `window.__GC_QA__.onlineCount` in the isolated capture/E2E fixture), then How it works, Games, Guidelines (accessible `<button>`s opening `Dialog`s) and Feedback (`StagedLink`, Phase 15) right. How it works tabs: Duo & Squad, Matching, Profiles, FAQ; Games tabs: Ludo, Chess, Starting a game (+ "Games are started from the gamepad inside a room."); Guidelines lists Community guidelines, Safety, Privacy policy, Terms and conditions with the draft-review note. `/guidelines` (28), `/privacy` (29), `/terms` (30) and `/safety` are readable single-column policy drafts (`PolicyPage.tsx`, `lib/public-content.ts`), WITH the review note on /safety, the legal strip focus-revealed on 28–30 and inline pills on /safety, and "Back to home" on every page; access from the Guidelines dialog on every public page and the legal-links surface is ready for the signup terms area in Phase 06. **POLICY REVIEW: all four documents are drafts (`POLICY_REVIEW.status === \'draft\'`) pending review before public launch.** No policy claims student identity or university verification; the Profiles tab says plainly that getconnected "does not verify student status or student IDs".',
  },
  'P05.05': {
    status: 'PASS',
    evidence:
      "`lib/public-links.ts` `STAGED_LINKS` / `STAGED_NOTICES` + `lib/navigation.ts` `IMPLEMENTED_ROUTES = [',', '/offline', '/guidelines', '/privacy', '/terms', '/safety']`, `isImplemented`, `prefetchFor`. `StagedLink.tsx` renders a real Next `<Link>` (with identical classes) the moment a route is added to `IMPLEMENTED_ROUTES`, and until then a `<button data-staged=\"<key>\" aria-haspopup=\"dialog\">` opening the honest notice. Tracked: signup → `/signup` (06), login → `/login` (07), guest CTA → `/guest` (07), member CTA → `/rooms` (12), feedback → `/feedback` (15), play → null (17–19, in-room only). Every Link in the app passes `prefetch={prefetchFor(href)}` so later routes are not prefetched into 404s. E2E verifies each staged entry stays on `/` and returns focus; unit `lib/public-links.test.ts` (9 tests) pins the registry; **retest every CTA after 06, 07, 11, 12, 15 and 17–19** (see Unresolved).",
  },
}

const PHASE_06_STATUS = {
  UI06: {
    status: 'PASS',
    evidence:
      'Screens 02 and 40–44 captured from the rebuilt production bundle (`:3100`) and registered `ready` in tests/visual/scenarios.mjs: `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 02 40 41 42 43 44 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 02 40 41 42 43 44` → **02, 40, 41, 42, 43, 44 all EXACT (0 changed pixels, 0 pixelsOver16, 2160×1440)**; regression re-capture 01, 28, 29, 30, 38, 39 also EXACT (12/54 EXACT). One 422px centred column (x=509 at 1440), six 4px progress segments (`--hot`), back navigation on steps 2–5 returning to the previous step, exact 02 → 40 → 41 → 42 → 43 → 44 order. Step 4 advances with nothing selected (E2E). Step 5 terms sentence has real focusable `<Link>`s to `/terms` and `/privacy` overlaid on the named words (clicking a link follows it without toggling the checkbox; E2E). Step 6 recovery download reveals the eight codes in the page once (download → reveal + toast; "Copy codes" available after that); codes are absent from the DOM at rest and do not appear in the capture. Success h3 renders `Muddy#4Y22`; "Open dashboard" is a staged `dashboard` control (owner Phase 13) opening the honest notice.',
  },
  'P06.01': {
    status: 'PASS',
    evidence:
      '`apps/web/src/app/signup/page.tsx` → `components/signup/SignupFlow.tsx`: six steps in one column, six-segment `role="progressbar"` (`aria-valuenow` 1–6), animated fill, inline field errors (`main.signup [role=alert]`), back navigation (step 2→1 clears password, confirmation, visibility flags and strength meter while keeping other draft values; test asserts no `localStorage`/`sessionStorage`/cookie writes), password visibility toggle and strength meter (`passwordStrength`: Too short/Weak/Fair/Good/Strong; `MuddyPass123` → "Password strength: Good"), steps 1 nickname + password + confirmation, 2 Male/Female + date of birth with live "Your age · N years", 3 searchable university + catalog major or validated custom major (Bangla `রোবোটিক্স` accepted, `#` rejected), 4 optional interests + hobby hashtags (`InterestHobbyEditor`), 5 "What is your favorite food?" + terms checkbox, 6 success with copyable full identity. Draft lives in memory only (no storage, cookie or URL). Client errors map to the earliest failing step on a 400 (`mapServerIssues`). Unit: `apps/web/src/lib/signup.test.ts` (21), `components/signup/signup.test.tsx` (17: back navigation, inline errors, single fetch on duplicate submit, 500 alert, 400 jump, network alert, strength, show/hide). E2E `tests/e2e/phase06-signup.spec.ts` 5/5 (full journey from the landing "Sign up" link, back navigation, inline errors, required fields, duplicate submit with `submittingRef`, Enter/`requestSubmit` ignored, service error states, catalog retry).',
  },
  'P06.02': {
    status: 'PASS',
    evidence:
      '`packages/contracts/src/registration.ts`: `dhakaCalendarDate` (Asia/Dhaka = UTC+6, boundary 18:00 UTC), `parseCalendarDate`/`isValidCalendarDate`, `ageFromCalendarDates` (29 February birthdays reached on 1 March in non-leap years), `ageInDhaka`, `assessDateOfBirth` (INVALID_DATE, FUTURE_DATE, IMPLAUSIBLE > 120, TOO_YOUNG), `SIGNUP_MIN_AGE_YEARS` env (integer 13–120, default `SIGNUP_MIN_AGE_DEFAULT = 16`, provisional), `SIGNUP_MAX_AGE_YEARS = 120`. Client `evaluateDateOfBirth`/`ageLine` in `apps/web/src/lib/signup.ts` share these rules and recalculate live. Server route `apps/api/src/routes/auth.ts` re-checks with the configured minimum age before the transaction. DOB is never exposed: public DTOs omit it, `registerResponseSchema` is `.strict()` and the response contains no `dateOfBirth`. Tests: `packages/contracts/src/registration.test.ts`, `apps/web/src/lib/signup.test.ts` (DOB parsing incl. full-width digits, Dhaka midnight recalculation, 29 Feb → 1 Mar, configurable min 18, future, implausible), E2E test 3 (invalid on blur, future, under-age at 23:59 Dhaka 13 Aug 2026, age changes at 18:00 UTC, leap-day transitions via `page.clock`). **OWNER DECISION REQUIRED before public use:** confirm the legal minimum signup age for Bangladesh and set `SIGNUP_MIN_AGE_YEARS` (documented in `docs/CONTRACTS.md` §11 and the env schema).',
  },
  'P06.03': {
    status: 'PASS',
    evidence:
      '`apps/web/src/components/signup/InterestHobbyEditor.tsx` (self-contained, props-driven, exported for reuse in Phase 08): interest chips with icons and `aria-pressed` toggling (deselect/re-select changes selection order), empty sets allowed and step 4 Continue works with nothing selected; hobbies are typed hashtags with an autocomplete listbox (options exclude chosen tags, ArrowDown/Enter and click select), Enter to add, paste splitting on whitespace/comma (`#Reading, #gardening\\n#রান্না #Chess`), remove buttons (`Remove #Chess`), Unicode-aware duplicate prevention (NFKC fold, case-insensitive; `#ＧＡＲＤＥＮＩＮＧ` → "#gardening is already in your hobbies."; `#READING` rejected), Bangla tags (`#রান্না`), one-word rule, limit 20. Shared rules in `packages/contracts/src/registration.ts` (`normalizeHobbyTerm`, `hobbySchema`, `interestSlugSchema`). Unit: `signup.test.tsx` InterestHobbyEditor + `lib/signup.test.ts` (`splitPastedHobbies`, `addHobbies`, `removeHobby`); E2E test 1 and test 4 (skip path). Catalog endpoints and seeded options behind `/api/catalog/interests` and `/api/catalog/hobbies`.',
  },
  'P06.04': {
    status: 'PASS',
    evidence:
      '`POST /api/auth/register` in `apps/api/src/routes/auth.ts` → `registerAccount` (`packages/db/src/repositories/registration.ts`). Body validated with strict `registerRequestSchema` (Zod 4): nickname 2–20 chars, display spelling preserved, repeated nicknames allowed, `#` and control/format characters rejected (`registerNicknameSchema`; `identity.ts` nickname/full-handle patterns now include `\\p{M}` so Bangla such as `মুদ্দি` passes); password 8–128 with a letter and a digit, no control characters; confirmation never sent; gender enum; real calendar date; university slug re-checked against the DB; catalog/custom major; interest slugs and hobby tags re-checked; recovery answer required; `acceptedTerms: true` literal. Argon2id via `@node-rs/argon2` 2.2.2 (`ARGON2ID_OPTIONS = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1, outputLen: 32 }`, `packages/db/src/security.ts`) with independent random salts: distinct salts per account for password and normalized food answer (`normalizeRecoveryAnswer`: NFKC, zero-width removed, whitespace collapsed, trimmed, lower-cased) so equal values never produce equal hashes. 201 `RegisterResponse` contains only the public account DTO + `recoveryCodes` - no hashes, no internal id, no DOB, no confirmation. Secrets are never logged (integration test scans `LOG_LEVEL=trace` output for the password, answer and codes; request logs carry method/path/status/requestId/durations only). Tests: `apps/api/src/routes/auth.test.ts` 7/7, `tests/integration/registration.test.ts` (identical nicknames, Bangla input, invalid form data, answer normalisation, secret-leak scan, DTO strictness), `apps/web/src/components/signup/signup.test.tsx` (request body has no `confirmPassword`).',
  },
  'P06.05': {
    status: 'PASS',
    evidence:
      '`packages/db/src/security.ts` `generateAccountTag` (`crypto.randomInt` over `[A-Z0-9]{4}`, uniform over 1,679,616 values, leading zeros preserved - `0007` exercised in E2E; numeric/alphabetic/mixed all valid) and `generateRecoveryCodes` (`RECOVERY_CODE_ALPHABET` without I/O/0/1, 12 chars = 60 bits each, 8 codes `XXXX-XXXX-XXXX`, refuses a short unique set). `packages/db/src/repositories/registration.ts`: one interactive transaction creates user, profile, settings, `user_interests`, `user_hobbies` (and a custom `departments` row for a custom major), recovery code hashes and the analytics bucket; SQL unique constraint `users_tag_key` enforces tag uniqueness; the retry loop calls `isTagConstraint` so **only** a P2002 on the tag constraint retries, up to `maxTagAttempts` (default 12), then rolls back and raises 409 `CONFLICT`; any other failure stops immediately and rolls everything back. `classifyDatabaseError` (`packages/db/src/errors.ts`) extracts the constraint name from Prisma driver-adapter P2002 causes. Internal PK stays UUID `users.id`, never public. Tests: `packages/db/src/security.test.ts` + `errors.test.ts` (db unit 16/16: tag alphabet/uniformity/leading zero, recovery code shape and uniqueness, Argon2id distinct salts, constraint classification), `tests/integration/registration.test.ts` 17/17 (forced concurrent collisions, collision sequences, exhaustion → nothing persisted, non-tag failure not retried, partial-transaction rollback, leading-zero/numeric/mixed tags), `tests/e2e/phase06-signup.spec.ts` (leading-zero tag `Muddy Two#0007`).',
  },
  'P06.06': {
    status: 'PASS',
    evidence:
      '`SignupComplete.tsx`: h3 full handle as `Muddy<span class="red">#TAG</span>` (e.g. `Muddy#4Y22`, `Muddy Two#0007` in E2E), "Copy full ID" (`copyText` → Clipboard API with legacy textarea + `execCommand("copy")` fallback; toast "Full ID copied."), save reminder, "Download recovery codes" (`getconnected-recovery-codes.txt` via `downloadTextFile`; this single action reveals the codes once and shows "Recovery codes downloaded"), then "Copy codes" (available only after the codes have been revealed; toast "Recovery codes copied."; becomes "Copied"; failure toast "Couldn’t copy automatically…" without secret content). At rest no code text and no "Copy codes" exist in the DOM; E2E asserts no code appears in page HTML at rest and the capture keeps them out. Landing/header "Sign up" is now a real `<Link href="/signup">` (`/signup` in `IMPLEMENTED_ROUTES`); completion stays on the working step-6 success view; "Open dashboard" is a staged `dashboard` link (Phase 13). Unit: `signup.test.tsx` SignupComplete (6 tests), `browser-files.test.ts` (7). Integration: recovery codes stored only as Argon2id hashes with `usedAt = null`, plaintext exists only in the 201 response. E2E test 1 (legacy clipboard fallback receives `Muddy#4Y22`, download content, revealed region list, toast, staged Open dashboard) and test 5 (leading-zero tag).',
  },
}

const PHASE_07_STATUS = {
  UI07: {
    status: 'PASS',
    evidence:
      'Screens 03–06 captured from the rebuilt production bundle (:3100) and registered `ready` in tests/visual/scenarios.mjs: `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs … --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 01 02 03 04 05 06 28 29 30 38 39 40 41 42 43 44 49` → **03, 04, 05, 06 all EXACT (0 changed pixels, 0 pixelsOver16, 2160×1440)**; regression 01, 02, 28–30, 38–44 also EXACT. **49 recorded DIFF honestly**: 1841 changed pixels, 0 over 16, max channel diff 5 — bottom/corner ring anti-aliasing and ±1 avatar/blur levels of the real modal `<dialog>` in the top layer (a fresh render of design/html/49-guest-signup-prompt.html matches the PNG exactly; 25+ CSS variants measured unchanged or worse; no hack, no screenshot switch). No side illustrations on 03–06; Remember me, Forgot password?, Show/Hide password, one-time-code entry, guest nickname + "Choose a room" all kept. 49 is the accessible `GuestSignupDialog` ("Stay in touch", "Create an account to add friends and use exclusive profile effects.", `Create account` → `/signup`, `Continue as guest` closes and restores focus to the trigger, close control "Close and continue as guest", retrobar `guest`), opened by `requireAccount()` from any restricted control in the isolated `/room/:id` fixture until Phase 14. Ledger: **17 / 54 EXACT, 1 DIFF (49), 36 UNVERIFIED**.',
  },
  'P07.01': {
    status: 'PASS',
    evidence:
      '`apps/web/src/app/login/page.tsx` → `components/auth/LoginForm.tsx` (Account ID, Password with `Show password`/`Hide password` toggle and `aria-pressed`, Remember me default checked, `Forgot password?` → `/forgot-password`, `Create an account` → `/signup`, generic failure `Account ID or password is incorrect.`, same-origin `?next=` only, notices for `?reset=1` and `?logged-out=1`). API: `POST /api/auth/login` with case-insensitive complete `Name#TAG` (`normalizeHandle`), `loginResponseSchema { user, expiresAt, rememberMe }`; opaque 32-byte tokens (`generateOpaqueToken`), only SHA-256 hashes stored (`sessions.token_hash`), rotation after `SESSION_ROTATE_AFTER_SECONDS` 15 min (`rotateSession`, old token invalidated, rotation-race safe), explicit server expiry (standard 12 h, Remember Me 30 days `gc_session` HttpOnly SameSite=Lax Secure in production, Max-Age only with Remember Me), revocation via `POST /api/auth/logout`, `GET /api/auth/session` + all auth responses `Cache-Control: no-store` + `Vary: Cookie`, trusted-origin (`trustedOrigins`/`assertTrustedOrigin`) and `x-gc-client: web` CSRF check (`assertCsrf`), generic 401 for unknown/malformed handle and wrong password, sliding-window IP throttle (`AUTH_IP_LIMIT` 60) and per-handle lockout after 5 failures (`AUTH_MAX_FAILURES`/`AUTH_LOCKOUT_SECONDS`). Tests: `tests/integration/auth.test.ts` (registration → login → logout, case-insensitive handle, Remember Me vs session cookie, generic failures, CSRF/trusted-origin rejection, rotation, expired/revoked/suspended, lockout) 7 tests in this group; `apps/web/src/components/auth/auth.test.tsx` LoginForm/session-store tests; `tests/e2e/phase07-auth.spec.ts` login/logout tests (assert `x-gc-client: web`, Origin, payload, `/account` status card, staged `Open dashboard` notice, logout → `/login?logged-out=1`, reload stays signed out).',
  },
  'P07.02': {
    status: 'PASS',
    evidence:
      '`/forgot-password` (`ForgotPasswordForm.tsx`) collects Account ID, date of birth, university (catalog combobox from `/api/catalog/universities`) and the favorite-food answer; `POST /api/auth/recovery/verify` checks full identity, DOB, university slug and `normalizeRecoveryAnswer(answer)` against the stored Argon2id hash; any mismatch → one indistinguishable 401 `GENERIC_RECOVERY_FAILURE`. `/reset-password` (`ResetPasswordForm.tsx`) requires an unused Phase 06 recovery code (`resetPasswordRequestSchema { code, password }`); `POST /api/auth/reset-password` verifies the code against unused `recovery_codes` hashes and commits via `resetPasswordWithCode`, so the four guessable answers alone can never take over an account (integration test "never lets the four profile details alone reset a password"). The extra protection is explained in the UI: `#forgot-protection` ("…unused recovery code…") attached to the submit button by `aria-describedby` and revealed on focus/failed attempt; `#reset-code-note` ("An unused recovery code from sign-up proves…") attached to the code field and revealed on focus (E2E asserts both; unit tests assert `aria-describedby` + `sr-only` → visible).',
  },
  'P07.03': {
    status: 'PASS',
    evidence:
      'Server validation with throttling (`AUTH_IP_LIMIT`, `RECOVERY_IP_LIMIT` 30, `RESET_MAX_CODE_ATTEMPTS` 5, `RECOVERY_REISSUE_LIMIT` 10, per-handle lockout), indistinguishable failure messages (`GENERIC_LOGIN_FAILURE`, `GENERIC_RECOVERY_FAILURE`, `GENERIC_RESET_FAILURE`, expiry `RESET_EXPIRED_MESSAGE`), and a short-lived one-use reset session after verification: `liveKeys.resetSession(sha256Hex(token))` 600 s (`RESET_SESSION_SECONDS`) in live state + `gc_reset` cookie (HttpOnly, SameSite=Strict, Path=/api/auth, Max-Age 600, cleared on success) with an explicit `expiresAt` check. `resetPasswordWithCode` runs one transaction: conditionally consumes the presented code (`usedAt: null` guard, concurrent second reset fails → only one of two concurrent resets succeeds), sets the new password hash, revokes every active session (`revokedReason: password_reset`), burns every remaining unused recovery code, deletes the reset session and increments `resetEpoch` so every other outstanding reset session is invalidated. `POST /api/auth/recovery-codes/regenerate` (guards.requireMember) re-authenticates the signed-in member with their password and replaces all codes via `replaceRecoveryCodes` (client: `AccountView` password prompt → codes shown). Tests: `tests/integration/auth.test.ts` recovery group (6 tests) + secret-handling group; `auth.test.tsx` ForgotPasswordForm/ResetPasswordForm/AccountView; E2E recovery flow.',
  },
  'P07.04': {
    status: 'PASS',
    evidence:
      '`/guest` (`GuestForm.tsx`) renders one input (Guest nickname) plus "Choose a room"; any other personal field is absent (E2E asserts exactly one `<input>` and the "One session only" note). `POST /api/auth/guest` validates `guestCreateRequestSchema { nickname }` with the Phase 06 nickname rules and creates a random guest identity in live state `liveKeys.guestSession(guestId)` — JSON `{ nickname, createdAt, lastSeenAt }`, sliding 2 h TTL bounded by `GUEST_SESSION_HARD_CAP_SECONDS` 12 h — with the browser-session `gc_guest` cookie (HttpOnly, SameSite=Lax, no Max-Age). No database user, profile, message archive, university or gender is written (integration test counts zero user rows and asserts a live-state guest). Abandoned sessions expire via live-state TTL. `DELETE /api/auth/guest` ends the session, clears the cookie and shows "Guest session ended. Your nickname is gone."; temporary enforcement/penalty keys (`guestEnforcement`, `guestPenalty`, `guestBlock`) are separate from the session key so cleanup never erases penalties and ending a session never touches them. Dev without Redis uses the in-process `MemoryLiveState` adapter (see Unresolved).',
  },
  'P07.05': {
    status: 'PASS',
    evidence:
      '`apps/api/src/auth/guards.ts`: `AccessRole = anonymous | guest | member | owner`, `attach()` (resolves principal per `/api` request, rotation/stale-cookie cleanup, `no-store` + `Vary: Cookie` for signed-in callers), `requireAnonymous`, `requireGuest`, `requireMember`, `requireOwner`, `requireAccess`; account-only routes answer guests and anonymous visitors with 403 `SIGNUP_REQUIRED` ("Create an account to use this feature."). Socket guard (`apps/api/src/socket.ts`): a per-socket middleware lets only `PUBLIC_SOCKET_EVENTS` (`transport:ping`) or a verified member/owner through; anonymous and guest sockets get `guard:denied` with a `SocketDenied` payload before any handler runs (integration test). Web: `stores/session.ts` + `stores/gate.ts` + `components/auth/use-account-gate.ts` (`requireAccount`: anonymous → `/login`, guest → opens `GuestSignupDialog` linking `/signup`, member → passes), `SessionBoot` hydrates the real role in the root layout and closes a stale gate for non-guests. `IMPLEMENTED_ROUTES` adds `/login`, `/forgot-password`, `/reset-password`, `/guest`, `/account`: the header "Log in" and the landing "Start talking" CTA are live links for anonymous visitors (E2E: landing CTA → `/guest`; member sees `Start talking` as the staged `rooms` notice, never `/guest`). Interim truthful status view `/account`: member (`You\u2019re signed in`, handle, staged `Open dashboard`, regenerate codes, `Log out`), guest (`You\u2019re here as a guest`, nickname, `Guest session · ends by HH:MM`, `Create an account`, staged `Choose a room`, `End session`), anonymous (`You\u2019re not signed in`, `Log in`, `Continue as guest`). Guests go to `/account` (interim) until `/rooms` (Phase 12) and `/dashboard` (Phase 13) land, where the staged buttons become real links automatically. E2E `phase07-auth.spec.ts` 8/8.',
  },
}

const PHASE_08_STATUS = {
  UI08: {
    status: 'PASS',
    evidence:
      'Screens 13, 15, 20, 21, 22, 23, 24 and 54 captured from the rebuilt production bundle (:3100) and registered `ready` in tests/visual/scenarios.mjs: `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 01 02 03 04 05 06 13 15 20 21 22 23 24 28 29 30 38 40 41 42 43 44 49 54 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 01 02 03 04 05 06 13 15 20 21 22 23 24 28 29 30 38 40 41 42 43 44 49 54` -> **13, 15, 20, 22, 23, 24, 54 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1440)**; regression 01-06, 28-30, 38, 40-44 EXACT; 49 unchanged (sub-threshold, 1841 px / 0 over 16); **21 DIFF deliberately**: 2578 changed pixels (2540 over 16) in exactly two rectangles inside the selected collection panel - the Effects switch [1146,876-1212,918] (2117 px) and its label "Effects" [1050,888-1134,906] (423 px). P08.04 asks for a separate profile-collection/effects preference and UI08 says "Expose an effects-off control through the selected collection details"; the reference draws only the selected panel without one. Everything else on 21 is pixel-identical; no hack hides the switch. 13 uses the 840px central column under `MemberShell`; 15 and 20-24 reuse `SettingsShell` (920px shell, 206px six-link rail, 68px gap); 54 is the 16-cell avatar gallery (exact sprite cells and circular crops, current avatar ringed) opened from "Change avatar". Ledger: **23 / 54 EXACT, 2 DIFF (21 deliberate, 49 sub-threshold), 29 UNVERIFIED** (25 captured).',
  },
  'P08.01': {
    status: 'PASS',
    evidence:
      'Routes: `/dashboard` (`DashboardView`), `/profile/[id]` (`ProfileView`), `/settings/{profile,interests,appearance,account,privacy,security}` (`SettingsShell` + the six `*SettingsView` components), all added to `IMPLEMENTED_ROUTES`. Compact icon rail (`RailNav`, `role="navigation" name="Member"`): staged buttons Rooms/Games/Friends/Chats/Notifications and an `AccountMenu` (avatar trigger `aria-label="Account menu"`, `aria-expanded`, popover `#account-menu`; live links Your profile, Dashboard, Settings, Privacy, Statistics; staged Friends/Notifications/Games; Log out; Escape closes and refocuses the trigger). Below 900px `MobileNav` replaces the rail with an "Open menu" button and a `Drawer` (`role="dialog" name="Menu"`) carrying the same links. Settings rail becomes a horizontal scrollable tab row with `aria-current="page"`. `/profile/[id]` resolves an opaque `publicRef` UUID or a URL-encoded full handle (E2E asserts the wire path `/api/profiles/Nadia%23K7Q2`); `ProfileShell` mobile bar has "Go back" -> `/dashboard`. Role-appropriate controls: "Edit profile" link only when `isSelf`; hidden from anonymous visitors; guests get the gate dialog. Tests: `tests/e2e/phase08-member.spec.ts` navigation, profiles, mobile and guest/anonymous groups; web suite 184.',
  },
  'P08.02': {
    status: 'PASS',
    evidence:
      '`publicProfileSchema` (compact card on `/profile/[id]`): avatar, nickname, copyable tag (button `aria-label="Copy account ID …"` copies the full `Nickname#TAG` via `copyText`, toast "Account ID copied."), university abbreviation (`universityShortName`), department/major, gender, presence (`ONLINE | OFFLINE | null`, null when presence is hidden), bio and selected interest labels. "More about {nickname}" section (`#more-about`, `dl.profile-more__grid`) holds full academic info, age (`N years old`, only when `ageVisibility = SHOWN`), hobbies, join date, connections, mutual friends (`0` honest, null for self), games played and wins, plus "Interests you share" when permitted. `getProfileView` (`packages/db/src/repositories/profile-settings.ts`) and `getPublicDetails` (`accounts.ts`) enforce visibility server-side: non-discoverable (unless self/owner), blocked-either-way and missing members all resolve to 404 "Profile not found" (no oracle); peers never receive DOB, recovery question/answer/hashes, recovery codes or session data; the date of birth appears only in the member\'s own `GET /api/profile` and `/settings/account`. Dashboard recent chats use `dashboardChatMemberSchema` (nullable `universityShortName`/`presence`). Tests: `tests/integration/profile-settings.test.ts` (two members with different privacy settings see different DTOs, hidden fields, 404 for hidden/blocked, no secret fields on peer DTOs, empty stats zero), `tests/e2e/phase08-member.spec.ts` profiles group (Nadia compact card + More about rows + shared interests, Tisha hidden details, Rafi zero stats/no age, unknown profile 404 card, own profile self link + no DOB/security text).',
  },
  'P08.03': {
    status: 'PASS',
    evidence:
      'Avatar gallery (screen 54, `components/settings/AvatarGallery.tsx`, opened by "Change avatar" on `/settings/profile`): 16 allowlisted sprite cells `av-01`...`av-16` in sprite order (`aria-label="Avatar N"`, `aria-pressed`, `.gallery__pick--selected`), exact supplied artwork positions and circular crops, no unused sheet cell, no upload control. "Save" sends only `PUT /api/profile/avatar { avatarKey }` (`avatarUpdateRequestSchema`, allowlisted); saving the current avatar closes without a request; Escape cancels without saving. Profile edits (`PATCH /api/profile`, strict `profileUpdateRequestSchema`): nickname, gender, bio (max 300, blank -> null), university slug and major (catalog slug or custom name); the tag is read-only in the form and never part of the payload, no endpoint can change it. Interests and hobbies (`PUT /api/profile/interests`) replace the member\'s rows in one transaction, the same source of truth matching (Phases 12/16) will read. Sensitive changes (password, recovery answer, date of birth, account deletion request) require the current password and answer 401 `Password is incorrect.` on a wrong one (`reauth()` throttled per member/action); DOB is validated before the password check. Tests: `tests/integration/profile-settings.test.ts` (allowlist refusal, tag immutability, unauthorized edits 403/401, interests source of truth, reauth 401s), E2E edit profile / avatar gallery / interests / account / security groups.',
  },
  'P08.04': {
    status: 'PASS',
    evidence:
      'Appearance (`/settings/appearance`): four theme tiles (Crimson Night, Sakura Pink, Monochrome, Pure Light) preview immediately and sync `{ theme }` to the account (`PATCH /api/settings/appearance`); `SessionBoot` loads the self profile for members and applies `setAccountTheme(settings.theme)` to `<html data-theme>`, so a second device/browser context with empty localStorage receives the saved theme (E2E: fresh context logs in -> dashboard `data-theme=SAKURA_PINK`, `gc.theme` stays null). Separate account-level `profileCollection` (`CRIMSON_SAMURAI | SAKURA_CASSETTE`), `effectsEnabled` (Effects switch only on the selected collection panel) and `reduceMotion` preferences; Save sends `{ theme, profileCollection, effectsEnabled, reduceMotion }`, toast "Appearance saved.". Privacy (`/settings/privacy`): switches "Show my age" (`ageVisibility`), "Profile discovery" (`discoverable`), "Online status" (`showPresence`), "Share common interests" (`shareCommonInterests`); only the diff is sent (`PATCH /api/settings/privacy`, strict non-empty `privacyPatchSchema`), nothing changed -> "Nothing to change." and no request. Security (`/settings/security`): Change password dialog (current/new/confirm; `POST /api/settings/password`, Argon2id, new password must differ, every other session revoked and reported in the toast), Update security answer dialog (`POST /api/settings/recovery-answer`), Generate codes dialog -> `POST /api/auth/recovery-codes/regenerate` showing one-time codes once (Copy codes / Download codes / I saved my codes; nothing secret stored on the device), active sessions list from `GET /api/settings/security` (current row badge "Active", no control; every other session its own "Sign out" -> `DELETE /api/settings/sessions/:id`; `POST /api/settings/sessions/revoke-others` and `revokeOtherSessionsRequest` also exist and are API-tested) and Log out on `/settings/account` (`signOut()` -> `/login?logged-out=1`). Server enforces every visibility flag (see P08.02). Tests: `tests/integration/profile-settings.test.ts` (privacy per member, appearance across logins, password change revokes other sessions, session revoke 404/409, DOB/recovery reauth), E2E appearance (incl. second context), privacy, security, account groups, `apps/web/src/stores/appearance.test.ts`.',
  },
  'P08.05': {
    status: 'PASS',
    evidence:
      '`MEMBER_DESTINATIONS` in `apps/web/src/lib/navigation.ts` is the conditional-navigation ledger and `StagedLink` is the single switch: a real `<Link>` exactly when `isImplemented(href)` (`IMPLEMENTED_ROUTES`), otherwise a `<button data-staged="<key>" aria-haspopup="dialog">` that opens the honest `STAGED_NOTICES[key]` dialog in the root-level `StagedNoticeHost` (mounted in `app/layout.tsx`), so the notice stays open after a popover or drawer closes (fixed this phase; unit test "keeps the notice open when the menu that owns the trigger closes"). Destinations: rooms `/rooms` (12: rail with `aria-current="page"` on the dashboard, "Find a room", account menu, drawer), friends `/friends` (10: rail, account menu, drawer), blocks `/friends?tab=blocked` (10: Privacy "Manage", notice explains blocking already hides profiles on the server), chats `/chats` (16: rail "Chats", "View all" and every recent-chat row), notifications `/notifications` (16: rail, account menu, drawer), games `/games` (17: rail, account menu, drawer), profile effects/collections (09: stored and synced now, R3F scenes later), account deletion (22: staged withdrawable request `POST/DELETE /api/settings/account/deletion` recording status PENDING and `deletionRequestedAt`, nothing deleted). Live status (11) is prepared through the nullable `presence`/`showPresence` and session `lastUsedAt` fields already in the DTOs. Live links: Dashboard, Your profile, Settings, Privacy, Statistics -> `#more-about`, "Edit profile". E2E navigation group asserts staged keys, notices from rail and account menu (incl. Games), `aria-current`, account menu links, Escape focus return and live Statistics navigation; `docs/UI-COVERAGE.md` records the ledger table.',
  },
}

const PHASE_09_STATUS = {
  UI09: {
    status: 'PASS',
    evidence:
      'Screens 14, 45, 46, 47, 52 and 53 captured from the rebuilt production bundle (:3100, static cover path) and registered `ready` in tests/visual/scenarios.mjs (Phase 09 block): `node tests/visual/capture.mjs 14 45 46 47 52 53 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 14 45 46 47 52 53` -> **14, 45, 46, 47, 52, 53 all EXACT (0 changed pixels, 0 pixelsOver16)**; full 31-screen run `01 02 03 04 05 06 13 14 15 20 21 22 23 24 28 29 30 38 39 40 41 42 43 44 45 46 47 49 52 53 54` -> 29 EXACT, 21 DIFF deliberate (unchanged) and 49 DIFF sub-visible (unchanged); 20 and 38 were recaptured alone after a 1-px cold-Edge flake and are EXACT. Rebuilt profile window (`components/profile/ProfileView.tsx`, `ProfileDotsMenu.tsx`, `CollectionBadge.tsx`, `PixelIcon.tsx`, `shell/ProfileShell.tsx`): desktop 660px centred window (x=390 at 1440), 40px title strip, 205px cover, 111px overlapping avatar, match dot, pixel bow (Sakura) or pixel sword (Crimson Samurai) badge, copyable tag, meta line, bio, three interest icons, actions (Add friend for a non-friend, Message + chat shortcut for friends, disabled Request sent when pending, Respond to request when received, Edit profile for self), Back + More about toggle opening `#more-about` details; phone at 430x900 without emulation: 72px top bar (back, "Profile", menu), 146px cover, 102px avatar, mutual-friends row with up to three ringed avatars, More about row, bottom bar (rooms, games, chats, viewer avatar), no horizontal overflow. No older three-panel design; `ProfileShell` renders only the 92px header on desktop. Ledger: **29 / 54 EXACT, 2 DIFF, 23 UNVERIFIED** (31 captured).',
  },
  'P09.01': {
    status: 'PASS',
    evidence:
      'Contracts (`packages/contracts/src/profile-settings.ts`, `appearance.ts`): `ProfileEntitlement` (`BASIC` | `MEMBER`), `initialAppearanceForGender` / `defaultCollectionForGender` (female -> `SAKURA_CASSETTE`, male -> `CRIMSON_SAMURAI`), nullable `profileCollection`, `toBasicPublicProfile` / `toEntitledPublicProfile`, `relationship` (`SELF | FRIENDS | REQUEST_SENT | REQUEST_RECEIVED | NONE`) and `details.mutualFriendAvatars`. Server enforcement in two layers: `GET /api/profiles/:ref` stays behind `guards.requireMember()` (anonymous/guest -> 403 `SIGNUP_REQUIRED`), and the repository projects every profile for a `BASIC` viewer to `profileCollection: null, effectsEnabled: false`, so the client cannot mount a collection scene. Preferences (`theme`, `profileCollection`, `effectsEnabled`, `reduceMotion`) and the avatar are separate account columns, saved through `PATCH /api/settings/appearance` / `PUT /api/profile/avatar`, independent of each other and persisted across reloads and devices. Tests: `tests/integration/profile-settings.test.ts` describe "exclusive profile scenes, entitlement and relationships (P09.01)" (defaults by gender, stored overrides independent of theme, guest/anon 403, basic projection, relationship derivation); `tests/e2e/phase09-profiles.spec.ts` (theme/collection/effects/avatar independent across reloads; the member\'s own effects switch and the viewer\'s stored reduce-motion keep the cover static; basic projection stays static with no canvas and no scene chunk; anonymous -> `/login` with no profile request; guest -> signup gate + members-only panel, forced API call 403 `SIGNUP_REQUIRED`).',
  },
  'P09.02': {
    status: 'PASS',
    evidence:
      "Sakura Cassette (screens 45, 52 EXACT; `scene/registry.ts` -> `SAKURA_CASSETTE`: cover `/art/tape.png`, slug `sakura`, badge `bow`): supplied `tape.png` (byte-identical copy of the kit asset) painted untouched as the cover background with its getconnected cassette lettering, `kitty.png` avatar cell (`av-02`), 23x19 pixel bow (`CollectionBadge.tsx`, reference paths), tinted Sakura Pink profile surface, compact presence dot and meta line. At rest nothing on the assets is redrawn. Live scene (`scene/SakuraScene.tsx`, `collections.ts` `SCENE_LAYERS.sakura`): low-opacity transient cover details only - liquid highlight and ribbon sweeps, falling petals, a few hearts, twinkling sparkles and soft cloud puffs (counts <= 30, opacity <= 0.7, all clipped to the banner, no character redesign, no large floating art). Motion-off options: the member's `effectsEnabled` switch, the viewer's stored `reduceMotion`, OS `prefers-reduced-motion` and WebGL absence/context loss all resolve to the untouched static cover. Provenance: `docs/ASSET-PROVENANCE.md`.",
  },
  'P09.03': {
    status: 'PASS',
    evidence:
      'Crimson Samurai (screens 14, 53 EXACT; `scene/registry.ts` -> `CRIMSON_SAMURAI`: cover `/art/sword.png`, slug `samurai`, badge `sword`): mature anime avatar from `anime.png` (`av-01`), small pixel sword badge (`PixelIcon name="sword"`), black katana cover from the supplied `sword.png` with its red edge and reference saturation (`saturate(0.33)`; `saturate(0)` in Pure Light), readable foreground text. 46 (Monochrome) and 47 (Pure Light) are the same layout with the self-view `Edit profile` action; the theme changes only the page colours, never the collection. Live scene (`scene/SamuraiScene.tsx`, `SCENE_LAYERS.crimson`): restrained rising embers, edge embers, one transient blade glint and a faint red edge sheen, all inside the banner; no dragon, samurai kitten, photoreal portrait or profile-picture changes. Same motion-off fallbacks as P09.02.',
  },
  'P09.04': {
    status: 'PASS',
    evidence:
      'Scene kit under `apps/web/src/components/profile/scene/`: `registry.ts` (`PROFILE_SCENES`, `BASIC_SCENE`, `sceneForCollection`, `resolveSceneMode` - live only when collection present, profile effects on, viewer reduce-motion off, OS reduced motion off, WebGL available and context not lost), `kit.ts` (shared `SCENE_LIGHT_RIGS`, `SceneLighting`, seeded random, procedural sprite and glint-bar textures, `particlePosition`, `disposeSceneContents`, `disposeMaterial`, `detectWebgl`), `collections.ts` (shared layer specs), `ParticleField.tsx` / `GlintSweep.tsx` (entrance fade-in, hover boost and pointer-following glint, subtle response inside the banner), `resources.ts` (per-scene resource registry; every geometry, material and texture is tracked and disposed together on unmount), `metrics.ts` (`window.__GC_SCENE_METRICS__`), `ExclusiveScene.tsx` (one transparent `<Canvas>` over the banner, `dpr={[1,1.5]}`, low-power, no depth/stencil, pointer-events none; two `next/dynamic` scene chunks so only the active collection is requested; `webglcontextlost` -> fallback to static, R3F teardown losses not counted), `ExclusiveCover.tsx` (static/live switch, hover pointer, context-loss fallback, `data-scene`, `data-collection`, `data-context-lost`), `ProfileScenePreview.tsx` (CSS-only preview for the dashboard banner; no WebGL, never a canvas per participant), `use-reduced-motion.ts`. Tests: `scene.test.ts` 18/18 (registry, resolveSceneMode for every disqualifying condition, particle motion, light rigs, restrained layer budgets, disposal counts, resource registry, metrics); `tests/e2e/phase09-profiles.spec.ts` 13/13 (one canvas exactly over the 205px/146px banner, only the active chunk loaded, basic viewer loads neither chunk, OS reduced motion live toggle, context loss -> static cover and page alive -> next profile fresh scene, 3 round trips -> canvasesCreated = canvasesDisposed = 4, activeCanvases 0, geometries/materials/textures disposed > 0, never more than one canvas). `docs/ASSET-PROVENANCE.md` lists every art file, font, licence, inline glyph, runtime-generated texture and drawing dependency; no missing assets.',
  },
}

const PHASE_10_STATUS = {
  UI10: {
    status: 'PASS',
    evidence:
      'Screens 16 (`/friends`, six entries, Requests (3) in the tab) and 17 (`/friends/requests`, three incoming requests with Decline / Accept) captured from the rebuilt production bundle (:3100) and registered `ready` in tests/visual/scenarios.mjs (Phase 10 block): `node tests/visual/capture.mjs 16 17 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 16 17` -> **16 EXACT, 17 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1440 each)**. Full 33-screen run `01 02 03 04 05 06 13 14 15 16 17 20 21 22 23 24 28 29 30 38 39 40 41 42 43 44 45 46 47 49 52 53 54` -> 31 EXACT, 21 DIFF deliberate (unchanged: 2578 px / 2540 over 16), 49 DIFF sub-visible (unchanged: 1841 px / 0 over 16); 23 and 38 showed cold-Edge flakes in the batch (4 px and 1 px) and came back EXACT when recaptured alone (38 after one retry). Layout: `FriendsShell` (`components/shell/FriendsShell.tsx`) reuses the exact member header/rail/account menu with the Friends glyph accented (`aria-current="page"`) over a 736px column (`shell-wrap--friends`, 62px top padding, x=352 at 1440). `FriendsView` renders the heading (`Friends` or `Friend requests`) with the `Add friend` button, the `Friends / Requests (n) / Blocked` view switch with the search glyph, and list rows (not cards): 45px avatar, `Nickname#TAG`, `friendMetaLine` meta with double-spaced middle dots, chat glyph + overflow menu on friend rows, `Decline` / `Accept` on incoming rows, `Pending` / `Cancel` on outgoing rows, `Unblock` + `Blocked <date>` on blocked rows. Outgoing requests and their Cancel live under Requests. Compact full-handle panels (`FriendHandlePanel`, modes add/search) open from `Add friend` and the search glyph; each friend row overflow menu (`FriendRowMenu`, keyboard operable) exposes Invite (staged games notice), Remove friend and Block (confirmation in `BlockMemberDialog`). Ledger: **31 / 54 EXACT, 2 DIFF, 21 UNVERIFIED** (33 captured).',
  },
  'P10.01': {
    status: 'PASS',
    evidence:
      'Server-authorized social service: `apps/api/src/routes/friends.ts` mounted in `app.ts`, every route behind `guards.requireMember()` (anonymous/guest -> 403 `SIGNUP_REQUIRED`). Endpoints: `GET /api/friends` (overview), `POST /api/friends/lookup` (exact full handle `Name#TAG`), `POST /api/friends/requests` (send; 200 `{ outcome, overview }`), `POST /api/friends/requests/:id/accept|decline`, `DELETE /api/friends/requests/:id` (cancel), `DELETE /api/friends/:ref` (remove), `POST /api/blocks`, `DELETE /api/blocks/:ref` (unblock). `friendHandleSchema` accepts only a complete handle (trims, upper-cases the tag, strict `fullHandleSchema`); partial nicknames are rejected and never searched. Every miss or blocked handle returns the same generic 404 `\'No member found with that account ID.\'`; self-send 409 `You cannot add yourself`; duplicate 409 `A friend request is already pending for this pair`; already friends 409 `You are already friends`; non-receiver/non-sender 404 `Friend request not found`; accept twice 409 `Friend request is no longer pending`. Web: `apps/web/src/lib/friends-api.ts` (Zod-parsed `request()`, `x-gc-client: web` on non-GET), `/friends` (`app/friends/page.tsx`), `/friends/requests` (`app/friends/requests/page.tsx`), `FriendsView`, `FriendHandlePanel`, `FriendRowMenu`, `BlockMemberDialog`; honest loading (`role=status` "Loading friends..."), error + Try again, and per-tab empty states. `IMPLEMENTED_ROUTES` adds `/friends` and `/friends/requests`; profile `Add friend` sends by full handle (`REQUEST_SENT`, or `FRIENDS` on a crossed invitation) and `Respond to request` accepts through `incomingRequestId` on the profile view. Guests get the signup dialog + members-only panel and the API refuses them; anonymous visitors go to `/login`. Tests: `tests/integration/friends.test.ts` 20/20 (incl. self-request, third-party acceptance, guest denial), `tests/e2e/phase10-friends.spec.ts` 10/10 (rows, presence, add/search panels, crossed/duplicate/unknown/self, request decisions and cancel, guest/anonymous denial, phone 430x900 without horizontal overflow), `apps/web/src/components/friends/friends.test.tsx` 18/18 (client shapes, panel validation, keyboard menu, confirm dialog, three tabs), `packages/contracts/src/friends.test.ts` 14/14.',
  },
  'P10.02': {
    status: 'PASS',
    evidence:
      'Transactional repository `packages/db/src/repositories/friends.ts` (no migration: Phase 02 already had `Friendship`, `FriendRequest` with unique canonical pair key, `Block` with unique pair key): `sendFriendRequest` runs in one transaction - self-send refused, existing friendship refused, same-direction pending refused, and a pending request from the target is accepted immediately (request -> `ACCEPTED`, friendship created, one `FRIEND_ACCEPTED` notification for the target, caller receives `outcome: "ACCEPTED"`), so crossed invitations resolve deterministically to one friendship and no pending requests even under concurrent sends; `acceptFriendRequest` / `declineFriendRequest` conditional on `status = "PENDING"` and receiver-only, `cancelFriendRequest` sender-only (second attempt -> conflict/404, never a duplicate friendship); `removeFriend` deletes the friendship row only; `blockMember` in one transaction upserts the block idempotently, deletes any friendship, cancels PENDING requests in both directions, dismisses pending friend notifications and notifies nobody, so the blocked member\'s overview is unchanged and the block is never revealed. `canInteract` returns `BLOCKED` in either direction, which suppresses discovery/lookup, invites (409/404), messages and matching in later phases. Unblock deletes only the caller\'s own block row and never restores a friendship or request. Verified in `tests/integration/friends.test.ts` against real PostgreSQL + built API: self-request, concurrent duplicate and crossed requests, third-party acceptance, reject, cancel, remove, block both directions, unblock; E2E "Overflow menu" covers block confirmation -> private Blocked list -> unblock without restore.',
  },
  'P10.03': {
    status: 'PASS',
    evidence:
      'Reusable policy `packages/db/src/repositories/interaction.ts`: `canInteract(prisma, firstUserId, secondUserId, { guestBlocks? })` -> `{ allowed, reason: "SELF" | "BLOCKED" | "GUEST_BLOCKED" | "ACCOUNT_INACTIVE" | null }` (order: self -> block either direction -> guest browser ref in the other principal\'s temporary guest-block list -> non-ACTIVE account -> allowed) and `filterInteractable`; contract `interactionDecisionSchema` enforces `allowed === (reason === null)` and `INTERACTION_DENIAL_MESSAGES` gives neutral copy that never names a blocker (unit-tested). No sockets/rooms/games/DMs exist yet; the Phase 14 room-separation hook is documented in `docs/CONTRACTS.md` section 15 (call `canInteract` for every pair before placement and before keeping a member in a room, passing the in-process guest-block list). Enumeration is limited: lookup and send accept only an exact `Name#TAG`, unknown and blocked handles produce the identical 404 `FRIEND_LOOKUP_NOT_FOUND`, and there is no partial search or directory. Lookup results respect the target\'s privacy settings: `presence` null when `showPresence` off, `sharedInterests` null when `shareCommonInterests` off (else intersection size), and blocked members are never listed to anyone but the blocker (private `blocked` array, own blocks only; blocked rows carry summary + `blockedAt` only). Notifications persisted for requests (`FRIEND_REQUEST`, title "<sender> sent you a friend request") and acceptances (`FRIEND_ACCEPTED`, "<accepter> accepted your friend request"); decline/cancel/remove/block/unblock store nothing. Integration tests assert the rows survive logout/login and that private fields are not exposed.',
  },
  'P10.04': {
    status: 'PARTIAL',
    evidence:
      'Private blocked-users list: `GET /api/friends` `blocked` contains only blocks issued by the caller (summary + `blockedAt`, never presence/gender/university); `/friends?tab=blocked` renders it with `Unblock` (never restores a friendship) and Privacy settings "Manage blocked users" links to it; only the caller\'s own block list exists for anyone. Temporary guest blocks: `apps/api/src/social/guest-blocks.ts` stores a JSON array of public refs under `liveKeys.guestBlock(browserRef)` (`gc:guest:block:<browserRef>`) with a TTL that is never renewed, a cap of `GUEST_BLOCK_LIMIT = 50` (oldest dropped), corrupt-payload healing, deletion of the key when the last entry is removed, and `clear(browserRef)`; 5/5 unit tests; consumed by `canInteract` via the `guestBlocks` option. Phase 14 room-separation hook defined (docs/CONTRACTS.md section 15). **Stated gaps:** (1) no Redis binary on this machine, so guest blocks run on the in-process `MemoryLiveState` here (the same live-state adapter that uses Redis keys in production config) - the Redis runtime itself is unexercised, as in P01.05; (2) `clear()` is not yet wired into `auth.endGuest` because the existing Phase 07 suite asserts `gc:guest:block` survives ending the guest session in the same browser; cleanup is by TTL expiry plus `clear()` when the owner ends the guest session, and the wiring is scheduled with the Phase 16 live-state cleanup.',
  },
}

const PHASE_11_STATUS = {
  UI11: {
    status: 'PASS',
    evidence:
      'Screen 50 (`/connection`, service-unavailable boundary) captured from the rebuilt production bundle through the real gateway topology (API on 127.0.0.1:4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, Next on 127.0.0.1:3000, gateway on 127.0.0.1:3100) and registered `ready` in `tests/visual/scenarios.mjs` (Phase 11 block): `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 50 39 01` then `node design/qa/compare.cjs artifacts/actual 50 39 01` -> **50 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1449), 39 EXACT (0 px), 01 EXACT (0 px, 2160x1440)**. Full 34-screen `--registered` run `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered` -> `node design/qa/compare.cjs artifacts/actual`: 32 EXACT + 2 unchanged recorded DIFF (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16) + 20 UNVERIFIED; 38 showed a 7 px cold-Edge batch flake and came back EXACT when recaptured alone. Ledger: **32 / 54 EXACT, 2 DIFF, 20 UNVERIFIED** (34 captured). **Footer:** `PublicFooter` shows `Checking online count...` before the first real aggregate, `<n> online` (en-US grouping) from the server `presence:site` event, `Online count unavailable` when the socket gives up, and keeps the last real count with `- reconnecting...` + `data-stale="true"` while reconnecting; `0 online` is rendered as a real value (never hidden, never a placeholder); the old "Online count coming soon" copy no longer exists. **Status dots:** `FriendAvatar`/`LiveAvatar` and the friends rows, friend-preview panel, dashboard recent chats and profile view read live status from the connection store with the REST field as initial fallback. **Typing indicator:** `TypingIndicator` (`X is typing...`, `X and Y are typing...`, `Several people are typing...`, `role="status" aria-live="polite"`) is supplied for the chat phases 16/17 that emit `typing:update`; it renders only when typers exist. **Reconnect state:** `RealtimeBoundary` keeps children mounted (hidden with CSS, so an in-memory draft survives), shows the `.conn-pill` `Reconnecting...` pill on a short drop and `ConnectionScreen` (50) after three consecutive failed connection attempts; `/connection` serves 50 directly and returns to `/` once connected; `/offline` and `/connection` never auto-start a socket. `tests/e2e/phase11-realtime.spec.ts` 5/5 (real gateway): 50 after 3 failed attempts with the `/login` handle draft preserved and restored on Reconnect; device offline shows 39 only and returns on reconnect; `/connection` direct + return home; real aggregate 0 -> 1 guest across two tabs counted once -> no dip on tab close -> 0 after the last tab and grace with exactly one socket handshake and one listener per event; live guest-session end revokes the socket, drops the count at once, re-authenticates the page as anonymous and keeps live counts while the ended cookie stays anonymous on reload. `apps/web/src/stores/connection.test.ts` 15/15 and `apps/web/src/components/status/realtime.test.tsx` 4/4.',
  },
  'P11.01': {
    status: 'PASS',
    evidence:
      '`apps/api/src/socket.ts` (`attachSocketServer`, wired from `apps/api/src/server.ts` on the persistent API HTTP server; the gateway proxies `/api/*` and `/socket.io` incl. WebSocket upgrades on the same origin). Origin allowlist: `SOCKET_ALLOWED_ORIGINS` (comma-separated) plus `WEB_ORIGIN`, checked in Engine.IO `allowRequest` and the Socket.IO middleware; a forbidden origin is rejected with `ORIGIN_REJECTED` and counted in `socket_rejected_origin`. Handshake authentication resolves the cookies through the Phase 07 auth service (`auth.resolve`, no rotation); the principal (`member` | `guest` | `anonymous`) is derived on the server and stored in `socket.data.principal`; an unresolvable session is rejected with `SESSION_UNRESOLVED`. Server-owned rooms only: the server joins members to `member:<publicRef>`; no client event joins/leaves a room and no client event carries a sender id, so spoofing is impossible. Revalidation: `presence:heartbeat` and `presence:sync` re-resolve the handshake cookies before acting; a timer revalidates every `max(500, min(30_000, leaseMs / 2))` ms; a changed account/role moves the room (role) or terminates (other account), and expired/revoked sessions, suspended accounts and ended guests are terminated. Auth-driven revocation: `auth.onRevoked` (`apps/api/src/auth/service.ts` emits for logout, password reset/suspension and guest-session end) pushes `session:revoked` with the reason, deletes the presence lease at once, counts `socket_revoked` and disconnects every matching socket; a reconnect with the revoked cookie re-resolves as anonymous, so access cannot be regained. Verified in `tests/integration/realtime.test.ts` (real Socket.IO clients against the built server: forbidden origins, guest/anon role limits, live logout and guest-end revocation, password reset, suspension, expiry, account switch) and E2E test 5 (live guest end).',
  },
  'P11.02': {
    status: 'PARTIAL',
    evidence:
      'Typed contract in `packages/contracts/src/events.ts`: `ServerToClientEvents` (`transport:ping`, `guard:denied`, `presence:site`, `presence:friends`, `session:revoked`, `typing:update`), `ClientToServerEvents` (`transport:ping`, `presence:heartbeat`, `presence:sync`), strict Zod payload/ack schemas, `SocketAck<T>` envelope `{ ok: true, requestId, data }` | `{ ok: false, requestId, error: { code, message, requestId, retryable } }`, `SOCKET_ERROR_CODES` + messages, `SOCKET_LIMITS`. Server pipeline: flood gate (per-socket 60 s windows: 120 events, 30 heartbeats, 12 syncs -> `RATE_LIMITED`, retryable) -> role guard (`SIGNUP_REQUIRED` + `guard:denied`) -> strict Zod validation (`VALIDATION_ERROR`) -> requestId (8-64 URL-safe chars, echoed or generated) -> idempotency cache (per socket, 32 entries, 60 s; same key + same fingerprint replays the stored ack; same key + different fingerprint -> `IDEMPOTENCY_CONFLICT`) -> handler -> ack envelope with safe codes only (no stacks/ids); unknown events answered safely; Engine.IO `maxHttpBufferSize` 4096 bytes closes oversized frames; `connectTimeout` 10 s. Client mirrors the limits with bounded reconnect backoff (1 s -> 15 s, jitter 0.5, handshake timeout 10 s) in `apps/web/src/lib/socket-api.ts` / `stores/connection.ts`. Documented in `docs/CONTRACTS.md` sections 3 and 16 (events table, envelopes, codes, limits, reconnection behaviour, transport affinity). Redis adapter: when `REDIS_URL` is set, `socket.ts` attaches `@socket.io/redis-adapter` with dedicated `pub` and duplicated `sub` ioredis clients and closes them with the engine; transport affinity requirements (sticky sessions or websocket-only transport) are documented in section 3.3. **Gap:** no Redis binary or Docker exists on this machine, so the adapter path compiles and builds but is not exercised against a real Redis (same environment gap as P01.05); multi-process fanout is unverified at runtime. Unit tests: `packages/contracts/src/events.test.ts`, `apps/api/src/socket` behaviour through `tests/integration/realtime.test.ts` 12/12 (malformed payloads, unknown events, oversize frames, flood windows, idempotent replay and conflict, request ids, error envelope shape).',
  },
  'P11.03': {
    status: 'PASS',
    evidence:
      '`apps/api/src/presence/service.ts` (+ `service.test.ts`): one lease per live socket under `gc:presence:<connectionId>` (`liveKeys.presence`) holding an opaque principal ref (`m:<userId>` / `g:<guestId>`, never sent to clients), `connected`, `connectedAt`, `lastSeenAt`, server-clock `expiresAt`; anonymous sockets hold no lease. Heartbeat (`presence:heartbeat`) renews the lease (TTL `PRESENCE_LEASE_SECONDS`, default 60, env range 2-600) and returns the aggregate; the server timer re-publishes on lease/grace expiry. Counting scans leases, ignores and compare-deletes expired ones and counts distinct principal refs, so two tabs count once. Clean disconnect of the last connected socket turns the lease into a grace lease (`PRESENCE_GRACE_SECONDS`, default 10, 0-120) that still counts; extra tabs just delete their own lease; an abrupt loss stops renewing and lapses at the lease deadline; revocation deletes immediately. Aggregate `presence:site { online, at }` is emitted to every socket (incl. anonymous/guests) only on change (or forced snapshot) and once to each new socket on connect; `gc:site:presence` keeps the last aggregate (TTL 120 s). Zero is a real emitted value, never hidden; "unavailable" is not on the wire - it is the client state when no socket can connect (see P11.04). Scoped friend status: `presence:friends { friends: [{ publicRef, online }], at }` (max 500, sorted) is emitted only into the server-owned `member:<publicRef>` room of each online member and only for accepted, unblocked friends who share presence (`presenceRepository.listPresenceEdges`); suspended/blocked/hidden-presence members never appear; strangers receive `[]`; no event returns a raw online list. `presence:sync` snapshot `{ online, at, self, friends }` for snapshot recovery (`self` null and `friends: []` for non-members). Integration `tests/integration/realtime.test.ts` 12/12 (independent Socket.IO clients: member + guest counted, anonymous excluded, zero real, two tabs once, grace and last-tab closure, abrupt loss, server restart, stale lease expiry, reconnect, scoped friend presence, strangers empty, `showPresence` off hidden, block both ways hidden); E2E test 4 (real browser: 0 -> 1 across two tabs -> 0 after last tab and grace).',
  },
  'P11.04': {
    status: 'PASS',
    evidence:
      'Web provider: `apps/web/src/lib/socket-api.ts` (`createAppSocket`: one Socket.IO client per tab, `path: /socket.io`, `withCredentials`, `forceNew`, `multiplex: false`, autoConnect off, polling -> websocket, 1 s -> 15 s exponential backoff with 0.5 jitter, infinite attempts capped by the store, 10 s connect timeout), `apps/web/src/stores/connection.ts` (Zustand store, statuses `idle | connecting | connected | reconnecting | unavailable | revoked`; idempotent `start()` so there is one socket and one listener per event; on connect -> `presence:sync` snapshot recovery + 20 s heartbeat; transport drop -> `reconnecting` with the last real count kept and marked stale; 3 consecutive `connect_error` failures -> `unavailable`; `reconnectNow()` creates a fresh socket immediately, independent of cached Manager backoff; `session:revoked` closes the socket with reconnect disabled, clears presence state, refreshes the session and opens a new socket only with the new principal; principal changes (`member:<publicRef>`, `guest:<nickname>`, `anonymous`) reopen the socket; `visibilitychange` and `online` trigger sync/manual reconnect; `stop()` removes every listener and resets state; events from replaced sockets are ignored; fixture pages open no socket). Subscription cleanup and stale-state indicators are verified in `stores/connection.test.ts` 15/15 (single socket/listener, snapshot, real zero + malformed rejection, scoped friends, failure threshold, stale count kept and recovery, Reconnect busy until success, replaced-socket events ignored, stop cleanup, heartbeat only while connected, typing expiry/clear, revoked -> anonymous + new socket + real zero, principal change reopen, fixture mode no socket) and `components/status/realtime.test.tsx` 4/4 (boundary starts once, pill on short drop, 50 after the 3rd failure, draft preserved while hidden, Reconnect restores, exempt routes, `ConnectionRoute` copy + redirect, `TypingIndicator`). Revocation cannot regain access on reconnect because the handshake always re-resolves the server session (integration + E2E test 5). Telemetry: `apps/api/src/telemetry.ts` (+ `telemetry.test.ts`) records allowlisted aggregate counters per UTC day under `gc:telemetry:<metric>:<yyyymmdd>` (`REALTIME_TELEMETRY_METRICS`: `socket_connect`, `socket_disconnect`, `socket_heartbeat`, `socket_rejected_origin`, `socket_rejected_guard`, `socket_rate_limited`, `socket_invalid_payload`, `socket_revoked`, `presence_updates`), best-effort, with no payloads, ids, nicknames, IPs or messages - ready for the Phase 21 analytics owner.',
  },
}

const PHASE_12_STATUS = {
  UI12: {
    status: 'PASS',
    evidence:
      'Screens 07 (`/rooms`, room chooser) and 08 (`/matchmaking`, Duo search at elapsed 00:08 with the frozen motif) captured from the final rebuilt production bundle through the real gateway topology (API 127.0.0.1:4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `MATCH_TICK_MS=150`; Next 127.0.0.1:3000; gateway 127.0.0.1:3100) and registered `ready` in `tests/visual/scenarios.mjs` (Phase 12 block): `node tests/visual/capture.mjs 07 08 --base-url http://127.0.0.1:3100 --out artifacts/actual` -> `node design/qa/compare.cjs artifacts/actual` -> **07 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1440), 08 EXACT (0 px, 0 over 16, 2160x1440)**. Full regression report regenerated from the same real captures: **34 EXACT + 2 unchanged recorded DIFF (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16), 18 UNVERIFIED** (36 captured). Ledger: **34 / 54 EXACT, 2 DIFF, 18 UNVERIFIED**. **07 (`RoomsView.tsx`, 640px `MemberShell`, `RAIL_ACTIVE = games`):** original two clean selectable rows in reference order - Duo (`2 people  ·  Chat, Chess and Ludo`, decorative ringed avatars `av-02`, `av-03`) then Squad (`4 people  ·  Chat and Ludo`, `av-02`, `av-03`, `av-06`, `av-01`, 24% overlap) - 25px accent arrow, note "You can leave a room at any time.", nothing claims specific real students are waiting. **08 (`MatchmakingView.tsx`, 840px):** 285px plate with the dashed 250px ring, the hero motif as an absolutely positioned sibling (`mix-blend-mode: screen`, desaturated, radial mask - no second illustration), a connection wave clipped to the ring and rendered only in live `queued`/`reserved`/`busyJoin` states, heading "Finding a match.", status line `Duo room　·　mm:ss` from the real server ticket, Cancel, real member chips and "Open room" (`/room/<roomId>`) when `in_room`, "No search running." + "Choose a room" when idle. Fixture state (frozen elapsed label, static motif, no wave, no socket): `window.__GC_QA__.matchmaking = { state, roomType?, elapsedSeconds?, room?, self? }`. A cancelled search returns to `/rooms` immediately. E2E `tests/e2e/phase12-matchmaking.spec.ts` 3/3 (anonymous -> `/guest`; guest form -> real chooser with exactly Duo then Squad, 2/4 ringed avatars, no waiting claim; pick Duo -> real search with ring wave + motif + ticking clock, honest waiting, Cancel -> `/rooms` with no resume notice; two real guests matched into the same room with two real nickname chips and the same `/room/<id>` link, reload recovers the room; solo guest waits honestly while a second tab shows the shared resume notice and its Cancel closes the first tab).',
  },
  'P12.01': {
    status: 'PASS',
    evidence:
      '`apps/web/src/components/rooms/RoomsView.tsx` (640px chooser, rows `data-room-type="duo"|"squad"`, approved decorative avatar groups via `Avatar` `ring`, group sizes 2 and 4, resume notice `.rooms-resume` when the principal already searches or sits in a room) and `MatchmakingView.tsx` (840px stage, `.mm-plate[data-mm-state]`, ring, wave and motif confined to the ring, room type + elapsed + Cancel, member chips, recovery via `room:snapshot`, 3 s cross-tab poll while active, 250 ms clock tick). Dashboard "Find a room", the member "Start talking" entry, the guest card "Choose a room" and the guest form now lead to `/rooms` (`IMPLEMENTED_ROUTES` includes `/rooms`, `/matchmaking`; the dashboard/account copy was updated so only later-phase destinations remain staged); `/rooms` and `/matchmaking` require a member or live guest session and send anonymous visitors to `/guest`. `packages/contracts/src/matchmaking.ts` fixes `ROOM_CAPACITY { duo: 2, squad:4 }` and `ROOM_GAME_ACCESS` (Duo chat + chess + ludo, Squad chat + ludo); the server only ever emits `match:found` to a room of the exact capacity. No artificial animation delay (the worker matches as soon as a valid room exists) and no fake participants. E2E Phase 12 3/3 + updated `phase07-auth.spec.ts`, `phase08-member.spec.ts`, `phase09-profiles.spec.ts`; visual 07/08 EXACT.',
  },
  'P12.02': {
    status: 'PASS',
    evidence:
      'Contracts (`packages/contracts/src/matchmaking.ts`, `events.ts`, `live-keys.ts`, `env.ts`): strict `queueJoinPayloadSchema { roomType, requestId?, idempotencyKey? }`, `queueCancelPayloadSchema`, `roomSnapshotPayloadSchema`, `matchFoundEventSchema { roomId, roomType, matchedAt, members, self }`, `roomSnapshotSchema`, `matchmakingSnapshotSchema`, `roomMemberSchema` (member `{ kind, publicRef, nickname, avatarKey }` | guest `{ kind, guestId, nickname }`; strict, never leaks cookie/handle); errors `QUEUE_CONFLICT`, `INELIGIBLE`; `queueEventsPerWindow: 60`; live keys `queue(roomType)`, `queueEntry(ref)`, `reservation(id)`, `room(id)`, `roomMembers(id)`, `matchLock()`, `recentPartners(ref)`, `matchHistory(ref)`. Service `apps/api/src/matchmaking/service.ts` (`service.test.ts`, 27 tests): one state machine `idle -> queued -> reserved -> in_room -> idle` per principal (`m:<userId>` / `g:<guestId>`), explicit cancel, ticket expiry, reservation expiry, presence-lease loss / stale socket, auth revocation `release(ref)` (called from `apps/api/src/socket.ts` `auth.onRevoked` **before** presence removal / socket disconnect so a logged-out member is not miscounted as a stale abandonment), commit re-checks before `in_room`, and recovery via `room:snapshot`. One live entry per principal: same-type re-join is idempotent, any other queue/reservation/room -> `QUEUE_CONFLICT`, inactive/sanctioned/undiscoverable/ended-guest -> `INELIGIBLE`. Separate per-room-type queues; reservations are created under `liveState.withLock(liveKeys.matchLock())` and committed atomically (room + members + queue-entry updates). Cancel: queued -> idle; reserved -> seat released and the other selected participants re-queued in place; in_room -> leaves (room survives at least 2, dissolves below 2). Socket wiring `apps/api/src/socket.ts`: `queue:join`, `queue:cancel`, `room:snapshot` with typed acks, `match:found` emitted only into each participant server-owned room (`member:<publicRef>` / `guest:<guestId>`), worker started after presence. Integration `tests/integration/matchmaking.test.ts` 10/10 on the built API + isolated PostgreSQL (idempotent re-join, conflict, two-tab shared ticket, cancel, dissolution, guest+member, malformed/spoofed payloads, abrupt loss, revocation, restart); E2E cross-tab cancel.',
  },
  'P12.03': {
    status: 'PASS',
    evidence:
      '`apps/api/src/matchmaking/scoring.ts` (+ `scoring.test.ts`): interests and hobbies are lower-cased, trimmed slugs normalized to sets; `J(A,B) = |A ∩ B| / |A ∪ B|`; when both comparable fields exist `score = 0.60 * J(interests) + 0.40 * J(hobbies)` (`MATCH_WEIGHT_INTERESTS` 0.6, `MATCH_WEIGHT_HOBBIES` 0.4); a field missing/empty on either side is omitted and weights renormalize over the remaining field; no comparable field yields `null` -> the pair is still eligible and sampled fairly (never excluded). Ties are broken with the injected seeded RNG (uniform shuffle over equal-score candidates). Squad score = mean of the comparable pair scores between the candidate and the already selected members, with every pair checked for blocks. Acceptance ranking is a deterministic seeded-RNG + fake-clock unit test: `Gaming/Music/Anime` ranks `Gaming/Anime/Movies` above `Business/Finance/History` (and the higher-overlap candidate above both); missing fields, all-null fairness, tie fairness, two- and four-distinct-participant rooms and all-pairs Squad blocks are covered in `apps/api/src/matchmaking/scoring.test.ts` and `service.test.ts`.',
  },
  'P12.04': {
    status: 'PASS',
    evidence:
      '`runCycle()` in `apps/api/src/matchmaking/service.ts`: bounded to `MATCH_ATTEMPTS_PER_CYCLE` (8) anchors per tick and `MATCH_SCAN_LIMIT` (16) candidates per anchor, ordered by longest wait first; for each anchor the eligible candidates are scored, the highest score is preferred, equal scores are randomized by the injected RNG, and candidates with a recent-partner record are avoided while non-recent alternatives exist (`MATCH_RECENT_HISTORY_LIMIT` 5, members only, merged across the room capacity). Widen eligible pool after `MATCH_WIDEN_AFTER_SECONDS` (env int 1-120, default 6): anchors waiting longer than the threshold may take lower-similarity eligible candidates of the same room type. Safety is never relaxed: blocks (all pairs), eligibility (row status, `discoverable`, sanctions, live guest session), room capacity, presence lease, reservation ownership and one-room-per-principal always hold. No artificial delay; a valid room is committed as soon as one exists; too few eligible people -> honest waiting with no event. Unit tests: longest-waiting anchor, widening schedule, recent-repeat avoidance, tie fairness, missing-input fair sampling, blocks/sanction/presence recheck before commit, concurrent workers, starvation of a dissimilar waiter is bounded by widening and never violates constraints (`scoring.test.ts`, `service.test.ts` 27 tests). Integration: Duo, Squad (4 similar matched, dissimilar fifth waits honestly), blocks, honest solo waiting.',
  },
  'P12.05': {
    status: 'PASS',
    evidence:
      'Bounded candidate scans and `MATCH_ATTEMPTS_PER_CYCLE` as in P12.04; reservations carry TTL `LIVE_TTL_SECONDS.reservation` and are always released on expiry, race loss (`afterReserve` seam / `commitReservation` failure) or cancellation, with the freed participants re-queued in place and the next tick retrying. Presence, room exclusivity, sanctions and blocks are rechecked immediately before commit. The worker tick (`MATCH_TICK_MS`, default 500, env 100-5000) drops queued entries whose ticket expired or whose presence lease vanished (abrupt loss / stale socket) and counts them as abandoned. Analytics (`MATCH_ANALYTICS_METRICS`, written per Dhaka day through `adminRepository.incrementAnalytics`, dimension = roomType): `matchmaking_joined`, `matchmaking_matched`, `matchmaking_wait_ms`, `matchmaking_wait_samples`, `matchmaking_abandoned`, `matchmaking_abandoned_wait_ms`, `matchmaking_abandoned_samples` - wait latency only for matched participants, insufficient supply and cancels recorded separately as abandoned with their own duration; leaving a committed room is not abandonment. Minimal member history: `recentPartners` (TTL 6 h) and `matchHistory` (TTL 12 h, capped `MATCH_HISTORY_LIMIT` 10) for members only; guests get no durable identity/history keys (`guest:<guestId>` exists only for the live session). Integration `tests/integration/matchmaking.test.ts` 10/10 (honest insufficient supply with cancellation, abandoned + abandoned wait deltas, stale-socket drop after presence lapse, revocation release, committed room surviving a presence lapse, server restart with no stale entries) and unit `service.test.ts` (reservation expiry, crash recovery, cancel-vs-match/commit races, concurrent cycles).',
  },
}

const PHASE_13_STATUS = {
  UI13: {
    status: 'PASS',
    evidence:
      'Screens 25 (`/penalty`, restriction active, 09:42 remaining, review action) and 48 (`/room/:id`, Final warning after the fourth violation, zero lives) captured from the final rebuilt production bundle through the real gateway topology (API 127.0.0.1:4000, Next 127.0.0.1:3000, gateway 127.0.0.1:3100) and registered `ready` in `tests/visual/scenarios.mjs` (Phase 13 block): `node tests/visual/capture.mjs 25 48 --base-url http://127.0.0.1:3100 --out artifacts/actual` -> `node design/qa/compare.cjs artifacts/actual 25 48` -> **25 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1440), 48 EXACT (0 px, 0 over 16, 2160x1440)**. Full regression report regenerated: **34 EXACT + 2 unchanged recorded DIFF (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16), 18 UNVERIFIED** (36 captured). **48 (`WarningOverlay`, fixture variant):** private `role="alertdialog"` over the blurred Squad room - eyebrow, heading "Final warning", body naming the rule and the next step, four broken hearts **and** the text "0 lifelines remaining" (never colour alone), "Read the guidelines" link, "I understand" button and close glyph; the same geometry serves strikes 1-3 with 3, 2, 1 whole/broken hearts and "Message blocked". **25 (`PenaltyView` under `MemberShell width={840} active={null}`):** eyebrow "Room rules", heading "Chat paused", explanation, coloured rule name, 190px conic ring frozen at 09:42 with "Minutes remaining", "Review room rules" link, "Request a review" and the inline review form. Isolated visual-QA fixtures (`window.__GC_QA__.penalty = { remainingSeconds: 582, penaltySeconds: 600, lifelinesRemaining: 0 }`, `window.__GC_QA__.room.warning = { ruleLabel: "Abusive language", lifelinesRemaining: 0, finalWarning: true }`); no socket and no HTTP in fixtures. Live behaviour: `tests/e2e/phase13-moderation.spec.ts` (real fourth warning with 0 lives on the live `/room/:id`, real fifth violation landing on `/penalty` with a ticking server-deadline countdown, review request while the pause stays); `components/moderation/moderation.test.tsx` (12 tests: strike 1-3 and final warning hearts/copy/dismiss, penalized caller redirected from `/room/:id`, rules + lifelines panel, `/penalty` fixture 09:42 + appeal validation/error/submit, live countdown, available/loading/unavailable states).',
  },
  'P13.01': {
    status: 'PASS',
    evidence:
      'One gate: `moderateAndAuthorize` in `apps/api/src/moderation/service.ts` is the single server-side path for stranger chat (`surface: "room"`) and private messages (`surface: "dm"`); `apps/api/src/socket.ts` `chat:send` is its only transport caller in this phase. Payload `chatSendPayloadSchema` pins envelope, `roomId` UUID, `clientMessageId` 8-64 `[A-Za-z0-9_-]`, `body` 1-500 trimmed, and never accepts a sender id. `apps/api/src/moderation/classifier.ts` (pure, deterministic, no I/O, no external provider): detection runs on a COPY - NFKC + lower-case, zero-width/bidi/soft-hyphen format characters stripped, leetspeak/symbol substitution (`@ 4 0 1 ! 3 5 7 8 $`), Latin/Banglish terms compiled to boundary-aware patterns tolerating repeated letters, single-letter spacing/symbol separators and one symbol-masked letter, with word-boundary controls ("class", "hello", "assassin"); Bangla-script terms match literally between non-Bangla characters and Bangla letters/combining marks are never split, collapsed or re-composed (grapheme integrity). Allowed text is returned and delivered with its ORIGINAL display spacing untouched. Tests: `apps/api/src/moderation/classifier.test.ts`, `service.test.ts`, integration `tests/integration/moderation.test.ts` (benign Bangla control delivered byte-identical, allowed English text with original spacing delivered unchanged).',
  },
  'P13.02': {
    status: 'PASS',
    evidence:
      'Versioned dictionaries and contextual rules in `apps/api/src/moderation/classifier.ts`, stamped `MODERATION_RULES_VERSION = "2026.12-v1"` from `packages/contracts/src/moderation.ts` and written as `ruleVersion` on every `moderation_events` row. Three language layers - English, romanised Bangla (Banglish), Bangla script (U+0980-U+09FF) - across six categories in priority order: threats, hate speech, sexual misconduct, abusive language, harassment, disrespect; each category carries a label and one-line summary shared with the "Room rules" list. Spam is a fixed-window budget (`CHAT_SPAM_MAX_MESSAGES = 6` per `CHAT_SPAM_WINDOW_SECONDS = 10`) checked before classification: over budget returns `SPAM_THROTTLED` with no warning, no lifeline and no `moderation_events` row - throttling is separate from confirmed abuse. Benign ambiguous phrases pinned as allowed in the classifier tests across all three languages ("hell", "damn", "shala" between friends, everyday Bangla/Banglish); common false-positive traps pinned as allowed. Detection limitations (sarcasm, coded in-group slang, image-only abuse, spacing/punctuation inside Bangla words, multi-word phrase separation tolerance, one rule named per message, benign mentions of dictionary words blocked like any other message with the review request as remedy) and the false-positive appeal path are documented in `docs/CONTRACTS.md` section 18. No external classifier or provider; nothing leaves the process.',
  },
  'P13.03': {
    status: 'PASS',
    evidence:
      'Members start at `LIFELINES_MAX = 4`. Distinct confirmed violations 1-4 suppress delivery and report 3, 2, 1, 0 lifelines remaining (0 = final warning); the fifth blocked violation (any violation while 0 remain) applies the `PENALTY_SECONDS = 600` penalty (`MODERATION_PENALTY_SECONDS`, 5-600, default 600, shortened only in tests) immediately after eviction. Dedupe by principal + client message id (`liveKeys.moderationDedupe` for guests, `dedupeKey` `m:<userId>:<messageId>` on `moderation_events` for members): a retried send replays the first decision - no second deduction, no second penalty, no second delivery. Atomic across devices: member transitions run in one advisory-locked PostgreSQL transaction (`confirmViolation` in `packages/db/src/repositories/moderation.ts`, `$executeRaw` lock), guest transitions under the per-principal `liveKeys.moderationLock` critical section. Counts live on the server (rows for members, live state for guests) and survive room switches, reconnects and refreshes; after the penalty deadline passes the penalty is ended and 4 lifelines are restored before the next message is classified. Tests: `apps/api/src/moderation/service.test.ts`, `tests/integration/moderation.test.ts` - violations 1-5, duplicate retry replay, two tabs sending at once, room switch, reconnect, guest new-session continuity, real 6-second deadline (denied at 599 s, restored to 4 at 600 s, same fifth id retried after expiry blocked without a second eviction, new violation deducts), rejected text never in the peer tracker or the API log.',
  },
  'P13.04': {
    status: 'PASS',
    evidence:
      'Private accessible warning: `moderation:warning` is emitted only into the offender own server rooms (never to peers) and `WarningOverlay` is an `alertdialog` naming the rule and remaining lifelines as both hearts and text ("N lifelines remaining"), with link to `/guidelines`, "I understand", close glyph and Escape; dismissing hides the modal locally only (`dismissWarning`) and never touches server state. On `penalty_applied`: `moderation:state` goes to every tab of the caller first, the caller is evicted from the matchmaking queue/room with `matchmaking.release(principalRefOf(caller.principal))` exactly once (matchmaking key `m:<userId>` / `g:<guestId>`, not moderation key `b:<browserRef>` - regression-tested for guests), a Duo (or reduced Squad) closes and the partner is released; game participation terminates through the same disconnect/leave hook used by the matchmaking release. `/penalty` (reference 25) shows the server-deadline countdown (`mm:ss`, `role="timer"`), the blocked rule, "Review room rules", "Request a review"/appeal form (stored OPEN, never lifts the pause), while header keeps guidelines, safety and log out reachable. Denied until the server deadline on every path: `chat:send` -> `PENALTY_ACTIVE`, `queue:join` -> `PENALTY_ACTIVE`, `/room/:id` redirects to `/penalty`, `/rooms` Duo/Squad choice redirects to `/penalty` on a refused join, refresh and a second tab read the same server deadline, anonymous HTTP `GET /api/moderation/state` reports the same state. Tests: `tests/integration/moderation.test.ts` (member and guest eviction, HTTP state after refresh on another device, real deadline), `tests/e2e/phase13-moderation.spec.ts` (partner sees "No search running.", reload/second tab/direct URL/room chooser all resolve to `/penalty`, raw socket `queue:join` refused; single eviction), `components/moderation/moderation.test.tsx`.',
  },
  'P13.05': {
    status: 'PASS',
    evidence:
      'Members: `moderation_events` (one row per confirmed violation: type `LIFELINE_DEDUCTED` / `PENALTY_APPLIED`, `targetUserId`, `ruleCode`, `ruleVersion`, `dedupeKey`, `source: "AUTOMATED"`, metadata `{ channelRef }` only - never the message text) and `penalties` (`expiresAt`, `durationSeconds`, `ruleCode`, `source`, `liftedAt: null`) written in the same transaction; no migration needed (tables existed since Phase 02). Guests and anonymous browsers: short-lived HttpOnly `gc_browser` cookie (24 h, `SameSite=Lax`, `Secure` in production) hashed to `b:<hmac>` - separate from the guest nickname/session cookie, so a new guest session in the same browser inherits lifelines/penalty; stored only in live state (`moderationLock` TTL 5 s, `moderationDedupe` per browser + message id). Documented limitation: clearing cookies, a private window or another browser yields a new key and fresh guest lifelines - not foolproof, abuse friction only (`docs/CONTRACTS.md` section 18). Appeal: `POST /api/moderation/appeal` (`{ message }` 10-1000 chars, CSRF-gated 403 without the web client header/origin, throttled 429, 400 validation message, 201 `{ appeal: { publicRef, status: "OPEN", createdAt } }`) stored in `appeals` for members (`userId`) and guests/anonymous (`guestRef` opaque) with `status: "OPEN"`, `reviewedAt: null`; owner review is Phase 20. Fail-closed: any storage/classifier failure returns `MODERATION_UNAVAILABLE` (nothing delivered, no deduction), the client shows "Lifelines are unavailable right now. Chat stays paused until the service answers." and never grants chat; a guest socket without a valid `gc_browser` cookie is refused `MODERATION_UNAVAILABLE` and a guest record without a browser ref is ineligible for matching. Tests: `tests/integration/moderation.test.ts` (member rows, guest cookie enforcement, fail-closed without `gc_browser`, appeals, log privacy), `apps/api/src/routes/moderation.test.ts`-equivalent coverage in `apps/api/src/moderation/service.test.ts` and `tests/integration/moderation.test.ts`, `apps/web/src/lib/moderation-api.test.ts`.',
  },
}

const PHASE_14_STATUS = {
  UI14: {
    status: 'PASS',
    evidence:
      'Screens 09 (`/room/:id` Duo with Nadia) and 10 (`/room/:id` Squad of four with Rafi typing) captured from the final rebuilt production bundle through the real gateway topology and registered `ready` (owner 14) in tests/visual/scenarios.mjs: **09 EXACT and 10 EXACT** (0 differing pixels, 2160×1440 each); 25 and 48 recaptured EXACT and 49 unchanged sub-visible DIFF. Gamepad button (`Open the game picker`) opens `RoomGamesPanel`: only the room type\'s eligible games from `ROOM_GAME_ACCESS` (Duo: Chess, Ludo; Squad: Ludo), each honestly tagged `Not open yet` until Phase 17. Overflow menu (`More room options`, `role="menu"`, arrow/Home/End/Escape, focus returns to trigger) supplies Participants, Current lives, Room rules, Sound preferences, Games, Report or block (opens the participant list with per-participant Report and Block) and Find another room; `Leave room` sits in the header. Selecting a participant opens the participant sheet with the full `nickname#TAG`, Account ID, presence and academic facts, `View profile`, `Add friend`, `Block`, `Report`, `Next match` and `Leave room`. After a confirmed leave the ended state offers `Find another room` (`/rooms`, rematch search) and `Exit to home` (`/`). The 09/10 resting view keeps a single message column with no open drawer or menu. Covered by tests/e2e/phase14-chat.spec.ts (3 tests).',
  },
  'P14.01': {
    status: 'PASS',
    evidence:
      '`/room/[roomId]` (`apps/web/src/components/room/RoomLive.tsx`, `apps/web/src/styles/room.css`, imported from globals.css): one centred 754px stream; compact identity/group header (Duo: peer handle + `BRACU · F`; Squad: avatar stack, `Squad`, real `N connected`), sound toggle, gamepad, overflow menu, `Leave room`, match context (`Matched in a Duo/Squad room`), stream (`role="log"`, `aria-label="Room messages"`) and composer. The member list opens from the group header (or a squad avatar); shared details, game picker, lifelines, sound preferences, rules, participant sheet and block/report confirmation are native `<dialog>` drawers/modals (`.room-drawer` / `Dialog`) closed at rest (`dialog[open]` count 0 asserted in E2E). Mobile: the room uses `100dvh` heights, a `calc(100dvh - 112px - env(safe-area-inset-bottom))` stream and safe-area padding at phone width, focus is managed by the dialog/drawer primitives and the menu. Honest note: the automated browser runs are desktop Edge at 1440×960; the mobile layout/soft-keyboard behaviour is implemented in CSS but not exercised by an automated mobile-browser test.',
  },
  'P14.02': {
    status: 'PASS',
    evidence:
      '`apps/web/src/lib/room-format.ts`: `roomMemberHandle` (`Nadia#Y82A`; guests nickname only), `roomMemberLabel` (`Nadia · BRACU · F` / `Rafi · Guest`), `roomMemberSubline`, `roomMemberAcademics`, `roomMemberPresence`; the matchmaking service fills `tag`, shorthand `university`, `gender`, `department` and `showPresence` for members from `packages/db/src/repositories/matchmaking.ts`, while guest views carry exactly `guestId`, `kind`, `nickname`. The participant list (`RoomParticipantList`) shows the full handle, presence (respecting `showPresence`: `Presence hidden`), university shorthand, M/F, department and `You`; the participant sheet exposes the full ID and the actions `View profile` (`/profile/<publicRef>`), `Add friend` (real `sendFriendRequestByHandle` with status feedback), `Block` (confirm dialog then real `POST /api/blocks`), `Report` (honest placeholder dialog for Phase 15 linking `/safety`, pointing at Block), `Next match`, `Leave room`; the game picker covers games (Phase 17). Guests see nickname + `Guest` only and any members-only action goes through `useAccountGate().requireAccount` → signup prompt 49 (`Stay in touch`) without leaving the room. E2E asserts member vs guest labels, the sheet facts and actions, the guest prompt and the block flow.',
  },
  'P14.03': {
    status: 'PASS',
    evidence:
      'Socket handlers in `apps/api/src/socket.ts`: `room:send` (payload `roomSendPayloadSchema`, envelope requestId/idempotencyKey), `typing:start` / `typing:stop`, `room:leave`, `room:resume`; broadcasts `message:created` (per current member), `typing:update`, `room:ended`. Server-assigned per-room monotonic `seq` and server-clock `sentAt` from the locked buffer (`apps/api/src/chat/room-chat.ts`); idempotent retries return the stored `{messageId, seq, sentAt}` with no second delivery; membership (`resolveRoomMembership`) is verified on every event and before any replay; text is trimmed and moderated before sequencing or broadcast, is stored/broadcast as plain text and rendered as a React text node; Phase 13 `chat:send` still works and also feeds `message:created`. Web (`apps/web/src/stores/room-chat.ts`, `RoomLive.tsx`): 20-emoji picker, typing throttle 1.5 s + idle stop 3 s + server TTL 5 s with sent-clears-typing, pending / sent / failed bubbles with Retry/Discard, unread chip, scroll-follow anchoring (`following`), sound on/off (`gc:room:sound`) with chime, connection pill/banner while reconnecting, `Sync now` on sync errors. Integration `tests/integration/chat.test.ts` (ordering under concurrent sends, retries, reconnect gaps, typing start/stop/expiry, moderation, authorization) and E2E `tests/e2e/phase14-chat.spec.ts` (typing, emoji, pending/sent, both directions).',
  },
  'P14.04': {
    status: 'PARTIAL',
    evidence:
      "Buffer semantics implemented and tested, Redis-backed execution not exercised. `apps/api/src/chat/room-chat.ts` keeps one bounded, short-lived live key `liveKeys.roomChat(roomId)` (`{nextSeq, messages}`, max 50 messages, TTL 30 min, lock via `liveKeys.roomChatLock`), used only for current-member reconnection (`room:resume` with `afterSeq` returns the gap plus current typers); no durable transcript is written anywhere (no chat rows; the Phase 13 moderation rows never hold message text). Room ids are random UUIDs and every event re-verifies membership independently; `clear()` deletes the buffer whenever the room ends (leave, penalty, block, timeout); a departed user is refused at once and a rematch creates a new empty room (integration tests assert the buffer is gone, the leaver's replay returns ROOM_UNAVAILABLE and the rematch stream is empty). PARTIAL because the live-state adapter here is the in-process `MemoryLiveState` (no Redis binary on this machine): the Redis implementation of the same `LiveState`/lock interface is compile-only, the same carry as P01.05 / P11.02.",
  },
  'P14.05': {
    status: 'PASS',
    evidence:
      'Policy documented in docs/CONTRACTS.md section 19 (leave policy). Confirmed `room:leave` ends the room for everyone: entries cleared, room/members/chat/absence keys deleted, `room:ended` `{reason: "left", by}` to the leaver and to peers (heading `You left the room` / `<nickname> left the room`), with `Find another room` and `Exit to home`; a non-member leave is an idempotent no-op and never ends anyone\'s room. Reconnect timeout: absent members tracked in `liveKeys.roomAbsent(roomId)` and the worker ends the room with `timeout` after `ROOM_RECONNECT_GRACE_SECONDS` (int 1-600, default 60); penalty eviction ends with `penalty`; block ends with `blocked` at once (`apps/api/src/realtime/room-separation.ts` bridge from `POST /api/blocks`, `by: self` only to the blocker as a member, `by: null` to everyone else so the blocked person is never told who blocked them); nobody is silently replaced. Completed connections are recorded once at commit (`rememberRoom`). `forfeitRoom` (alias of `leaveRoom`) is exported from the matchmaking service as the Phase 17 game-forfeit hook. Integration tests cover leave, rematch search, reconnect timeout, penalty and block separation; E2E covers leave + rematch + block. Honest note: the absence tracking and block-separation bridge are in-process (single API process) because no Redis binary exists here; multi-instance fanout would need Redis pub/sub.',
  },
}

const PHASE_15_STATUS = {
  UI15: {
    status: 'PASS',
    evidence:
      'Screens 26 (/room/:id, Report Rafi from Squad, category selected, evidence checked) and 27 (/feedback, four stars, Matchmaking, unsent) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 msedge, 1440x960 @1.5x) and registered ready (owner 15) in tests/visual/scenarios.mjs. node tests/visual/capture.mjs 26 27 --base-url http://127.0.0.1:3100 --out artifacts/actual -> node design/qa/compare.cjs artifacts/actual 26 27: **26 DIFF sub-visible** (959 changed pixels, 0 pixelsOver16, max channel delta 7, 2160x1440; every differing pixel is anti-aliasing on the 1px frame ring / retrobar hairline of the top-layer dialog) and **27 DIFF sub-visible on the recorded capture** (14 px, 0 over 16, max delta 2, 2160x1440; bottom-right rounded frame corner; identical re-captures alternate between EXACT 0 px and 14 corner pixels, so it is not recorded EXACT). Full report regenerated from the 42 captures in artifacts/actual: **38 EXACT + 4 DIFF + 12 UNVERIFIED** (DIFF: 21 deliberate 2578/2540, 49 sub-visible 1841/0, 26 sub-visible 959/0, 27 sub-visible 14/0; UNVERIFIED = owner phases ahead: 11, 12, 18, 19, 31-37, 51). Report form: 508px compact frame reusing the dialog chrome with heading "Report a user", privacy line, target identity, Category select (10 options), required "What happened?" textarea, optional evidence limited to ticked incoming messages visible in the room, optional immediate block, guest leave-room option, validation / sending / error+Try again / success states. Feedback: same compact frame at /feedback and from the landing footer link, star radiogroup, eight categories, optional nickname, validation, sending, retry, animated confirmation, Send another, Cancel. See docs/UI-COVERAGE.md (Phase 15 status) and docs/CONTRACTS.md section 20.',
  },
  'P15.01': {
    status: 'PARTIAL',
    evidence:
      'ReportDialog (apps/web/src/components/safety/ReportDialog.tsx) is opened by the participant sheet Report action for every other participant in a live room - members and guests (RoomPanels room-sheet action data-participant-action="report" -> RoomLive reportRequest -> ReportDialog; see apps/web/src/components/room/RoomLive.tsx, RoomPanels.tsx, lib/safety-api.ts). It shows target identity (avatar, nickname, tag when present, university/gender line or Guest), the required category (ten options: Harassment, Abusive Language, Bullying, Hate Speech, Sexual Misconduct, Spam, Impersonation, Threats, Inappropriate Behavior, Other), the required non-blank reason, an optional evidence preview (only the reported person’s incoming messages still visible in this room, none ticked by default; each row is a checkbox labelled with the message text when there are several candidates or "Include the selected message as evidence" when there is one), an optional immediate block (member target: "Also block {nickname}"; guest target: "Leave the room when I send this report"), Submit report and Cancel. Validation, sending, retry and focus-return behaviour are covered by components/safety/safety.test.tsx and tests/e2e/phase15-reporting.spec.ts. GAP: the Phase 15 contract also names "every eligible DM and relevant profile"; the DM surface does not exist before Phase 16 (no Phase 15 route can host it) and the profile screen keeps its approved Phase 09 layout with no report entry, so this requirement is PARTIAL until the DM surface lands in Phase 16 and the same window is opened from a DM and the profile overflow menu.',
  },
  'P15.02': {
    status: 'PASS',
    evidence:
      'POST /api/reports (apps/api/src/routes/safety.ts, persistence packages/db/src/repositories/safety.ts createReport/findReportByDedupeKey + migration 20261221090000_phase_15_reporting adding reports.room_ref and reports.dedupe_key) binds the reporter only from the authenticated context (member session or opaque guest browser reference) and the target from the room member view; membership is verified against the live room or the short-lived recent-room reference (liveKeys.recentRoom, rememberRecentRoom) after a disconnect/room end without persisting any transcript. Evidence refs ({ messageId }) are resolved against liveKeys.roomChat(roomId): each must still be buffered, must have been sent by the reported target and must have been visible to this reporter in that room - wrong-room, own-message, other-sender and outsider requests fail with EVIDENCE_INVALID (400) and aged-out/ended evidence with EVIDENCE_EXPIRED (410) while nothing is stored. Only ticked messages are saved as report_evidence rows (MESSAGE_REF content + scoped sourceRef) with category, description, room ref, timestamp, status PENDING and opaque UUID publicRef returned in the receipt (reportReceiptSchema). Guest references are opaque guest ids. tests/integration/reporting.test.ts (member report with selected evidence only, wrong-room/own/outsider refusals, expired evidence 410, guest report with privacy-preserving reference, recent-room reference after the room ended, evidence inaccessible to ordinary users); components/safety/safety.test.tsx (evidence only when ticked, payload carries { messageId } refs, expired evidence dropped so retry succeeds).',
  },
  'P15.03': {
    status: 'PASS',
    evidence:
      'Owner review service apps/api/src/safety/owner-review.ts (createOwnerReviewService) is the single read/write boundary over reports, report_evidence and feedback; owner-only routes in apps/api/src/routes/safety.ts behind guards.requireOwner(): GET /api/owner/reports, GET /api/owner/reports/:ref, POST /api/owner/reports/:ref/transition, GET /api/owner/feedback, GET /api/owner/feedback/:ref, POST /api/owner/feedback/:ref/transition. Transitions are guarded by canTransitionReport (PENDING -> UNDER_REVIEW | RESOLVED | DISMISSED; UNDER_REVIEW -> RESOLVED | DISMISSED) and canTransitionFeedback (NEW -> REVIEWED -> ARCHIVED); invalid transitions are refused. Non-owner/ordinary callers are refused by the owner guard and no public route lists or returns reports, evidence or feedback. Report receipts carry no reporter identity and nothing is shown to the reported person (E2E: the reported member tab has no dialog, notice or reporter identity and keeps chatting). Duplicate protection: submissionId/dedupe key replays the first receipt with duplicate: true, plus a 15-minute reporter/target pair window and unique reports.dedupe_key/feedback.dedupe_key; flood buckets rate-limit abuse (RATE_LIMITED 429). Blocking is independent of the report: ReportDialog applies the member block (POST /api/blocks) or guest browser block (POST /api/safety/guest-block) in its own call, so blocking works when the report call fails (unit test: report 503 + successful block -> blocked and closed) and a stored report survives a failed block (notice says the block did not go through). tests/integration/reporting.test.ts (owner-only queues/transitions for reports and feedback, non-owner refusal, duplicate submission replay, rate limiting, member block and guest browser block). Caveat: the flood buckets, pair guard and guest block list use the in-process MemoryLiveState adapter on this machine because no Redis binary is installed; the Redis paths are compile-only (recorded with P10.04/P11.02/P14.04).',
  },
  'P15.04': {
    status: 'PASS',
    evidence:
      'Landing footer Feedback is a real link to /feedback (apps/web/src/components/public/PublicFooter.tsx via FOOTER_ROUTE_LINKS, lib/navigation.ts IMPLEMENTED_ROUTES includes /feedback; lib/public-links.test.ts and tests/e2e/phase05-public-pages.spec.ts updated). /feedback (apps/web/src/app/feedback/page.tsx -> components/safety/FeedbackView.tsx) reuses the compact 508px window of screen 27 on the 785px stage: privacy line, 1-5 star radiogroup (roving tabindex, Arrow/Home/End boundaries verified), optional nickname, eight categories (General Feedback, Bug Report, Feature Request, UI/UX, Matchmaking, Games, Safety and Moderation, Other), required note, inline validation, sending lock, Try again reusing the same submission id, animated confirmation (confirmation copy says it is never published; focus moves to it), Done and Send another, Cancel. POST /api/feedback accepts anonymous, guest and member callers without creating an account, guest session or session cookie (E2E: no gc_session cookie after sending); optional nickname, rating 1-5, category and body are validated server-side and stored privately in feedback (status NEW -> REVIEWED -> ARCHIVED via the owner-only service). Spam protection: flood bucket + same-body/dedupe key (duplicate replay). Nothing is published back: E2E asserts the note text is absent from the page and the landing page after sending, and no route returns feedback to ordinary users. Tests: components/safety/safety.test.tsx (validation, keyboard star boundaries 1..5, optional nickname, retry id, 409 duplicate keeps text, cancel), tests/e2e/phase15-reporting.spec.ts (footer link -> /feedback, validation, dropped-connection retry, confirmation, nothing published, no cookie), tests/integration/reporting.test.ts (private feedback persistence, star boundaries 1 and 5, duplicate replay, owner queue/transition).',
  },
}

const PHASE_16_STATUS = {
  UI16: {
    status: 'PASS',
    evidence:
      'Screens 18 (/messages/:id, friend DM with Nadia, chat list and typing) and 19 (/notifications, mixed events in All activity, unread tab available) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 msedge, 1440x960 @1.5x) and registered ready (owner 16) in tests/visual/scenarios.mjs. node tests/visual/capture.mjs 18 19 --base-url http://127.0.0.1:3100 --out artifacts/actual -> node design/qa/compare.cjs artifacts/actual 18 19: **18 EXACT** (0 changed pixels, 2160x1440) and **19 EXACT** (0 px, 2160x1440). Full report regenerated from all 54 rows: **40 EXACT + 4 DIFF recorded + 10 UNVERIFIED** (DIFF: 21 deliberate 2578/2540, 26 sub-visible 959/0, 27 sub-visible 14/0, 49 sub-visible 1841/0; UNVERIFIED = owner phases ahead: 11, 12, 31-37, 51). Live: /messages, /messages/[id] and /notifications in MemberShell; rail Chats and the bell Notifications are real links with unread badges (Chats, N unread / Notifications, N unread) driven by MemberInboxBridge; MessagesView (inbox list, day-grouped thread, typing line, read-only composer after removal or block, Report and More options: Invite to Duo room, Invite to play Chess, Remove friend, Block); NotificationsView (All activity / Unread tabs, Mark all read, hover/focus dismiss, rows opening friend, chat or invite dialogs); InviteBuilderDialog + InviteDialog. See docs/UI-COVERAGE.md (Phase 16 status) and docs/CONTRACTS.md section 21.',
  },
  'P16.01': {
    status: 'PASS',
    evidence:
      '/messages and /messages/[id] (MessagesView) and /notifications (NotificationsView) are live member screens; the rail, account menu, profile bottom bar and header bell link to them. Persistent member DMs live in conversations/messages/read_cursors (packages/db/src/repositories/messaging.ts), separate from the temporary room buffer. Authorized paginated history (GET /api/conversations, GET /api/conversations/:ref/messages with cursor), unread counts and per-conversation badges, read cursors (dm:read and POST /api/conversations/:ref/read), typing indicators (dm:typing -> typing:update to the other participant only), reference-style timestamps, safe text rendering, delivery acknowledgement with clientMessageId idempotency (a retry never duplicates the message, inbox bump or notification), live dm:message / dm:conversation pushes and reconnect catch-up. Moderation runs on every dm:send through moderateAndAuthorize and the shared ReportDialog opens from the conversation header (Report <nick>); POST /api/reports accepts the conversation public ref with only the other participant as target and only their TEXT messages as evidence. Covered by tests/integration/messaging.test.ts, components/messages/messages.test.tsx and tests/e2e/phase16-messages.spec.ts.',
  },
  'P16.02': {
    status: 'PASS',
    evidence:
      'POST /api/conversations only returns a conversation for an accepted, unblocked, active friend (non-friend, blocked or unknown -> 403 FORBIDDEN "You can only message accepted friends."); dm:send re-checks conversationAccess and canSend on every message and answers CONVERSATION_UNAVAILABLE once the pair is no longer eligible. Unfriending or blocking keeps the history readable for the member with a read-only composer and canSend: false and neutral copy that never reveals the block. Block/unfriend cancels pending pair invitations and emits the access change on dm:conversation at once. Guests and anonymous callers are refused before any DM handler runs by the socket role gate (guest: guard:denied SIGNUP_REQUIRED without ack; anonymous: UNAUTHORIZED) and never create persistent conversations. Covered by integration messaging.test.ts sections 2-4 and 9 and E2E tests 4 and 5.',
  },
  'P16.03': {
    status: 'PASS',
    evidence:
      'Friend requests, acceptances, messages and invitations raise scoped notification rows (actor ref, kind, target refs, timestamp; never message text or other previews) through packages/db/src/repositories/notifications.ts and apps/api/src/notifications. GET /api/notifications?tab=all|unread with cursor paging, GET /api/notifications/unread, POST /api/notifications/read-all, DELETE /api/notifications/:ref dismissal; offline members catch up from the REST list on next load. One unread MESSAGE notice per conversation (dedupe key message:<conversationRef>:<otherUserId>:<messageRef>), dismissed when the conversation is read; the fan-out runs before the recipient push so a live read acknowledgement finds the row. Accepting a friend request settles the FRIEND_REQUEST notice. Real presence: friend rows keep the presence flag from the existing presence:friends push. Notification text never includes message bodies and logs stay payload-free. Covered by integration messaging.test.ts section 5, notifications.test.tsx and E2E tests 1 and 3.',
  },
  'P16.04': {
    status: 'PASS',
    evidence:
      'POST /api/invites creates Duo (exactly 1 invitee) or Squad (exactly 3 invitees) invitations for accepted, unblocked, active friends only; GET /api/invites, GET /api/invites/:ref (participant only), POST /api/invites/:ref/respond (accept/decline), POST /api/invites/:ref/cancel (inviter only). 60 s expiry swept every 5 s and on GET /api/invites. InviteDialog shows waiting / accepted / declined states, N of M in, countdown, Accept / Decline / Cancel and Back to chat. Final acceptance locks the invite row FOR UPDATE and calls matchmaking.createPrivateRoom under the matchmaking lock: every participant must be active, discoverable, unsanctioned, not penalised and free of any unexpired queue or room entry (QUEUE_CONFLICT / INELIGIBLE); the private reservation holds exactly the inviter plus consenting invitees (2 or 4) and never a stranger. Concurrent accepts complete exactly once. Joining a public room or being blocked cancels pending invitations (cancelForBusyMember, block/unfriend path). Covered by integration messaging.test.ts sections 6, 8, 9, 10 and E2E tests 2 and 4.',
  },
  'P16.05': {
    status: 'PASS',
    evidence:
      'POST /api/invites accepts intent GAME with gameType CHESS or LUDO on a Duo invitation (otherwise 400 VALIDATION_ERROR); the invitation stores the intent and game type and completion uses the same matchmaking.createPrivateRoom path and the same invite:update / notification flow, so Phase 17 can attach the game to the returned roomId. Expiry, decline, cancel or a failed completion never modifies or deletes the conversation row; Back to chat in an expired or declined dialog returns to /messages/:id. Covered by integration messaging.test.ts section 7 and components/invites/invites.test.tsx.',
  },
}

const PHASE_17_STATUS = {
  UI17: {
    status: 'PASS',
    evidence:
      'Screen 51 (/room/:id, Chess invitation from Nadia with accept and decline) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 msedge, 1440x960 @1.5x) and registered ready (owner 17) in tests/visual/scenarios.mjs. node tests/visual/capture.mjs 51 --base-url http://127.0.0.1:3100 --out artifacts/actual -> node design/qa/compare.cjs artifacts/actual 51: **51 DIFF sub-visible** (424 changed pixels, 0 pixelsOver16, max channel delta 1, 2160x1440; anti-aliasing on the frame rows only). Full report regenerated from all 54 rows: **40 EXACT + 5 DIFF recorded + 9 UNVERIFIED** (DIFF: 21 deliberate 2578/2540, 26 sub-visible 959/0, 27 sub-visible 14/0, 49 sub-visible 1841/0, 51 sub-visible 424/0; UNVERIFIED = owner phases ahead: 11, 12, 31-37). Live: in-room games drawer (picker with real readiness from GET /api/games, Duo-only Chess shown as "Duo only" with no button in Squad), invitation lobby (Accept / Decline / Cancel invitation / Accept rematch / Cancel rematch, seat states, countdown, decline notice), live Ready for a game? overlay (Accept focused, Escape/close dismisses locally, busy states), inline GameStage beside chat (text board from the real snapshot, Your moves from legalActions, Resign confirmation dialog, result block, Rematch, Choose another game, Return to chat), <=1100px Room chat drawer with one chat column in the DOM, live /games public catalogue, Web Audio unlock + cues + per-category/global mute + M shortcut. See docs/UI-COVERAGE.md (Phase 17 status) and docs/CONTRACTS.md section 22.',
  },
  'P17.01': {
    status: 'PASS',
    evidence:
      'apps/api/src/games/adapter.ts defines GameAdapter<TState> (gameType, roomTypes, initialState, legalActions, applyAction -> { ok: true, state } | { ok: false, reason: ILLEGAL_ACTION | NOT_YOUR_TURN }, publicSnapshot, outcome, optional dispose) with pure adapters that never see sockets or the database. Shared runtime apps/api/src/games/service.ts owns invitations, lobby, turn/version, resume, result, rematch and cleanup for both games; clients submit intentions only (game:command / game:action in apps/api/src/socket.ts). Every action authenticates the socket session, checks room membership, that the caller holds a seat, the gameId, the current version and the adapter legalActions for that seat; stale versions and replayed actionIds (last GAME_APPLIED_ACTION_MEMORY = 64 per game) are refused with GAME_CONFLICT without changing state; a refused intention leaves version and turn unchanged. Every transition for a room runs under liveKeys.gameLock(roomId) (liveState.withLock) and writes the state atomically.',
  },
  'P17.02': {
    status: 'PASS',
    evidence:
      'Lifecycle idle -> inviting -> active -> finished | aborted in apps/api/src/games/service.ts. START and REMATCH invitations start only when every seat has accepted (the inviter counts as accepted; ACCEPT from an already-accepted seat, the inviter declining, an invitee cancelling or a lapsed invitation are GAME_CONFLICT). DECLINE records declinedBy and closes the invitation; CANCEL is the inviter withdrawing; invitations expire after GAME_INVITE_TTL_SECONDS (60 s default, env override 1-600 for tests) on a server timer. One active game per room (inviting/finished conflicts refused). RESIGN from a seated participant forfeits for that seat. game:sync and reconnect answer the current view so pending invitations, turns and results survive reconnects. Leaving the room, penalty eviction, block separation or timeout calls abortRoom (abortReason) and an aborted game is never settled. A finished game freezes its outcome, calls dispose once and runs settleOutcome once: gameRepository.settleGame is keyed by the game gameId so retries and rematches settle exactly once; member seats only update profile statistics, guest seats never get a persistent identity or statistics. Live state lives in liveKeys.game (TTL GAME_TTL_SECONDS = 2 h) on the live-state adapter (in-process MemoryLiveState here; Redis absent). Unit apps/api/src/games/games.test.ts (5) and integration tests/integration/games.test.ts (10: decline, expiry, racing invitations, forged seat/result, duplicate action, reconnect, penalty eviction, one-time settlement, rematch consent, Squad Chess denial).',
  },
  'P17.03': {
    status: 'PASS',
    evidence:
      'In-room: the gamepad opens the games drawer (closed at rest): RoomGamesPanel + GamePicker (components/games/GamePanels.tsx) lists Ludo (Duo + Squad) and Chess (Duo only) with real ready state from GET /api/games; not-ready adapters read "Not open yet" with no Invite button; Chess in Squad shows "Duo only" with no button and the server refuses it too. Invitations go to the current room participants (and Phase 16 friend invitations with intent GAME open the same private room). Invitation lobby shows the inviter line, accepted/waiting seats, countdown, Accept / Decline for invitees, Cancel invitation for the inviter and the last decline notice. Invitees also get the Ready for a game? overlay (live variant focuses Accept, Escape/close dismisses locally). Inline GameStage sits beside chat (waiting / turn line / connection notes / result / Rematch / Choose another game / Return to chat / Resign confirmation); at <=1100px the chat column moves into the Room chat drawer (rendered once in the DOM). /games is the live public catalogue (GamesView) with guest / signup or rooms / messages calls to action and no control that starts a game; /games is in IMPLEMENTED_ROUTES. Ludo supports Duo and Squad; Chess supports Duo only.',
  },
  'P17.04': {
    status: 'PASS',
    evidence:
      'apps/web/src/lib/game-sound.ts + lib/room-sound.ts: Web Audio cues for match found, message, notification, dice, token move, capture, chess move, check and victory; the AudioContext is created or resumed only on a user gesture (MemberInboxBridge installs the unlock listeners), a locked cue is skipped silently and never blocks the UI. Per-category and global mute persist locally (gc:room:sound, gc:sound:prefs) and are exposed in the Sound preferences drawer and the room sound toggle; keyboard M toggles the room sound without stealing focus from text inputs. Cues are driven by changed game views only, so reconnect snapshots do not replay sounds. E2E tests/e2e/phase17-games.spec.ts Sound case (fake AudioContext counts: fresh document locked, first click unlocks one context, a message plays two oscillators once, M mutes/unmutes and persists, muting the message category keeps the next message silent); unit stores/game.test.ts and lib/game-sound.test.ts.',
  },
  'P17.05': {
    status: 'PASS',
    evidence:
      'apps/web/src/lib/game-engines.ts: lazy engine registry loaded with dynamic import() only when a game stage mounts, with a shared dispose contract; GameBoard renders the accessible text board from the real snapshot until a registered engine resolves (none in Phase 17). three + @react-three/fiber are already installed for the Phase 19 Chess layer, Babylon.js is planned for the Phase 18 Ludo layer; neither engine chunk is imported by the landing page or any non-game page. The deterministic test-only adapter (apps/api/src/games/test-adapter.ts, variant test-race) is registered only when NODE_ENV !== "production" && GAMES_TEST_ADAPTER === "true"; it drives the shared lifecycle until Phases 18-19 and is never exposed in production (production has no adapter, so GET /api/games reports ready: false).',
  },
}
const PHASE_18_STATUS = {
  UI18: {
    status: 'PASS',
    evidence:
      'Screen 11 (/room/:id/ludo, Squad in progress with the local turn and chat open) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 channel msedge, 1440x960 @1.5x) and registered ready (owner 18) in tests/visual/scenarios.mjs (scenario 11, isolated presentation-only fixture over LudoLive with the reference copy, seats, tokens and chat, no socket). Result: 11 DIFF sub-visible (2 changed pixels, 0 pixelsOver16, max channel delta 1, 2160x1440; points (981,460) and (1089,460) on the centre-diamond edge anti-aliasing). Full report from all 54 rows: 40 EXACT + 6 DIFF + 8 UNVERIFIED (DIFF: 11 sub-visible 2/0, 21 deliberate 2578/2540, 26 sub-visible 959/0, 27 sub-visible 14/0, 49 sub-visible 1841/0, 51 sub-visible 424/0; UNVERIFIED = 12 and 31-37, owner phases ahead). 46 captured = 40 EXACT + 6 DIFF. The approved 570px 15x15 board, four colour bases, safe stars, home paths, concentric tokens, muted palette and conic centre diamond are the shared LudoBoard; only the surrounding UI is new: 988px play area (570px board track + 89px gutter + slim right conversation column), four seat labels (.ludo-seats), turn strip (.ludo-turn), Roll dice, sound toggle, Back to chat and the conversation column with composer. Duo reuses the same board with two active seats (data-seats="2"), and a finished game yields a dismissible result view returned to from Show result.',
  },
  'P18.01': {
    status: 'PASS',
    evidence:
      'docs/LUDO.md (194 lines) defines the board, seats/colours/turn order, states, rolling, moving, extra rolls, finishing/ranking, public snapshot and screen-11 rendering mapping with the full coordinate table. packages/contracts/src/ludo.ts (built, re-exported by apps/api/src/games/ludo.ts) is the single geometry shared by server and web: LUDO_TRACK_LENGTH 52, LUDO_ROUTE (52 cells clockwise), LUDO_START_OFFSETS red 0 / green 13 / blue 26 / yellow 39, LUDO_HOME_LANES per colour, LUDO_HOME_PROGRESS 56, LUDO_TOKENS_PER_SEAT 4, LUDO_DUO_COLOURS [red, blue] (opposite seats), LUDO_SAFE_OFFSETS [0, 8, 13, 21, 26, 34, 39, 47], helpers ludoColoursForSeats / ludoStartOffset / isLudoSafeOffset / ludoTrackOffset / ludoCellOf / ludoBaseSlotCentre. Relative progress: -1 base, 0-50 shared track, 51-56 own home lane, 56 home (exact finishing distance 56 - position). Tests: apps/api/src/games/ludo.test.ts (30: start offsets, every home lane, route coordinates), apps/web/src/lib/ludo.test.ts (18), packages/contracts tests.',
  },
  'P18.02': {
    status: 'PASS',
    evidence:
      'The rule set is implemented once in apps/api/src/games/ludo.ts (createLudoAdapter, legalLudoTokens, applyAction) and documented in docs/LUDO.md sections 4-7: a six either enters a base token on its start or advances a track token six; exact roll to finish and overshoot refused; starts and the marked stars at offsets 8, 21, 34 and 47 are safe; stacking is allowed with no blockades; landing on an unsafe cell sends every opposing token there back to base; one extra roll for a six or a capture with no stacking of bonuses; a third consecutive six forfeits that roll and ends the turn; a roll with no legal move passes the turn; a seat that finishes all four tokens is ranked and skipped, and play continues until the last remaining seat is ranked. Tests: apps/api/src/games/ludo.test.ts (30: start offsets, every home lane, six entry, triple-six forfeit, no legal move, safe square, capture sending all opponents home, exact finish and overshoot, turn order, ranks) plus tests/integration/ludo.test.ts (seeded Duo and Squad games played to all_ranked; Duo ranks 1 WIN / 2 LOSS) and components/ludo tests.',
  },
  'P18.03': {
    status: 'PASS',
    evidence:
      'rollCryptoDie = () => randomInt(1, 7) from node:crypto is the production die in apps/api/src/games/ludo.ts; createLudoAdapter({ rollDie }) accepts an injected die for tests only (ludo.test.ts uses queued dice) and createSeededLudoDie(seed) is exported for seeded tests. Explicit phases awaiting_roll and awaiting_move; ROLL and MOVE are the only player actions and no die, skip or position is taken from the client (forged fields are refused as VALIDATION_ERROR, out-of-turn or illegal token moves as ILLEGAL_ACTION / NOT_YOUR_TURN without changing the valid turn or version; rolling twice, replay and stale versions are refused). The authoritative state keeps the pending roll (die, phase awaiting_move, legalActions) in the live game record, so it survives reconnect: tests/integration/ludo.test.ts verifies identical snapshots on two fresh sockets around a pending roll and tests/e2e/phase18-ludo.spec.ts reloads the actor tab and finds the same legal moves waiting. No dice-seed environment variable exists; the E2E API uses the crypto die.',
  },
  'P18.04': {
    status: 'PASS',
    evidence:
      'components/ludo/LudoBoard.tsx renders the approved 570px square 15x15 grid (225 cells, four colour bases and placements, safe stars, colour home lanes, concentric tokens, muted palette, conic centre diamond) and is shared by the in-room stage and /room/:id/ludo. apps/web/src/lib/engines/ludo.ts is the lazily loaded Babylon.js orthographic layer (@babylonjs/core 9.40.0, dynamic import through lib/ludo-engine.ts only when a live game mounts on the board route): it animates real rolls, smooth token movement, captures and the win cue while keeping the approved resting DOM board, and disposes its scene, meshes and observers on unmount, in reduced-motion, when WebGL is unavailable (isWebglAvailable) or when the chunk fails (data-ludo-engine="unavailable"), so the game stays fully playable from the same state without WebGL. apps/web/src/lib/ludo.ts supplies turn text, legal token hints, cell occupants and the screen-11 hint copy; the turn strip, seat labels (colour swatch + name / You, never colour alone), token move buttons with descriptive labels and the Roll dice button are real keyboard-reachable buttons. Sounds reuse the Phase 17 cues (dice, token move, capture, victory). Tests: lib/ludo.test.ts (18), lib/engines/ludo-plan.test.ts (15), lib/engines/ludo-mount.test.tsx (10, incl. disposal and no-WebGL fallback), components/ludo/ludo.test.tsx (11), ludo-live.test.tsx (25).',
  },
  'P18.05': {
    status: 'PASS',
    evidence:
      'Invitations, unanimous consent, REMATCH votes, reconnection, departure outcomes and settlement reuse the Phase 17 runtime (apps/api/src/games/service.ts + registry.ts). registry.ts registers the real Ludo adapter for Duo and Squad in every environment (createDefaultGameAdapterRegistry) and narrows the test-only race override to Chess via GAMES_TEST_RACE_GAMES=chess outside production (packages/contracts/src/env.ts). Seat assignments are fixed in room order for the whole game (Duo red/blue, Squad red/green/blue/yellow) and a rematch keeps the same seats. tests/integration/ludo.test.ts: Duo invite/accept, rematch vote, decline back to finished, fresh unanimous consent starting a new gameId with the same seats and start snapshot; Squad refuses Chess as GAME_UNAVAILABLE and a mid-game room:leave aborts the game (phase aborted, abortReason left) with no settlement and the room becomes unavailable. Chat on the board route uses the same room chat transport (a message from /room/:id/ludo appears on the room pages and vice versa). tests/e2e/phase18-ludo.spec.ts exercises real invitations, accept overlays, the board-route chat, a live turn hand-over and Back to chat for Squad and the Duo in-room board, and tests/e2e/phase17-games.spec.ts plays real Ludo in the Squad room.',
  },
}
const PHASE_19_STATUS = {
  UI19: {
    status: 'PASS',
    evidence:
      'Screen 12 (/room/:id/chess, Blitz after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6, White to play, Black 04:42 / White 04:38) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 channel msedge, 1440x960 @1.5x) and registered ready (owner 19) in tests/visual/scenarios.mjs (scenario 12, isolated presentation-only fixture window.__GC_QA__ = { auth: { role: guest }, chess: { roomId: duo } } over ChessLive, no socket, no WebGL layer). Result: 12 EXACT (0 changed pixels, 0 pixelsOver16, 2160x1440), confirmed on two consecutive captures. The approved flat rendering is kept inside the minimal surround: 988px play area with the 576px ChessBoard (64 cells of 72px, light #eed9bd, dark #855f61, last-move squares g8/f6 #bd8277, solid Segoe UI Symbol glyphs in the reference ink and stroke, empty-cell row ink, Space Grotesk coordinates), 89px gutter, strips Nadia #Y82A Black 04:42 and Muddy #4Y22 White 04:38 (active clock), side column (Chess, Blitz  /  5 min, Your turn, rotate, three move pairs, Offer draw / Resign, All moves, draw-offer bar, result block with rematch clock picker) and the slim Chat column (Nadia "Good luck!" / You "You too!"). The first capture was DIFF sub-visible (6400 px, 0 over 16, max channel delta 13) and confined to the active clock pill: the generic .tag.sel accent tint differs from the reference cascade, where the later .tag soft fill wins over .sel; .tag.sel[data-chess-clock] now keeps the reference soft fill and the screen is EXACT. Full report from all 54 rows: 40 EXACT + 7 DIFF + 7 UNVERIFIED (DIFF: 19 fixture relative labels changed with capture time, 21 deliberate 2578/2540, 26 sub-visible 959/0, 27 sub-visible 14/0, 38 sub-visible 7/0, 49 sub-visible 1841/0, 51 sub-visible 424/0; UNVERIFIED = 31-37, owner phase 20); 47 captured. 19 and 38 are untouched exploratory captures of earlier phases (19 was EXACT on earlier runs; 38 is 7 sub-visible pixels on the 404 page); 11 was re-captured EXACT in the same run.',
  },
  'P19.01': {
    status: 'PASS',
    evidence:
      'chess.js@1.4.0 (BSD-2-Clause, server-side only, never bundled in the browser) is pinned in apps/api and driven through apps/api/src/games/chess.ts (createChessAdapter implements GameAdapter<ChessState> for Duo only). Seats come from room join order, seat 0 is White and moves first, and a client never names a seat or colour: legalActions are personalised per viewer (only the caller own colour is ever offered) and game:action is applied with the authenticated caller seat. Chess has exactly two seats in Duo; a Chess start in Squad is refused by the registry, the service and gameAllowedInRoom(CHESS, squad) === false with GAME_UNAVAILABLE. MOVE accepts only from/to/promotion (promotion q | r | b | n, required on a promoting pawn and refused on any other move); the service validates room membership, active game, gameId, version, replayed action id, seat and membership in view.legalActions, and the adapter checks actor, colour, turn and legality without changing state on refusal. The public snapshot (chessSnapshotSchema) carries the canonical FEN, the SAN move list with flags, captured lists, check, turn/turnSeat, clock, drawOfferBy, lastMove and finished, and every accepted change is broadcast as game:update. Tests: apps/api/src/games/chess.test.ts (33) and tests/integration/chess.test.ts (6).',
  },
  'P19.02': {
    status: 'PASS',
    evidence:
      'All chess rules are enforced by chess.js through the adapter and documented in docs/CHESS.md sections 3-5: check, checkmate, stalemate, castling through unattacked squares only (the rook path square b1/b8 must be empty and may be attacked), en passant offered on the immediately following move only and then expiring for good, all four promotions including underpromotion, insufficient material (king vs king, king + bishop or knight vs king, king + bishop vs king + bishop on same-coloured squares only), threefold repetition, the fifty-move rule at 100 half-moves, agreed draws through OFFER_DRAW / ACCEPT_DRAW / DECLINE_DRAW and resignation through the lifecycle RESIGN. The stored state is the accepted move list plus clock, open offer and finished marker and every call replays it from CHESS_START_FEN (replayMoves), so the start position, full history, repetition, castling rights and en-passant eligibility survive reconnect and fresh sockets. Automatic endings are evaluated in priority order checkmate > stalemate > insufficient material > threefold repetition > fifty-move rule (chessFinishFrom); mate on the 100th half-move or on a third repetition is mate; a draw offer never pauses the clocks and is cleared by an accepted move. Tests: apps/api/src/games/chess.test.ts (castling through check refused, en passant expiry, pinned pieces, underpromotion, Scholar mate, stalemate, insufficient material, repetition, fifty-move rule, offer rules, refusals) and tests/integration/chess.test.ts (reconnect then threefold repetition, agreed draw, resignation FORFEIT with the outcome table).',
  },
  'P19.03': {
    status: 'PASS',
    evidence:
      'gameCommandPayloadSchema.timeControl is accepted on INVITE and REMATCH only (30 s - 2 h initial, 0 - 60 s increment; omitted means the adapter default, Blitz 5 + 0 for Chess; null means untimed; refused with GAME_UNAVAILABLE for clockless games), and the same invite.timeControl is shown to both seats before accepting, so the clock is mutually selected before a game or rematch starts (CHESS_TIME_CONTROL_PRESETS untimed, bullet 60+0, blitz3 180+2, blitz 300+0, rapid 600+0). The server owns both clocks: chessClockViewSchema { initialMs, incrementMs, whiteMs, blackMs, runningSince }; only the server now() decides elapsed time and deadlines, clients render from serverTime and runningSince and never send a clock value. One timer per room (nextWakeAt) plus reconcileLocked before every sync, command and action settles a due flag as timeout at the deadline instant (flagger rank 2, opponent rank 1); a move arriving at or after the flag is answered GAME_CONFLICT with the finished views and never applied; everything runs under the per-room lock so exactly one outcome wins. The mover gets the increment; remaining time is millisecond-precise. Disconnect never pauses or forfeits a clock, and a reconnect restores the authoritative clock from game:sync / game:update. Tests: apps/api/src/games/chess.test.ts and service.test.ts (both clocks, increment, timeout, move/timeout race, untimed, rematch clock vote), tests/integration/chess.test.ts (two 30 s clocks timing out in parallel on real sockets), tests/e2e/phase19-chess.spec.ts (agreed 3+2, default 5+0, Rapid 10, untimed rematch, frozen clocks after the result).',
  },
  'P19.04': {
    status: 'PASS',
    evidence:
      'Screen 12 is preserved exactly (EXACT, 0 differing pixels, twice): the 576px square with 72px cells, coordinates, approved Segoe UI Symbol glyph silhouettes, outlines, board colours and last-move highlights are the shared approved ChessBoard, used unchanged by the fixture, the live /room/:id/chess screen and the in-room stage. The only addition beyond the flat rendering is the optional Three.js move layer: lib/engines/chess.ts (three 0.187, dynamically imported through lib/chess-engine.ts only when a live game mounts on the board route) animates the last accepted move depth/motion over the resting DOM board with a fixed overhead resting camera, shared geometry/materials, a lost-context flag and full disposal (slab, shared geometry and materials, canvas, rAF loop) on unmount. Under reduced motion, without WebGL or on chunk failure the engine reports unavailable, mounts no canvas (data-engine="unavailable") and the DOM board stays fully playable. The room stage never loads either engine chunk for a live game. Tests: lib/engines/chess-mount.test.tsx (mount, disposal, no-WebGL, reduced motion, unavailable callback once), components/chess tests (board art, interaction, fallbacks) and tests/e2e/phase19-chess.spec.ts (WebGL blocked, reduced motion, chunk scan shows no babylonjs / Babylon.js on the route).',
  },
  'P19.05': {
    status: 'PASS',
    evidence:
      'Chess is enabled everywhere applicable: the live browser route /room/:id/chess (screen 12), the in-room GameBoard / GamePanels branch (DOM board beside chat, legal moves only for the seat on turn, Offer draw / Accept draw / Decline draw, Resign with confirmation, result block, rematch clock picker, Open Chess board link) and the Duo gamepad picker with its default Blitz 5 + 0 time-control selection. In Squad the picker shows Chess as Duo only with no Invite button and the server refuses a Chess start with GAME_UNAVAILABLE (tests/integration/chess.test.ts; tests/e2e/phase17-games.spec.ts Squad test). apps/api/src/games/registry.ts registers the real Chess and real Ludo adapters in every environment; the test-only race override exists only outside production with GAMES_TEST_ADAPTER=true for isolated lifecycle tests, and GAMES_TEST_RACE_GAMES is removed, so the E2E and capture topologies run both real adapters. react-three / three and @babylonjs/core are never loaded on a Chess route (chunk scan in tests/e2e/phase19-chess.spec.ts), keeping the separate Ludo engine unloaded. tests/e2e/phase19-chess.spec.ts also verifies the stage picker default, the rematch clock vote and the board link; tests/e2e/phase17-games.spec.ts Duo test now plays real Chess.',
  },
}
const PHASE_20_STATUS = {
  UI20: {
    status: 'PASS',
    evidence:
      'Screens 31 (/admin/login), 33 (/admin/users first page), 34 (/admin/reports), 36 (/admin/feedback) and 37 (/admin/penalties) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 channel msedge, 1440x960 @1.5x) and registered ready (owner 20) in tests/visual/scenarios.mjs (helper adminScenario, isolated presentation-only fixture window.__GC_QA__.admin with a frozen clock, dummy gc_admin=qa-fixture cookie only to enter the client-gated route in the capture browser; no API, socket or database). Result: 31 EXACT (0 differing pixels, 2160x1440) and 37 EXACT (0 differing pixels, 2160x1440); 33 DIFF sub-visible (3 px, 0 over 16, max channel delta 1, single pixels at status-badge rounded edges); 34 DIFF sub-visible (2 px, 0 over 16, max delta 1, single glyph-edge pixels); 36 DIFF sub-visible (16 px, 0 over 16, max delta 3, four tiny glyph-corner clusters in the first feedback row; 36 was EXACT on an earlier sweep, so this is run-to-run anti-aliasing, not a style difference). EXACT is reserved for zero differing pixels. Full report from all 54 rows (52 captured): 43 EXACT + 9 DIFF + 2 UNVERIFIED (32, 35 = Phase 21). UI20: the console is the restrained 1170px shell with the 162px Admin navigation column and 46px gap after sign-in, Signed in as, recovery-code count and Sign out; every row opens a native right-side dialog drawer (users: profile, academic details, masked personal details with Reveal, interests and hobby tags, active penalty, owner actions, moderation history, audit trail; reports: evidence, owner notes, transitions with confirmation; feedback: message, details, audit trail; penalties: remaining time, appeals, grant/deny, lift). Filters, tabs and pagination are preserved while a drawer is open. /admin/login (31) is anonymous and grants no role or cookie; /admin is the overview and owner-only metrics including screens 32/35 are left for Phase 21.',
  },
  'P20.01': {
    status: 'PASS',
    evidence:
      'Separate routes: /admin/login (anonymous sign-in page) and /admin plus /admin/users, /admin/reports, /admin/feedback, /admin/penalties (client-gated console pages, none linked from public navigation). Out-of-band provisioning through tools/owner-cli.mjs and tools/owner-cli-lib.mjs (help, status, provision <nickname#TAG>, rotate, recover): requires DATABASE_URL and APP_SECRET, parses arguments strictly (a flag is never accepted as a handle), asks for the account password with hidden input and never echoes it, refuses when an owner already exists, and prints the Base32 TOTP secret and ten XXXX-XXXX-XXXX recovery codes once. No password, secret or recovery code is shipped in the repository and there is no public or API elevation path. The database enforces one owner: users.owner_slot (Boolean, unique) plus role OWNER; a second provision or role change is rejected (Prisma P2002, 409 OWNER_PROTECTED on the owner). MFA: owner_credentials stores the TOTP secret encrypted at rest, enrolled_at, rotated_at and totp_last_used_step (atomic replay guard, advanceOwnerTotpStep refuses a reused step); owner_recovery_codes stores only hashes with used_at (single use). Ordinary member password reset and recovery never touch the owner account (owner account is not addressed by member recovery flows; CLI recover needs a password, an unused recovery code and APP_SECRET). Enrollment, recovery and rotation are documented in docs/OWNER-ADMIN.md and docs/CONTRACTS.md section 25 without printing secrets. Tests: tests/integration/owner-admin.test.ts (CLI usage/argument parsing/key requirement, no access without enrolled MFA, provisioning, password + MFA sign-in with replay and single-use recovery codes, rotate/recover, second-owner refusal, the real tools/owner-cli.mjs process over piped stdio); tests/e2e/phase20-owner-admin.spec.ts (real CLI provisioning via the library, wrong code then current code, recovery code sign-in once and replay refused, second-owner rejection); contracts 133, web 661.',
  },
  'P20.02': {
    status: 'PASS',
    evidence:
      'Every /api/admin/* route (auth session/logout/reauth, users list/universities/detail/reveal/actions, reports list/detail/transition, feedback list/detail/transition, penalties list/detail/lift, appeals resolve) is behind requireAdmin and the per-session API limiter (ADMIN_API_LIMIT 240 requests per 15 min window); the console pages ask /api/admin/auth/session first and render nothing sensitive before a 200. Dedicated short-lived sessions: AdminSession stores only the SHA-256 hash of an opaque token, ADMIN_SESSION_SECONDS = 30 min, last_used_at touched at most once per 60 s, revoked sessions/expired/non-OWNER/non-ACTIVE callers refused on the very next request (401 UNAUTHORIZED Owner sign-in is required.); logout revokes and audits admin.logout. Reauthentication: high-impact actions (SUSPEND, BAN_TIMED, BAN_PERMANENT, LIFT_PENALTY, RESTORE, penalty lift, appeal resolution, every reveal, DELETE) need either a code typed into the action dialog (TOTP once per step, or an unused recovery code) or a reauthentication within 300 s (POST /api/admin/auth/reauth, throttled admin-reauth 10 per window per session, audited admin.reauth); missing -> 403 REAUTH_REQUIRED, wrong code -> 401 Authenticator or recovery code is incorrect.; a wrong dialog code keeps the dialog and the session open (isAdminSessionLostError), only a genuinely lost session returns to /admin/login. CSRF: every admin mutation requires the trusted origin and the x-gc-client: web header. Login throttling: generic 401 ADMIN_LOGIN_FAILURE for every refusal, handle lock after 5 failures for 900 s and 20 sign-in requests per address per window (HMAC-keyed buckets). Live subscription: admin:subscribe joins the owner room only with a live admin cookie; logout and revocation purge those sockets (purgeAdminSockets) and the console receives content-free admin:update hints only. Append-only audit: existing admin_audit_logs (actor, action, target type, target ref, reason, request id, time; DB trigger refuses update/delete) records every sign-in, action, reveal, transition and lift without sensitive payloads. No owner export endpoint ships in Phase 20; every existing owner endpoint is covered by the guarded route list. Tests: tests/integration/owner-admin.test.ts (access matrix for anonymous, guest, member, forged-cookie and revoked-session callers on every route; role-forgery denial; CSRF; validation; socket admin:subscribe authorization and purge on logout; fresh-MFA enforcement; handle lockout and address throttling; audit rows); tests/e2e/phase20-owner-admin.spec.ts (deep-link and API refusals for anonymous, member, guest and forged-cookie visitors, revoked session refused, wrong dialog code, audit redaction: no password, recovery answer, recovery code or MFA secret in audit or detail payloads).',
  },
  'P20.03': {
    status: 'PASS',
    evidence:
      '/admin/users (screen 33) lists members with search (name or ID), university and status filters, cursor pagination and total count. Row selection opens the owner-only detail drawer: profile (nickname#TAG, account ref, avatar), academic details (university, department), personal details (date of birth and gender masked as bullets by default; per-field Reveal opens a dialog that needs a reason and a current authenticator or recovery code and returns exactly one field, audited as admin.user.reveal with reason <field>: <reason> and never the value), interests and hobby tags, creation dates, account status, active penalty, owner actions, moderation history with plain-language labels and the audit trail. Payloads never contain a password, password hash, session token, recovery answer, recovery code or MFA secret, and no owner endpoint reads private chats (only evidence rows explicitly attached to a report). Tests: tests/integration/owner-admin.test.ts (directory search/filter/pagination, masked detail, fresh-MFA enforcement and audited reveals, no secret fields in any payload); tests/e2e/phase20-owner-admin.spec.ts (pagination next/previous, search preserved after actions, masked DOB bullets, audited reveal 2003-08-14 with the notice, detail body lacks password/ownerSecret/Biryani/MuddyPass/passwordHash/argon2/gc_admin/gc_session/recoveryAnswer/recovery codes, audit trail shows Personal field revealed and Reason: dateOfBirth: ...).',
  },
  'P20.04': {
    status: 'PASS',
    evidence:
      'Warning, suspension (ADMIN_SUSPEND_SECONDS 15 min / 1 h / 6 h / 24 h), timed ban (ADMIN_BAN_SECONDS 1 / 7 / 30 days), permanent ban, early penalty lift, restoration and owner note are each issued from the user or penalty drawer with an explicit reason (and a duration where it applies) in one transaction writing ModerationEvent + Penalty (source OWNER, rule codes OWNER_SUSPENSION / OWNER_BAN_TIMED / OWNER_BAN_PERMANENT, reason, start/expiry/lift fields) plus audit admin.user.* / admin.penalty.lift; WARN and NOTE never sanction. Owner protection: the owner account is refused with 409 OWNER_PROTECTED and no route can change roles, so the owner cannot be locked out, banned or demoted and no caller can escalate a role (second owner is rejected by the unique owner_slot). Confirmed DELETE is gated until cleanup is verified: 409 CLEANUP_NOT_READY, audited as admin.user.delete_denied, and the Delete account button is disabled with the gating note (deletion execution belongs to Phase 22, policy from Phase 02). Whenever a sanction or lift changes account status or revokes sessions the auth layer is told at once (notifyUserRevoked -> socket purge, matchmaking release, active room/game eviction), so HTTP, sockets, queued users and active rooms/games change immediately; a restored member can sign in again. Tests: tests/integration/owner-admin.test.ts (notes/warnings, owner protection and second-owner rejection, gated deletion, suspension with immediate session/socket end and queue/room release, appeal reversal, timed and permanent bans with server-clock expiry, lift); tests/e2e/phase20-owner-admin.spec.ts (warning recorded, suspension 900 s with the suspended target sent to /login on /friends and 0 active target sessions + OWNER_SUSPENSION penalty, API filter status=SUSPENDED returning exactly the target, grant appeal lifting the penalty and restoring sign-in, 7-day timed ban with remaining time rendered and early Lift penalty restoring sign-in, owner-protected and audit checks).',
  },
  'P20.05': {
    status: 'PASS',
    evidence:
      '/admin/reports (34): status tabs All reports / Pending / In review / Resolved / Dismissed, search, report drawer with only the attached evidence (kind, content, message reference), owner notes (#admin-report-notes), forward-only transitions PENDING -> UNDER_REVIEW -> RESOLVED | DISMISSED behind confirmation dialogs with a closing note and disabled notes when closed, each audited (admin.report.transition). /admin/penalties (37): Active / Appeals (open-appeal count) / History tabs, search, drawer with penalty type, reason, start, end, remaining time, appeals; Grant appeal lifts the linked penalty in the same transaction and restores the account when no other active penalty remains, Deny appeal keeps it (both audited admin.appeal.resolve with the decision note); Lift penalty removes early and audits admin.penalty.lift. /admin/feedback (36): Inbox / Reviewed / Archived tabs, rating (1-5) and category menus, search, newest-first member and guest feedback with author, category, rating stars and age; Mark reviewed and Archive behind confirmation, drawer with message, details and audit trail (admin.feedback.transition). Every list has loading, empty (with Clear filters / Clear search where filters apply), error and confirmation states plus a polite live notice. Tests: tests/integration/owner-admin.test.ts (report review transitions, feedback review, appeal grant/deny reversal, penalty lift, lists filter by tab/category/rating/search, permissions); tests/e2e/phase20-owner-admin.spec.ts (report evidence lines and message reference, owner notes, Start review then Resolve with closed note, Pending empty state with Clear filters, Resolved tab row; feedback rating filter 4 stars keeps the item then 5 stars shows the empty state, Mark reviewed, Reviewed drawer, Archive, Archived tab; penalties appeal grant with decision note and no remaining buttons, Active search empty state, timed ban remaining time, Lift penalty; all five screens verified in the final visual sweep).',
  },
}
const PHASE_21_STATUS = {
  UI21: {
    status: 'PASS',
    evidence:
      'Screens 32 (/admin, owner live dashboard: active users chart and reports) and 35 (/admin/analytics, 30-day owner analytics, rollups and breakdowns) captured from the final rebuilt production bundle through the real gateway topology (API 4000 + Next 3000 + gateway 3100, Edge 159 channel msedge, 1440x960 @1.5x) and registered ready (owner 21) in tests/visual/scenarios.mjs (ADMIN_SCENARIOS: isolated presentation-only fixtures window.__GC_QA__.admin.overview + .overviewSeries + .sources for 32 and window.__GC_QA__.admin.analytics for 35, frozen clock, dummy gc_admin=qa-fixture cookie only to enter the console route in the capture browser; no API, socket or database). Result: 32 EXACT (0 differing pixels, 0 over 16, 2160x1565 full page) and 35 EXACT (0 differing pixels, 0 over 16, 2160x1440). Full report regenerated from all 54 rows (artifacts/actual/comparison/report.json): 46 EXACT + 8 DIFF + 0 UNVERIFIED; the 8 DIFF are carried items: 19 fixture-relative capture-time labels 201/161, 21 deliberate 2578/2540 (Effects switch on the selected collection panel, Phase 08), 26 sub-visible 112682/0, 27 sub-visible 14/0, 33 sub-visible 2/0, 34 sub-visible 2/0, 49 sub-visible 1841/0, 51 sub-visible 424/0. EXACT is reserved for zero differing pixels. UI21 layout: four headline tiles on each screen (overview: Online now, Messages / sec, Open reports, Active penalties; analytics: Daily active, New members, Avg. wait, 7-day retention), the supplied chart proportions (AdminAreaChart with restrained axis labels), the Live panel and Latest reports table on 32, the Weekly active users chart, Top interests, Universities, Games played and Room preference bars on 35 (bar track radius 10 on #292931 with no clipping, 5px #c68591 fill). Additional measures live in native <dialog> drill-down drawers opened by transparent .admin-hit buttons stretched over every card and row (keyboard Tab + Enter/Space, touch tap, Escape closes and focus returns): overview tabs Live & queues, Messages, Active users, Reports, Penalties, Games & feedback (messages per minute and today under Message rate, queues and live waits under Live & queues, report and penalty totals behind their tiles, one DONE row per rule); analytics tabs Daily activity, Community, Matchmaking, Games, Reports & feedback, Retention, Data quality (DAU/WAU/MAU, signups, peak hours, universities, departments, interests and hobbies, match speed and completion by room type, live waiting, room preference, game popularity, reports, penalties, feedback, cohort retention, profile reconciliation, rollups and the 8-source data list) plus the period picker. Responsive rules in styles/components.css (@media max-width 900px and 640px: 2/1-column tiles, stacked grids, scrollable reports table, stacked fact rows, full-width drawer) and forced-colors focus outline. Every figure on both screens is read from the owner API; in fixture mode every drawer labels itself an isolated preview fixture.',
  },
  'P21.01': {
    status: 'PASS',
    evidence:
      'docs/METRICS.md written: ground rules (server UTC clock, reporting days are Asia/Dhaka UTC+6 calendar days [18:00 UTC previous day, 18:00 UTC), unavailable is null and never 0, no message bodies), source events mapped to tables with units and dedupe ids (member_activity_days / member_activity_hours PK day+hour+user, metric_messages unique channel+subject+message, match_wait_samples per finished queue entry, metric_daily_rollups PK day+metric+dimension), write path, time windows (rolling 1 s and 60 s windows, daily windows, analytics range rules and presets, trailing WAU/MAU), retention cohorts, anonymous aggregation and small-group suppression, profile reconciliation, access scope (owner-only requireAdmin), unavailable vs zero, retention and pruning (90 days raw rows, rollups kept), dedupe limits, fixtures and tests. packages/contracts/src/analytics.ts holds the shared constants and helpers (METRICS_TIMEZONE Asia/Dhaka, METRICS_UTC_OFFSET_MINUTES 360, dhakaDayLabel, dhakaDayStartUtc / dhakaDayEndUtc, dhakaWeekStart, resolveAnalyticsRange) with 7 unit tests in analytics.test.ts.',
  },
  'P21.02': {
    status: 'PASS',
    evidence:
      'GET /api/admin/overview (apps/api/src/routes/admin.ts -> createAnalyticsService().overview() in apps/api/src/analytics/service.ts) is owner-only behind requireAdmin (anonymous, member and forged sessions get 401 UNAUTHENTICATED with no metric fields; 503 SERVICE_NOT_READY when the service is not wired). It returns every figure from real state: distinct active users today (member_activity_days, Asia/Dhaka day), online registered members and online guests (live presence leases sampled by readLiveSnapshot), total member accounts (role MEMBER), active rooms split Duo/Squad plus total, waiting users (live queue entries with oldest and average wait), delivered messages per second and per minute (in-process acceptance ring), messages today and by channel, reports received today / pending / in review / open / total, users currently penalized (distinct active penalty subjects) and unique sanctioned users where measurable (users today, active sanctions), permanent bans, penalties issued today and total penalties, active games and settled today, feedback count (total, new, today), matchmaking today (matched, abandoned, completion rate, average / p50 / p95 wait over matched samples) and activeUsersByHour[24], latestReports (3 newest owner report rows) and 8 source statuses. /admin (AdminOverviewView.tsx) renders the live dashboard from this endpoint, polls every 5 s while visible, keeps the last snapshot with a retry notice on error, and offers Today, Refresh live statistics and Sign out; status line Live / Degraded with last update time. Tested in apps/api/src/analytics/analytics.test.ts (15 unit tests), tests/integration/phase21-analytics.test.ts (controlled-clock overview against known raw rows; real HTTP: 401 matrix, real feedback 201, real member socket moving activeUsers, overview/analytics agreement) and tests/e2e/phase21-analytics.spec.ts (real owner sign-in, real events moving the rendered dashboard, tile figures equal to the API).',
  },
  'P21.03': {
    status: 'PASS',
    evidence:
      'Accepted messages: deliverRoomMessage (apps/api/src/socket.ts) records room_duo / room_squad once per accepted message independent of room size, tabs or recipients; the DM hook (apps/api/src/messaging/service.ts) records dm only for a newly created message row (idempotent replays never fire it); rejected messages never reach the tracker. Counts are deduplicated by unique (channel, subject_id, message_id) in metric_messages, so retries, two tabs, receivers and processes count once. DMs are included and broken down by channel (Duo rooms, Squad rooms, Direct messages) in the overview Messages tab and docs/METRICS.md. Rolling rates: createMetricsTracker (apps/api/src/analytics/tracker.ts) keeps an acceptance-timestamp ring (cap 20,000, trimmed to 60 s) and derives perSecond (1 s window) and perMinute (60 s window) that decay to zero on their own; integration test observes [{4,4},{1,4},{0,0}] under a controlled clock. Wait distribution: every finished queue entry writes one match_wait_samples row (matched or abandoned); avg, p50 (linear interpolation) and p95 are computed over matched samples only and reported separately from live queue ages (waiting.total / oldestWaitMs / averageWaitMs and liveWaiting). Guests appear only as aggregate live presence leases and current queue entries; no long-term guest rows. Dedupe limits (ring per API process, background-write failures under-count never double-count, member-activity memo bounded at 50,000 keys, wait samples per queued principal) are written in docs/METRICS.md and section 26 of docs/CONTRACTS.md. Tested in analytics.test.ts (rate ring and decay, snapshot parsing, small-group folding) and phase21-analytics.test.ts (two tabs / Squad / replay dedupe, rejected and duplicate zero, decay, wait stats and live waiting separation).',
  },
  'P21.04': {
    status: 'PASS',
    evidence:
      'GET /api/admin/analytics (analyticsQuerySchema: preset today|7d|30d|90d or custom from+to, strict keys, Dhaka-today cap, 92-day maximum) and /admin/analytics (AdminAnalyticsView.tsx, app/admin/analytics/page.tsx): responsive accessible AdminAreaChart (role img with accessible name, restrained axis labels, gradient area) and horizontal bar lists with tabular alternatives in the drill-down drawers for DAU (daily active table), WAU/MAU (weekly active users table, trailing 7-day distinct actives and trailing 30-day figure), signups (new members per day), peak hours[24], universities, departments, popular interests and hobbies (breakdown rows with share), match speed and completion (matched, abandoned, completion %, avg/p50/p95, by room type Duo/Squad, live waiting), room size / room preference, game popularity (settled games and share), reports (status totals and by category), penalties (issued, active now, unique sanctioned, permanent bans, lifted, by kind) and member cohort retention (Monday Dhaka signup week, weeks 0-4 = days 7k+1..7k+7, 7-day = days 1-7, 30-day = days 1-30, immature windows null and excluded from the base, pooled headline) plus feedback (status, categories, average rating). Date filters: period button opens the picker in the drawer with presets Today / Last 7 days / Last 30 days / Last 90 days and custom From/To with Apply range and inline copy; every figure is scoped to the selected period. Small identifying groups are suppressed: a base below 5 collapses to a single Other row, smaller groups fold into Other and the base counts role MEMBER only (promoted owner excluded). No long-term guest tracking exists in analytics. Keyboard and touch reach every tile, chart, bar panel and drawer control; tables scroll horizontally on narrow screens. Tested in packages/contracts/src/analytics.test.ts, apps/web/src/lib/analytics-chart.test.ts and analytics-api.test.ts, analytics.test.ts, phase21-analytics.test.ts (30-day figures against raw rows, cohorts, folding, presets, invalid ranges, 92-day accept) and phase21-analytics.spec.ts (navigation from the owner side menu, 30-day tiles equal to the API, 7-day preset, one-day custom range, reversed range refused inline, retention and data-quality tabs, API 400 copy for 7 invalid queries).',
  },
  'P21.05': {
    status: 'PASS',
    evidence:
      'Reconciliation (service.ts, AdminAnalyticsView Data quality tab, GET /api/admin/analytics): friendships count, stored profile connections vs expected 2 x friendships, profile games played vs non-aborted source game participants, profile wins vs source wins, mismatched counter number and ok flag; the unit and integration tests cover both an in-sync state and a drifted counter. Bounded counters and idempotent aggregation: metric_daily_rollups keyed by (day, metric, dimension) written with one absolute INSERT ... ON CONFLICT DO UPDATE SET value = EXCLUDED.value (a retry or second worker rewrites the same row, never adds); unique keys and indexes on every event table (metric_messages channel+subject+message, member_activity_days and member_activity_hours primary keys, match_wait_samples day+room_type+outcome index); migration 20261222100000_phase_21_metrics adds 5 tables (40 -> 45); pruneMetricEvents removes raw rows older than 90 days in one transaction and keeps rollups. Snapshots for reconnect: every overview fetch is a fresh snapshot of live state + PostgreSQL; every analytics call returns fresh rollupsUpdatedAt and generatedAt; the pages show the live status line (Live / Degraded with last update time; Updated HH:MM), keep the last snapshot on error and offer Refresh / retry. Dark dashboard design with readable tables on narrow screens: responsive CSS at 900px and 640px (2/1-column tiles, stacked grids, scrollable Latest reports table, horizontally scrollable drill-down tables inside focusable regions, stacked fact rows, full-width drawer). Reconciliation and rollup facts are shown in the Rollups section and the Data quality tab. Tested in tests/integration/phase21-analytics.test.ts (rollups, idempotent refreshRollups, reconciliation mismatch 0, prune counts with rollups kept) and tests/e2e/phase21-analytics.spec.ts (Data quality tab lists 8 sources, Profile reconciliation heading).',
  },
}

const PHASE_22_STATUS = {
  UI22: {
    status: 'PASS',
    evidence:
      'No new screen; all 54 manifest states audited. Final registered sweep: 41 EXACT + 10 DIFF + 3 SIZE (0 UNVERIFIED); phone profiles 52 (Sakura, 430x900 @3x) and 53 (Samurai, 430x900 @3x) remain EXACT at 0 differing pixels; the other breakpoints are inferred layouts recorded in docs/UI-COVERAGE.md (Phase 22 status section). Finalised policy copy changes references 28-30 from EXACT to SIZE (bodies changed, headings and structure unchanged) and they are reported as non-EXACT. Tests/visual/responsive.mjs captured 19 representative screens at 360x800, 390x844, 430x900, 768x1024 and 1440x960 (95/95 PNGs, 0 failed) with 0 page-level horizontal overflow in artifacts/phase22/responsive/responsive-report.json. Navigation, chat and account menus collapse into accessible sheets/drawers; boards stay square (Ludo phone overflow repaired in apps/web/src/styles/ludo.css). Legal text, avatar rights and privacy decisions are NOT silently decided: they remain public-launch blockers LB-01..LB-13 in docs/POLICY.md for owner sign-off before launch.',
  },
  'P22.01': {
    status: 'PASS',
    evidence:
      'POST /api/settings/account/delete (member only): strict accountDeleteRequestSchema {password, confirmation, reason?}; confirmation must equal the member own handle (Name#TAG, case-insensitive); owner account 409 OWNER_PROTECTED; wrong confirmation 400 VALIDATION_ERROR with details.issues[].path=confirmation; password re-verified through the throttled reauth(principal, password, delete-account) helper (401 "Password is incorrect."); 200 {deleted:true,deletedAt}, no-store, session cookie cleared, auth.notifyUserRevoked(userId, "deleted") evicts sockets. cleanupRepository.deleteMemberAccount runs one Prisma transaction: cancels pending room_invites addressed only to the member, closes pending staged deletion requests as COMPLETED, appends one content-free audit row (account.self_deleted, member reason never stored), then tx.user.delete applies the schema ON DELETE CASCADE / SET NULL treatment documented in docs/DATA-RETENTION.md section 3 (DMs/messages/sessions/social links/notifications/penalties/appeals removed; reports, selected evidence, moderation events, feedback and settled game seats kept without the member link). Owner path DELETE /api/admin/users/:publicRef: fresh MFA, same repository, audit admin.user.delete, returns {user:null,status:null,message:"Account permanently deleted."}; no delete_denied audit is written and no route raises CLEANUP_NOT_READY (reserved code only). Migrations 20261222110000_phase_22_deletion_support (moderation events may outlive both references; appeals.user_id ON DELETE CASCADE) and 20261222110100_phase_22_report_target_check apply to the dev database. Retention: RETENTION_POLICY + runRetentionCleanup (packages/db/src/repositories/cleanup.ts) prune closed-report evidence 180 d after close, closed reports / resolved appeals / moderation events (when no penalty points at them) / archived or reviewed feedback 730 d, closed penalties 365 d, notifications 90 d read or dismissed and 180 d any state, ended sessions and admin sessions 30 d, used recovery codes and withdrawn deletion requests 90 d, expire pending invitations and prune raw metric events older than 90 d; open reports, open appeals, NEW feedback, active or permanent penalties and admin_audit_logs are never swept. createRetentionService (apps/api/src/cleanup/service.ts) runs one bounded sweep per RETENTION_SWEEP_SECONDS (0..86400, default 21600; 0 disables; first sweep 15 s), non-overlapping, failures logged through the redacted logger. Temporary chat and guest references are bounded by the live-state TTLs and have no new durable copy. Backups policy is documented as proposed in docs/DATA-RETENTION.md section 6 (no backup tooling exists in this workspace; LB-08). Tests: tests/integration/account-cleanup.test.ts, tests/integration/owner-admin.test.ts, apps/api/src/cleanup/service.test.ts; no test or development command deletes live development data.',
  },
  'P22.02': {
    status: 'PASS',
    evidence:
      'apps/web/src/lib/public-content.ts carries the finalised privacy policy, terms and conditions, community guidelines, reporting and appeal copy checked against the real data flows (temporary stranger-room chat vs saved member messages, optional report evidence, private feedback, guest limits, account recovery, identity vs verified enrollment, age-sensitive stranger matching, retention limits, contact for privacy requests). docs/POLICY.md records the copy map, data-flow summary and public-launch blockers LB-01..LB-13 (guest eligibility, safeguarding, legal review, owner decisions) - all still OPEN for owner sign-off. Configurable age policy: SIGNUP_MIN_AGE_YEARS (default 16, provisional) and ADULT_AGE_YEARS 18; calendarDateOf / ageGroupFor in packages/contracts/src/registration.ts use the Asia/Dhaka age calculation and fail closed to minor for a missing or unreadable date of birth; matchmaking rows derive ageGroup in packages/db/src/repositories/matchmaking.ts; createMatchmakingService({ageGroupMixingApproved}) keeps minor and adult pools apart for queue matching, compatibility and final room composition (guests in the adult pool) unless AGE_GROUP_MIXING_APPROVED=true (strict true|false, default false, set by the owner in env and wired in apps/api/src/socket.ts). Tests: packages/contracts/src/registration.test.ts (26), apps/api/src/matchmaking/service.test.ts (27, incl. age-group separation), apps/web/src/lib/public-content.test.ts; docs/OWNER-ADMIN.md corrected for the live delete path.',
  },
  'P22.03': {
    status: 'PASS',
    evidence:
      'docs/FEATURE-GATES.md is the resolved ledger. All eleven STAGED_LINKS entries resolve to live routes and prefetch normally; the unused play key is retired from the registry, notices and tests. 41 literal internal targets were scanned: the only non-route targets are the four /fonts/*.woff2 files and /missing inside the development gallery. StatusScreen "Need help?" now points to /safety (no /help 404 link); stale "later update" metadata for /room/[id] and /settings/account replaced; navigation.ts header and public-links.ts ledger comments updated. qa-fixture.ts honours window.__GC_QA__ only when built with NEXT_PUBLIC_VISUAL_QA=1 or served from a loopback origin, so deployed visitors cannot switch on fixtures. /lab and /lab/shells/* answer 404 in production (E2E). No demo users, counters or fixtures ship outside the inert QA fixture channel; the only console.* in web source is console.error in app/error.tsx; no TODO/FIXME/HACK/XXX markers remain in web or API source. Tests: apps/web/src/lib/navigation.test.ts (new: route matching, every rail/settings/owner/member destination live, unknown routes gated), public-links.test.ts, qa-fixture.test.ts, tests/e2e/phase04-design-system.spec.ts (/lab 404), tests/e2e/phase22-responsive-a11y.spec.ts ("no staged notice remains").',
  },
  'P22.04': {
    status: 'PASS',
    evidence:
      'tests/e2e/phase22-responsive-a11y.spec.ts (19 tests, all passing): every public and member route at 360/390/430/768/1440; lay out without page-level horizontal overflow at 360, 768 and 1440; landing header/footer controls point at real routes and no staged notice remains; all four themes hold at phone, tablet and desktop widths; phone keyboard flow (skip link, navigation sheet focus trap with explicit Tab/Shift+Tab wrap in use-modal-dialog.ts, Escape returns focus to the menu button); footer dialogs are keyboard-modal and labelled and sign-in fields have accessible names; reduced motion and 200% zoom hold on public and member pages; large text, long account IDs, a missing room and Bangla sample text do not break the phone layout; loading/error/retry states work at phone width; empty states, offline handling and permission-denied states are explained; live regions stay restrained (none on landing, never nested). tests/e2e/phase04-design-system.spec.ts keeps the four themes, 200% zoom, reduced motion, 44 px touch targets and contrast. tests/visual/responsive.mjs (final run) captured 95/95 PNGs for 19 representative screens x 5 widths with 0 failed and 0 page-level horizontal overflow (artifacts/phase22/responsive/responsive-report.json); the only first-run defect was Ludo screen 11 overflowing at phone widths (scrollWidth 465/480/500 at 360/390/430) - fixed in apps/web/src/styles/ludo.css (.ludo-main width: 100% under 960px so the 570px seat row no longer widens the column; existing 0.56 zoom at 640px and below keeps the board square) and re-captured at 0 px overflow at 360/390/430/768/1440. tests/visual/capture.mjs keeps the font + image decode and 150 ms settle (a Phase 22 CSS background pre-decode experiment was reverted because it changed rasterised pixels on screens 01, 20, 52 and others). Screenshots live in artifacts/phase22/responsive/ separately from product E2E evidence.',
  },
  'P22.05': {
    status: 'PASS',
    evidence:
      'tools/measure-perf.mjs and tools/measure-db-plans.mjs produced artifacts/phase22/perf-before.json, perf-after.json and db-plans.json; docs/PERFORMANCE.md separates measured values from targets. Measured (after): 107 client chunks, 4.40 MB raw / 1.23 MB gzip for the whole build; Three.js lazy engine chunks 2 files 757 KB raw / 193 KB gzip, Babylon.js 13 files 1,447 KB raw / 344 KB gzip; engine chunks requested on /, /privacy, /guidelines, /login, /feedback, /offline, /dashboard, /messages: none. Cold loads: JS transfer 252-295 KB per route (778-904 KB decoded), total transfer 373-4,699 KB - /dashboard 4,699 KB (anime.png 2,837 KB + sword.png 1,430 KB), /messages 3,241 KB, / 1,869 KB (hero.png 1,484 KB), other routes 373-390 KB; TTFB 4-21 ms, FCP 32-72 ms (552 ms on / with the hero image), 0 long tasks on the dashboard probe; four self-hosted woff2 fonts 73 KB. Landing rAF probe (1440x960 @ DPR 1.5, pointer moving over the hero ~2.2 s): 137.4 fps mean after (p95 33.3 ms, max 83.3 ms, 19/304 frames over 25 ms) vs 144.1 fps before (p95 20.8 ms, max 100.0 ms, 14/317 over 25 ms) - the hero code was not changed, the difference is run-to-run noise, 0 canvases at rest and 1 live. Five landing -> privacy -> landing cycles: JS heap +33,848 B after forced GC (flat per-cycle samples: 5,595,888 -> 5,597,940 B), 0 canvases left on /privacy. Idle signed-in /dashboard for 10 s: 0 WebSocket frames/bytes received or sent, 0 socket.io HTTP requests (2 sockets opened during load only). 12 EXPLAIN (ANALYZE, BUFFERS) plans inside BEGIN/ROLLBACK: 0.02-0.49 ms, index/bitmap scans on users_nickname_lookup_idx, users_public_ref_key, conversation_participants_user_id_idx, messages_conversation_id_created_at_id_idx (index-only), notifications_user_id_dismissed_at_idx, reports_status_created_at_idx, evidence_report_id_idx, room_invites_status_expires_at_idx; retention scans small tables. Login rate limit: 5 x 401 then 429 on the 6th attempt ("Too many attempts. Please wait a few minutes and try again."), no Retry-After header. Implemented in apps/web/src/lib/engines/chess.ts and ludo.ts: pause the render loop while the tab is hidden and resume the running move/tumble from the stopped point (animation clock shifted, listener removed on dispose); adaptive Chess quality steps the capped device pixel ratio down 1 -> 0.75 -> 0.5 after 10 frames slower than 34 ms. Re-verified already present: lazy engine chunks, hero DPR cap 2 and hidden-tab pause, shared Chess box geometry and materials, Ludo only transient meshes (nothing persistent to instance), render-loop/context cleanup on dispose. Unit tests in chess-mount.test.tsx and ludo-mount.test.tsx cover visibility pause/resume and listener cleanup. Targets met: 60 fps on the landing hero (137-144 measured on this desktop), 0 engine chunks on unrelated routes, flat scene-switch memory, zero idle socket traffic, indexed representative queries < 5 ms, brute-force limit active. UNVERIFIED/deferred: live Chess/Ludo board frame time and real-phone/INP timings were not measured (PF-04, PF-05, Low); artwork PNG weight (PF-01, Medium, owner approval + LB-10); no Retry-After header (PF-02, Low); two sockets opened during page load (PF-03, Low).',
  },
}

const PHASE_23_STATUS = {
  UI23: {
    status: 'PASS',
    evidence:
      'Audit only, no new screen. All 54 manifest IDs (01-54) re-captured from the rebuilt production bundle through the gateway topology and reviewed in six batches (01-10, 11-20, 21-30, 31-40, 41-48, 49-54) - capture and per-batch compare output in artifacts/phase23/visual-batches.log, full 54-row report copied to artifacts/phase23/visual-report.json. Measured visual status: 38 EXACT + 13 DIFF + 3 SIZE, 0 UNVERIFIED; DIFF 02 (26 px / 0 over 16), 11 (2/0), 19 (201/161, capture-time-relative "Nm ago" labels), 21 (2578/2540, deliberate Effects switch), 23 (4/0), 26 (112682/0, sub-visible frame-ring anti-aliasing), 27 (14/0), 33 (3/0), 34 (1/0), 35 (2/0), 38 (6/0), 49 (1841/0), 51 (424/0); SIZE 28 (captured 2160x1494 vs 2160x1454), 29 (2160x1862), 30 (2160x1821) from the finalised Phase 22 legal copy. Functional status is separate: 54 / 54 screens PASS in docs/ACCEPTANCE.md, each with its hidden interactions, evidence path, reproduction command and follow-up. 16 entry points verified by real navigation from the public UI. Deviations and the separate local-demo / private-staging / public-release verdicts are recorded in docs/ACCEPTANCE.md.',
  },
  'P23.01': {
    status: 'PASS',
    evidence:
      'docs/ACCEPTANCE.md (generated by tools/gen-acceptance.mjs from tools/acceptance-data.mjs, the phase prompts, tests/visual/scenarios.mjs, artifacts/phase23/visual-report.json and artifacts/phase23/load.json; formatted with Prettier afterwards): one row per requirement ID for all 119 implementation requirements (P01.01-P23.05, P24.01-P24.05) with full text, status, evidence, test command or manual reproduction, environment and follow-up; 24 UI obligations; all 54 numbered screen states with separate visual and functional columns. Counts: requirements 109 PASS / 5 PARTIAL / 0 FAIL / 5 UNVERIFIED (PARTIAL: P01.05, P10.04, P11.02, P14.04, P15.01; UNVERIFIED: P24.01-P24.05); UI obligations 23 PASS / 1 UNVERIFIED (UI24); screens visual 38 EXACT / 13 DIFF / 3 SIZE / 0 UNVERIFIED; screens functional 54 PASS. PASS is recorded only where implementation and verification were both checked in this session; PARTIAL and UNVERIFIED rows are preserved.',
  },
  'P23.02': {
    status: 'PASS',
    evidence:
      'Isolated databases: every integration file and the browser E2E run used throw-away PostgreSQL databases created by tests/integration/helpers/test-db.ts and tools/isolated-db.mjs (E2E databases dropped afterwards). Deterministic accounts with unique tags; controlled clock in apps/api/src/matchmaking/service.test.ts (fixed now + advance helper), fake timers in presence/games/cleanup unit tests, page.clock.setFixedTime in tests/e2e/phase06-signup.spec.ts; a separate browser context per principal. The journal scenarios map to named tests in docs/ACCEPTANCE.md: entry flows (phase06-signup, phase07-auth, phase23-audit), collision and recovery (registration.test.ts incl. the new concurrent-registration regression, auth.test.ts concurrent resets), university search (catalog.test.ts, phase06-signup), optional hashtags (registration.test.ts, phase08-member), four themes/effects/privacy (phase04-design-system, phase08-member, phase09-profiles), two and four real sessions (phase14-chat, phase16-messages, phase18-ludo, moderation/chat/ludo integration), missing interests and random fallback (service.test.ts "treats missing interests and hobbies as random-fallback eligibility", scoring.test.ts), simultaneous queues (service.test.ts "no double joins, no simultaneous queues", phase12-matchmaking), dropped sockets and cancel races (service.test.ts "cancel racing the commit wins cleanly", "rechecks presence before commit: a stale socket loses its seat", "concurrent workers never double-match a principal", matchmaking.test.ts abandoned-waiter drop, phase11-realtime). Two defects found while exercising these flows were fixed: D23-01 and D23-03.',
  },
  'P23.03': {
    status: 'PASS',
    evidence:
      'Journeys re-run in the final 244-test integration suite (19 files) and the final 176-test E2E suite on an isolated database: chat (chat.test.ts, phase14-chat); five violations, 600-second penalty, warning dialog and refusal across reload (moderation.test.ts, phase13-moderation); block (chat.test.ts, phase14-chat, friends.test.ts); report with evidence (reporting.test.ts, phase15-reporting, messaging.test.ts DM report); appeal and owner sanctions (owner-admin.test.ts, phase20-owner-admin); feedback (reporting.test.ts, phase15-reporting); friendship (friends.test.ts, phase10-friends); DM and invite (messaging.test.ts, phase16-messages); two- and four-player Ludo (ludo.test.ts, phase18-ludo); two-player Chess and rematches (chess.test.ts, phase19-chess); dashboard totals (phase21-analytics.test.ts, phase21-analytics); account deletion (account-cleanup.test.ts, phase08-member); owner MFA (owner-admin.test.ts, phase20-owner-admin); analytics (phase21-analytics.test.ts); refusal of unauthorized access (auth, realtime, friends, owner-admin, profile-settings integration + E2E role checks). Failure states, phone layouts (360-430 px), WebGL-blocked and reduced-motion fallbacks: phase05-public-pages, phase09-profiles, phase18-ludo, phase19-chess, phase22-responsive-a11y, phase10-friends. The one E2E failure on the first full run (phase13-moderation waiting for /penalty) exposed D23-03 and is fixed with regression evidence.',
  },
  'P23.04': {
    status: 'PASS',
    evidence:
      'All gates re-run in this session on the final tree: pnpm db:migrate (13 migrations, none pending), format:check, lint, typecheck, pnpm test (contracts 143, db 25, api 224, web 699), pnpm test:integration (244/244 in 19 files), pnpm build, isolated CI=1 pnpm test:e2e (176 passed in 5.6 min), pnpm audit --audit-level moderate and --prod (exit 0 after overrides), pnpm verify:design (54 entries OK), pnpm catalog:check (no drift), pnpm smoke (6/6), pnpm test:visual:smoke (HARNESS SMOKE PASS), 54-screen capture sweep in six batches with full compare. Local synthetic load (tools/measure-load.mjs, docs/LOAD.md, artifacts/phase23/load.json): baseline Duo match max 71.67 ms; baseline chat ack p50 3.2 / p95 63.03 ms; load 16 senders in 8 rooms at 8.76 msg/s for 21.9 s: 192/192 acknowledged, 0 errors, ack p50 11.66 / p95 15.61 / p99 16.53 / max 16.99 ms, peer delivery p50 11.49 / p95 15.36 / p99 16.32 ms, 0 missing deliveries; queue wave at +3513 ms: Duo 4 joins -> 2 rooms p50 71.52 / p95 76.15 ms, Squad 4 joins -> 1 room p50 80.31 / p95 82.53 ms, combined p50 76.15 / p95 82.53 ms, no errors. Defensive checks: user-content markup stays literal in chat and bio (E2E phase23-audit test 1), origin controls refuse unlisted origins on login and Socket.IO polling (test 2), .env.example holds only placeholders and server-only .env values never appear in public HTML/scripts (test 3), replay resistance/idempotency, session invalidation, guest expiry and log redaction are exercised by realtime, owner-admin, moderation, auth and registration integration tests. Limits stated in docs/LOAD.md: one loopback API process, in-process live state (no Redis), no gateway/browser/game traffic, one run - a local baseline, not a capacity plan.',
  },
  'P23.05': {
    status: 'PASS',
    evidence:
      'Three reproducible defects fixed in small batches, each with a regression test and a re-run of the affected suites plus the full build: D23-01 concurrent registration racing department/hobby creation (packages/db/src/repositories/registration.ts now uses atomic INSERT ... ON CONFLICT DO UPDATE; regression in tests/integration/registration.test.ts with four parallel registrations); D23-02 two high transitive dev-dependency advisories (overrides effect 3.22.6 and mysql2 3.27.0 in pnpm-workspace.yaml; both audit commands exit 0; build, unit and integration re-verified); D23-03 room chooser dropping a Duo/Squad click while the socket was connecting (apps/web/src/stores/connection-ready.ts + RoomsView.tsx; regression tests in apps/web/src/components/rooms/rooms.test.tsx; phase13-moderation passed 2/2 --repeat-each=2 and the final full E2E passed 176/176). No test was weakened and no expected PNG was updated. Genuine blockers are preserved: P01.05 / P10.04 / P11.02 / P14.04 PARTIAL (no Docker or Redis binary here), P15.01 PARTIAL (no report entry on member profiles), P24.01-P24.05 UNVERIFIED, LB-01..LB-13 open.',
  },
}

const PHASE_24_STATUS = {
  UI24: {
    status: 'PASS',
    evidence:
      'No new screen. All 54 manifest IDs re-captured from the rebuilt production bundle (pnpm build) on a clean throw-away database (getconnected_ui24_*, created and dropped for the sweep; built API 127.0.0.1:4000 + next start 127.0.0.1:3000 + built gateway 127.0.0.1:3100, Edge 159 channel msedge) in six batches of nine; logs artifacts/phase24/capture-batch1..6.log, artifacts/phase24/compare-full.log, artifacts/phase24/visual-retakes.log, report artifacts/phase24/visual-report.json. Final status 43 EXACT + 8 DIFF + 3 SIZE = 54 captured, 0 UNVERIFIED. EXACT (43): 01-10, 12-20, 22-25, 27, 31, 32, 35-37, 39-48, 50, 52-54. DIFF (8): 11 (1 px / 0 over 16), 21 (2578 / 2540 deliberate Effects switch), 26 (959 / 0), 33 (2 / 0), 34 (45 / 0), 38 (6 / 0), 49 (1841 / 0), 51 (424 / 0). SIZE (3): 28 (2160x1494 vs 2160x1454), 29 (2160x1862), 30 (2160x1821). First pass 40 / 11 / 3: screens 15, 18 and 20 showed a capture-time header flicker and came back EXACT on retake. The fixture channel is inert on non-loopback hostnames and excluded from the image by .dockerignore. Reproducible command and crosswalk: docs/OPERATIONS.md (visual test command), docs/UI-COVERAGE.md (per-screen ledger), README.md.',
  },
  'P24.01': {
    status: 'PARTIAL',
    evidence:
      "Written and statically reviewed: Dockerfile (multi-stage node:26-bookworm-slim, pnpm 12.30.1 installed from npm because Node 26 has no Corepack, frozen-lockfile install, pnpm db:generate && pnpm build, runtime as unprivileged node user, NODE_ENV=production, EXPOSE 10000, HEALTHCHECK docker/healthcheck.mjs), docker/entrypoint.sh (retried prisma migrate deploy and idempotent seed, then exec node docker/start-stack.mjs), docker/start-stack.mjs (API + Next + gateway as one process group; forwards SIGINT/SIGTERM/SIGHUP gateway-first with a 12 s deadline; an unexpected child exit stops the stack with code 1), docker/healthcheck.mjs, docker/Caddyfile (same-origin TLS proxy, WebSocket upgrades), compose.release.yaml (postgres:17-alpine + redis:7-alpine + read-only app on a private network + Caddy publishing 8443 only, named volumes pgdata/redisdata/caddy_data/caddy_config), .dockerignore (no design/, docs/, tests/, .github/, phases/, artifacts, .env*). Boot config changed: packages/contracts/src/env.ts derives WEB_ORIGIN / NEXT_PUBLIC_APP_ORIGIN from RENDER_EXTERNAL_URL when unset (explicit wins; plain http refused in production; +3 tests in env.test.ts, 12 total); apps/gateway/src/port.ts resolveGatewayPort honours explicit GATEWAY_PORT, else platform PORT, else 8080 (+3 tests in port.test.ts, first gateway test file). Executed: the process group from docker/start-stack.mjs on native Windows against an isolated database (PORT fallback): /__gateway/health 200 (api + web ok), /api/health/ready 200, / 200, node docker/healthcheck.mjs exit 0, clean stop with no listeners left; production env fail-fast: NODE_ENV=production node apps/gateway/dist/server.js without REDIS_URL/https origin exits non-zero with EnvValidationError (field paths only). Post-handoff (2026-12-23): Render's builder built this Dockerfile from commit c8348c3 (Linux frozen install with the multi-platform allowBuilds list, pnpm db:generate && pnpm build OK) and the deployed container started and ran docker/entrypoint.sh; it then stopped at prisma migrate deploy because the manually created Render Web Service had no DATABASE_URL (see P24.05) - the image build is no longer unexecuted; docker/entrypoint.sh now runs docker/preflight.mjs first (names missing runtime variables, never values; exit 1). Re-deployed on Render with commit 2e3b362 (2026-12-23, 09:05 GMT+6): image exported from cache, container started, docker/preflight.mjs printed [entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL at 03:06:08 UTC and the container exited with status 1 at 03:06:16 UTC (instance restarted into the same message) - preflight verified on Render; the manual service still has no environment variables.",
    check:
      'Static review of Dockerfile / compose.release.yaml / docker/*; node docker/start-stack.mjs with the built apps; on a Docker host: set APP_SECRET, POSTGRES_PASSWORD and REDIS_PASSWORD (node tools/generate-secrets.mjs --release-env > .env.release) then docker compose -f compose.release.yaml up --build; open https://localhost:8443.',
    followUp:
      "Genuine environment gap: Docker and a Redis binary do not exist on this machine. docker compose -f compose.release.yaml up, Caddy TLS termination and a live Redis server (RedisLiveState + Socket.IO Redis adapter) remain unexecuted; NODE_ENV=production boot against real Redis + HTTPS is unverified (P01.05, P11.02, P14.04 and this row). The Dockerfile itself has built on Render's builder (post-handoff, commit c8348c3), but the container has not yet run through migrations on a deployed host. Repeat on a Docker/Redis-capable host before staging.",
  },
  'P24.02': {
    status: 'PASS',
    evidence:
      'Executed on GitHub Actions: public repository muddydedd/get-connected, initial commit b97c681 (2026-12-23), CI fixes 3f5e4ca and 7910028; workflow run #3 (https://github.com/muddydedd/get-connected/actions/runs/51218038763) completed success with all four jobs green on ubuntu-latest - static (frozen install, db:generate, build contracts + db, format:check, lint, typecheck), test (pnpm test with a PostgreSQL 17 service), integration (PostgreSQL 17 + Redis 7 services; contracts/db/api/gateway build, db:migrate on a fresh database, db:seed twice, catalog:check, domains:check, pnpm test:integration), release (PostgreSQL + Redis; db:generate, pnpm build, migrate + seed, pnpm smoke, verify:design, catalog:check, domains:check, pnpm test:visual:smoke on system Google Chrome via VISUAL_BROWSER_CHANNEL=chrome, pnpm release:verify, production env unit checks). The first two runs failed and were fixed: run #1 failed at install with ERR_PNPM_IGNORED_BUILDS for @embedded-postgres/linux-x64@19.0.0-beta.20 because pnpm-workspace.yaml allowBuilds listed only the Windows binary - all eight @embedded-postgres/* platform packages are now allow-listed (its postinstall only rehydrates symlinks); run #2 failed at typecheck because workspace libraries were not compiled - the static, test and integration jobs now build @getconnected/contracts / @getconnected/db (and API + gateway for integration) before they need them. Provides: .github/workflows/ci.yml (push to main, pull requests, manual dispatch; concurrency cancellation; fixture-only values, no repository secrets; Node from .node-version, pnpm from packageManager); tools/generate-secrets.mjs (pnpm secrets:generate, --release-env prints APP_SECRET, POSTGRES_PASSWORD, REDIS_PASSWORD to stdout only); .env.example updated (RENDER_EXTERNAL_URL / PORT note); docs/DEPLOYMENT.md has the production secret rotation table, migration order and owner provisioning steps. Executed here: pnpm release:verify 8/8 on the rebuilt output (built artifacts; public allowlist art|fonts with .png/.woff2/.txt; six licence notices non-empty; no reference/harness/prompt markers in .next/static and prerendered HTML/RSC; no HTML/scripts/maps/JSON/env in public or static output; no server-only env/.env values in browser output; __GC_QA__ reader only with its loopback guard; no .map files); pnpm db:seed twice on an isolated database (idempotent; universities 180, majors 87, interests 37, hobbies 14) and pnpm catalog:check no drift; owner provisioning + MFA drill with the built stack on an isolated database (artifacts/tmp/owner-drill.mjs): register HTTP 201, provision ok with 10 recovery codes, status shows owner / MFA: enrolled / Unused recovery codes: 10 of 10 with no secret printed, rotate with a wrong TOTP refused (ok:false, code 1) then succeeded, recovery code accepted, database has 1 owner row with no plaintext secret.',
    check:
      'GitHub Actions run #3 on commit 7910028 (all four jobs success, 2026-12-23); locally after the CI fix: pnpm install --frozen-lockfile (Windows), pnpm format:check, pnpm test:integration -- tests/integration/stack.test.ts tests/integration/student-verification.test.ts (2 files, 19 tests passed against freshly built dist servers); pnpm secrets:generate; pnpm release:verify; owner provisioning steps in docs/DEPLOYMENT.md section 5 and tools/owner-cli.mjs.',
    followUp:
      'None for CI. The workflow runs on Linux only (no Windows or macOS runner); docker build, the Render Blueprint deploy and the owner drill on a deployed host remain open in P24.01 / P24.05.',
  },
  'P24.03': {
    status: 'PASS',
    evidence:
      'README.md rewritten (requirements, clean-start commands, URLs, local two- and four-session walkthroughs, troubleshooting, test commands, Docker/Render/GitHub quick start, documentation map) and docs/OPERATIONS.md (runbook: service health and monitoring, alerts, logs and redaction, retention jobs, encrypted backups with pnpm backup, restore drill with pnpm restore, release smoke tests, rollback and migration compatibility, Redis failure behaviour, secret rotation, owner recovery). Executed: encrypted backup of an isolated database (45 tables, 333 rows, 132,784 encrypted bytes; AES-256-GCM + scrypt) -> restore with --replace into an isolated target (45/45 tables, 333/333 rows verified, replacedExistingRows 13, exit 0); wrong passphrase exit 1; populated target without --replace exit 1; target named in .env DATABASE_URL refused (guard runs after .env load); backup file and isolated databases removed afterwards; pnpm smoke 6/6 on an isolated database on the built stack.',
    check:
      'pnpm smoke; backup/restore drill in docs/OPERATIONS.md (pnpm backup --out backups/<file>.gcbak, then pnpm restore --in <file> --database-url <isolated url> [--replace]).',
    followUp:
      'Alert delivery and log shipping are host configuration only (no monitoring service or Render account exists here); backup/restore ran on local PostgreSQL 19, not against Render PostgreSQL 17.',
  },
  'P24.04': {
    status: 'PASS',
    evidence:
      'docs/ARCHITECTURE.md (architecture diagram, repository map, 95-route HTTP reference, Socket.IO event reference, dataset manifest, configurable rule choices, asset credits, testing evidence, known limitations) and a rewritten README.md. Fresh isolated copy validation: the project copied to a temporary folder (852 files; no .env, node_modules, dist, .next, .local, artifacts or generated Prisma client): pnpm install --frozen-lockfile 7.5 s, pnpm db:generate, pnpm build exit 0; against an isolated database created with --no-seed: pnpm db:migrate exit 0 (13 migrations), pnpm db:seed twice exit 0 (universities 180, majors 87, interests 37, hobbies 14), pnpm catalog:check OK, pnpm smoke 6/6 (driver memory), pnpm release:verify 8/8; stack started on the fresh copy through docker/start-stack.mjs with the platform PORT fallback (PORT=18080, web 13000, api 14000): gateway listening on 18080, /__gateway/health 200 (api + web ok), /api/health/ready 200, / 200 (23,454 bytes), node docker/healthcheck.mjs exit 0, clean stop with no listeners left. Temporary copy and isolated databases removed afterwards.',
    check:
      'Copy the checkout without node_modules, dist, .next, .local, artifacts, .env* to an empty folder; then pnpm install --frozen-lockfile && pnpm db:generate && pnpm build && pnpm db:migrate && pnpm db:seed && pnpm catalog:check && pnpm smoke && pnpm release:verify.',
    followUp:
      'None. The fresh-copy run used the local PostgreSQL 19 server; Docker/Redis-backed deployment is covered by P24.01.',
  },
  'P24.05': {
    status: 'PARTIAL',
    evidence:
      'docs/DEPLOYMENT.md sections 2-7: GitHub push steps, render.yaml Blueprint steps, owner provisioning on the free plan (temp ipAllowList + External Database URL), free-tier limits (web sleeps after 15 idle minutes; free PostgreSQL expires 30 days after creation with a 14-day grace, 1 GB, no backups; free Key Value 25 MB memory-only; no Shell on free instances), secret rotation table, go-live checklist (domain, HTTPS, secure cookies, allowed origins, secrets, owner access and MFA, policy review LB-01..LB-13, university data, SIGNUP_MIN_AGE_YEARS 16 provisional / AGE_GROUP_MIXING_APPROVED=false and guest safety decisions, performance budget PF-01..PF-05, operations contacts), go/no-go table and first-run verification. render.yaml declares one free Docker web service + Render PostgreSQL 17 + Key Value (singapore, /__gateway/health, autoDeployTrigger commit) with nothing that purchases a plan. Post-handoff (2026-12-23): the first real Render deploy attempt (manually created Web Service get-connected, commit c8348c3, deployed from the Dashboard) built the image (all layers cached, image exported) and started the container, then failed at prisma migrate deploy with "The datasource.url property is required in your Prisma config file" because that service had no DATABASE_URL / REDIS_URL (it was not created from render.yaml); the entrypoint retried the same error 10 times over ~2.5 minutes ("database not ready for migrations; retry N/10"), exited with status 1 and Render restarted it into the same loop (row 19 has the full timeline). docs/DEPLOYMENT.md now warns to create the service from the Blueprint and section 3.7 documents the repair for both the Blueprint and the manual-service path. Re-deployed on Render with commit 2e3b362 (2026-12-23, 09:05 GMT+6): the manual service still had no environment variables and stopped at the preflight message [entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL. The Blueprint was then applied from render.yaml (getconnected + getconnected-db PostgreSQL 17 + getconnected-kv Valkey 8, Singapore). Two container-only bugs stopped the first Blueprint deploys: commit 1a017d3 at the catalog seed (Prisma interactive-transaction timeout 5000 ms in prisma.subject.upsert(), [entrypoint] catalog seed failed after 5 attempts; fixed in 83f324d with SEED_TRANSACTION_OPTIONS = 180 s timeout / 15 s maxWait in packages/db/src/seed.ts, guarded by the new packages/db/src/seed.test.ts) and commit 83f324d at Error: Cannot find module /app/tools/start-stack.mjs (docker/entrypoint.sh launched tools/start-stack.mjs; fixed in e3a0f86). Commit e3a0f86 deployed Live at https://getconnected-mee4.onrender.com: migrations applied, seed complete, [start-stack] API, web and gateway started, gateway listening on port 10000, socket redis adapter attached, api listening with liveState redis; /__gateway/health 200, /api/health/live 200, /api/health/ready 200 (database ok, liveState redis ok), / 200, /signup 200 (row 20). The go-live checklist in section 6 remains unwalked - Google OAuth client + GOOGLE_CLIENT_ID, owner provisioning and MFA on the deployed instance, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, alerts, LB-01..LB-13. Nothing was purchased and no owner account was provisioned in this session.',
    check: 'Read docs/DEPLOYMENT.md sections 6 and 7; walk the checklist on the staging host.',
    followUp:
      'Not fully verified on a real host: the Blueprint deploy is Live on Render (commit e3a0f86, https://getconnected-mee4.onrender.com) with migrations, seed, container start and health checks green, but the go-live checklist in docs/DEPLOYMENT.md sections 6-7 has not been walked - Google OAuth client and first live Google sign-in, owner provisioning and MFA on the deployed instance, backups (free PostgreSQL expires after 30 days), custom domain and certificate, alerts, and LB-01..LB-13 owner sign-off remain open.',
  },
}

const PHASE_STATUS = {
  '01': PHASE_01_STATUS,
  '02': PHASE_02_STATUS,
  '03': PHASE_03_STATUS,
  '04': PHASE_04_STATUS,
  '05': PHASE_05_STATUS,
  '06': PHASE_06_STATUS,
  '07': PHASE_07_STATUS,
  '08': PHASE_08_STATUS,
  '09': PHASE_09_STATUS,
  10: PHASE_10_STATUS,
  11: PHASE_11_STATUS,
  12: PHASE_12_STATUS,
  13: PHASE_13_STATUS,
  14: PHASE_14_STATUS,
  15: PHASE_15_STATUS,
  16: PHASE_16_STATUS,
  17: PHASE_17_STATUS,
  18: PHASE_18_STATUS,
  19: PHASE_19_STATUS,
  20: PHASE_20_STATUS,
  21: PHASE_21_STATUS,
  22: PHASE_22_STATUS,
  23: PHASE_23_STATUS,
  24: PHASE_24_STATUS,
}
const COMPLETED = {
  '01': 'Done. Phase 02 builds on it.',
  '02': 'Done. Proceed to Phase 03 only.',
  '03': 'Done (coverage checks open in docs/DATA-COVERAGE.md). Proceed to Phase 04 only.',
  '04': 'Done (screens 38, 39 EXACT). Proceed to Phase 05 only.',
  '05': 'Done (screens 01, 28–30 EXACT; policy drafts flagged for review; CTAs retested after 07, 11 and 15). Proceed to Phase 06 only.',
  '06': 'Done (screens 02, 40–44 EXACT; owner decision on minimum signup age outstanding — default 16 provisional). Proceed to Phase 07 only.',
  '07': 'Done (screens 03–06 EXACT, 49 DIFF sub-visible/0 px over 16; 17 / 54 EXACT; staged /rooms and /dashboard buttons stay honest until Phases 12–13; /room/:id fixture-only until Phase 14). Proceed to Phase 08 only.',
  '08': 'Done (screens 13, 15, 20, 22, 23, 24, 54 EXACT; 21 DIFF deliberate: Effects switch on the selected collection panel; 23 / 54 EXACT + 2 DIFF; staged destinations stay honest until Phases 09-17, 22). Proceed to Phase 09 only.',
  '09': 'Done (screens 14, 45, 46, 47, 52, 53 EXACT; 29 / 54 EXACT + 2 DIFF; R3F scenes live-verified, staged friend/message actions stay honest until Phases 10 and 13; artwork public-use rights remain an owner decision). Proceed to Phase 10 only.',
  10: 'Done (screens 16, 17 EXACT; 31 / 54 EXACT + 2 DIFF; P10.04 PARTIAL: guest blocks run on in-process live state because Redis is absent and guestBlockStore.clear() is wired into end-guest in Phase 16; Invite/chat shortcuts stay honest staged notices until Phases 16-17). Proceed to Phase 11 only.',
  11: 'Done (screen 50 EXACT, 39 and 01 re-confirmed EXACT; 32 / 54 EXACT + 2 DIFF; P11.02 PARTIAL: Redis adapter attaches when REDIS_URL is set but is unexercised without a Redis binary; typing emission, room/queue events and chat stay with Phases 12-17). Proceed to Phase 12 only.',
  12: 'Done (screens 07 and 08 EXACT; 34 / 54 EXACT + 2 DIFF; P12.01-P12.05 PASS; queues, reservations and rooms run on the in-process live-state adapter because no Redis binary exists here; the in-room views behind /room/:id stay with Phases 13+). Proceed to Phase 13 only.',
  13: 'Done (screens 25 and 48 EXACT; 34 / 54 EXACT + 2 DIFF; UI13 + P13.01-P13.05 PASS; one `moderateAndAuthorize` gate for chat/DM surfaces, trilingual versioned classifier, 4 lifelines -> 600 s penalty, member rows + guest browser-cookie live state, appeal stored for owner review, fail-closed `MODERATION_UNAVAILABLE`; Redis `withLock` compile-only without a Redis binary; live chat composer/DM caller/owner review stay with Phases 14-20). Proceed to Phase 14 only.',
  14: 'Done (screens 09 and 10 newly EXACT; full report 38 EXACT + 2 DIFF + 14 UNVERIFIED; UI14 + P14.01-P14.03, P14.05 PASS; P14.04 PARTIAL: the bounded short-lived room buffer (50 messages, 30 min TTL, cleared on end) runs on the in-process live-state adapter because no Redis binary exists here, and typing markers, reconnect-absence tracking and the block-separation bridge are in-process too; report entry inside a room is an honest placeholder until Phase 15, games say "Not open yet" until Phase 17, mobile keyboard behaviour is CSS-only-verified). Proceed to Phase 15 only.',
  15: 'Done (screens 26 and 27: 26 DIFF sub-visible 959 px / 0 over 16 frame-ring anti-aliasing, 27 DIFF sub-visible 14 px / 0 over 16 on the recorded capture - bottom-right corner flicker, EXACT on some identical re-captures; 38 / 54 EXACT + 4 DIFF, 12 UNVERIFIED; UI15 + P15.02-P15.04 PASS, P15.01 PARTIAL - Report is live on every other room participant, while the DM surface and profile report entry wait for Phase 16; migration 20261221090000_phase_15_reporting; contracts 120, db 16, api 123, web 324, integration 172, full E2E 127, smoke 6/6; rate limits, dedupe, recent-room refs and guest browser blocks run on the in-process live-state adapter because no Redis binary exists here). Proceed to Phase 16 only.',
  16: 'Done (screens 18 and 19 EXACT at 0 differing pixels; 40 / 54 EXACT + 4 DIFF, 10 UNVERIFIED; UI16 + P16.01-P16.05 PASS; P10.04 gap narrowed - guestBlockStore.clear() is now wired on guest session end and sign-in, guest blocks still run on the in-process live state because no Redis binary exists here; the DM Report button opens the shared ReportDialog and POST /api/reports accepts a conversation ref, so P15.01 stays PARTIAL only for the profile overflow entry; migration 20261221120000_phase_16_messaging, 37 tables; contracts 133, db 16, api 131, web 375, integration 183, full E2E 132, smoke 6/6). Proceed to Phase 17 only.',
  17: 'Done (screen 51 captured: DIFF sub-visible 424 px / 0 over 16 frame anti-aliasing rows; 40 / 54 EXACT + 5 DIFF, 9 UNVERIFIED; UI17 + P17.01-P17.05 PASS; shared authoritative game lifecycle idle -> inviting -> active -> finished/aborted with unanimous accept, decline/expiry/cancel, one active game per room, version + actionId guards, resign, reconnect sync, leave/penalty abort, settle-once into PostgreSQL for member seats only, unanimous rematch; test-only adapter gated to non-production + GAMES_TEST_ADAPTER=true, real Ludo/Chess adapters arrive in Phases 18-19; Web Audio unlock + cues + per-category/global mute + M shortcut; live /games catalogue; contracts 133, db 16, api 136, web 457, integration 193, full E2E 136, smoke 6/6; live game state and locks in-process because no Redis binary exists here). Proceed to Phase 18 only.',
  18: 'Done (screen 11 captured: DIFF sub-visible 2 px / 0 over 16 on the centre-diamond edge anti-aliasing; 40 / 54 EXACT + 6 DIFF, 8 UNVERIFIED; UI18 + P18.01-P18.05 PASS; authoritative Ludo for Duo and Squad behind the Phase 17 lifecycle - crypto die, explicit awaiting_roll/awaiting_move, pending roll preserved through reconnect, exact finish, safe squares, captures, triple-six forfeit, rankings to the last seat, shared packages/contracts/src/ludo.ts geometry, docs/LUDO.md; real Ludo registered in every environment, test-only race override narrowed to Chess via GAMES_TEST_RACE_GAMES=chess outside production; approved DOM board plus lazy Babylon.js orthographic layer with no-WebGL/reduced-motion fallback; /room/:id/ludo screen 11 with chat and Back to chat; rematch, decline, abort on leave, settlement reuse Phase 17; contracts 133, db 16, api 166, web 540, integration 195, full E2E 138, smoke 6/6; live game state in-process because no Redis binary exists here). Proceed to Phase 19 only.',
  19: 'Done (screen 12 captured EXACT: 0 differing pixels, 0 over 16, confirmed on two consecutive captures; 40 / 54 EXACT + 7 DIFF, 7 UNVERIFIED; UI19 + P19.01-P19.05 PASS; authoritative Chess for Duo behind the Phase 17 lifecycle - pinned chess.js 1.4.0 server-side, seat 0 White, move-list state replayed from CHESS_START_FEN so repetition and history survive reconnect, checkmate/stalemate/insufficient material/threefold repetition/fifty-move rule/agreed draws/resignation, server-owned clocks with one timer per room and reconcile-before-request timeout settlement, docs/CHESS.md; approved flat ChessBoard plus lazy Three.js move layer with reduced-motion and no-WebGL fallback; /room/:id/chess screen 12 and in-room Chess stage with default Blitz 5+0, draw controls, Resign, rematch clock picker; both real adapters registered in every environment, test-only race override only via GAMES_TEST_ADAPTER=true in isolated tests; contracts 133, db 16, api 199, web 641, integration 201, full E2E 142, smoke 6/6; live clocks and game state in-process because no Redis binary exists here). Proceed to Phase 20 only.',
  20: 'Done (screens 31 and 37 EXACT: 0 differing pixels, 2160x1440; 33 DIFF sub-visible 3 px / 0 over 16 max delta 1, 34 DIFF sub-visible 2 px / 0 over 16 max delta 1, 36 DIFF sub-visible 16 px / 0 over 16 max delta 3 (EXACT on an earlier sweep) - honest DIFF, EXACT only for zero differing pixels; full report 43 / 54 EXACT + 9 DIFF + 2 UNVERIFIED; UI20 + P20.01-P20.05 PASS; one CLI-provisioned owner with encrypted TOTP secret, replay guard and hashed single-use recovery codes; dedicated 30 min hashed opaque admin session cookie; generic refusal, handle lockout and address throttle; fresh MFA for high-impact actions and reveals; CSRF on admin mutations; append-only audit without secrets; immediate HTTP/socket/queue/room enforcement; owner protection, second-owner rejection, gated deletion until Phase 22; report/feedback/appeal/penalty review workflows; contracts 133, db 25, api 199, web 661, integration 225 in 17 files (owner-admin 24), full E2E 151, smoke 6/6; throttle counters and the admin socket room in-process because no Redis binary exists here). Proceed to Phase 21 only.',
  21: 'Done (screens 32 and 35 EXACT: 0 differing pixels, 0 over 16, 2160x1565 full page and 2160x1440; full report 46 / 54 EXACT + 8 DIFF + 0 UNVERIFIED - 19 201/161, 21 2578/2540 deliberate, 26 112682/0, 27 14/0, 33 2/0, 34 2/0, 49 1841/0, 51 424/0 all sub-visible except 21; UI21 + P21.01-P21.05 PASS; docs/METRICS.md; metrics tracker + owner-only /api/admin/overview and /api/admin/analytics; 5 new tables, migration 20261222100000_phase_21_metrics, 45 tables; analytic charts, tabular drill-downs, period picker, small-group folding, cohort retention, reconciliation, rollups and prune; contracts 140, db 25, api 214, web 681, integration 238 in 18 files (phase21 13), full E2E 154 (phase21 3), smoke 6/6; rolling message rate, live presence snapshot and activity memo in-process because no Redis binary exists here; prune/rollup scheduler not wired). Proceed to Phase 22 only.',
  22: 'Done (no new screen; final registered sweep 41 EXACT + 10 DIFF + 3 SIZE, 0 UNVERIFIED; phone profiles 52 and 53 stay EXACT; UI22 + P22.01-P22.05 PASS; docs/POLICY.md LB-01..LB-13, docs/FEATURE-GATES.md, docs/DATA-RETENTION.md rewritten, docs/PERFORMANCE.md new; finalised policy copy makes 28-30 SIZE; Ludo phone overflow repaired; 19 screens x 5 widths responsive captures with 0 overflow; all gates green). Proceed to Phase 23 only.',
  23: 'Done (audit only, no new screen; all 54 screens functionally PASS and measured 38 EXACT + 13 DIFF + 3 SIZE, 0 UNVERIFIED; UI23 + P23.01-P23.05 PASS; docs/ACCEPTANCE.md and docs/LOAD.md new; D23-01 concurrent registration, D23-02 dev-dependency advisories and D23-03 room-chooser connection race fixed with regression tests; carried PARTIALs P01.05, P10.04, P11.02, P14.04, P15.01; local demo READY with documented deviations, private staging NOT READY (Redis/Docker/deploy unverified), public release BLOCKED on LB-01..LB-13 and Phase 24; all gates green; integration 244 in 19 files, E2E 176). Phase 24 not started; start it only on a new instruction.',
  24: "Done (UI24 PASS; P24.02 + P24.03 + P24.04 PASS; P24.01 + P24.05 PARTIAL - Docker/Compose/Caddy/Redis runtime and a real Render host unavailable here; post-handoff: public GitHub repository muddydedd/get-connected pushed and GitHub Actions CI green (run #10 on commit e3a0f86, then run #13 on commit 16d4b60, both all four jobs - P24.02 PASS); units 1,098 (incl. +1 api trust-proxy case from the post-handoff deploy-hardening pass), integration 244 in 19 files, smoke 6/6, release:verify 8/8, fresh-copy validation pass, backup/restore drill pass, owner MFA drill pass, production env fail-fast pass, release-bundle sweep 43 EXACT + 8 DIFF + 3 SIZE / 0 UNVERIFIED; local demo READY with deviations, private staging NOT READY until the go-live checklist in docs/DEPLOYMENT.md sections 6-7 is walked on the live deployment, public release BLOCKED on LB-01..LB-13; post-handoff owner changes: logo mark replaced with three dots, and mandatory Google student-email verification at signup - units 1,149 (db 31 in 5 files with the new seed.test.ts), integration 257 in 20 files, E2E 181 passed, 14 migrations, real Google sign-in unexecuted - see the post-handoff evidence rows below). Post-handoff Render deployment (2026-12-23): the manual Web Service get-connected (commits c8348c3, 2e3b362) built the image in Render's builder but failed at container start for lack of DATABASE_URL / REDIS_URL / APP_SECRET (the second at the docker/preflight.mjs message; docs/DEPLOYMENT.md section 3.7). The Blueprint was then applied (getconnected + getconnected-db PostgreSQL 17 + getconnected-kv Valkey 8, Singapore). Two container-only bugs stopped the first Blueprint deploys: the catalog seed exceeded Prisma 5 s transaction default (commit 1a017d3; fixed in 83f324d with SEED_TRANSACTION_OPTIONS 180 s in packages/db/src/seed.ts, guarded by packages/db/src/seed.test.ts) and docker/entrypoint.sh launched tools/start-stack.mjs instead of docker/start-stack.mjs (commit 83f324d; fixed in e3a0f86). Commit e3a0f86 went Live at https://getconnected-mee4.onrender.com - migrations applied, seed complete, [start-stack] API, web and gateway started, gateway listening on port 10000, socket redis adapter attached, api listening with liveState redis; /__gateway/health 200, /api/health/ready 200 (database ok, liveState redis ok), / 200, /signup 200. At the owner request all getconnected resources on Render were then deleted (the failing manual get-connected service, its GetConnected project, and the first Blueprint instance with web, database and Key Value), and render.yaml was applied again from GitHub as Blueprint get-connected (exs-dcln272fngtc73d4b6p0, sync exe-dcln27afngtc73d4b7n0, commit aea93a9): new getconnected (srv-dcln2lifngtc73d4ck7g), getconnected-db (dpg-dcln2c2fngtc73d4bpl0-a) and getconnected-kv (red-dcln2c2fngtc73d4bp90) in Singapore, new URL https://getconnected-mee4.onrender.com (the old getconnected-3w1p.onrender.com returns 404), deploy dep-dcln2lqfngtc73d4clf0 Live in 4m 26s. Startup cleanup commit 16d4b60 (bounded 8 s Redis live-state ping before wiring API services; gateway starts only after API and Next.js answer on loopback) deployed as dep-dclna3rncjis73b7f1p0 and went Live in 3m 42s at 07:19 UTC with api listening liveState redis, [start-stack] started, gateway listening, Your service is live and no warn/error lines from the new instance; health checks (/__gateway/health, /api/health/live, /api/health/ready with database ok and liveState redis, /, /signup, /rooms) returned 200 and CI run #13 on 16d4b60 passed all four jobs. The follow-up commit adds --disable-warning=DEP0060 to the gateway child to silence the one-line util._extend notice from http-proxy@1.18.1 (local stack test returned 200 on /, /signup and /api/health/live with empty stderr). Compose + Caddy on a Docker host remain unexecuted. All 24 phases complete; next work is owner deployment: Google OAuth client + GOOGLE_CLIENT_ID, owner provisioning + MFA on the deployed instance, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, first-run verification section 7, LB-01..LB-13 sign-off.",
}

function parsePhaseFile(name) {
  const text = readFileSync(resolve(phasesDir, name), 'utf8')
  const id = name.slice(0, 2)
  const lines = text.split(/\r?\n/)
  const title = (lines[1] ?? '').trim()
  const objective = (lines[lines.findIndex((l) => l.trim() === 'Objective') + 1] ?? '').trim()
  const prereq = (lines[lines.findIndex((l) => l.trim() === 'Prerequisites') + 1] ?? '').trim()
  const reqIdx = lines.findIndex((l) => l.trim() === 'Implementation requirements')
  const accIdx = lines.findIndex((l) => l.trim() === 'Acceptance checks')
  const requirements = []
  for (let i = reqIdx + 1; i < accIdx; i += 1) {
    const match = /^((?:P\d\d\.\d\d|UI\d\d))\s+(.*)$/.exec(lines[i] ?? '')
    if (match) requirements.push({ id: match[1], text: match[2].trim(), startsLine: i })
    else if (requirements.length && lines[i]?.trim())
      requirements[requirements.length - 1].text += ' ' + lines[i].trim()
  }
  const acceptance = []
  const visualIdx = lines.findIndex((l) => l.trim() === 'Visual check')
  for (let i = accIdx + 1; i < visualIdx; i += 1) {
    const line = (lines[i] ?? '').trim()
    if (line.startsWith('•')) acceptance.push(line.replace(/^•\s*/, ''))
    else if (acceptance.length && line) acceptance[acceptance.length - 1] += ' ' + line
  }
  const visual = (lines[visualIdx + 1] ?? '').trim()
  return { id, title, objective, prereq, requirements, acceptance, visual }
}

const files = readdirSync(phasesDir)
  .filter((f) => /^\d\d-.*\.txt$/.test(f))
  .sort()
const phases = files.map(parsePhaseFile)

// ---------- docs/REQUIREMENTS.md ----------
const reqDoc = [
  '# Requirement index (stable IDs)',
  '',
  'Extracted from the 24 phase prompts in `phases/` by `tools/gen-progress.mjs`.',
  'Each requirement keeps its stable ID (`Pnn.kk` implementation, `UInn` UI obligation).',
  'Do not renumber. Status and evidence live in `PROJECT_PROGRESS.md`.',
  '',
  `Total: ${phases.reduce((n, p) => n + p.requirements.length, 0)} requirements across ${phases.length} phases.`,
  '',
]
for (const phase of phases) {
  reqDoc.push(`## Phase ${phase.id} — ${phase.title}`, '')
  reqDoc.push(`Objective: ${phase.objective}`, '')
  for (const req of phase.requirements) reqDoc.push(`- **${req.id}** ${req.text}`)
  reqDoc.push('', '**Acceptance checks**', '')
  for (const item of phase.acceptance) reqDoc.push(`- ${item}`)
  reqDoc.push('')
}
mkdirSync(docsDir, { recursive: true })
writeFileSync(resolve(docsDir, 'REQUIREMENTS.md'), reqDoc.join('\n'))
console.log(
  `Wrote docs/REQUIREMENTS.md (${phases.length} phases, ${phases.reduce((n, p) => n + p.requirements.length, 0)} requirements)`,
)

if (process.argv.includes('--requirements-only')) process.exit(0)

// ---------- PROJECT_PROGRESS.md ----------
const lines = []
lines.push('# PROJECT_PROGRESS.md', '')
lines.push(
  'Single source of truth for phase status. Every phase starts by reading this file, `docs/BUILD.md` and `docs/CONTRACTS.md`.',
  '',
)
lines.push(
  '- Status vocabulary: **PASS** (verified by a run check recorded in Evidence), **PARTIAL** (some checks pass, a stated gap remains), **FAIL** (a check was run and failed), **UNVERIFIED** (not started / not run), **BLOCKED** (cannot proceed without an external decision or resource).',
)
lines.push(
  '- Never mark later work complete. Evidence quotes the exact command and observed result. No secrets or personal data in this file.',
  '',
)
lines.push('## Snapshot', '')
lines.push(
  `- Last updated: 2026-12-23 (post-handoff: GitHub push, CI runs, Render clean re-apply and Blueprint deploy Live at getconnected-mee4.onrender.com; catalog seed timeout, entrypoint path and startup-warning fixes)`,
)
lines.push(
  `- Current phase: **none - all 24 phases complete (Phase 24 handed off; GitHub push and CI are done - public repository muddydedd/get-connected, latest code run #13 green on commit 16d4b60; the fresh Render Blueprint service getconnected is Live at https://getconnected-mee4.onrender.com with a runtime log free of warn/error lines; next work is owner deployment: Google OAuth client + GOOGLE_CLIENT_ID, owner provisioning + MFA on the deployed instance, backups, first-run verification, LB-01..LB-13 sign-off)**`,
)
lines.push(
  `- Completed phases: 24 / 24 (Phase 01: 6 PASS / 1 PARTIAL - P01.05 Docker/Redis runtime; Phase 02: all 6 requirements PASS; Phase 03: 7 PASS - catalog coverage checks remain open in docs/DATA-COVERAGE.md; Phase 04: UI04 + P04.01-P04.05 all PASS - screens 38 and 39 EXACT; Phase 05: UI05 + P05.01-P05.05 all PASS - screens 01 and 28-30 EXACT, policy drafts flagged for review; Phase 06: UI06 + P06.01-P06.06 all PASS - screens 02 and 40-44 EXACT; Phase 07: UI07 + P07.01-P07.05 all PASS - screens 03-06 EXACT, 49 DIFF (sub-visible, 0 px over 16); Phase 08: UI08 + P08.01-P08.05 all PASS - screens 13, 15, 20, 22, 23, 24, 54 EXACT, 21 DIFF deliberate (Effects switch + label on the selected collection panel); Phase 09: UI09 + P09.01-P09.04 all PASS - screens 14, 45, 46, 47, 52, 53 EXACT, 29 / 54 EXACT + 2 DIFF; Phase 10: UI10 + P10.01-P10.03 PASS, P10.04 PARTIAL (guest blocks on in-process live state, no Redis binary; clear() wiring deferred to Phase 16) - screens 16 and 17 EXACT (31 / 54 EXACT + 2 DIFF), contracts 85, db 16, api 60, web 220, integration 128, full E2E 112, smoke 6/6; owner decisions on minimum signup age (16 provisional) and artwork public-use rights outstanding; P01.05 gap unchanged; Phase 11: UI11 + P11.01, P11.03, P11.04 PASS, P11.02 PARTIAL (Redis adapter compiles and attaches when REDIS_URL is set but is unexercised - no Redis binary - and presence runs on in-process live state) - screens 50, 39 and 01 EXACT (32 / 54 EXACT + 2 DIFF), contracts 89, db 16, api 72, web 239, integration 140, full E2E 117 through the real gateway topology, smoke 6/6; owner decisions on minimum signup age (16 provisional), policy drafts review and artwork public-use rights outstanding; Phase 12: UI12 + P12.01-P12.05 all PASS - screens 07 and 08 EXACT (34 / 54 EXACT + 2 DIFF), contracts 92, db 16, api 103, web 246, integration 150, full E2E 120, smoke 6/6; matchmaking runs on in-process live state because no Redis binary exists here; the in-room views behind /room/:id stay with Phases 13+; Phase 13: UI13 + P13.01-P13.05 all PASS - screens 25 and 48 EXACT (34 / 54 EXACT + 2 DIFF), contracts 97, db 16, api 123, web 270, integration 160, full E2E 121 (single worker), smoke 6/6; guest moderation keys on the in-process live-state adapter, Redis withLock compile-only; live chat composer and DM surface caller stay with Phases 14/16); Phase 14: UI14 + P14.01-P14.03/P14.05 PASS, P14.04 PARTIAL - screens 09 and 10 EXACT (38 / 54 EXACT + 2 DIFF, 14 UNVERIFIED), contracts 103, db 16, api 123, web 302, integration 168, full E2E 124, smoke 6/6; the room buffer, typing markers, reconnect-absence tracking and block-separation bridge run on the in-process live state because no Redis binary exists here; Phase 15: UI15 + P15.02-P15.04 PASS, P15.01 PARTIAL (Report action live on every other room participant; the DM surface and profile report entry arrive with Phase 16) - 26 DIFF sub-visible 959 px / 0 over 16 (frame-ring anti-aliasing) and 27 DIFF sub-visible 14 px / 0 over 16 on the recorded capture (frame-corner flicker, EXACT on some identical re-captures), 38 / 54 EXACT + 4 DIFF, 12 UNVERIFIED, contracts 120, db 16, api 123, web 324, integration 172, full E2E 127 (single worker), smoke 6/6; rate limits, dedupe, recent-room refs and guest browser blocks run on the in-process live-state adapter because no Redis binary exists here; Phase 16: UI16 + P16.01-P16.05 all PASS - screens 18 and 19 EXACT (40 / 54 EXACT + 4 DIFF, 10 UNVERIFIED), contracts 133, db 16, api 131, web 375, integration 183, full E2E 132, smoke 6/6; guest-block clear() wired on guest session end and sign-in, Redis absent so live state and inbox fan-out stay in-process; P15.01 PARTIAL only for the profile report entry; Phase 17: UI17 + P17.01-P17.05 all PASS - screen 51 captured, DIFF sub-visible 424 px / 0 over 16 (40 / 54 EXACT + 5 DIFF, 9 UNVERIFIED), contracts 133, db 16, api 136, web 457, integration 193, full E2E 136, smoke 6/6; shared game lifecycle over the in-process live state with the non-production test adapter, real Ludo/Chess adapters arrive in Phases 18-19; Phase 18: UI18 + P18.01-P18.05 all PASS - screen 11 captured, DIFF sub-visible 2 px / 0 over 16 (40 / 54 EXACT + 6 DIFF, 8 UNVERIFIED), contracts 133, db 16, api 166, web 540, integration 195, full E2E 138, smoke 6/6; authoritative Ludo for Duo and Squad registered in every environment over the in-process live state, test-only race override narrowed to Chess via GAMES_TEST_RACE_GAMES=chess outside production until Phase 19; Phase 19: UI19 + P19.01-P19.05 all PASS - screen 12 EXACT (40 / 54 EXACT + 7 DIFF, 7 UNVERIFIED), contracts 133, db 16, api 199, web 641, integration 201, full E2E 142, smoke 6/6; authoritative Chess for Duo with server-owned clocks and timeout settlement, both real adapters registered in every environment, test-only race override only via GAMES_TEST_ADAPTER=true in isolated tests, live clocks and state in-process because no Redis binary exists here; Phase 20: UI20 + P20.01-P20.05 all PASS - screens 31 and 37 EXACT (0 differing pixels, 2160x1440), 33 DIFF sub-visible 3 px / 0 over 16 (max delta 1), 34 DIFF sub-visible 2 px / 0 over 16 (max delta 1), 36 DIFF sub-visible 16 px / 0 over 16 (max delta 3; EXACT on an earlier sweep) - honest DIFF, EXACT only for zero differing pixels; full report 43 / 54 EXACT + 9 DIFF + 2 UNVERIFIED (32, 35 = Phase 21), 52 captured; contracts 133, db 25, api 199, web 661, integration 225 in 17 files (owner-admin 24), full E2E 151, smoke 6/6; CLI-provisioned single owner with encrypted TOTP secret, replay guard and hashed single-use recovery codes; 30 min hashed opaque admin session, generic refusal, handle lockout and address throttle, fresh MFA for high-impact actions and reveals, CSRF, append-only audit without secrets, immediate HTTP/socket/queue/room enforcement, owner protection, second-owner rejection, gated deletion until Phase 22; throttle counters and the admin socket room in-process because no Redis binary exists here; Phase 21: UI21 + P21.01-P21.05 all PASS - screens 32 and 35 EXACT (0 differing pixels, 0 over 16; 32 is 2160x1565 full page, 35 is 2160x1440), full report 46 / 54 EXACT + 8 DIFF + 0 UNVERIFIED (8 carried: 19 201/161, 21 2578/2540 deliberate, 26 112682/0, 27 14/0, 33 2/0, 34 2/0, 49 1841/0, 51 424/0), contracts 140, db 25, api 214, web 681, integration 238 in 18 files (phase21 13), full E2E 154 (phase21 3), smoke 6/6; owner-only live overview and analytics from real events with docs/METRICS.md; rolling 1 s / 60 s message rate, live presence snapshot and member-activity memo in-process because no Redis binary exists here; raw metrics older than 90 days are removed by pruneMetricEvents but no scheduler is wired; Phase 22: UI22 + P22.01-P22.05 PASS - no new screen, 43 EXACT + 8 DIFF + 3 SIZE, 0 UNVERIFIED (28-30 finalised copy SIZE; 52/53 EXACT), confirmed deletion + RETENTION_POLICY / RETENTION_SWEEP_SECONDS scheduler, finalised copy + age-pool guard + LB-01..LB-13, resolved feature-gate ledger, responsive 95/95 with 0 overflow, pause-hidden engines and adaptive Chess quality, measured in docs/PERFORMANCE.md; Phase 23: UI23 + P23.01-P23.05 PASS - audit only, no new screen; docs/ACCEPTANCE.md (119 requirements: 109 PASS / 5 PARTIAL / 0 FAIL / 5 UNVERIFIED; 24 UI obligations: 23 PASS / 1 UNVERIFIED; 54 screens: functional 54 PASS, visual 38 EXACT + 13 DIFF + 3 SIZE, 0 UNVERIFIED), docs/LOAD.md + artifacts/phase23/load.json (16 senders / 8 rooms, 192/192 acked, 0 errors, ack p50 11.66 / p95 15.61 ms, matching wave p50 76.15 / p95 82.53 ms; local single-process baseline), new tools/isolated-db.mjs, tools/measure-load.mjs, tools/acceptance-data.mjs, tools/gen-acceptance.mjs, tests/e2e/phase23-audit.spec.ts (3 tests); D23-01 registration race fixed, D23-02 overrides effect 3.22.6 + mysql2 3.27.0, D23-03 room chooser waits for the socket; contracts 143, db 25, api 224, web 699, integration 244 in 19 files, full E2E 176, smoke 6/6, audit clean; Phase 24: UI24 PASS, P24.02 + P24.03 + P24.04 PASS, P24.01 + P24.05 PARTIAL (no Docker/Redis on this machine; first Render deploy attempt 2026-12-23 on commit c8348c3 built the Dockerfile image in Render's builder but failed at container start - manually created Web Service without DATABASE_URL; post-handoff: docker/preflight.mjs + docs/DEPLOYMENT.md section 3.7 added) - Dockerfile, docker/entrypoint.sh, docker/preflight.mjs, docker/start-stack.mjs, docker/healthcheck.mjs, docker/Caddyfile, compose.release.yaml, render.yaml, .github/workflows/ci.yml, tools/generate-secrets.mjs, tools/verify-release.mjs, tools/backup.mjs, tools/restore.mjs, README.md, docs/OPERATIONS.md, docs/DEPLOYMENT.md, docs/ARCHITECTURE.md; RENDER_EXTERNAL_URL origin derivation (contracts 146) and resolveGatewayPort PORT fallback (gateway 3), units 1,098 (db 25, api 225, web 699), integration 244 in 19 files, smoke 6/6, release:verify 8/8, fresh-copy validation pass, encrypted backup/restore drill pass (45 tables / 333 rows), owner provisioning + MFA drill pass, production env fail-fast pass, release-bundle sweep 43 EXACT + 8 DIFF + 3 SIZE / 0 UNVERIFIED; docs/ACCEPTANCE.md updated: 119 requirements = 112 PASS / 7 PARTIAL / 0 FAIL / 0 UNVERIFIED (P24.02 PASS after GitHub Actions run #3 on commit 7910028, 2026-12-23, all four jobs green; remaining PARTIAL: P24.01, P24.05, P01.05, P10.04, P11.02, P14.04, P15.01), 24 UI PASS, 54 screens functional 54 PASS; local demo READY with deviations, private staging NOT READY until the first Render deploy is verified, public release BLOCKED on LB-01..LB-13; post-handoff owner changes: logo mark replaced with three dots, and mandatory Google student-email verification at signup (unit 1,148, integration 257 in 20 files, full E2E 181 passed, 14 migrations, email-domain allow-list 165 domains for 162/180 universities; real Google sign-in unexecuted - needs the owner's \`GOOGLE_CLIENT_ID\`); post-handoff deployment: public repository muddydedd/get-connected (commits b97c681, 3f5e4ca, 7910028) and GitHub Actions CI run #3 green - Linux frozen install built @embedded-postgres/linux-x64 (now in allowBuilds with every other platform package), 1,148 unit tests, 257 integration tests on PostgreSQL 17 + Redis 7 services, production build, smoke 6/6, visual harness self-test in system Chrome, release:verify 8/8 - see the post-handoff evidence rows in Phase 24)`,
)
lines.push(
  `- Verified UI screens: 43 / 54 EXACT + 8 DIFF + 3 SIZE recorded on the Phase 24 release-bundle sweep (all 54 captured, 0 UNVERIFIED; report 'artifacts/phase24/visual-report.json', logs 'artifacts/phase24/visual-retakes.log' and compare-full.log). EXACT (43): 01-10, 12-20, 22-25, 27, 31, 32, 35-37, 39-48, 50, 52-54. DIFF (8): 11 1 px / 0 over 16, 21 2578/2540 (deliberate P08.04 Effects switch on the selected collection panel), 26 959/0, 33 2/0, 34 45/0, 38 6/0, 49 1841/0, 51 424/0. SIZE (3, finalised Phase 22 policy copy, not EXACT): 28 guidelines (2160x1494 vs 2160x1454), 29 privacy (2160x1862), 30 terms (2160x1821). First pass 40 EXACT / 11 DIFF / 3 SIZE: screens 15, 18 and 20 flickered in the top icon row and returned EXACT on retake. Screen 19, EXACT on this sweep, varies with the clock ("Nm ago" fixture labels). Screens 11, 14, 26, 27 and 36 flicker between EXACT and a few anti-aliased pixels across runs (14 and 36 were EXACT on this sweep); see docs/UI-COVERAGE.md and docs/ACCEPTANCE.md. **Post-handoff owner change (logo mark):** the heart inside the pixel speech bubble was replaced by three round typing dots at the owner's request (\`apps/web/src/components/Brand.tsx\`, \`apps/web/src/app/icon.svg\`); the same 54-screen sweep re-run on the rebuilt bundle measured **2 EXACT (52, 53 mobile) + 49 DIFF + 3 SIZE, 0 UNVERIFIED** (report \`artifacts/logo-sweep/visual-report.json\`) - 38 screens differ from the reference only at the 25x14 device-px logo mark (198 px changed / 192 over 16, bbox \`[125,62 - 149,75]\`), 45 is the same 198 px with 189 over 16 (lighter Sakura accent), 21 keeps its deliberate Effects DIFF plus the mark (2776/2732), the four dialog screens behind a blurred backdrop (26, 48, 49, 51) add a sub-visible 3,376-px halo around the blurred mark (max 4/255, 0 over 16), and 33, 34, 35, 27, 38 add 1-14 sub-visible px. The Phase 24 record above stays the pre-change sweep. **Post-handoff owner feature (mandatory Google student-email verification):** signup step 3 now carries the \`GoogleVerify\` card and the Privacy/Terms copy was rewritten; re-captured from the rebuilt bundle on a clean isolated database through gateway 3100 (\`artifacts/verification-sweep/\`): **41 DIFF** (321,713 px / 166,755 over 16, ratio 0.103; same 2160x1440 - the deliberate verification card in its verified fixture state), **28 SIZE** (2160x1494; pixel-identical to the logo-sweep capture), **29 SIZE** (2160x2025; was 2160x1862 - Privacy copy adds 163 device px), **30 SIZE** (2160x1943; was 2160x1821 - Terms copy adds 122 device px); regression: 40, 42, 43, 44 pixel-identical to the logo sweep, 02 differs by 26 px / 0 over 16 (sub-visible); the other 44 screens were not re-captured, so the logo-sweep status above remains their latest measured state`,
)
lines.push(
  `- Next phase: **none - all 24 phases are complete.** Done post-handoff: the checkout is pushed to the public GitHub repository muddydedd/get-connected and GitHub Actions CI run #13 is green on commit 16d4b60; after the old getconnected resources were deleted at the owner request, the Render Blueprint was applied fresh (getconnected + getconnected-db + getconnected-kv, Singapore) and is Live at https://getconnected-mee4.onrender.com - migrations applied, seed complete, stack started with liveState redis, health checks 200, runtime log free of warn/error lines after the startup cleanup (rows 19-21). Next work is owner deployment: create the Google OAuth web client and set GOOGLE_CLIENT_ID on getconnected (section 3.6), provision the first owner and enrol MFA on the deployed instance (section 3.3, needs the External Database URL), set up backups before the free PostgreSQL 30-day expiry, add a custom domain/certificate if wanted, run the first-run verification (section 7), and close LB-01..LB-13 (docs/POLICY.md) before any public release`,
)
lines.push('## Environment of record (this machine)', '')
lines.push(
  "- OS: Windows (win32 x64). Node 26.15.1. pnpm 12.30.1 (installed globally with npm; packageManager field). No Docker, no Redis binary and no git on PATH on this machine; the GitHub push used GitHub Desktop's bundled git from a clean repo copy.",
)
lines.push(
  '- PostgreSQL: bundled PostgreSQL 19 via `pnpm local:pg` (detached `pg_ctl`, data in `.local/pg`); Compose file authored for machines with Docker.',
)
lines.push(
  '- Redis: not installed → API uses in-process live-state adapter when REDIS_URL is empty; readiness reports `driver: memory`. Production config validation requires REDIS_URL.',
)
lines.push(
  '- Browser for E2E/visual: Microsoft Edge 159.0.4402.55 (`channel: msedge`) — same version family as the reference renders.',
  '',
)
lines.push('## Phase status table', '')
lines.push('| Phase | Title | Status | Requirements (PASS/PARTIAL/FAIL/UNVERIFIED) | Resume step |')
lines.push('|---|---|---|---|---|')
for (const phase of phases) {
  const total = phase.requirements.length
  const phaseStatus = PHASE_STATUS[phase.id]
  if (phaseStatus) {
    // UI requirements are tracked in the status map even where the parser only
    // lists implementation requirements, so count from the map and clamp.
    const statuses = Object.values(phaseStatus).map((v) => v.status)
    const pass = statuses.filter((s) => s === 'PASS').length
    const partial = statuses.filter((s) => s === 'PARTIAL').length
    const fail = statuses.filter((s) => s === 'FAIL').length
    const unverified = Math.max(0, total - pass - partial - fail)
    const label =
      partial || fail ? `DONE (${partial} PARTIAL${fail ? `, ${fail} FAIL` : ''})` : 'DONE'
    lines.push(
      `| ${phase.id} | ${phase.title} | ${label} | ${pass} PASS / ${partial} PARTIAL / ${fail} FAIL / ${unverified} UNVERIFIED | ${COMPLETED[phase.id]} |`,
    )
  } else {
    lines.push(
      `| ${phase.id} | ${phase.title} | NOT STARTED | 0 / ${total} (all UNVERIFIED) | Run phase prompt ${files.find((f) => f.startsWith(phase.id))} |`,
    )
  }
}
lines.push('')
lines.push('## Deferred integrations and gates', '')
lines.push('| Gate | Owner phase | Current state |')
lines.push('|---|---|---|')
lines.push(
  '| Redis-backed live state + Socket.IO Redis adapter (ioredis) | 11 (transport) / 02 (key contracts) / 24 | Adapter implemented (`RedisLiveState`, incl. `SET NX EX` for `setIfAbsent` and `EXPIRE` for `expire`); `apps/api/src/socket.ts` attaches `@socket.io/redis-adapter` (dedicated `pub` + duplicated `sub`, closed with the engine) when `REDIS_URL` is set; transport affinity (sticky sessions or websocket-only) documented in docs/CONTRACTS.md 3.3 and docs/OPERATIONS.md; compose.release.yaml carries redis:7-alpine with a password and no persistence, render.yaml a Render Key Value. **Never exercised against a real Redis** (no Redis binary or Docker here): presence and rate-limit state run on the in-process `MemoryLiveState` and multi-process fanout is unverified (P11.02 PARTIAL, P14.04 PARTIAL, P24.01 PARTIAL). Needs a machine with Redis or Docker.',
)
lines.push(
  '| Docker / Compose / TLS proxy runtime | 24 (deployment) | Phase 24 authored Dockerfile, docker/entrypoint.sh, docker/start-stack.mjs, docker/healthcheck.mjs, docker/Caddyfile and compose.release.yaml (PostgreSQL 17 + Redis 7 + read-only app + Caddy 8443 with WebSocket upgrades); docker/start-stack.mjs ran natively against the built apps on an isolated database. **Never executed with Docker here** (no Docker binary): image build, compose up, Caddy TLS and a live Redis remain unverified (P24.01 PARTIAL, P01.05 PARTIAL). Needs a machine with Docker.',
)
lines.push(
  '| Real browser capture of all 54 reference states | owner phases 04-22, re-captured in 23 and 24 | ALL 54 captured from the rebuilt production build through the gateway topology (API 4000 + Next 3000 + gateway 3100) on an isolated database. Phase 24 sweep (six batches of nine plus retakes): **43 EXACT + 8 DIFF + 3 SIZE, 0 UNVERIFIED** (`artifacts/phase24/visual-report.json`). EXACT (43): 01-10, 12-20, 22-25, 27, 31, 32, 35-37, 39-48, 50, 52-54. DIFF: 21 appearance (deliberate: 2578 px / 2540 over 16, only the Effects switch and its label on the selected collection panel, required by UI08/P08.04); sub-visible with 0 px over 16: 11 Ludo 1 px, 26 report window 959 px, 33 user management 2 px, 34 report management 45 px, 38 404 6 px, 49 guest signup prompt 1841 px, 51 game invitation 424 px. SIZE (not EXACT - bodies changed, headings and structure unchanged): 28 guidelines (captured 2160x1494, reference 2160x1454), 29 privacy (2160x1862), 30 terms (2160x1821) after the Phase 22 finalised policy copy. First pass 40 / 11 / 3: screens 15, 18 and 20 flickered in the top icon row and came back EXACT on retake. Run-to-run flicker between EXACT and a few anti-aliased pixels: 11, 14, 26, 27, 36; 19 varies with the clock (relative fixture labels). Post-handoff owner change (heart replaced by three round typing dots in `Brand.tsx` + `icon.svg`): the full sweep re-run on the rebuilt bundle measured **2 EXACT (52, 53) + 49 DIFF + 3 SIZE, 0 UNVERIFIED** (`artifacts/logo-sweep/visual-report.json`) - 38 screens differ only at the logo mark (198 px / 192 over 16, bbox `[125,62 - 149,75]`), 45 is the same 198 px with 189 over 16 (lighter Sakura accent), 21 keeps its deliberate Effects DIFF plus the mark (2776/2732), the four dialog screens behind a blurred backdrop (26, 48, 49, 51) add a sub-visible 3,376-px halo around the blurred mark (max 4/255), and 33, 34, 35, 27, 38 add 1-14 sub-visible px. Post-handoff mandatory Google student-email verification (signup step 3 `GoogleVerify` card, rewritten Privacy/Terms copy): recapture of 41, 28, 29, 30 on the rebuilt bundle measured **41 DIFF** (321,713 px / 166,755 over 16, ratio 0.103; same 2160x1440, deliberate verification card), **28 SIZE** 2160x1494 (pixel-identical to the logo sweep), **29 SIZE** 2160x2025 (+163 device px), **30 SIZE** 2160x1943 (+122 device px) (`artifacts/verification-sweep/`); regression 40, 42, 43, 44 pixel-identical to the logo sweep, 02 differs by 26 px / 0 over 16. The other 44 screens were not re-captured. |',
)
lines.push(
  '| GitHub / remote repository and CI | 24 | Public repository github.com/muddydedd/get-connected (main): initial commit b97c681 (2026-12-23), CI fixes 3f5e4ca (`allowBuilds` now lists all eight `@embedded-postgres/*` platform packages so Linux CI/Docker installs approve the same postinstall as Windows; the integration job builds contracts, db, API and gateway before the suites that spawn `dist/server.js`) and 7910028 (static and test jobs build contracts and db before typecheck/unit tests). **GitHub Actions CI run #3 on 7910028 was the first green run**: all four jobs success on ubuntu-latest - static (Linux frozen install built `@embedded-postgres/linux-x64`, format, lint, typecheck), test (1,148 unit tests), integration (PostgreSQL 17 + Redis 7 services, migrate, seed twice, catalog + domains checks, 257 tests in 20 files), release (production build, smoke 6/6, verify:design OK, catalog + domains checks OK, test:visual:smoke HARNESS SMOKE PASS on system Google Chrome, release:verify 8/8, env contract 13 tests). P24.02 PASS. Runs #1 (ERR_PNPM_IGNORED_BUILDS) and #2 (typecheck before the workspace libraries were built) were the failures fixed. Later runs #4-#8 (the Ludo socket-window flake in run #5 fixed in the test) are green; run #9 was cancelled by the next push; run #10 on `e3a0f86` and **run #13 on `16d4b60` are green** (run #12 was superseded by the next push), with 1,149 unit tests (db 31 in 5 files, the new `seed.test.ts`), 257 integration tests in 20 files and the release job - and the fresh Render Blueprint service `getconnected` is Live at https://getconnected-mee4.onrender.com (Phase 24 rows 19-21). Playwright E2E and the 54-screen capture remain local pre-release gates.',
)
lines.push(
  '| Render Blueprint and deployed staging host | 24 | `render.yaml` (one free Docker web service + Render PostgreSQL 17 + Key Value, singapore, /__gateway/health, autoDeployTrigger commit) was applied on Render; after the old getconnected resources were deleted at the owner request it was applied fresh as Blueprint `get-connected`, and `getconnected` (with `getconnected-db` and `getconnected-kv`) is Live at https://getconnected-mee4.onrender.com on commit `16d4b60` with health checks 200, `liveState: redis` and a runtime log free of warn/error lines (Phase 24 rows 20-21). First-run verification (docs/DEPLOYMENT.md sections 4-7) remains unexecuted (P24.01/P24.05 PARTIAL; private staging NOT READY; CI is green, P24.02 PASS).',
)
lines.push(
  '| Legal copy, age eligibility, artwork rights, data coverage | 05, 06, 03, 22, 24 | Policy copy finalised against the real data flows in Phase 22 (`docs/POLICY.md`), but legal review and owner sign-off are still open: public-launch blockers **LB-01..LB-13** (guest eligibility, safeguarding, legal review, retention sign-off, limited evidence/audit records, **artwork public-use rights LB-10**, backup/erasure policy LB-08, log retention LB-09). **Minimum signup age: `SIGNUP_MIN_AGE_YEARS` default 16 is provisional; `ADULT_AGE_YEARS` is 18 and minor/adult matching pools stay separate unless the owner sets `AGE_GROUP_MIXING_APPROVED=true`.** `docs/DATA-COVERAGE.md` section 13 gaps remain out of scope. |',
)
lines.push('')

for (const phase of phases) {
  lines.push(`## Phase ${phase.id} — ${phase.title}`, '')
  lines.push(`**Objective:** ${phase.objective}`)
  lines.push(`**Prerequisites (prompt):** ${phase.prereq}`)
  lines.push(`**Depends on (project):** ${PHASE_DEPENDENCIES[phase.id]}`)
  lines.push(`**Prompt file:** \`phases/${files.find((f) => f.startsWith(phase.id))}\``)
  const phaseDone = Boolean(PHASE_STATUS[phase.id])
  lines.push(`**Visual check:** ${phase.visual}`, '')
  lines.push('| ID | Requirement | Status | Evidence / notes |')
  lines.push('|---|---|---|---|')
  for (const req of phase.requirements) {
    const shortText = req.text
    const esc = (s) => s.replace(/\|/g, '\\|')
    const state = phaseDone ? PHASE_STATUS[phase.id][req.id] : undefined
    const status = state?.status ?? 'UNVERIFIED'
    const ev = state?.evidence ?? (phaseDone ? '' : 'Not started (owner phase not run).')
    lines.push(`| ${req.id} | ${esc(shortText)} | ${status} | ${esc(ev)} |`)
  }
  // UI obligations that the phase parser lists outside "Implementation requirements".
  const listed = new Set(phase.requirements.map((req) => req.id))
  for (const [id, state] of Object.entries(PHASE_STATUS[phase.id] ?? {})) {
    if (listed.has(id)) continue
    lines.push(
      `| ${id} | UI obligation (see docs/REQUIREMENTS.md, phase ${phase.id} header) | ${state.status} | ${state.evidence.replace(/\|/g, '\\|')} |`,
    )
  }
  lines.push('')
  lines.push('**Acceptance checks**')
  for (const item of phase.acceptance) lines.push(`- [${phaseDone ? 'x' : ' '}] ${item}`)
  lines.push('')
  if (phase.id === '01') {
    lines.push('### Phase 01 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm install --frozen-lockfile` | OK: "Lockfile is up to date, resolution step is skipped"; only allow-listed build scripts run (Prisma engines, esbuild, prisma, @embedded-postgres/windows-x64). |',
    )
    lines.push(
      '| 2 | `pnpm --filter @getconnected/db exec prisma migrate deploy` (first run: `migrate dev --name phase_01_system_metadata`) | Migration `20261218162550_phase_01_system_metadata` applied to PostgreSQL 19 (`getconnected` database). |',
    )
    lines.push(
      '| 3 | `pnpm --filter @getconnected/db seed` (run twice) | `Seed complete. system_metadata rows: 2` both times (idempotent upsert). |',
    )
    lines.push(
      '| 4 | `pnpm build` | contracts, db, api, gateway `tsc` OK; Next.js 16.5.3 production build OK (`/` and `/_not-found`). |',
    )
    lines.push('| 5 | `pnpm typecheck` | All workspace packages exit 0. |')
    lines.push('| 6 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings. |')
    lines.push(
      '| 7 | `pnpm test` (unit) | contracts 9/9 PASS · api 17/17 PASS (logger redaction, memory live-state TTL/incr, health endpoints against real PostgreSQL incl. DB-down → 503 and live-state-down → 503) · web 2/2 PASS · gateway and db: no unit test files yet (pending; exit 0 with --passWithNoTests; gateway is covered by the integration suite). |',
    )
    lines.push(
      '| 8 | `pnpm test:integration` | 6/6 PASS — built API + gateway + stub web through one origin: /api proxy (live, ready, 404 envelope with request id), web routing, gateway health, Socket.IO WebSocket upgrade + `transport:ping` ack through the gateway. |',
    )
    lines.push(
      '| 9 | `pnpm test:e2e` | 3/3 PASS (Playwright 1.66.1, Edge 159): home renders `getconnected`, unknown route 404 page, security headers. |',
    )
    lines.push(
      '| 10 | `pnpm verify:design` | PASS — 54 manifest entries, 54 PNG/HTML pairs, PNG sizes equal `pngPixels`, 14 assets referenced & present, 8 licence notices. |',
    )
    lines.push(
      '| 11 | `pnpm test:visual:smoke` | HARNESS SMOKE PASS — real server capture `artifacts/tmp/harness-smoke/01-landing-page.png` 2160×1440, comparator DIFF (expected), capture-report scenario `unregistered`. |',
    )
    lines.push(
      '| 12 | `node tools/smoke.mjs` | 6/6 PASS — built gateway+API+web on one origin: live, ready (HTTP 200, db ok, driver memory), web home, gateway health, error envelope, unknown web route 404. |',
    )
    lines.push(
      '| 13 | Env validation unit tests (`packages/contracts/src/env.test.ts`) | Invalid DATABASE_URL / short APP_SECRET / bad port / bad LOG_LEVEL rejected with value-free messages; production requires Redis, https origin and non-example secrets. |',
    )
    lines.push(
      '| 14 | `pnpm start` (built apps on default ports) then requests via `http://localhost:8080` | `/api/health/live` 200 `{status:"ok",service:"api"}` · `/api/health/ready` 200 `{status:"ready",database.ok:true,liveState:{ok:true,driver:"memory"}}` · `/__gateway/health` 200 ok (api + web ok) · `/` 200, `<title>getconnected — Meet beyond your campus.</title>`, `<h1>getconnected</h1>`, headers nosniff / DENY / strict-origin-when-cross-origin / permissions-policy, no x-powered-by · `/api/nope` 404 error envelope with requestId · `/missing-page-xyz` 404. |',
    )
    lines.push(
      '| 15 | Invalid environment, live: `apps/api` started with `GATEWAY_PORT=not-a-port` and a short `APP_SECRET` | Process exits at startup with `EnvValidationError: Invalid environment configuration: GATEWAY_PORT: Invalid input: expected number, received NaN; APP_SECRET: must be at least 32 characters` — field paths and rules only, the secret value is not echoed. |',
    )
    lines.push(
      '| 16 | Dependency failure, live: `apps/api` on :4100 with `DATABASE_URL` pointing at closed port 5999 | `/api/health/live` still 200 `ok`; `/api/health/ready` 503 `not_ready` with `database:{ok:false,reason:"database unreachable"}` and no host/credential details. |',
    )
    lines.push('')
    lines.push('### Phase 01 changed paths', '')
    lines.push(
      '- Root: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc.json`, `.prettierignore`, `.editorconfig`, `.gitignore`, `.dockerignore`, `.env.example`, `.node-version`, `compose.yaml`, `README.md`',
    )
    lines.push('- Apps: `apps/api/**`, `apps/gateway/**`, `apps/web/**`')
    lines.push(
      '- Packages: `packages/contracts/**`, `packages/db/**` (incl. `prisma/schema.prisma`, `prisma/migrations/20261218162550_phase_01_system_metadata/`, `prisma/seed.ts`)',
    )
    lines.push(
      '- Tests/tools: `tests/integration/**`, `tests/e2e/**`, `tests/visual/**`, `tools/local-pg.mjs`, `tools/local-pg-lib.mjs`, `tools/smoke.mjs`, `tools/verify-design-kit.mjs`, `tools/gen-ui-coverage.mjs`, `tools/gen-progress.mjs`',
    )
    lines.push(
      '- Docs: `docs/BUILD.md`, `docs/CONTRACTS.md`, `docs/UI-COVERAGE.md`, `docs/REQUIREMENTS.md`, `docs/KIT-README.md`, `PROJECT_PROGRESS.md`',
    )
    lines.push(
      '- Created locally and git-ignored: `.env`, `.local/` (PostgreSQL data + log), `artifacts/tmp/harness-smoke/`',
    )
    lines.push('', '### Phase 01 unresolved decisions / risks', '')
    lines.push(
      '- Docker Compose + Redis runtime checks remain unexecuted on this machine (no Docker/Redis). Reproduce on a Docker host before deployment phases.',
    )
    lines.push(
      '- `embedded-postgres` is a 19.0.0-beta package used only by the development helper `tools/local-pg-lib.mjs`; it is not a production dependency. Docker Compose (postgres:17-alpine) remains the prescribed local service path.',
    )
    lines.push(
      '- Project is not a git repository yet; initialize and commit the Phase 01 checkpoint when git is available.',
    )
    lines.push('', '### Phase 01 resume step', '')
    lines.push(
      'Phase 01 is complete for the code scope. Do not repeat it. Start **Phase 02** with `phases/02-data-model-migrations-and-trust-boundaries.txt`.',
      '',
    )
  }
  if (phase.id === '02') {
    lines.push('### Phase 02 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/db exec prisma migrate deploy` (dev DB `getconnected`) | Migration `20261218230000_phase_02_domain_model` applied after Phase 01 migration; `prisma migrate status`: "2 migrations found … Database schema is up to date!" |',
    )
    lines.push(
      '| 2 | `pnpm db:seed` twice | `Seed complete. system_metadata rows: 2` / `app_name = getconnected`, `schema_baseline = phase-02` both times. |',
    )
    lines.push(
      '| 3 | `pnpm --filter @getconnected/contracts build && pnpm --filter @getconnected/db build` | `tsc` exit 0 for both packages (before the test suite). |',
    )
    lines.push(
      '| 4 | `pnpm install --frozen-lockfile` | "Lockfile is up to date, resolution step is skipped" — OK. |',
    )
    lines.push(
      '| 5 | `pnpm build` | contracts → db → api → gateway `tsc` OK; Next.js 16.5.3 production build OK (`/`, `/_not-found`). |',
    )
    lines.push('| 6 | `pnpm typecheck` | All 5 workspace packages exit 0 (TypeScript 6.0.3). |')
    lines.push('| 7 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings. |')
    lines.push('| 8 | `pnpm format:check` | "All matched files use Prettier code style!" |')
    lines.push(
      '| 9 | `pnpm test` (unit) | contracts 25/25 PASS (appearance, avatar, DTO redaction, pagination, live keys, pair keys, env) · api 23/23 PASS (adds db-errors mapping incl. Prisma 7 P2010/P2039 adapter shapes; live-state `setIfAbsent`, `expire`, independent guest session/penalty/presence clocks) · web 2/2 PASS · db and gateway: no unit test files (exit 0, covered by integration). |',
    )
    lines.push(
      '| 10 | `pnpm test:integration` (run 3 times) | **29/29 PASS** on the final two consecutive runs — stack.test.ts existing checks plus data-model.test.ts (23 new tests) against a throw-away database created, migrated from empty, seeded twice and dropped by the suite. One earlier run exposed a test-side ordering tie (two messages written in the same millisecond share `created_at`); the assertions now compare against the deterministic `(created_at DESC, id DESC)` keyset order and fixtures use distinct timestamps. |',
    )
    lines.push(
      '| 11 | `pnpm test:e2e` | 3/3 passed (Playwright 1.66.1, Edge 159): home renders `getconnected`, unknown route 404 page, security headers. |',
    )
    lines.push(
      '| 12 | `node tools/smoke.mjs` | 6/6 checks passed — built gateway+API+web on one origin: live, ready (HTTP 200 driver=memory db=true live=true), web home, gateway health, error envelope, unknown web route 404. |',
    )
    lines.push(
      '| 13 | `pnpm verify:design` | PASS — 54 manifest entries, PNG/HTML pairs, assets and licences verified; `problems: []`. |',
    )
    lines.push(
      '| 14 | `pnpm start` then requests via `http://localhost:8080` | `/api/health/ready` 200 `{"status":"ready",…"database":{"ok":true,"latencyMs":59},"liveState":{"ok":true,"driver":"memory"}}` · `/api/health/live` 200 · `/__gateway/health` 200 (api + web ok) · `/` 200 · `/api/does-not-exist` 404 error envelope. Stack stopped afterwards; PostgreSQL left running. |',
    )
    lines.push(
      '| 15 | Fresh-database checks (inside data-model.test.ts, real `prisma migrate deploy` + seed CLI on an empty database) | 2 migrations recorded as finished in `_prisma_migrations`; 32 base tables (`_prisma_migrations` + `system_metadata` + 30 domain tables); re-running `migrate deploy` and `migrate status` exit 0; seed CLI twice → identical 2 rows; library `runSeed` idempotent; `ANALYZE` + `EXPLAIN` on 1,500 fixture users shows `users_nickname_lookup_idx` for the nickname lookup and an index on `tag`. |',
    )
    lines.push('')
    lines.push('### Phase 02 changed paths', '')
    lines.push(
      '- Database: `packages/db/prisma/schema.prisma` (rewritten, 30 domain models + enums), `packages/db/prisma/migrations/20261218230000_phase_02_domain_model/migration.sql`, `packages/db/prisma/seed.ts` (CLI wrapper), `packages/db/src/seed.ts` (`runSeed`)',
    )
    lines.push(
      '- Database package: `packages/db/src/errors.ts` (`DbError`, `classifyDatabaseError`, `rethrowDatabaseError`, `isUniqueViolation`), `packages/db/src/repositories/{accounts,social,messaging,safety,games,admin}.ts`, `packages/db/src/index.ts` (exports)',
    )
    lines.push(
      '- Contracts: `packages/contracts/src/{appearance,avatar,pagination,dto,live-keys,social}.ts` (new), `errors.ts` (`BAD_GATEWAY`), `index.ts`, `contracts.test.ts` (25 tests)',
    )
    lines.push(
      '- API: `apps/api/src/live-state.ts` (`setIfAbsent`, `expire` on both drivers), `apps/api/src/db-errors.ts` (new), `apps/api/src/app.ts` (integrity-error mapping in the central handler), `apps/api/src/live-state.test.ts`, `apps/api/src/db-errors.test.ts`',
    )
    lines.push(
      '- Tests: `tests/integration/helpers/test-db.ts`, `tests/integration/data-model.test.ts`; root `package.json` adds devDependency `@getconnected/db`; lockfile refreshed; TypeScript 6.0.3 (was 5.9.3), `globals` 17.15.0, `@types/pg` 8.23.1',
    )
    lines.push(
      '- Docs/tools: `docs/ER-DIAGRAM.md` (new), `docs/DATA-RETENTION.md` (new), `docs/CONTRACTS.md` (§2 error mapping/pagination, §4 schema/repositories/test resources, §5 live state + key lifecycle, §6 formats, §7 projections, §8 log), `docs/BUILD.md` (tree, ownership, decisions A11–A13, deviations, commands), `tools/gen-progress.mjs`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`',
    )
    lines.push('')
    lines.push('### Phase 02 unresolved decisions / risks', '')
    lines.push(
      '- Redis is still not installed on this machine: `RedisLiveState.setIfAbsent` (`SET … EX … NX`) and `expire` are implemented and type-checked but were only exercised through `MemoryLiveState` with fake timers. Verify against a real Redis on a Docker-capable host (P01.05 remains PARTIAL).',
    )
    lines.push(
      '- Retention durations marked PROPOSED in `docs/DATA-RETENTION.md` need owner approval; no purge/cleanup job exists yet (owned by phases 20/24).',
    )
    lines.push(
      '- `analytics_buckets.day` is documented as the Asia/Dhaka calendar-day label of the UTC event window; the Dhaka day computation itself belongs to the analytics phase (21).',
    )
    lines.push(
      '- Live-state keys for guest penalties, queues, rooms, games and invitations are registry + TTL contracts only; runtime use, access checks and multi-key Lua transitions belong to phases 07 and 11–19.',
    )
    lines.push(
      '- Project is still not a git repository; commit the Phase 02 checkpoint when git is available. TS 7.1.2 and Prisma 8.0.0-rc were not adopted (peer range / pre-release).',
    )
    lines.push('', '### Phase 02 resume step', '')
    lines.push(
      'Phase 02 is complete. Do not repeat it. Start **Phase 03** with `phases/03-bangladesh-universities-majors-and-interests.txt` (catalog seed for universities, departments/majors, interests and hobbies using the `slug` natural keys already defined in the schema; read-only search endpoints; `docs/DATA-COVERAGE.md`). Ensure PostgreSQL is running (`node tools/local-pg.mjs status`) first.',
      '',
    )
  }
  if (phase.id === '03') {
    lines.push('### Phase 03 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `node tools/catalog-import.mjs` (live fetch of the 4 official sources) then `pnpm catalog:import --offline` | 180 = 61 public + 116 private + 3 international UGC rows → 180 manifest entries (active 180, inactive 0); verified short names 24, derived 156; city 72; website 163; Bangla name 1; 28 duplicate-short-name groups. `pnpm catalog:check` → "OK: manifest matches the saved sources (no drift)." |',
    )
    lines.push(
      '| 2 | `pnpm --filter @getconnected/db migrate` (dev DB `getconnected`) | Applied `20261219000000_phase_03_catalog` and `20261219000100_phase_03_unicode_major_slugs` after the two Phase 01/02 migrations: "All migrations have been successfully applied." (4 migrations total, no reset). |',
    )
    lines.push(
      '| 3 | `pnpm db:seed` twice | `Catalog: universities 180, majors 87, interests 37, hobbies 14`; `Seed complete. system_metadata rows: 2` — idempotent upserts by natural key. |',
    )
    lines.push(
      '| 4 | `pnpm catalog:coverage` + `node tools/catalog-coverage.mjs --check` | Wrote `docs/DATA-COVERAGE.md` (180 universities, 87 majors, 37 interests, 14 hobbies; 156 derived short names, 108 without location, 117 unmatched portal rows); check: "OK: docs/DATA-COVERAGE.md matches the manifest." |',
    )
    lines.push(
      '| 5 | `pnpm build` | contracts → db → api → gateway `tsc` OK; Next.js 16.5.3 production build OK (`/`, `/_not-found` — Phase 03 adds no page). |',
    )
    lines.push('| 6 | `pnpm typecheck` | All 5 workspace packages exit 0 (TypeScript 6.0.3). |')
    lines.push('| 7 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings. |')
    lines.push(
      '| 8 | `pnpm format:check` | "All matched files use Prettier code style!" (saved raw source snapshots and the generated manifest are in `.prettierignore`). |',
    )
    lines.push(
      '| 9 | `pnpm test` (unit) | contracts **36/36** PASS in 3 files (adds `catalog.test.ts`: 11 normaliser/query/request/custom-major tests) · api 23/23 PASS (4 files) · web 2/2 PASS · db and gateway: no unit test files (exit 0, covered by integration). |',
    )
    lines.push(
      '| 10 | `pnpm test:integration` | **58/58 PASS in 3 files** — `stack.test.ts` (6) + `data-model.test.ts` (23, now expecting 4 migrations, 34 public tables incl. `_prisma_migrations`, `schema_baseline=phase-03`) + `catalog.test.ts` (29: manifest/sources/totals, repeatable no-drift rebuild, rename keeps slug + alias, inactive/reactivate, duplicate short names, seeded counts + ten regression institutions + Bangla name, profile survives rename/inactive, NSU/DIU/longest-name/Bangla NFC+NFD search, cursor over all 180 in 4 pages of 50 + default 20, detail 200/400/404, majors CSE case-equivalence/Bangla alias/no invented matches/full 87 in 2 pages/9 categories/custom majors + validation, interests 37 + first 12 + paging + category/alias, hobbies 14 + case-equivalent tags + `anime` → #WatchingAnime, POST request 201 PENDING + never in catalog + 400s + no approve route (404), router 404/400). Run on a throw-away database created, migrated from empty, seeded twice and dropped by the suite. |',
    )
    lines.push(
      '| 11 | `pnpm test:e2e` | 3/3 passed (Playwright 1.66.1, Edge 159): foundation page, unknown route 404, security headers. |',
    )
    lines.push(
      '| 12 | `node tools/smoke.mjs` | 6/6 checks passed — built gateway+API+web on one origin: live, ready (driver=memory db=true live=true), web home, gateway health, error envelope, unknown web route 404. |',
    )
    lines.push(
      '| 13 | `pnpm verify:design` | "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified." |',
    )
    lines.push(
      '| 14 | Visual capture/compare | Not run: Phase 03 owns no screen. Rows 20, 40, 41, 42 remain PENDING for owner phases 08/06 (recorded in `docs/UI-COVERAGE.md` → Phase 03 status). |',
    )
    lines.push(
      '| 15 | `pnpm install --frozen-lockfile` | Lockfile in sync (no dependency changes in Phase 03). |',
    )
    lines.push('')
    lines.push('### Phase 03 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/catalog.ts` (new: normalisers, query/page/option/request schemas), `packages/contracts/src/catalog.test.ts` (new, 11 tests), `packages/contracts/src/index.ts` (barrel exports)',
    )
    lines.push(
      '- Database schema: `packages/db/prisma/schema.prisma` (`UniversityRequestStatus` enum; `UniversityRequest` + `Subject` models; `University.nameBn/aliases/website/searchText`; `Interest.aliases/searchText`), `packages/db/prisma/migrations/20261219000000_phase_03_catalog/migration.sql`, `packages/db/prisma/migrations/20261219000100_phase_03_unicode_major_slugs/migration.sql`',
    )
    lines.push(
      '- Catalog data + importer: `packages/db/catalog/universities.json` (generated manifest), `curated.json`, `majors.json`, `interests.json`, `hobbies.json`, `sources/{ugc-public-universities.json,ugc-private-universities.json,ugc-international-universities.json,ict-studyinbd.html}`; `tools/catalog-import.mjs`, `tools/catalog-coverage.mjs`; root `package.json` scripts `catalog:import`, `catalog:check`, `catalog:coverage`',
    )
    lines.push(
      '- Database package: `packages/db/src/repositories/catalog.ts` (new), `packages/db/src/seed.ts` (`seedCatalog`, baseline `phase-03`), `packages/db/src/index.ts`, `packages/db/prisma/seed.ts` (CLI output), `packages/db/package.json` (`files` includes `catalog`)',
    )
    lines.push(
      '- API: `apps/api/src/routes/catalog.ts` (new), `apps/api/src/app.ts` (mounts `/api/catalog` before the 404 fallback)',
    )
    lines.push(
      '- Tests: `tests/integration/catalog.test.ts` (new, 29 tests), `tests/integration/data-model.test.ts` (4 migrations, 34 tables, `schema_baseline` phase-03, fixture-only interest/hobby slugs)',
    )
    lines.push(
      '- Docs/config: `docs/DATA-COVERAGE.md` (new, generated), `docs/CONTRACTS.md` (§4 migrations/seed/tables/repositories, §8 catalog contracts + endpoints + commands, change log), `docs/ER-DIAGRAM.md` (33 tables, Phase 03 section), `docs/BUILD.md` (tree, ownership, tables, commands), `docs/UI-COVERAGE.md` (Phase 03 status, change log), `.prettierignore`, `tools/gen-progress.mjs`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`',
    )
    lines.push('')
    lines.push('### Phase 03 unresolved decisions / risks', '')
    lines.push(
      '- Coverage is partial where official sources are silent and is reported as OPEN in `docs/DATA-COVERAGE.md` §13: verified short names for 156 derived institutions, district for 108, websites for 17, Bangla names for 179 and Bangla aliases for most, and institution-specific major offerings (none imported — the subject catalog is generic by design).',
    )
    lines.push(
      '- 117 rows of the ICT portal (medical/dental colleges and name variants) are not imported as universities because the UGC university directory does not list them; a regulator list for medical/dental institutions would be a new, separately cited source.',
    )
    lines.push(
      '- Derived short names use initials from the official name and are flagged `shortNameStatus: "derived"`; they must never be presented as verified abbreviations. Some manifest slugs are truncated to 64 characters (stable IDs, not display text).',
    )
    lines.push(
      '- Custom majors are exposed through `catalogRepository.createCustomMajor` only (no HTTP route in Phase 03); the signup flow (Phase 06) is expected to call it.',
    )
    lines.push(
      '- The importer fetched live sources once on 2026-12-18; `pnpm catalog:check` proves no drift from the saved snapshots, but a live re-fetch is not part of the automated checks (network-dependent).',
    )
    lines.push(
      '- Docker/Redis still unavailable on this machine (P01.05 PARTIAL); project is still not a git repository.',
    )
    lines.push('', '### Phase 03 resume step', '')
    lines.push(
      'Phase 03 is complete for the code scope; open coverage checks live in `docs/DATA-COVERAGE.md`. Do not repeat it. Start **Phase 04** with `phases/04-minimal-retro-components-and-four-themes.txt` (typed component library, fonts, four themes, shells, `/missing` 404 and offline/error states; capture screens 38 and 39 at 1440×960 DPR 1.5, compare with `node design/qa/compare.cjs artifacts/actual 38 39`, log in `docs/UI-COVERAGE.md`). Ensure PostgreSQL is running (`node tools/local-pg.mjs status`) only when a check needs it.',
      '',
    )
  }
  if (phase.id === '04') {
    lines.push('### Phase 04 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/web build` | Next.js 16.5.3 production build OK. Routes: `/`, `/_not-found`, `/icon.svg`, `/lab`, `/lab/shells/[variant]` (dynamic), `/offline`. `next start -p 3100 -H 127.0.0.1` serves the build for E2E and captures. |',
    )
    lines.push('| 2 | `pnpm format:check` | "All matched files use Prettier code style!" |')
    lines.push('| 3 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | All 5 workspace packages exit 0 (TypeScript 6.0.3, strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts 36/36 PASS in 3 files · api 23/23 PASS in 4 files · web **51/51 PASS in 5 files** (2.3s): `lib/preferences.test.ts`, `stores/appearance.test.ts` (theme/motion/account-sync precedence), new `components/theme/ThemeSwitcher.test.tsx` (9: keyboard open/arrow select/Escape/outside pointer/focus return), new `components/ui/ui.test.tsx` (20: Button/IconButton, Tag/Badge/Avatar/AvatarStack, Switch/ToggleRow, Tabs, Combobox incl. Bangla + long text, Dialog/Drawer, Toaster). db and gateway: no unit test files (exit 0, covered by integration). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` | 3 files, **58/58 PASS** (11.6s) against a throw-away PostgreSQL database (stack 6, data-model 23, catalog 29 — unchanged by Phase 04 and still green). |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, server on 127.0.0.1:3100) | **31 passed (7.1–7.5s)**: `foundation.spec.ts` 3/3 (home h1 `getconnected`, title, description; unknown route 404; security headers) + `phase04-design-system.spec.ts` **28/28**: four themes applied before first paint, correct computed tokens and survival across reload; default and unknown-theme fallback; keyboard switcher flow with persistence and focus return; pointer-outside close; 404 status/copy/home link; `/offline` Try again; offline boundary swaps and restores; `/lab` 404 in production; 200% zoom (720×480) for `/`, `/missing`, `/offline`; 320px shrink of headings/404 code; 320px header controls ≥44px; reduced motion on/off; 44px touch targets on `/` and status help links at 390px, theme menu rows; WCAG AA contrast for all four themes; guest privacy (only `gc.theme`/`gc.motion` in localStorage, empty sessionStorage and cookies). |',
    )
    lines.push(
      '| 8 | `node tools/smoke.mjs` | 6/6 checks passed — built gateway+API+web on one origin: live, ready (driver=memory db=true live=true), web home, gateway health, error envelope, unknown web route 404. |',
    )
    lines.push(
      '| 9 | `pnpm verify:design` | "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified." (`design/` untouched.) |',
    )
    lines.push(
      '| 10 | `pnpm catalog:check` + `node tools/catalog-coverage.mjs --check` | "Reconcile: added 0, renamed 0, removed 0" / manifest matches saved sources (no drift); coverage report matches the manifest (unchanged by Phase 04). |',
    )
    lines.push(
      '| 11 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 38 39 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 38 39` | **38 EXACT 0 changed pixels, 2160×1449; 39 EXACT 0 changed pixels, 2160×1449** (`artifacts/actual/comparison/report.json`). Repeated 3× after the final rebuild: all six captures EXACT. Earlier in the phase the compare surfaced an Edge cold-process glyph-rasterisation spread on the 404 (same spread reproduced from `design/html/38-custom-404.html` in a fresh Edge: 133/7/6/1/0 px across fresh contexts); fixed by `warmTextRaster(page, ctx, rounds = 6)` as the scenario 38 `prepare` — page DOM/CSS untouched. |',
    )
    lines.push(
      '| 12 | `/offline` and `/missing` console/network probe (Playwright `response`/`console` listeners) | `/` and `/offline` load with no failed requests and no console errors; `/missing` makes only its own 404 document request (favicon now provided by `app/icon.svg`). |',
    )
    lines.push('')
    lines.push('### Phase 04 changed paths', '')
    lines.push(
      '- Styles: `apps/web/src/styles/{fonts,tokens,base,components}.css` (new), `apps/web/src/app/globals.css` (imports the four layers)',
    )
    lines.push(
      '- Fonts/assets: `apps/web/public/fonts/{jersey-10-latin-400-normal,dm-sans-latin-wght-normal,ibm-plex-mono-latin-400-normal,silkscreen-latin-400-normal}.woff2`, `apps/web/public/fonts/licenses/{jersey-10,dm-sans,ibm-plex-mono,silkscreen,Pixelarticons}.txt`, `apps/web/src/app/icon.svg`',
    )
    lines.push(
      '- Lib/stores: `apps/web/src/lib/{cn,preferences,boot-script,navigation,brand}.ts`, `apps/web/src/stores/{appearance,toast}.ts`, `apps/web/src/lib/preferences.test.ts`, `apps/web/src/stores/appearance.test.ts`',
    )
    lines.push(
      '- Components: `apps/web/src/components/{PixelIcon,Brand}.tsx`, `apps/web/src/components/ui/*` (Button, IconButton, Tag, Avatar, Switch, Skeleton, EmptyState, Field, Combobox, Tabs, use-modal-dialog, Dialog, Drawer, Toast, index, `ui.test.tsx`), `apps/web/src/components/theme/*` (ThemeBootScript, ThemeProvider, ThemeSwitcher, `ThemeSwitcher.test.tsx`), `apps/web/src/components/shell/*` (Header, PublicShell, MemberShell, GameShell, ProfileShell, AdminShell, SettingsShell, RailNav, MobileNav), `apps/web/src/components/status/*` (StatusScreen, NotFoundScreen, OfflineScreen, ConnectionScreen, OfflineBoundary, use-online-status)',
    )
    lines.push(
      '- Routes: `apps/web/src/app/layout.tsx` (font preloads, ThemeBootScript, ThemeProvider > OfflineBoundary, Toaster), `apps/web/src/app/page.tsx`, `not-found.tsx`, `error.tsx`, `global-error.tsx`, `offline/page.tsx`, development-only gallery `lab/page.tsx`, `lab/DevGallery.tsx`, `lab/shells/[variant]/page.tsx`; `apps/web/vitest.config.ts`; `apps/web/package.json` + lockfile (`zustand@5.1.0`; dev `jsdom@31.3.0`, `@testing-library/react@16.3.3`, `@testing-library/user-event@14.6.15`)',
    )
    lines.push(
      '- Tests/visual: `tests/e2e/phase04-design-system.spec.ts` (new, 28 tests), `tests/visual/scenarios.mjs` (scenarios 38 and 39 registered `ready`, `warmTextRaster` prepare for 38)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (§9 client appearance/theme/shell contract, §10 change log), `docs/UI-COVERAGE.md` (Phase 04 status, rows 38 and 39 EXACT, change log), `tools/gen-progress.mjs`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`',
    )
    lines.push('')
    lines.push('### Phase 04 unresolved decisions / risks', '')
    lines.push(
      '- **Renderer warm-up on 38 (EXACT):** a cold Edge process can rasterise the Jersey 10 "404" glyph edges 1/255 off in one channel (1–133 px depending on context; the untouched reference HTML shows the same spread in a fresh browser). The `\'38\'` scenario warms the text raster cache with six throwaway contexts before the measured capture; without that, 38 must not be reported EXACT. Captures 38/39 were verified EXACT 3× on a warm browser after the final rebuild. Re-verify after any shared-CSS change.',
    )
    lines.push(
      '- **Account theme sync is only a client hook** (`registerAccountThemeSync`/`setAccountTheme`): Phase 08 must register the API write for `settings.theme` and keep signed-in preference over device preference; Phase 07 should call `setAccountTheme(null)` on sign-out (docs/CONTRACTS.md §9).',
    )
    lines.push(
      '- **Reconnect is deferred to Phase 11:** `ConnectionScreen` (screen 50) and `OfflineScreen` accept `onReconnect`/`onRetry`; until Phase 11 the offline screen retry reloads when connected. Screens 49 (guest sign-up prompt, built as `Dialog`) and 50 are not captured here — owner phases 07 and 11.',
    )
    lines.push(
      '- **Route-change focus/scroll restoration** was not added as a global shell behaviour; phases that build multi-page flows should add it per layout (or here later) and test it.',
    )
    lines.push(
      "- **`.badge--muted` on Pure Light** uses `var(--box)` (4.83:1) instead of the reference `var(--soft)` (4.49:1) to meet WCAG AA. No reference capture uses the badge; revisit if an owner phase's reference shows the original value.",
    )
    lines.push(
      '- **No WebGL materials exist yet:** the theme contract is that future materials read CSS custom properties; verify in the phase that adds profile effects.',
    )
    lines.push(
      '- **Public footer is interim** (Phase 04 shell): Phase 05 replaces it with the reference 01 footer (online count, How it works, Games, Guidelines, Feedback). `IMPLEMENTED_ROUTES` in `src/lib/navigation.ts` must gain each route as its phase builds it so prefetch stays quiet.',
    )
    lines.push(
      '- Fonts are the bundled latin subsets (Jersey 10, DM Sans, IBM Plex Mono, Silkscreen) with their licences; Bangla text falls back to locally installed Noto Sans Bengali / system Bengali fonts, not a self-hosted Bengali webfont.',
    )
    lines.push(
      '- Docker/Redis still unavailable on this machine (P01.05 PARTIAL); project is still not a git repository (no commits). Catalog coverage gaps in docs/DATA-COVERAGE.md §13 are unchanged.',
    )
    lines.push('', '### Phase 04 resume step', '')
    lines.push(
      'Phase 04 is complete (UI04 + P04.01–P04.05 PASS; screens 38 and 39 EXACT). Do not repeat it. Start **Phase 05** with `phases/05-single-screen-homepage-and-public-pages.txt`: build the single-screen homepage (screen 01) with the exact 92px header, centered 770px hero, arrow, copy, 98px footer with online count and How it works / Games / Guidelines / Feedback, secondary accessible views, and policy drafts 28–30. Register `/` in `IMPLEMENTED_ROUTES`, add the 01 scenario in `tests/visual/scenarios.mjs`, capture and compare `01` (include `warmTextRaster`-style warm-up if cold-raster variance appears), and log it in `docs/UI-COVERAGE.md`. A server for captures: build with `pnpm --filter @getconnected/web build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` (restart it after every rebuild).',
      '',
    )
  }
  if (phase.id === '05') {
    lines.push('### Phase 05 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/web build` | Next.js 16.5.3 production build OK. Static routes: `/`, `/guidelines`, `/privacy`, `/terms`, `/safety`, `/offline`, `/_not-found`, `/icon.svg`, `/lab`; dynamic `/lab/shells/[variant]`. `next start -p 3100 -H 127.0.0.1` serves it for E2E and captures (restarted after every rebuild). |',
    )
    lines.push('| 2 | `pnpm format:check` | "All matched files use Prettier code style!" |')
    lines.push(
      '| 3 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings (fixed: unused import in PublicFooter, `window` global in `tests/visual/scenarios.mjs`). |',
    )
    lines.push(
      '| 4 | `pnpm typecheck` | All workspace packages exit 0 (TypeScript 6.0.3, strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts 36/36 · api 23/23 · web **97/97 PASS in 11 files** (2.3s): new `lib/public-links.test.ts` (9), `lib/public-content.test.ts` (9), `components/public/public.test.tsx` (12), `HeroMotif.test.tsx` (8), `hero-liquid.budget.test.ts` (3), `components/shell/AmbientLayer.test.tsx` (4); existing `ThemeSwitcher`, `ui`, `brand`, `preferences`, `appearance` suites still green. |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` | 3 files, 58/58 PASS against a throw-away PostgreSQL database (unchanged by Phase 05 - no API/schema/socket change). |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, server on 127.0.0.1:3100) | **57 passed (13.7s)**: `foundation.spec.ts` 3/3, `phase04-design-system.spec.ts` 28/28, new `phase05-public-pages.spec.ts` 26/26 (one-viewport desktop with 92/770/98 heights; header/footer order; QA-fixture count; staged notices stay on `/` and return focus; How it works / Games / Guidelines dialogs with tabs, keyboard and legal links; 28–30 single-column + back navigation; legal strip focus reveal; /safety inline links; 360px no horizontal clipping on all five public pages; rest static motif with no canvas/Three.js chunk/ambient layer; lazy liquid layer on interaction bound to the 295×192 plate with pixel-ratio cap; WebGL blocked; reduced motion; Data Saver; visibility pause; teardown on navigation; theme change while live; skip link, full tab order). |',
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 01 28 29 30 39 --out artifacts/actual` + `node tests/visual/capture.mjs 38 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 01 28 29 30 38 39` | **01 EXACT 0 px (2160×1440); 28 EXACT 0 px; 29 EXACT 0 px; 30 EXACT 0 px (2160×1454); 38 EXACT 0 px; 39 EXACT 0 px (2160×1449)** - re-run after the final rebuild and the dialog portal change. (`38` is captured alone because a cold Edge process adds a handful of delta-1 px when it runs first in a batch; see Phase 04.) |',
    )
    lines.push(
      '| 9 | First-load measurements (headless Edge against `next start`, 1440×960) | `/`: 18 requests, 9 JS files **191 KB encoded / 633 KB decoded** total first-load JS (largest chunk 229 KB decoded), CSS 8 KB encoded (one stylesheet, grain data-URIs inlined), 4 woff2 fonts, `hero.png` + `icon.svg`, HTML 5 KB encoded; FCP ≈ 448 ms cold (hero.png decode). Policy pages: 25 requests, same JS/CSS, FCP 32–68 ms. The Three.js liquid chunk (`1o42bcharbb5q.js`, 132 KB encoded / 532 KB decoded) is lazy: it is requested only after the first pointer interaction on the motif. |',
    )
    lines.push(
      '| 10 | `node tools/smoke.mjs` | 6/6 checks passed against the built gateway+API+web on one origin (unchanged). |',
    )
    lines.push(
      '| 11 | `pnpm verify:design`, `pnpm catalog:check`, `node tools/catalog-coverage.mjs --check` | "DESIGN KIT OK" (`design/` untouched); "Reconcile: added 0, renamed 0, removed 0" (no drift); coverage report matches manifest. |',
    )
    lines.push('')
    lines.push('### Phase 05 changed paths', '')
    lines.push(
      '- Lib/stores: `apps/web/src/lib/{public-links,public-content,qa-fixture}.ts` (new), `apps/web/src/lib/navigation.ts` (`IMPLEMENTED_ROUTES` + `isImplemented` + `prefetchFor`), `apps/web/src/stores/{entry,presence}.ts` (new)',
    )
    lines.push(
      '- Components: `apps/web/src/components/public/{LandingHero,HeroMotif,hero-liquid,HeroCta,PixelStar,PublicFooter,PolicyPage,StagedLink}.tsx/ts` (new), `apps/web/src/components/shell/{AmbientLayer.tsx (new),Header.tsx (PublicHeader),PublicShell.tsx,index.ts}`, `apps/web/src/components/ui/Dialog.tsx` (portalled to `document.body`)',
    )
    lines.push(
      '- Routes: `apps/web/src/app/{page,guidelines/page,privacy/page,terms/page,safety/page}.tsx`, `apps/web/src/app/layout.tsx` (mounts `<AmbientLayer />`), `apps/web/public/art/hero.png`',
    )
    lines.push(
      '- Styles: `apps/web/src/styles/{tokens,base,components}.css` - public-page block + studio-glass effects (tokens `--ease-soft`, `--spring`, `--grain-light/--grain-dark/--grain`, `--ambient-glow/--ambient-wash`; skip-link `top:-100px` instead of a transform; hero/footer/policy/dialog/legal/ambient rules; light-theme feathered medallion for the motif). All effects are activation-gated or below rest so the six reference captures stay EXACT.',
    )
    lines.push(
      '- Tests/visual: `apps/web/src/lib/{public-links,public-content}.test.ts`, `apps/web/src/components/public/{public.test.tsx,HeroMotif.test.tsx,hero-liquid.budget.test.ts}`, `apps/web/src/components/shell/AmbientLayer.test.tsx` (new); `tests/e2e/phase05-public-pages.spec.ts` (new, 26 tests); `tests/e2e/phase04-design-system.spec.ts` (transition ceiling 0.2 s → 0.35 s for the 0.34 s CTA spring); `tests/visual/scenarios.mjs` (scenarios 01, 28, 29, 30 registered `ready`; 01 injects the QA fixture)',
    )
    lines.push(
      '- Docs/tools: `docs/UI-COVERAGE.md` (Phase 05 status, rows 01/28/29/30 EXACT, change log), `docs/CONTRACTS.md` (§10 client public-surface notes, change log §11), `tools/gen-progress.mjs`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`',
    )
    lines.push('')
    lines.push('### Phase 05 unresolved decisions / risks', '')
    lines.push(
      "- **POLICY REVIEW REQUIRED:** `/guidelines`, `/safety`, `/privacy` and `/terms` carry draft copy (`POLICY_REVIEW.status === 'draft'`, `lib/public-content.ts`); `/safety` shows the note visibly and the Guidelines dialog shows it as a hint. The documents must be reviewed before public launch (legal review is outside this workspace).",
    )
    lines.push(
      '- **Staged entry points awaiting owner phases:** header "Log in" (07), "Sign up" (06), hero "Start talking" → `/guest` (07) or `/rooms` (12), footer "Feedback" (15), game invitation (17–19). They keep the reference look and open an honest "not open yet" notice. When a phase ships a route, add it to `IMPLEMENTED_ROUTES` in `src/lib/navigation.ts`; the same control becomes a real `<Link>`. **Retest every CTA after 06, 07, 11, 12, 15 and 17–19** (the prompt names 07, 11 and 15 for the recheck).',
    )
    lines.push(
      '- **Online count:** production rendered "Online count coming soon" until Phase 11 supplied real presence; since Phase 11 the footer shows the real `presence:site` aggregate (`Checking online count...` before the first event, `<n> online`, `Online count unavailable` when the socket gives up). "1,284 online" is rendered only when `window.__GC_QA__.onlineCount` is injected by the isolated capture/E2E scenario. Remove the fixture channel at launch or keep it QA-only (no production code sets it).',
    )
    lines.push(
      '- **Signup terms access:** the legal-documents surface (`POLICY_DOCUMENTS`, `LEGAL_LINKS`, the Guidelines dialog) is ready for Phase 06 to place accessible links to Guidelines, Privacy and Terms in the signup terms area; no signup page exists yet.',
    )
    lines.push(
      '- **Visual-effect language (user request):** the paper grain, ambient glow, glass dialogs, spring lifts and liquid reflection are adapted from the `portfolio-vessel` preview at supply.madebyoversight.com (colours, easing, blur, 3D-glass feel only; no imagery or copy copied). They stay out of the first paint: `AmbientLayer` returns `null` until the first pointer/key/scroll event, the liquid canvas fades in only on interaction, and the grain/glow are CSS variables. A fixed layer with `opacity: 0` or a transformed fixed element was found to shift Chromium rasterisation of the captured pixels (35k–50k px), so both are avoided at rest. Light themes (Pure Light, Sakura Pink) draw the motif as a feathered dark-glass medallion instead of screen blend so the bubbles remain visible.',
    )
    lines.push(
      '- **`Dialog` is now portalled to `document.body`** (previously inline): a closed dialog was adding hidden controls inside the header `<nav>` and footer, which broke landmark-scoped selectors. Callers keep the same API; SSR/first client render emits nothing for a dialog, so hydration is unaffected.',
    )
    lines.push(
      '- **Hero CTA transition is 0.34 s** (spring lift) - within the relaxed 0.35 s ceiling for short hover/focus transitions; reduced motion still collapses it to 0.01 ms.',
    )
    lines.push(
      '- Docker/Redis still unavailable on this machine (P01.05 PARTIAL); project is still not a git repository (no commits). Catalog coverage gaps in docs/DATA-COVERAGE.md §13 are unchanged. No API, socket, schema or permission changes in Phase 05, so `docs/CONTRACTS.md` only gained client notes.',
    )
    lines.push('', '### Phase 05 resume step', '')
    lines.push(
      'Phase 05 is complete (UI05 + P05.01–P05.05 PASS; screens 01, 28, 29, 30, 38, 39 EXACT; policy drafts flagged for review). Do not repeat it. Start **Phase 06** with `phases/06-registration-and-unique-identity.txt`: build the signup flow (screens 02, 40–42 and the unique-ID rules) on the existing contracts/API, place the accessible Guidelines / Privacy / Terms links from `LEGAL_LINKS` in the signup terms area, and when `/signup` ships add it to `IMPLEMENTED_ROUTES` in `apps/web/src/lib/navigation.ts` (the header "Sign up" control becomes a real link automatically) and retest that CTA. Server for captures/E2E: `pnpm --filter @getconnected/web build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '06') {
    lines.push('### Phase 06 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` (contracts, db, api, gateway, web) | All packages built; Next.js 16.5.3 routes: `/`, `/guidelines`, `/privacy`, `/terms`, `/safety`, `/offline`, `/_not-found`, `/icon.svg`, `/lab`, `/signup` static; `/api/[...path]` and `/lab/shells/[variant]` dynamic. `next start -p 3100 -H 127.0.0.1` serves the rebuilt bundle for E2E/captures. |',
    )
    lines.push('| 2 | `pnpm format:check` | "All matched files use Prettier code style!" |')
    lines.push(
      '| 3 | `pnpm lint` | ESLint 10: 0 errors, 0 warnings (fixed 3): `no-this-alias` in `browser-files.test.ts` and `signup.test.tsx` (read the anchor from the DOM instead of `this`), unused `maxExclusive` → `_maxExclusive` in `tests/integration/registration.test.ts`. |',
    )
    lines.push(
      '| 4 | `pnpm typecheck` | All five workspace packages exit 0 (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **59/59** (4 files; `registration.test.ts` 23) · db **16/16** (2 files; `security.test.ts` 12) · api **30/30** (5 files; `routes/auth.test.ts` 7) · web **142/142** (14 files; new `lib/signup.test.ts` 21, `lib/browser-files.test.ts` 7, `components/signup/signup.test.tsx` 17 = 45 new). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` (`vitest run --config tests/integration/vitest.config.mts`, isolated throw-away PostgreSQL, run twice) | 4 files, **75/75 PASS** (15.3s, 16.2s): `registration.test.ts` 17/17 — identical nicknames, Bangla input, invalid form data, answer normalisation, leading-zero/numeric/mixed tags, forced concurrent tag collisions, bounded exhaustion → 409 and nothing persisted, non-tag failure not retried, partial-transaction rollback, recovery codes stored as hashes only, secret-leak scan of trace logs, strict DTOs. `data-model.test.ts` updated to expect all five migrations incl. `20261219000200_phase_06_registration` (one assertion previously listed only four migrations → fixed). |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, server on 127.0.0.1:3100, rebuilt bundle) | **62 passed / 62 (14.5s)**: `foundation.spec.ts` 3, `phase04-design-system.spec.ts` 28, `phase05-public-pages.spec.ts` 26, new `phase06-signup.spec.ts` **5/5** (isolated `page.route` fixtures for catalog + register; never writes the dev DB; `page.clock` for Dhaka midnight and leap-day age). First full run was 61/62: test 4 counted all university requests; fixed to count only requests whose `q` contains the typed `North`, then 10/10 with `--repeat-each=2` and 62/62 full. |',
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 02 40 41 42 43 44 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 02 40 41 42 43 44` | **02 EXACT 0 px, 40 EXACT 0 px, 41 EXACT 0 px, 42 EXACT 0 px, 43 EXACT 0 px, 44 EXACT 0 px** (all 2160×1440) from the rebuilt bundle. |',
    )
    lines.push(
      '| 9 | Regression captures `01 28 29 30 38 39` from the rebuilt bundle | **All EXACT** (01, 28, 29, 30, 38, 39 = 0 px); `node design/qa/compare.cjs artifacts/actual 01 02 28 29 30 38 39 40 41 42 43 44` → 12/12 EXACT. 01 and 38 were captured individually after a cold-Edge batch showed motion/flake pixels, as in Phases 04–05. |',
    )
    lines.push(
      '| 10 | `node tools/smoke.mjs` | 6/6 checks passed against the built gateway+API+web on one origin. |',
    )
    lines.push(
      '| 11 | `pnpm verify:design`, `pnpm catalog:check`, `node tools/catalog-coverage.mjs --check` | "DESIGN KIT OK" (`design/` untouched); "Reconcile: added 0, renamed 0, removed 0"; coverage report matches manifest. |',
    )
    lines.push('')
    lines.push('### Phase 06 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/registration.ts` (new: date/age, nickname, password/strength, recovery answer, interests/hobbies, `registerRequestSchema`, `registerResponseSchema`), `packages/contracts/src/identity.ts` (nickname/full-handle allow `\\p{M}`), `packages/contracts/src/env.ts` (`SIGNUP_MIN_AGE_YEARS` 13–120, default 16), `packages/contracts/src/index.ts`, `packages/contracts/src/registration.test.ts` (new, 23 tests), `packages/contracts/src/identity`/`env` test updates',
    )
    lines.push(
      '- DB: `packages/db/prisma/schema.prisma` (`User.food_answer_hash` nullable — no new table), migration `packages/db/prisma/migrations/20261219000200_phase_06_registration/`, `packages/db/src/security.ts` (new: Argon2id options, `hashSecret`/`verifySecret`, `generateAccountTag`, `generateRecoveryCodes`, `RECOVERY_CODE_*`), `packages/db/src/errors.ts` (`classifyDatabaseError` extracts driver-adapter P2002 constraint), `packages/db/src/repositories/registration.ts` (new: `registrationRepository`, `registerAccount`, `isTagConstraint`, `DEFAULT_MAX_TAG_ATTEMPTS = 12`), `packages/db/src/repositories/index.ts`, `packages/db/src/index.ts`, `packages/db/src/security.test.ts` (new, 12), `packages/db/src/errors.test.ts`',
    )
    lines.push(
      '- API: `apps/api/src/routes/auth.ts` (new: `createAuthRouter`, `POST /api/auth/register`), `apps/api/src/app.ts` (mounts `/api/auth` with the clock + configured minimum age), `apps/api/src/config.ts`/`server.ts`, `apps/api/src/routes/auth.test.ts` (new, 7)',
    )
    lines.push(
      '- Web: `apps/web/src/app/signup/page.tsx`, `apps/web/src/app/api/[...path]/route.ts` (new same-origin proxy to the API for `next start` without the gateway); `apps/web/src/components/signup/{SignupFlow,SignupComplete,InterestHobbyEditor,SignupCombobox,UniversityRequestDialog}.tsx` (new); `apps/web/src/lib/{signup,signup-api,use-signup-catalog,browser-files}.ts` (new), `lib/navigation.ts` (`/signup` in `IMPLEMENTED_ROUTES`), `lib/public-links.ts` (`dashboard` staged key, signup no longer staged), `lib/qa-fixture.ts` (`SignupQaFixture`), `lib/signup.test.ts` (new, 21), `lib/browser-files.test.ts` (new, 7), `components/signup/signup.test.tsx` (new, 17); `apps/web/src/styles/components.css` (signup block)',
    )
    lines.push(
      '- Tests: `tests/integration/registration.test.ts` (new, 17 tests), `tests/integration/data-model.test.ts` (migration list updated), `tests/e2e/phase06-signup.spec.ts` (new, 5 tests), `tests/visual/scenarios.mjs` (scenarios 02, 40–44 registered `ready` with the `window.__GC_QA__.signup` fixture)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (§11 registration + signup contract, change log), `docs/UI-COVERAGE.md` (Phase 06 status, rows 02/40–44 EXACT, change log), `tools/gen-progress.mjs`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures in `artifacts/actual/`',
    )
    lines.push('')
    lines.push('### Phase 06 unresolved decisions / risks', '')
    lines.push(
      '- **OWNER DECISION REQUIRED — minimum signup age:** `SIGNUP_MIN_AGE_YEARS` (13–120, default **16**) is provisional until the owner confirms the legal minimum for Bangladesh. The browser and the API both read the same configuration/default; setting the env var changes both once the web default is updated (`SIGNUP_MIN_AGE_DEFAULT` in `packages/contracts/src/registration.ts`).',
    )
    lines.push(
      '- **Policy drafts unchanged:** `/terms`, `/privacy`, `/guidelines`, `/safety` are still draft copy flagged for review; the signup terms checkbox links to those draft pages.',
    )
    lines.push(
      '- **"Open dashboard" on step 6 is staged** (`dashboard` key in `lib/public-links.ts`, owner Phase 13): it opens the honest "not open yet" notice until Phase 13 adds `/dashboard` to `IMPLEMENTED_ROUTES`.',
    )
    lines.push(
      '- **Staged entry points awaiting owner phases (unchanged from Phase 05):** header "Log in" → `/login` (07), hero "Start talking" → `/guest` (07) or `/rooms` (12), footer "Feedback" (15), game invitation (17–19). The header "Sign up" is now a real link to `/signup`. Retest every CTA after 07, 11, 12, 15 and 17–19.',
    )
    lines.push(
      '- **No session yet:** `POST /api/auth/register` returns 201 with the account DTO and the one-time recovery codes and creates no cookie/session; login, guest entry and password recovery are Phase 07.',
    )
    lines.push(
      '- **QA fixture channel:** `window.__GC_QA__.signup` pre-fills the form for isolated scenarios 02/40–44 and is never set by production code. Same launch-time decision as `onlineCount`.',
    )
    lines.push(
      '- Environment gaps unchanged: no Docker/Redis (P01.05 PARTIAL), workspace is not a git repository (no commits), catalog coverage gaps in `docs/DATA-COVERAGE.md` §13 are out of scope.',
    )
    lines.push('', '### Phase 06 resume step', '')
    lines.push(
      'Phase 06 is complete (UI06 + P06.01–P06.06 PASS; screens 02 and 40–44 EXACT; all gates green). Do not repeat it. Start **Phase 07** with `phases/07-*.txt`: authentication/session work on top of `POST /api/auth/register` (which creates no session). Keep the `dashboard` staged key until Phase 13, retest the header "Log in" CTA, and keep the provisional minimum-age decision visible until the owner confirms it. Server for captures/E2E: `pnpm --filter @getconnected/web build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '07') {
    lines.push('### Phase 07 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` (contracts, db, api, gateway, web) | All packages built; Next.js 16.5.3 routes now include `/login`, `/forgot-password`, `/reset-password`, `/guest`, `/account` (static) and `/room/[id]` (dynamic) plus the same-origin `/api/[...path]` proxy. `next start -p 3100 -H 127.0.0.1` serves the rebuilt bundle for E2E/captures; the built API (`node apps/api/dist/server.js`) serves `/api/auth/*`. |',
    )
    lines.push(
      '| 2 | `pnpm format` then `pnpm format:check` | Prettier wrote/confirmed the new files; "All matched files use Prettier code style!" (exit 0). |',
    )
    lines.push(
      '| 3 | `pnpm lint` | First run 3 errors (unused `GuestSignupDialog` import and unused `user` in `auth.test.tsx`; useless initial assignment in `phase07-auth.spec.ts`) → fixed → ESLint 10 exit 0, 0 errors, 0 warnings. |',
    )
    lines.push(
      '| 4 | `pnpm typecheck` | All five workspace packages exit 0 (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **59/59** (4 files) · db **16/16** (2 files) · api **55/55** (6 files; new `auth/service.test.ts`) · web **171/171** (15 files; new `components/auth/auth.test.tsx` 29 tests: session store, LoginForm, ForgotPasswordForm, ResetPasswordForm, GuestForm, gate + GuestSignupDialog, SessionBoot, AccountView). |',
    )
    lines.push(
      '| 6 | `pnpm exec vitest run --config tests/integration/vitest.config.mts` (after rebuilding contracts, db and api; local PostgreSQL 19 on 127.0.0.1:5432) | **94/94 PASS** in 5 files: new `auth.test.ts` **19/19** (login/logout/case-insensitive handle/Remember Me cookies/generic failures/CSRF + trusted-origin rejection/rotation/expiry/revocation/lockout; recovery without code impossible, atomic reset, concurrent resets one winner, reset-session invalidation, code reissue after password; live-state guest with no DB row, role guards, socket role guard, secret-leak scan and hash-only storage) plus `registration`, `catalog`, `data-model`, `stack`. |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, web on 127.0.0.1:3100, API on 127.0.0.1:4000, rebuilt bundles) | **70 passed / 70 (15.5s)**: `foundation.spec.ts` 3, `phase04-design-system.spec.ts` 28, `phase05-public-pages.spec.ts` 26, `phase06-signup.spec.ts` 5, new `phase07-auth.spec.ts` **8/8**. `playwright.config.ts` now starts the built API as a second `webServer` (the root layout asks `GET /api/auth/session` on every page). A first full run exposed 20 failures from a missing API (502 on `/api/auth/session`); after that 7 stale Phase 05 expectations remained because "Log in" and the landing "Start talking" CTA are now real links (Phase 07 made them live) - those assertions were updated as Phase 06 did for `/signup`. |',
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 01 02 28 29 30 38 39 40 41 42 43 44 03 04 05 06 49 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 01 02 03 04 05 06 28 29 30 38 39 40 41 42 43 44 49` | **03 EXACT 0 px, 04 EXACT 0 px, 05 EXACT 0 px, 06 EXACT 0 px** (2160×1440 each); regression 01, 02, 28, 29, 30, 39–44 EXACT; 38 showed 6 delta-1 px in the cold batch and was recaptured alone → EXACT; **49 DIFF 1841 changed px, 0 over 16, max channel diff 5** (recorded as DIFF in `docs/UI-COVERAGE.md` with the measured analysis; no hack, no screenshot-specific switch). Report covers 17 screens: 16 EXACT + 1 DIFF. |',
    )
    lines.push(
      '| 9 | `node tools/smoke.mjs` | 6/6 checks passed against the built gateway + API + web on one origin. |',
    )
    lines.push('| 10 | `pnpm verify:design` | "DESIGN KIT OK" — `design/` untouched. |')
    lines.push('')
    lines.push('### Phase 07 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/auth.ts` (new: cookies `gc_session`/`gc_guest`/`gc_reset`, `RESET_COOKIE_PATH`, TTLs and throttling limits, generic failure copy, `normalizeHandle`, `sessionStateSchema`/`sessionUserSchema`/`guestPublicSchema`, request/response schemas for login, logout, guest create/end, recovery verify, reset, regenerate, `PUBLIC_SOCKET_EVENTS`, `SocketDenied`, `CLIENT_HEADER`/`CLIENT_HEADER_VALUE`), `packages/contracts/src/live-keys.ts` (`resetSession`, `resetEpoch`, TTLs), `packages/contracts/src/index.ts` (contracts unit suite stays at 4 files / 59 tests: auth schemas are exercised through the API unit and integration suites)',
    )
    lines.push(
      '- API: `apps/api/src/auth/{service,tokens,cookies,http,guards}.ts` (new; `service.test.ts` 13 unit tests), `apps/api/src/routes/auth.ts` (`/login`, `/logout`, `/session`, `/recovery/verify`, `/reset-password`, `/recovery-codes/regenerate`, `POST/DELETE /guest`), `apps/api/src/socket.ts` (per-socket role guard, `guard:denied`), `apps/api/src/app.ts`, `apps/api/src/server.ts` (auth service wired into HTTP + socket), `apps/api/src/routes/auth.test.ts`',
    )
    lines.push(
      '- DB: `packages/db/src/repositories/auth.ts` (new: `authRepository`, `resetPasswordWithCode`, `replaceRecoveryCodes`, recovery-code listing, session rotate/revoke helpers), `packages/db/src/repositories/index.ts`, `packages/db/src/index.ts` (no schema change, no migration)',
    )
    lines.push(
      '- Web: `apps/web/src/app/{login,forgot-password,reset-password,guest,account}/page.tsx`, `apps/web/src/app/room/[id]/page.tsx`, `apps/web/src/app/layout.tsx` (`SessionBoot`), `apps/web/src/app/api/[...path]/route.ts` (cookie/Origin/x-forwarded-host/`x-gc-client` forwarding); `apps/web/src/components/auth/{AuthShell,PasswordField,LoginForm,ForgotPasswordForm,ResetPasswordForm,GuestForm,GuestSignupDialog,SessionBoot,AccountView,use-account-gate}.tsx` + `auth.test.tsx`; `apps/web/src/components/room/RoomView.tsx` (placeholder + isolated 49 fixture); `apps/web/src/components/ui/use-modal-dialog.ts` (focus the dialog itself on open); `apps/web/src/components/shell/Header.tsx` (comment only); `apps/web/src/stores/{session,gate}.ts`; `apps/web/src/lib/{auth-api,navigation,public-links,qa-fixture}.ts`; `apps/web/src/styles/components.css` (auth, guest prompt, account, room fixture blocks; `.av`, `.retrobar`, `.dialog__close` fixes)',
    )
    lines.push(
      '- Tests: `tests/integration/auth.test.ts` (new, 19), `tests/e2e/phase07-auth.spec.ts` (new, 8), `tests/e2e/playwright.config.ts` (starts built API as second webServer), `tests/e2e/phase05-public-pages.spec.ts` (stale staged expectations for Log in / Start talking updated), `tests/visual/scenarios.mjs` (scenarios 03–06 and 49 registered `ready` with `window.__GC_QA__.auth` / `.room` fixtures)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (§12 authentication, recovery and guest contract; change log renumbered to §13), `docs/UI-COVERAGE.md` (Phase 07 status, rows 03–06 EXACT, row 49 DIFF with measured residual, change log), `tools/gen-progress.mjs` (`PHASE_07_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`; real captures in `artifacts/actual/`',
    )
    lines.push('')
    lines.push('### Phase 07 unresolved decisions / risks', '')
    lines.push(
      '- **Screen 49 is DIFF, not EXACT** (1841 changed pixels, 0 over 16, max channel diff 5). The residue is the top-layer modal `<dialog>` ring anti-aliasing; the reference HTML reproduces its own PNG exactly, but the real accessible modal cannot be tuned to it without hacks that were measured and rejected. It is logged honestly as DIFF and should be revisited only if the reference ring is ever redesigned.',
    )
    lines.push(
      '- **Redis not installed:** reset sessions, guest identities and throttling counters run on the in-process `MemoryLiveState` in development (`driver: memory`); the Redis adapter is implemented but still unexercised against a real Redis (P01.05 PARTIAL). Multi-instance deployments require Redis.',
    )
    lines.push(
      '- **`/room/:id` is a placeholder until Phase 14:** sample chat and the 49 dialog appear only with the isolated `window.__GC_QA__.room` fixture; real visitors see an honest interim notice. Phase 14 must call `requireAccount()` / open the guest prompt from the real room features.',
    )
    lines.push(
      '- **`/rooms` (Phase 12) and `/dashboard` (Phase 13) are not built:** guests and members land on the interim truthful status view `/account`, where "Choose a room" and "Open dashboard" are staged buttons opening an honest notice; they become real links automatically when those phases add the routes to `IMPLEMENTED_ROUTES`. Guest → `/rooms` and member → `/dashboard` routing must be wired then.',
    )
    lines.push(
      '- **Staged entry points still awaiting owner phases:** `rooms` (12), `dashboard` (13), `feedback` (15), `play` (17–19). Header "Log in", "Sign up" and the landing "Start talking" CTA are live now. Retest every CTA after 11, 12, 13, 15 and 17–19.',
    )
    lines.push(
      '- **Owner decisions unchanged:** minimum signup age (`SIGNUP_MIN_AGE_YEARS`, default 16 provisional) and the policy drafts (`/terms`, `/privacy`, `/guidelines`, `/safety`).',
    )
    lines.push(
      '- Environment gaps unchanged: no Docker/Redis (P01.05 PARTIAL), workspace is not a git repository (no commits), catalog coverage gaps in `docs/DATA-COVERAGE.md` §13 are out of scope.',
    )
    lines.push('', '### Phase 07 resume step', '')
    lines.push(
      'Phase 07 is complete (UI07 + P07.01–P07.05 PASS; screens 03–06 EXACT, 49 DIFF sub-visible recorded; all gates green). Do not repeat it. Start **Phase 08** with `phases/08-dashboard-profile-and-account-settings.txt`: it builds on the Phase 07 session (`GET /api/auth/session`, `useSessionStore`, `requireMember`) and the Phase 06 `InterestHobbyEditor` (reusable for interests & hobbies settings). Keep the interim `/account` view and the `dashboard` staged key honest until Phase 13 adds `/dashboard`; keep the provisional minimum-age decision visible until the owner confirms it. Server for captures/E2E: `pnpm --filter @getconnected/web build` and `pnpm --filter @getconnected/api build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` and `node apps/api/dist/server.js` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '08') {
    lines.push('### Phase 08 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/contracts build`, `pnpm --filter @getconnected/db exec prisma generate`, `pnpm --filter @getconnected/db build`, `pnpm --filter @getconnected/api build`, `pnpm --filter @getconnected/web build` | All packages built. Two new migrations applied to the local PostgreSQL 19 (`20261219000300_phase_08_profile_settings`, `20261219000400_phase_08_session_location`; 7 total). Next.js builds the new routes `/dashboard`, `/profile/[id]`, `/settings/{profile,interests,appearance,account,privacy,security}`. |',
    )
    lines.push(
      '| 2 | `pnpm format` then `pnpm format:check` | Prettier confirmed every file (exit 0); `docs/UI-COVERAGE.md`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md` are in `.prettierignore`. |',
    )
    lines.push('| 3 | `pnpm lint` | ESLint 10 exit 0, 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | All workspace packages exit 0 (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`); `pnpm --filter @getconnected/web exec tsc --noEmit -p tsconfig.json` clean. |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **68/68** (5 files) - db **16/16** (2 files) - api **55/55** (6 files) - web **184/184** (16 files; new `lib/profile-format.test.ts`, `stores/appearance.test.ts`, expanded `components/public/public.test.tsx` for `StagedLink`/`StagedNoticeHost`). |',
    )
    lines.push(
      '| 6 | `pnpm exec vitest run --config tests/integration/vitest.config.mts` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432) | **105/105 PASS** in 6 files: new `profile-settings.test.ts` (public vs self DTOs, two members with different privacy settings, unauthorized edits, hidden/blocked members 404, avatar allowlist, tag immutability, interests source of truth, appearance across logins, reauth 401s, session revoke 404/409, staged deletion request + withdraw, no secrets on peer DTOs) plus `registration`, `catalog`, `data-model` (migration list updated to 7), `stack`, `auth`. |',
    )
    lines.push(
      "| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, web on 127.0.0.1:3100, API on 127.0.0.1:4000, rebuilt bundles) | **89 passed / 89** (70 existing + new `phase08-member.spec.ts` **19/19**): dashboard, staged notices, appearance sync + second context, privacy diff save, profiles (own/other/hidden/empty/not-found), edit profile (tag never sent, catalog EEE + custom major), avatar gallery (16 picks, Escape, no-op, `PUT { avatarKey: 'av-07' }`), interests + hobbies, account (copy ID, DOB reauth, staged deletion request + withdraw, logout), security (sessions, per-row sign-out, password change revoking others, security answer, regenerated codes, clean localStorage), navigation and guest/anonymous restrictions, mobile 390x844. |",
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 01 02 03 04 05 06 13 15 20 21 22 23 24 28 29 30 38 40 41 42 43 44 49 54 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 01 02 03 04 05 06 13 15 20 21 22 23 24 28 29 30 38 40 41 42 43 44 49 54` | **13, 15, 20, 22, 23, 24, 54 EXACT (0 px, 2160x1440)**; regression 01-06, 28-30, 40-44 EXACT; 38 recaptured alone after a 7-px cold-Edge flake -> EXACT; **21 DIFF deliberately** (2578 px, 2540 over 16: Effects switch + "Effects" label on the selected collection panel only); **49 DIFF unchanged** (1841 px, 0 over 16). Ledger: 23 / 54 EXACT + 2 DIFF, 29 UNVERIFIED. |',
    )
    lines.push(
      '| 9 | `pnpm verify:design` and `pnpm test:visual:smoke` | "DESIGN KIT OK" (`design/` untouched). HARNESS SMOKE PASS after refreshing the Phase 01 self-test (`tests/visual/harness-smoke.mjs`): its old assertion that screen 01 must come back DIFF from the foundation page went stale when Phase 05 made screen 01 EXACT (and it required zero registered scenarios). It now records whatever status the comparator reports for the real capture of 01 (EXACT) and proves the comparator itself still catches differences by running it on a deliberately altered copy of the 01 reference under `artifacts/tmp` (DIFF, 144 changed pixels). |',
    )
    lines.push('')
    lines.push('### Phase 08 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/profile-settings.ts` (new: `PROFILE_BIO_MAX` 300, `PROFILE_RECENT_CHATS_LIMIT` 3, `RECOVERY_QUESTION`, `bioInputSchema`, `profileUpdateRequestSchema`, `avatarUpdateRequestSchema`, `interestsUpdateRequestSchema`, `privacyPatchSchema`, `changePasswordRequestSchema`/`Response`, `updateRecoveryAnswerRequestSchema`, `updateDateOfBirthRequestSchema`, `sessionSummarySchema`, `securitySummarySchema`, `revokeOtherSessionsResponseSchema`, `revokeSessionResponseSchema`, `deletionRequestCreateSchema`/`Response`, `dashboardResponseSchema`, `dashboardChatSchema`/`dashboardChatMemberSchema`, `profileOptionsSchema`, `profileViewSchema`, `selfProfileResponseSchema`, `selfSettingsResponseSchema`), `packages/contracts/src/appearance.ts` (`THEME_KEYS`, `PROFILE_COLLECTIONS`, `GENDERS`, `AGE_VISIBILITY`, `appearanceSettingsSchema`, `appearancePatchSchema`), `packages/contracts/src/dto.ts` (`academic` on self profile, `shortName` on major options, `deletionRequestedAt`, `commonInterests`/`mutualFriends` on public details), `packages/contracts/src/index.ts`, unit tests (68)',
    )
    lines.push(
      '- DB: `packages/db/prisma/schema.prisma` (settings `showPresence`/`shareCommonInterests`, `users.password_changed_at`, `AccountDeletionRequest` model + `DeletionRequestStatus`, `Session.locationLabel`), migrations `20261219000300_phase_08_profile_settings` and `20261219000400_phase_08_session_location`, `packages/db/src/repositories/profile-settings.ts` (new: dashboard, profile options, update profile/avatar/interests, appearance/privacy patches, security summary, password change, recovery answer, DOB, session revoke-others/per-id, staged deletion, `getProfileView`), `packages/db/src/repositories/accounts.ts` (`getPublicDetails` privacy rules, `locationLabel` on session creation), `packages/db/src/security.ts` (shared hashing helpers)',
    )
    lines.push(
      '- API: `apps/api/src/routes/profile.ts` (new: 19 member-only endpoints under `/api`: `GET /dashboard`, `GET/PATCH /profile`, `GET /profile/options`, `PUT /profile/avatar`, `PUT /profile/interests`, `GET /profiles/:ref`, `PATCH /settings/appearance`, `PATCH /settings/privacy`, `GET /settings/security`, `POST /settings/password`, `POST /settings/recovery-answer`, `POST /settings/date-of-birth`, `POST /settings/sessions/revoke-others`, `DELETE /settings/sessions/:id`, `GET/POST/DELETE /settings/account/deletion`; `reauth()` helper), `apps/api/src/routes/auth.ts` (`POST /api/auth/recovery-codes/regenerate` returns `{ recoveryCodes }`), `apps/api/src/app.ts` (router mount)',
    )
    lines.push(
      '- Web: `apps/web/src/app/{dashboard,profile/[id],settings/profile,settings/interests,settings/appearance,settings/account,settings/privacy,settings/security}/page.tsx`, `app/layout.tsx` (`StagedNoticeHost`), `components/dashboard/DashboardView.tsx`, `components/profile/ProfileView.tsx`, `components/settings/{Profile,Interests,Appearance,Privacy,Account,Security}SettingsView.tsx`, `AvatarGallery.tsx`, `use-member-page.ts`, `MemberPageStatus.tsx`, `components/shell/{RailNav,AccountMenu,MobileNav,MemberShell,SettingsShell,ProfileShell}.tsx`, `components/public/{StagedLink,StagedNoticeHost}.tsx`, `stores/{profile,appearance,staged-notice}.ts` (+ session/gate updates), `lib/{profile-api,profile-format,preferences,navigation,qa-fixture,auth-api,use-signup-catalog}.ts`, `styles/components.css` (dashboard, profile, settings, gallery, member shell, staged notices)',
    )
    lines.push(
      '- Tests: `tests/integration/profile-settings.test.ts` (new, 11), `tests/integration/data-model.test.ts` (migration list), `tests/e2e/phase08-member.spec.ts` (new, 19), `tests/visual/scenarios.mjs` (Phase 08 block: scenarios 13, 15, 20-24, 54 `ready` with `window.__GC_QA__.member` fixtures), `tests/visual/harness-smoke.mjs` (Phase 01 pipeline self-test made independent of product fidelity: records the real capture status and checks the comparator on an altered reference copy in `artifacts/tmp`), web unit tests `apps/web/src/lib/profile-format.test.ts`, `apps/web/src/stores/appearance.test.ts`, `apps/web/src/components/public/public.test.tsx`',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (new section 13 profile, dashboard and settings contract; change log renumbered to 14 with a Phase 08 row), `docs/UI-COVERAGE.md` (Phase 08 status, rows 13/15/20-24/54, conditional-navigation ledger, change log), `tools/gen-progress.mjs` (`PHASE_08_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures in `artifacts/actual/`',
    )
    lines.push('')
    lines.push('### Phase 08 unresolved decisions / risks', '')
    lines.push(
      '- **Screen 21 is DIFF deliberately** (2578 changed px, 2540 over 16). The only differing rectangles are the Effects switch and its "Effects" label on the selected collection panel, required by P08.04 and UI08 ("Expose an effects-off control through the selected collection details"). The reference omits that control; per the EXACT rule the row stays DIFF and no CSS switch hides it.',
    )
    lines.push(
      '- **Session revoke is per-row, not bulk:** screen 24 renders a "Sign out" button on every other active session (`DELETE /api/settings/sessions/:id`) instead of a single "Sign out other sessions" button, which keeps the reference pixels and satisfies P08.04 more precisely. `POST /api/settings/sessions/revoke-others` and its client function exist and are API-tested, but no bulk button is shown. The owner may ask for a bulk control later.',
    )
    lines.push(
      '- **Session location is never guessed in the browser:** `sessions.location_label` is nullable and filled only by a trusted server-side lookup when present; without one the UI shows the time alone. The Phase 08 fixture keeps the reference "Dhaka, Bangladesh" labels.',
    )
    lines.push(
      '- **Account deletion is staged:** `POST /api/settings/account/deletion` records or refreshes one PENDING request and `DELETE` withdraws it; nothing is removed. Real deletion and cleanup are Phase 22 (P22.01); the UI copy says so.',
    )
    lines.push(
      '- **Profile effects are stored, not drawn:** `/profile/[id]` is the compact card (screens 14/46-47 content); the R3F collection scenes of screens 14, 45-47, 52, 53 and any default collection on signup are Phase 09. `profileCollection` and `effectsEnabled` already persist per account.',
    )
    lines.push(
      '- **Staged destinations awaiting owner phases:** rooms (12), friends/blocks (10), chats and notifications (16), games (17), profile effects (09), real account deletion (22). Retest every `StagedLink` when its phase adds the route to `IMPLEMENTED_ROUTES`; the link becomes a real `<Link>` automatically.',
    )
    lines.push(
      '- **Owner decisions and environment gaps unchanged:** minimum signup age (`SIGNUP_MIN_AGE_YEARS`, default 16 provisional), policy drafts (`/terms`, `/privacy`, `/guidelines`, `/safety`), no Docker/Redis (P01.05 PARTIAL; in-process `MemoryLiveState`), workspace not a git repository, catalog coverage gaps out of scope.',
    )
    lines.push('', '### Phase 08 resume step', '')
    lines.push(
      'Phase 08 is complete (UI08 + P08.01-P08.05 PASS; screens 13, 15, 20, 22, 23, 24, 54 EXACT, 21 DIFF deliberate, 49 DIFF sub-threshold unchanged; all gates green). Do not repeat it. Start **Phase 09** with `phases/09-*.txt` (profile collections and effects): it builds on `profileCollection`/`effectsEnabled` in `publicProfileSchema` and the account settings saved by `/settings/appearance`. Server for captures/E2E: `pnpm --filter @getconnected/web build` and `pnpm --filter @getconnected/api build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` and `node apps/api/dist/server.js` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '09') {
    lines.push('### Phase 09 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/contracts build`, `pnpm --filter @getconnected/db exec prisma generate`, `pnpm --filter @getconnected/db build`, `pnpm --filter @getconnected/api build`, `pnpm --filter @getconnected/web build` | All packages built. Phase 09 adds no migration and no new endpoint. Next.js builds the rebuilt `/profile/[id]` with two separate lazy scene chunks (`SamuraiScene`, `SakuraScene`; chunk names are content-hashed on every build). |',
    )
    lines.push('| 2 | `pnpm format:check` | "All matched files use Prettier code style!" |')
    lines.push('| 3 | `pnpm lint` | ESLint 10 exit 0, 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | All workspace packages exit 0 (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **71/71** (5 files) - db **16/16** (2 files) - api **55/55** (6 files) - web **202/202** (17 files; new `components/profile/scene/scene.test.ts` 18 tests). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432, no `DATABASE_URL` override) | **108/108 PASS** in 6 files, incl. the new `profile-settings.test.ts` describe "exclusive profile scenes, entitlement and relationships (P09.01)": default collection by gender, stored overrides independent of theme, guest/anon 403, basic projection, relationship derivation. |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, web on 127.0.0.1:3100, API on 127.0.0.1:4000, rebuilt bundles) | **102 passed / 102** in 21.7 s: 89 existing + `phase08-member.spec.ts` updated to the rebuilt profile DOM (19/19) + new `phase09-profiles.spec.ts` (13/13: desktop/phone geometry, live scenes and lazy chunks, basic projection, OS and stored reduced motion, effects switch, theme/collection/effects/avatar independence across reloads, WebGL context loss fallback, repeated navigation cleanup metrics, relationship actions with staged notices and zero mutations, keyboard options menu + copy account ID + More about + Back, anonymous and guest denial). |',
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 14 45 46 47 52 53 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 14 45 46 47 52 53`; then the 31-screen run `01 02 03 04 05 06 13 14 15 20 21 22 23 24 28 29 30 38 39 40 41 42 43 44 45 46 47 49 52 53 54` | **14, 45, 46, 47, 52, 53 EXACT (0 px; 2160x1440 desktop, 1290x2700 phone)**. Full run: 29 EXACT; 21 DIFF deliberate (2578 px / 2540 over 16, unchanged); 49 DIFF sub-visible (1841 px / 0 over 16, unchanged); 20 and 38 showed a 1-px cold-Edge flake in the batch and came back EXACT when recaptured alone. Ledger: 29 / 54 EXACT + 2 DIFF, 23 UNVERIFIED. |',
    )
    lines.push(
      '| 9 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | Gateway smoke 6/6; "DESIGN KIT OK" (`design/` untouched); HARNESS SMOKE PASS. |',
    )
    lines.push(
      '| 10 | Live-scene probes (scratch Playwright scripts under `artifacts/tmp`, deleted at phase end) | WebGL2 available in Edge (ANGLE / RTX 3060 / D3D11). With effects on and motion allowed: cover `data-scene="live"` with `.profile-cover__art` + `.profile-cover__canvas` exactly over the banner (658x205 at 1440, 430x146 at 430), one canvas `data-scene-canvas="sakura" | "crimson"`, `data-engine="three.js r187"`; only the active collection chunk requested; manual `webglcontextlost` -> static cover, `data-context-lost="true"`, canvas removed, metrics `contextsLost: 1`, GPU disposal 6 geometries / 6 materials / 6 textures after unmount. |',
    )
    lines.push('')
    lines.push('### Phase 09 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/profile-settings.ts` (`ProfileEntitlement`, `profileRelationshipSchema`, `relationship` and `mutualFriendAvatars` on the profile view), `packages/contracts/src/appearance.ts` (`initialAppearanceForGender`, `defaultCollectionForGender`, nullable `profileCollection`), `packages/contracts/src/dto.ts` (`toBasicPublicProfile`, `toEntitledPublicProfile`), `packages/contracts/src/index.ts`, unit tests (71)',
    )
    lines.push(
      '- DB / API: `packages/db/src/repositories/profile-settings.ts` (entitlement projection, relationship + mutual friend avatars in `getProfileView`, default collection for new accounts), `packages/db/src/repositories/registration.ts` (initial appearance by gender), `apps/api/src/routes/profile.ts` (unchanged member-only guard; view served through the entitlement projection), integration tests',
    )
    lines.push(
      '- Web scene kit (`apps/web/src/components/profile/scene/`): `registry.ts`, `kit.ts`, `collections.ts`, `resources.ts`, `metrics.ts`, `SceneLighting.tsx`, `ParticleField.tsx`, `GlintSweep.tsx`, `SamuraiScene.tsx`, `SakuraScene.tsx`, `ExclusiveScene.tsx`, `ExclusiveCover.tsx`, `ProfileScenePreview.tsx`, `use-reduced-motion.ts`, `scene.test.ts`',
    )
    lines.push(
      '- Web profile UI: `components/profile/ProfileView.tsx` (rebuilt), `ProfileDotsMenu.tsx`, `CollectionBadge.tsx`, `components/PixelIcon.tsx` (`dots`, fixed `menu`, `sword`), `components/shell/ProfileShell.tsx` (profile variant with phone top/bottom bars), `components/shell/AccountMenu.tsx` (`variant="profile"`), `components/dashboard/DashboardView.tsx` (`ProfileScenePreview` banner), `lib/profile-api.ts` / `stores/profile.ts` / `lib/qa-fixture.ts` (profile views keyed by handle, relationship), `styles/components.css` (profile block incl. static cover filter, live cover art, phone layout); `app/profile/[id]/page.tsx`',
    )
    lines.push(
      '- Tests: `tests/e2e/phase09-profiles.spec.ts` (new, 13), `tests/e2e/phase08-member.spec.ts` (selectors and assertions updated to the rebuilt profile DOM, 19), `tests/visual/scenarios.mjs` (Phase 09 block: scenarios 14, 45, 46, 47, 52, 53 `ready` with `window.__GC_QA__.member` fixtures), `tests/integration/profile-settings.test.ts` (P09.01 block), contracts unit tests',
    )
    lines.push(
      '- Docs/tools: `docs/ASSET-PROVENANCE.md` (new), `docs/CONTRACTS.md` (new section 14 exclusive profile scenes, entitlement and relationships; change log renumbered to 15 with a Phase 09 row), `docs/UI-COVERAGE.md` (Phase 09 status, rows 14/45/46/47/52/53 EXACT, change log), `tools/gen-progress.mjs` (`PHASE_09_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures in `artifacts/actual/`',
    )
    lines.push('')
    lines.push('### Phase 09 unresolved decisions / risks', '')
    lines.push(
      '- **Reference captures show the covers at rest.** The isolated fixtures for 14/45-47/52-53 set `effectsEnabled: false` on the viewed profile so the cover is the untouched artwork; the live R3F scenes are verified in E2E against the production build and the real server-entitled flow mounts them whenever effects are on and motion is allowed.',
    )
    lines.push(
      '- **Friend and message actions are staged.** `Add friend`, `Respond to request`, `Message` and the chat shortcut open the existing honest staged notices and send nothing; real friend requests are Phase 10 and messaging Phase 13. `Request sent` is a disabled label.',
    )
    lines.push(
      '- **Artwork public-use rights are an owner decision.** `design/README.md` requires the owner to confirm public-use rights for the artwork, including character-based graphics, before launch. `docs/ASSET-PROVENANCE.md` records every asset and licence; the decision itself is open.',
    )
    lines.push(
      '- **No Docker/Redis, no git repository, minimum signup age default 16 provisional, policy drafts pending owner review** - unchanged from earlier phases.',
    )
    lines.push('', '### Phase 09 resume step', '')
    lines.push(
      'Phase 09 is complete (UI09 + P09.01-P09.04 PASS; screens 14, 45, 46, 47, 52, 53 EXACT, 29 / 54 EXACT + 2 DIFF; all gates green). Do not repeat it. Start **Phase 10** with `phases/10-*.txt` (friends, requests and blocking): the profile view already exposes `relationship` and `mutualFriendAvatars`, and the friends/blocks `StagedLink` entries become real routes when `/friends` is added to `IMPLEMENTED_ROUTES`. Server for captures/E2E: `pnpm --filter @getconnected/web build` and `pnpm --filter @getconnected/api build`, then `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` and `node apps/api/dist/server.js` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '10') {
    lines.push('### Phase 10 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/contracts build`, `pnpm --filter @getconnected/db build` (no `prisma generate`: no schema change), `pnpm --filter @getconnected/api build`, `pnpm --filter @getconnected/web build` | All packages built. Next.js build lists `/friends` and `/friends/requests`; all four exit 0. |',
    )
    lines.push(
      '| 2 | `pnpm format:check` | Exit 0 - "All matched files use Prettier code style!" |',
    )
    lines.push('| 3 | `pnpm lint` | Exit 0 - ESLint 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | Exit 0 - all workspace packages (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **85/85** (6 files; new `friends.test.ts` 14) - db **16/16** (2 files) - api **60/60** (7 files; new `social/guest-blocks.test.ts` 5) - web **220/220** (18 files; new `components/friends/friends.test.tsx` 18). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432, no `DATABASE_URL` override) | **128/128 PASS** in 7 files, incl. the new `friends.test.ts` (20 tests: self-request, concurrent duplicate and crossed requests, third-party acceptance, reject, cancel, remove, block in both directions with private fields hidden, unblock without restore, guest/anon denial, notifications surviving logout/login, privacy-filtered lookup, `canInteract`). |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts` (Edge 159 `msedge`, web on 127.0.0.1:3100, API on 127.0.0.1:4000, rebuilt bundles, CI empty so the suite starts its own servers) | **112 passed / 112** in 23.1 s: 102 prior (with `phase08-member.spec.ts` and `phase09-profiles.spec.ts` updated for live friends - phase09 profile GET count 6 -> 5) + new `phase10-friends.spec.ts` (10/10: 736px list geometry at x=352 with six rows and `Requests (3)` tab, presence dots, no writes on view; Add friend partial-handle rejection, send, duplicate 409, crossed invitation -> ACCEPTED + toast + Requests (2), unknown 404 neutral, self-send message, outgoing under Requests with Pending/Cancel, CSRF header on every write; Search preview privacy-filtered; three incoming requests Decline/Accept/Cancel then empty state; keyboard overflow menu + Remove + Block confirmation + private Blocked tab + Unblock without restore; Invite/chat staged notices; loading/error + Try again; guest signup dialog + panel + API 403; anonymous -> `/login`; phone 430x900 without horizontal overflow). |',
    )
    lines.push(
      '| 8 | `VISUAL_BASE_URL=http://127.0.0.1:3100 node tests/visual/capture.mjs 16 17 --out artifacts/actual` + `node design/qa/compare.cjs artifacts/actual 16 17`; then the 33-screen run `01 02 03 04 05 06 13 14 15 16 17 20 21 22 23 24 28 29 30 38 39 40 41 42 43 44 45 46 47 49 52 53 54` | **16 EXACT, 17 EXACT (0 px, 0 over 16, 2160x1440 each)**, re-confirmed after formatting and the final rebuild. Full run: 31 EXACT; 21 DIFF deliberate (2578 px / 2540 over 16, unchanged); 49 DIFF sub-visible (1841 px / 0 over 16, unchanged); 23 and 38 showed cold-Edge flakes in the batch (4 px and 1 px) and came back EXACT when recaptured alone (38 after retries at 7 px then 0). Ledger: 31 / 54 EXACT + 2 DIFF, 21 UNVERIFIED. |',
    )
    lines.push(
      '| 9 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | Gateway smoke 6/6; "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified" (`design/` untouched); HARNESS SMOKE PASS. |',
    )
    lines.push('')
    lines.push('### Phase 10 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/friends.ts` (new: `FRIENDS_LIST_LIMIT`, `GUEST_BLOCK_LIMIT`, `FRIEND_LOOKUP_NOT_FOUND`, `friendHandleSchema` / `friendHandleRequestSchema`, `blockCreateRequestSchema`, friend / incoming / outgoing / blocked row schemas, `friendCountsSchema`, `friendsOverviewSchema`, `friendLookupResponseSchema`, `FRIEND_REQUEST_OUTCOMES`, `FRIEND_ACTIONS`, `sendFriendRequestResponseSchema`, `friendActionResponseSchema`, `formatFriendHandle`, `friendMetaLine`, `isFriendsOverviewEmpty`), `packages/contracts/src/friends.test.ts` (new, 14 tests), `packages/contracts/src/dto.ts` (`profileViewSchema.incomingRequestId`), `packages/contracts/src/index.ts`',
    )
    lines.push(
      '- DB / API: `packages/db/src/repositories/friends.ts` (new: transactional send / accept / decline / cancel / remove / block / unblock, overview, exact-handle lookup, notifications), `packages/db/src/repositories/interaction.ts` (new: `canInteract`, `filterInteractable`, `INTERACTION_DENIAL_MESSAGES`), `apps/api/src/social/guest-blocks.ts` (+ `guest-blocks.test.ts`, 5 tests), `apps/api/src/routes/friends.ts` (new, 9 member-only endpoints), `apps/api/src/app.ts` (mounts friends routes), `tests/integration/friends.test.ts` (new, 20 tests)',
    )
    lines.push(
      '- Web: `app/friends/page.tsx`, `app/friends/requests/page.tsx`, `components/shell/FriendsShell.tsx`, `components/friends/FriendsView.tsx`, `FriendHandlePanel.tsx`, `FriendRowMenu.tsx`, `BlockMemberDialog.tsx`, `friends.test.tsx` (18 tests), `components/profile/ProfileView.tsx` (live `Add friend` / `Respond to request`), `components/shell/MemberShell.tsx` / `AccountMenu.tsx` / `MobileDrawer` (live friends link, `shell-wrap--friends`), `lib/friends-api.ts`, `lib/navigation.ts` (`IMPLEMENTED_ROUTES` adds `/friends`, `/friends/requests`; `public-links.test.ts` updated), `lib/qa-fixture.ts` (`window.__GC_QA__.member.friends`), `stores` wiring, `styles/components.css` (`.friends-*`, `.shell-wrap--friends`), public components/tests updated for the live friends links',
    )
    lines.push(
      '- Tests: `tests/e2e/phase10-friends.spec.ts` (new, 10), `tests/e2e/phase08-member.spec.ts` and `tests/e2e/phase09-profiles.spec.ts` (updated for live friends), `tests/visual/scenarios.mjs` (Phase 10 block: `FRIEND_SCENARIOS` 16, 17 `ready`)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (new section 15 friends, requests and blocking; change log renumbered to 16 with a Phase 10 row), `docs/UI-COVERAGE.md` (Phase 10 status, rows 16/17 EXACT, change log, tally 31 / 54), `tools/gen-progress.mjs` (`PHASE_10_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures in `artifacts/actual/16-friends.png` and `artifacts/actual/17-friend-requests.png`',
    )
    lines.push('')
    lines.push('### Phase 10 unresolved decisions / risks', '')
    lines.push(
      '- **Guest blocks are not yet cleared when the guest session ends.** `guestBlockStore.clear(browserRef)` exists, but `auth.endGuest` does not call it yet because the Phase 07 suite asserts that a guest live-state key survives ending the guest session in the same browser; cleanup today is TTL expiry (never renewed) plus `clear()` when the owner ends the guest session, and wiring it into end-guest is part of the Phase 16 live-state cleanup. With no Redis binary on this machine the store runs on the in-process `MemoryLiveState`.',
    )
    lines.push(
      '- **Request rows can show a presence dot when the sender shares presence.** The reference capture for 17 has no dots because the fixture senders are `OFFLINE`; an online sender who leaves `showPresence` on shows a dot, and a sender who turns it off shows none.',
    )
    lines.push(
      '- **Invite and the row chat glyph are staged.** They open the existing honest notices until Phases 16 (games) and 17 (messages); `canInteract` today guards lookup, requests and blocks, and its call sites in rooms/games/messages arrive with Phases 14/16/17.',
    )
    lines.push(
      '- **No Docker/Redis, no git repository, minimum signup age default 16 provisional, policy drafts pending owner review, artwork public-use rights open** - unchanged from earlier phases.',
    )
    lines.push('', '### Phase 10 resume step', '')
    lines.push(
      'Phase 10 is complete (UI10 + P10.01-P10.03 PASS, P10.04 PARTIAL; screens 16 and 17 EXACT, 31 / 54 EXACT + 2 DIFF; all gates green). Do not repeat it. Start **Phase 11** with `phases/11-*.txt`. Server for captures/E2E: `pnpm --filter @getconnected/web exec next start -p 3100 -H 127.0.0.1` and `node apps/api/dist/server.js` (restart after every rebuild).',
      '',
    )
  }
  if (phase.id === '11') {
    lines.push('### Phase 11 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/contracts build`, `pnpm --filter @getconnected/db build` (no schema change, no `prisma generate`), `pnpm --filter @getconnected/api build`, `pnpm --filter @getconnected/gateway build`, `pnpm --filter @getconnected/web build` | All exit 0. Next.js build lists `/connection` among the routes. |',
    )
    lines.push(
      '| 2 | `pnpm format:check` | Exit 0 - "All matched files use Prettier code style!" |',
    )
    lines.push('| 3 | `pnpm lint` | Exit 0 - ESLint 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | Exit 0 - all workspace packages (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **89/89** (7 files; `events.test.ts` extended) - db **16/16** (2 files) - api **72/72** (9 files; new `presence/service.test.ts`, `telemetry.test.ts`) - web **239/239** (20 files; new `stores/connection.test.ts` 15, `components/status/realtime.test.tsx` 4, `public.test.tsx` footer tests rewritten). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432, no `DATABASE_URL` override) | **140/140 PASS** in 8 files (52.6 s), incl. the new `tests/integration/realtime.test.ts` (12 tests: distinct eligible principals incl. zero, two tabs once, grace + revive + stale-lease expiry + abrupt loss, server restart, forbidden origins, malformed events/oversize/flood/idempotency, scoped friend presence, revocation on logout/guest end/password reset/suspend, telemetry). |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts tests/e2e/phase11-realtime.spec.ts` (Edge 159 `msedge`; real three-process topology: API 127.0.0.1:4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `PRESENCE_LEASE_SECONDS=4`, `PRESENCE_GRACE_SECONDS=1`; Next 127.0.0.1:3000; gateway 127.0.0.1:3100) | **5/5 passed**: 50 after three failed attempts with the draft kept in memory and restored on Reconnect; 39 stays distinct from 50 and the page returns when the network does; `/connection` direct and back home; real aggregate 0 -> 1 guest across two tabs -> no dip on tab close -> 0 after last tab + grace, one handshake, no duplicate listeners; live guest-session end revokes the socket and keeps live counts as anonymous. |',
    )
    lines.push(
      '| 8 | `pnpm test:e2e` (same topology, full suite) | **117 passed / 117** in 29.4 s: 112 prior specs (with the Phase 05 footer assertion now expecting the real `<n> online` count) + 5 new Phase 11 specs. |',
    )
    lines.push(
      '| 9 | `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 50 39 01` then `node design/qa/compare.cjs artifacts/actual 50 39 01`; then `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered` + `node design/qa/compare.cjs artifacts/actual` (servers: built API on 4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `next start` on 127.0.0.1:3000, gateway on 127.0.0.1:3100) | **50 EXACT, 39 EXACT, 01 EXACT** (0 px, 0 over 16; 2160x1449 / 2160x1440). Full run: 34 captured, **32 EXACT + 2 DIFF** (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16, both unchanged), 20 UNVERIFIED. 38 showed a 7 px cold-Edge batch flake and came back EXACT (0 px) when recaptured alone; the full compare was then re-run. |',
    )
    lines.push(
      '| 10 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | Gateway smoke 6/6; "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified" (`design/` untouched); HARNESS SMOKE PASS. |',
    )
    lines.push('')
    lines.push('### Phase 11 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/events.ts` (typed Phase 11 events, ack envelope, `SOCKET_ERROR_CODES`/messages, strict payload + snapshot + revoked + typing schemas, `SOCKET_LIMITS`, `CLIENT_SOCKET_EVENTS`), `events.test.ts`, `packages/contracts/src/live-keys.ts` (`presenceSite`, `telemetry`, `PRESENCE_KEY_PREFIX`, `REALTIME_TELEMETRY_METRICS`, TTLs `presenceSite` 120 / `telemetry` 48 h), `packages/contracts/src/env.ts` (`SOCKET_ALLOWED_ORIGINS`, `PRESENCE_LEASE_SECONDS`, `PRESENCE_GRACE_SECONDS`), `packages/contracts/src/index.ts`',
    )
    lines.push(
      '- API: `apps/api/src/socket.ts` (new: Socket.IO server, origin + session handshake, server-owned rooms, flood/guard/validation/idempotency pipeline, revalidation timer, auth-driven revocation, Redis adapter hook), `apps/api/src/presence/service.ts` (+ `service.test.ts`; lease table, distinct-principal count, grace, scoped friend presence, snapshot, sweep), `apps/api/src/telemetry.ts` (+ `telemetry.test.ts`), `apps/api/src/server.ts` (attaches the socket server), `apps/api/src/auth/service.ts` (`onRevoked` listener registry emitted on logout/password reset/guest end)',
    )
    lines.push(
      '- Gateway: `apps/gateway/src/server.ts` (WebSocket upgrade proxying for `/socket.io`, `/api/*` and `/socket.io` proxied to the API with `xfwd: true`, everything else to Next)',
    )
    lines.push(
      '- Web: `apps/web/src/lib/socket-api.ts`, `stores/connection.ts` (+ `connection.fake.ts`, `connection.test.ts`), `components/status/RealtimeBoundary.tsx`, `ConnectionRoute.tsx`, `realtime.test.tsx`, `app/connection/page.tsx`, `components/room/TypingIndicator.tsx`, `components/ui/LiveAvatar.tsx`, `components/public/PublicFooter.tsx` (real aggregate, checking/unavailable/stale copy), `app/layout.tsx` (boundary inside `OfflineBoundary`), live dots in `components/friends/FriendsView.tsx`, `FriendHandlePanel.tsx`, `components/dashboard/DashboardView.tsx`, `components/profile/ProfileView.tsx`, `styles/components.css` (`.realtime-children`, `.footer__stale`, `.conn-pill`, `.typing`), `components/public/public.test.tsx` (footer tests)',
    )
    lines.push(
      '- Tests/visual: `tests/integration/realtime.test.ts` (new, 12), `tests/e2e/phase11-realtime.spec.ts` (new, 5), `tests/e2e/playwright.config.ts` (real three-process gateway topology), `tests/e2e/phase05-public-pages.spec.ts` (footer expects the live count regex), `tests/visual/scenarios.mjs` (Phase 11 block: 50 `ready`; 39 and 01 notes updated)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 3 rewritten, section 16 new, section 5 `presence` row and section 10 presence bullet updated, change log now section 17 with a Phase 11 row), `docs/UI-COVERAGE.md` (Phase 11 status, row 50 EXACT, rows 39/01 updated, change log, tally 32 / 54), `tools/gen-progress.mjs` (`PHASE_11_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures `artifacts/actual/50-connection-error.png`, `39-error-and-offline-states.png`, `01-landing-page.png` + `artifacts/actual/comparison/report.json`',
    )
    lines.push('')
    lines.push('### Phase 11 unresolved decisions / risks', '')
    lines.push(
      '- **Redis adapter is unexercised at runtime.** `socket.ts` attaches `@socket.io/redis-adapter` when `REDIS_URL` is set and closes it with the engine, but there is no Redis binary or Docker on this machine, so multi-process fanout and sticky-session/transport affinity are documented (section 3.3) and compile-checked only; presence runs on the in-process `MemoryLiveState` adapter (`driver: memory`). This is the same environment gap as P01.05 and is why P11.02 is PARTIAL.',
    )
    lines.push(
      '- **E2E and captures now use the real gateway topology.** API on 127.0.0.1:4000 (`SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`), Next on 127.0.0.1:3000, gateway on 127.0.0.1:3100. Earlier notes that start `next start -p 3100` directly are historical; the gateway needs `GATEWAY_PORT=3100`, `GATEWAY_HOST=127.0.0.1`, `WEB_PORT=3000`, `API_INTERNAL_URL=http://127.0.0.1:4000`. Ensure ports 3000/3100/4000 are free before E2E runs because `reuseExistingServer` is on outside CI.',
    )
    lines.push(
      '- **Footer copy replaced.** `Checking online count...` (no real count yet), `<n> online` (real `presence:site` aggregate, `0 online` included), `Online count unavailable` (socket gave up), and a `- reconnecting...` suffix with `data-stale="true"` while the last real number is stale. The Phase 05 placeholder "Online count coming soon" no longer exists. Fixture `onlineCount` still seeds screen 01 only; fixture pages open no socket.',
    )
    lines.push(
      '- **Typing emission belongs to the chat phases.** The typed `typing:update` channel, expiry bound and `TypingIndicator` component exist and are unit-tested; the chat views (Phases 16/17) mount the indicator and emit updates.',
    )
    lines.push(
      '- **Cold-Edge batch flake on 38 (1-7 px) is unchanged** and is resolved by the registered `prepare` warm-up or a single recapture; 38 came back EXACT (0 px) when recaptured alone after the Phase 11 full run.',
    )
    lines.push(
      '- **No Docker/Redis, no git repository, minimum signup age default 16 provisional, policy drafts pending owner review, artwork public-use rights open** - unchanged from earlier phases.',
    )
    lines.push('', '### Phase 11 resume step', '')
    lines.push(
      'Phase 11 is complete (UI11 + P11.01, P11.03, P11.04 PASS; P11.02 PARTIAL - Redis adapter unexercised; screens 50, 39 and 01 EXACT, 32 / 54 EXACT + 2 DIFF; all gates green). Do not repeat it. Start **Phase 12** with the matching `phases/12-*.txt` prompt. E2E/captures run through the gateway: built API on 4000 (`SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`), `next start -p 3000 -H 127.0.0.1`, gateway on 3100 (`GATEWAY_PORT=3100 GATEWAY_HOST=127.0.0.1 WEB_PORT=3000 API_INTERNAL_URL=http://127.0.0.1:4000`), restart all three after every rebuild.',
      '',
    )
  }
  if (phase.id === '12') {
    lines.push('### Phase 12 evidence log', '')
    lines.push('| # | Command (cwd: project root unless noted) | Observed result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm --filter @getconnected/contracts build`, `pnpm --filter @getconnected/db build` (no schema change), `pnpm --filter @getconnected/api build`, `pnpm --filter @getconnected/gateway build`, `pnpm --filter @getconnected/web build` | All exit 0. Next.js build lists `/rooms` and `/matchmaking` among the routes. |',
    )
    lines.push(
      '| 2 | `pnpm format:check` | Exit 0 - "All matched files use Prettier code style!" |',
    )
    lines.push('| 3 | `pnpm lint` | Exit 0 - ESLint 0 errors, 0 warnings. |')
    lines.push(
      '| 4 | `pnpm typecheck` | Exit 0 - all workspace packages (TypeScript 6.0.3 strict incl. `noUncheckedIndexedAccess`). |',
    )
    lines.push(
      '| 5 | `pnpm test` (unit/component) | contracts **92/92** (8 files; new `matchmaking.test.ts` bits in `events.test.ts`/`live-keys`/`env`) - db **16/16** (2 files) - api **103/103** (11 files; new `matchmaking/scoring.test.ts` and `matchmaking/service.test.ts` 27) - web **246/246** (21 files; new `stores/matchmaking.test.ts` 7). |',
    )
    lines.push(
      '| 6 | `pnpm test:integration` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432, no `DATABASE_URL` override) | **150/150 PASS** in 9 files (69.7 s), incl. the new `tests/integration/matchmaking.test.ts` (10 tests: Duo match, idempotent re-join, conflict, dissolution, analytics deltas; Squad with odd dissimilar waiter and survival/dissolution; blocks; guest+member without durable guest identity; honest solo waiting + idempotent cancel; two tabs sharing one ticket/conflict/cancel; malformed and spoofed payloads; abrupt loss -> presence lapse -> abandoned once, reconnect idle, logout revocation releases the seat; committed room survives a presence lapse; server restart leaves no stale entry). Run alone twice: 10/10 both times. |',
    )
    lines.push(
      '| 7 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts tests/e2e/phase12-matchmaking.spec.ts` (Edge 159 `msedge`; real three-process topology: API 127.0.0.1:4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `PRESENCE_LEASE_SECONDS=4`, `PRESENCE_GRACE_SECONDS=1`, `MATCH_TICK_MS=150`; Next 127.0.0.1:3000; gateway 127.0.0.1:3100) | **3/3 passed**: anonymous `/rooms` and `/matchmaking` -> `/guest`; guest form -> real chooser (Duo then Squad, copy, 2/4 ringed avatars, no waiting claim) -> Duo search with ring-clipped wave, motif sibling, ticking `Duo room · mm:ss` clock, honest waiting, Cancel -> `/rooms` with no resume notice; two real guests matched into the same room with two real nickname chips and the same `/room/<id>` link, reload recovers; solo guest waits honestly while a second tab shows the shared resume notice and its Cancel closes the search in both tabs. |',
    )
    lines.push(
      '| 8 | `pnpm test:e2e` (same topology, full suite) | **120 passed / 120** in 40.3 s: 117 prior specs (phases 07/08/09 updated for live `/rooms`) + 3 new Phase 12 specs. |',
    )
    lines.push(
      '| 9 | `node tests/visual/capture.mjs 07 08 --base-url http://127.0.0.1:3100 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual` (servers: built API on 4000 with `SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `MATCH_TICK_MS=150`; `next start` on 127.0.0.1:3000; gateway on 127.0.0.1:3100) | **07 EXACT (0 px, 0 over 16, 2160x1440), 08 EXACT (0 px, 0 over 16, 2160x1440)** from the final rebuilt bundle. Full regression report regenerated: 36 captured, **34 EXACT + 2 unchanged recorded DIFF** (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16), 18 UNVERIFIED. |',
    )
    lines.push(
      '| 10 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | Gateway smoke 6/6; "DESIGN KIT OK" (`design/` untouched); HARNESS SMOKE PASS. |',
    )
    lines.push('')
    lines.push('### Phase 12 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/matchmaking.ts` (new: room types/capacities/game access, match states, weights 0.60/0.40, good-similarity line, scan/attempt/recent/history limits, strict queue/cancel/snapshot/match-found schemas, safe `RoomMember` views, snapshot shapes, analytics metric names) + tests, `events.ts` (`queue:join`, `queue:cancel`, `room:snapshot`, `match:found`, `QUEUE_CONFLICT`, `INELIGIBLE`, `SocketAck<MatchmakingSnapshot>`, `queueEventsPerWindow: 60`), `live-keys.ts` (queue/entry/reservation/room/recent/history keys + prefixes, `matchLock` TTL 5 s), `env.ts` (`MATCH_WIDEN_AFTER_SECONDS` 1-120 default 6, `MATCH_TICK_MS` 100-5000 default 500), `auth.ts` (`PUBLIC_SOCKET_EVENTS`), `index.ts`',
    )
    lines.push(
      '- DB: `packages/db/src/repositories/matchmaking.ts` (new: `matchmakingRepository` - eligibility check, profile/interest/hobby loader, blocked pairs, member pair key; reuses existing tables, no migration), `packages/db/src/index.ts`',
    )
    lines.push(
      '- API: `apps/api/src/matchmaking/scoring.ts` (+ `scoring.test.ts`), `apps/api/src/matchmaking/service.ts` (+ `service.test.ts`; queue/reservation/room state machine, atomic reserve/commit under the match lock, bounded worker, widening, recent-partner avoidance, abandonment, durable analytics through `adminRepository.incrementAnalytics`), `apps/api/src/socket.ts` (matchmaking handlers and `emitMatch` into server-owned member/guest rooms, `guestRoom`, revocation release **before** presence removal/disconnect, worker start), `apps/api/src/server.ts` / `app.ts` wiring',
    )
    lines.push(
      '- Gateway: `apps/gateway/src/server.ts` (request/socket `error` handlers and upgrade-socket `error` handler - a browser aborting mid-flight previously raised an unhandled `write ECONNABORTED` and crashed the gateway)',
    )
    lines.push(
      '- Web: `apps/web/src/app/rooms/page.tsx`, `app/matchmaking/page.tsx`, `components/rooms/RoomsView.tsx` (sync gated on the realtime `connected` status so a fresh tab receives the resume snapshot), `components/rooms/MatchmakingView.tsx`, `styles/rooms.css`, `stores/matchmaking.ts` (+ `matchmaking.test.ts`), `stores/connection.ts` (`onMatchFound`, `emitQueueJoin`, `emitQueueCancel`, `emitRoomSnapshot`), `lib/qa-fixture.ts` (`MatchmakingQaFixture`), `lib/navigation.ts` (`/rooms`, `/matchmaking` live), `components/auth/AccountView.tsx` (open-destinations copy), `components/shell/PublicHeader`/guest entry links to `/rooms` (Phase 07/08/09 tests updated accordingly)',
    )
    lines.push(
      '- Tests/visual: `tests/integration/matchmaking.test.ts` (new, 10), `tests/e2e/phase12-matchmaking.spec.ts` (new, 3), `tests/e2e/playwright.config.ts` (`MATCH_TICK_MS` for the E2E API), `tests/e2e/phase07-auth.spec.ts`, `phase08-member.spec.ts`, `phase09-profiles.spec.ts` (live `/rooms`), `tests/visual/scenarios.mjs` (Phase 12 block: 07 and 08 `ready`), web unit tests updated for live `/rooms` (`public-links.test.ts`, `public.test.tsx`, `auth.test.tsx`, `signup.test.tsx`)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 17 new; section 3.1/3.2 extended, change log renumbered to 18 with a Phase 12 row), `docs/UI-COVERAGE.md` (Phase 12 status, rows 07/08 EXACT, change log, tally 34 / 54), `tools/gen-progress.mjs` (`PHASE_12_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures `artifacts/actual/07-room-selection.png`, `08-matchmaking.png` + `artifacts/actual/comparison/report.json`',
    )
    lines.push('')
    lines.push('### Phase 12 unresolved decisions / risks', '')
    lines.push(
      '- **Matchmaking lives on the in-process live-state adapter here.** Queues, entries, reservations, rooms, the member-only history and the match lock are all addressed through `liveState` / `liveKeys` (memory and Redis adapters share the layout), but with no Redis binary on this machine only the memory adapter is exercised; Redis atomicity under several API instances is unverified at runtime, as in P01.05/P11.02.',
    )
    lines.push(
      '- **`/room/<roomId>` is a Phase 13 route.** `match:found` and the `in_room` view already carry the real room id and link to `/room/<roomId>`, which does not exist yet; the in-room views belong to Phases 13/14+.',
    )
    lines.push(
      '- **Analytics are durable counters only.** Matched wait latency (`matchmaking_wait_ms` / `_samples`) and abandonment (`matchmaking_abandoned`, `_wait_ms`, `_samples`) are separated by design; the dashboard reading them is Phase 21. No per-user timing rows and no durations in logs.',
    )
    lines.push(
      '- **Revocation order matters.** `socket.ts` now calls `matchmaking.release(ref)` before presence removal/disconnect; reversing it lets the worker count a logged-out member as a stale-socket abandonment (found under full integration-suite load and fixed).',
    )
    lines.push(
      '- **Gateway abort hardening.** Aborted browser requests/websockets now destroy only their own socket; without this a cancelled page load could crash the gateway (`ECONNABORTED`).',
    )
    lines.push(
      '- **Guests stay ephemeral.** Guests can join queues with their live nickname session but get no `recentPartners` or `matchHistory` keys and no durable identity; guest abandonment analytics are recorded under the room-type dimension only.',
    )
    lines.push(
      '- **No Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 gaps, minimum signup age default 16 provisional, policy drafts pending owner review, artwork public-use rights open, 21 and 49 recorded DIFFs** - unchanged from earlier phases.',
    )
    lines.push('', '### Phase 12 resume step', '')
    lines.push(
      'Phase 12 is complete (UI12 + P12.01-P12.05 PASS; screens 07 and 08 EXACT, 34 / 54 EXACT + 2 DIFF; all gates green). Do not repeat it. Start **Phase 13** with the matching `phases/13-*.txt` prompt. E2E/captures run through the gateway: built API on 4000 (`SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `MATCH_TICK_MS=150` for E2E/visual), `next start -p 3000 -H 127.0.0.1`, gateway on 3100 (`GATEWAY_PORT=3100 GATEWAY_HOST=127.0.0.1 WEB_PORT=3000 API_INTERNAL_URL=http://127.0.0.1:4000`), restart all three after every rebuild.',
      '',
    )
  }
  if (phase.id === '13') {
    lines.push('### Phase 13 evidence log', '')
    lines.push('| # | Check | Result |')
    lines.push('|---|---|---|')
    lines.push(
      '| 1 | `pnpm test` (contracts, db, api, web) | contracts **97/97** (9 files), db **16/16** (2 files), api **123/123** (13 files), web **270/270** (24 files). |',
    )
    lines.push(
      '| 2 | `pnpm test:integration` (built `apps/api/dist/server.js` + local PostgreSQL 19 on 127.0.0.1:5432, isolated database per file) | **160/160 PASS** in 10 files, incl. the new `tests/integration/moderation.test.ts` (10 tests: allowed text + violations 1-4 + retry replay + member rows; fifth violation -> 600 s penalty, eviction, rows, HTTP state on another device; two tabs at once; room switch + reconnect keep the count; spam throttling and payload validation separate from abuse; guest browser-cookie enforcement and fail-closed without `gc_browser`; penalized guest evicted from the matched room with the partner released (regression for the matchmaking-vs-moderation ref); appeals behind CSRF stored for owner review; real 6-second deadline with the API restarted on `MODERATION_PENALTY_SECONDS=6`: denied before expiry, 4 lifelines restored after it; API log never contains rejected text). |',
    )
    lines.push(
      '| 3 | `pnpm exec playwright test --config tests/e2e/playwright.config.ts tests/e2e/phase13-moderation.spec.ts` (Edge 159 `msedge`; API 127.0.0.1:4000, Next 127.0.0.1:3000, gateway 127.0.0.1:3100) | **1/1 passed** (7.3 s alone): two real one-time guests matched into a Duo room; the offender opens `/room/:id` ("4 of 4 lifelines remaining"); strikes 1-4 sent through the real socket with the browser guest cookies draw the private dialog down 3, 2, 1 and the Final warning with 0 lives, name the rule, and the peer never receives a dialog; Escape and "I understand" close only the modal while "Room rules" follows the server; fifth violation -> `PENALTY_ACTIVE` and `/penalty` with the copy, a really ticking `09:xx minutes remaining` timer sourced from the server; the partner is released to "No search running." within 20 s; reload, second tab, direct `/room/:id` and the room chooser all resolve to `/penalty`; raw `queue:join` is refused `PENALTY_ACTIVE`; short appeal text shows the validation error, a valid appeal shows "Review requested. Reference <uuid>." while the pause and timer stay; no page errors. |',
    )
    lines.push(
      '| 4 | `pnpm test:e2e` (full suite, same topology) | **121 passed / 121** in 95 s. One worker by default (`tests/e2e/playwright.config.ts`: `workers: Number(process.env.E2E_WORKERS ?? 1)`): every spec shares ONE real API process, and phases 11-13 assert server-global state (site-wide "0 online", the single Duo/Squad queues); with parallel workers those specs queued against and counted each other (4 false failures). Phase 04 guest-privacy assertion updated to the new HttpOnly `gc_browser` cookie. |',
    )
    lines.push(
      '| 5 | `node tests/visual/capture.mjs 25 48 --base-url http://127.0.0.1:3100 --out artifacts/actual` then `node design/qa/compare.cjs artifacts/actual 25 48` (servers: built API on 4000, `next start` on 127.0.0.1:3000, gateway on 3100) | **25 EXACT (0 px, 0 over 16, 2160x1440), 48 EXACT (0 px, 0 over 16, 2160x1440)** from the final rebuilt bundle. Full report regenerated: 36 captured, **34 EXACT + 2 unchanged recorded DIFF** (21 deliberate 2578 px / 2540 over 16; 49 sub-visible 1841 px / 0 over 16), 18 UNVERIFIED. |',
    )
    lines.push(
      '| 6 | `pnpm format`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | All exit 0 after the final edits. |',
    )
    lines.push(
      '| 7 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | Gateway smoke 6/6 in 1 s; "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified"; HARNESS SMOKE PASS. |',
    )
    lines.push('')
    lines.push('### Phase 13 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/moderation.ts` (new: rules version `2026.12-v1`, six categories/rules with labels and summaries, `LIFELINES_MAX`, `PENALTY_SECONDS`, message length, spam budget, appeal limits, `gc_browser` cookie, surfaces, strict payload/state/warning/penalty/ack/appeal schemas, `warningCopy`, `formatCountdown`, analytics metric names) + `moderation.test.ts`, `events.ts` (`chat:send`, `moderation:sync`, `moderation:warning`, `moderation:state`, `chat:message`; error codes `MESSAGE_BLOCKED`, `PENALTY_ACTIVE`, `SPAM_THROTTLED`, `MODERATION_UNAVAILABLE`, `ROOM_UNAVAILABLE`; flood buckets `chat` and `moderation`), `live-keys.ts` (`moderationLock`, `moderationDedupe`, `moderationDedupePrefix`), `env.ts` (`MODERATION_PENALTY_SECONDS`), `index.ts`',
    )
    lines.push(
      '- DB: `packages/db/src/repositories/moderation.ts` (new: `confirmViolation` advisory-locked transaction over `moderation_events` + `penalties`, state snapshot, appeals, no migration)',
    )
    lines.push(
      '- API: `apps/api/src/moderation/classifier.ts` (+ tests: trilingual versioned dictionaries and detection pipeline), `apps/api/src/moderation/service.ts` (+ tests: `moderateAndAuthorize`, dedupe replay, spam budget, penalty check, guest/member commit, eviction outcome, appeals), `apps/api/src/routes/moderation.ts` (`GET /api/moderation/state`, `POST /api/moderation/appeal`), `apps/api/src/socket.ts` (`chat:send`, `moderation:sync`, `penalty_applied` eviction with `principalRefOf`, browser ref from the `gc_browser` cookie, guest eligibility), `apps/api/src/auth/service.ts` (`browser()`, `guestBrowserRef()`), `apps/api/src/matchmaking/service.ts` (exports `principalRefOf`), `apps/api/src/app.ts` / `server.ts` wiring',
    )
    lines.push(
      '- Web: `apps/web/src/stores/moderation.ts` (+ `moderation.test.ts`), `lib/moderation-api.ts` (+ `moderation-api.test.ts`), `stores/connection.ts` wiring, `components/moderation/WarningOverlay.tsx`, `components/moderation/PenaltyView.tsx`, `components/moderation/moderation.test.tsx`, `components/room/RoomRulesLifelines.tsx`, `components/room/RoomView.tsx`, `app/penalty/page.tsx`, `styles/moderation.css`, `components/rooms/MatchmakingView.tsx` (poll `room:snapshot` while in a room), `components/rooms/RoomsView.tsx` (`PENALTY_ACTIVE` -> `/penalty`), `lib/qa-fixture.ts` (`PenaltyQaFixture`, `room.warning`), `lib/navigation.ts` (`/penalty`), `lib/public-links.test.ts`',
    )
    lines.push(
      '- Tests/visual: `tests/integration/moderation.test.ts` (new, 10), `tests/e2e/phase13-moderation.spec.ts` (new, 1), `tests/e2e/playwright.config.ts` (`workers: 1` default, `E2E_WORKERS` override), `tests/e2e/phase04-design-system.spec.ts` (`gc_browser` cookie expectation), `tests/visual/scenarios.mjs` (Phase 13 block: 25 and 48 `ready`)',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 18 new: gate, classifier, detection limitations, member/guest state, fail-closed behaviour, HTTP routes, eviction keys; section 19 change log row), `docs/UI-COVERAGE.md` (Phase 13 status, rows 25/48 EXACT, change log, tally 34 / 54), `tools/gen-progress.mjs` (`PHASE_13_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`; real captures `artifacts/actual/25-penalty-countdown.png`, `artifacts/actual/48-final-warning.png` + `artifacts/actual/comparison/report.json`',
    )
    lines.push('')
    lines.push('### Phase 13 unresolved decisions / risks', '')
    lines.push(
      '- **Redis lock path is compile-only here.** Guest moderation uses `liveKeys.moderationLock` + `moderationDedupe` through `liveState`; with no Redis binary on this machine only the in-process `MemoryLiveState` `withLock` path is exercised. Member atomicity is PostgreSQL advisory-locked and fully exercised.',
    )
    lines.push(
      '- **Guest enforcement is abuse friction, not identity.** The `gc_browser` cookie is HttpOnly, 24 h, separate from the guest session cookie (a new guest session in the same browser inherits the lifelines/penalty), but clearing cookies, a private window or another browser yields a new key and fresh guest lifelines. Documented in `docs/CONTRACTS.md` section 18; never claimed foolproof.',
    )
    lines.push(
      '- **Classifier limits are documented, not hidden.** Versioned dictionary/contextual rules for English, Banglish and Bangla script; sarcasm, coded slang, image-only abuse and spacing/punctuation inside Bangla words are not detected; benign mentions of dictionary words are blocked like any other message and the review request on `/penalty` is the remedy. Owner review of appeals is Phase 20.',
    )
    lines.push(
      '- **Matchmaking eviction key distinction.** `matchmaking.release` keys entries by `m:<userId>` / `g:<guestId>` (`principalRefOf`), while moderation keys guests by `b:<browserRef>`; using the moderation ref silently skipped guest eviction (found by the Phase 13 E2E, fixed and pinned by an integration regression test).',
    )
    lines.push(
      '- **E2E runs one worker by default.** One shared API process serves all specs; phases 11-13 assert server-global presence/queue state. `E2E_WORKERS` overrides for specs that do not share global state.',
    )
    lines.push(
      '- **Anonymous visitors now receive `gc_browser`.** The Phase 04 guest-privacy test was updated to expect exactly this HttpOnly, `SameSite=Lax`, `Path=/` cookie (not `Secure` in local http).',
    )
    lines.push(
      '- **Not in this phase:** the live chat composer and message list on `/room/:id` (Phase 14), private messages and the `dm` surface caller (Phase 16), report/evidence flows and owner review screens (Phases 15/20), moderation analytics counters (Phase 21).',
    )
    lines.push(
      '- **No Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 gaps, minimum signup age default 16 provisional, policy drafts pending owner review, artwork public-use rights open, 21 and 49 recorded DIFFs** - unchanged from earlier phases.',
    )
    lines.push('', '### Phase 13 resume step', '')
    lines.push(
      'Phase 13 is complete (UI13 + P13.01-P13.05 PASS; screens 25 and 48 EXACT, 34 / 54 EXACT + 2 DIFF; all gates green; full E2E 121 with one worker). Do not repeat it. Start **Phase 14** with the matching `phases/14-*.txt` prompt (Duo and Squad real-time chat on `/room/:id`, screens 09 and 10). E2E/captures run through the gateway: built API on 4000 (`SOCKET_ALLOWED_ORIGINS=http://127.0.0.1:3100`, `MATCH_TICK_MS=150`), `next start -p 3000 -H 127.0.0.1`, gateway on 3100, restart all three after every rebuild.',
      '',
    )
  }
  if (phase.id === '17') {
    lines.push('', '### Phase 17 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` | exit 0 (contracts, db, api, gateway, web production bundle). |',
    )
    lines.push(
      '| 2 | `pnpm test` | exit 0: contracts 133, db 16, api 136, web 457 (incl. new `stores/game.test.ts` 19, `lib/game-format.test.ts` 13, `components/games/games.test.tsx` 29, plus `lib/game-sound.test.ts` and `lib/game-engines.test.ts`). |',
    )
    lines.push(
      '| 3 | `pnpm test:integration` | exit 0: 193 tests in 14 files (incl. new `tests/integration/games.test.ts` 10: lifecycle, consent, decline/expiry, racing invitations, forged seat/result, duplicate action, reconnect, penalty eviction, settle-once, rematch, Squad Chess denial). |',
    )
    lines.push(
      '| 4 | `pnpm test:e2e` (`CI=1`) | exit 0: 136 passed (3.1 m) through the real gateway topology with `GAMES_TEST_ADAPTER=true`; incl. new `tests/e2e/phase17-games.spec.ts` 4 (Duo lifecycle, Squad Chess denial + four-seat Ludo, sound unlock/mute, Games view). `phase08-member` and `phase09-profiles` were updated because `/games` is a real link now. |',
    )
    lines.push('| 5 | `pnpm smoke` | 6/6 checks passed. |')
    lines.push(
      '| 6 | `node design/qa/compare.cjs artifacts/actual 51` then full | 51: DIFF 424 changed px / 0 over 16 (sub-visible, max channel delta 1, 2160x1440). Full 54 rows: **40 EXACT + 5 DIFF + 9 UNVERIFIED** (DIFF: 21 deliberate 2578/2540, 26 sub-visible 959/0, 27 sub-visible 14/0, 49 sub-visible 1841/0, 51 sub-visible 424/0; UNVERIFIED: 11, 12, 31-37). |',
    )
    lines.push(
      '| 7 | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm verify:design` | all exit 0; "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified". |',
    )
    lines.push('', '### Phase 17 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/games.ts` (new), `events.ts` (`game:command`, `game:action`, `game:sync`, `game:update`; `GAME_UNAVAILABLE`, `GAME_CONFLICT`, `ILLEGAL_ACTION`), `live-keys.ts` (`game`, `gameLock`), `env.ts` (`GAMES_TEST_ADAPTER`, `GAME_INVITE_TTL_SECONDS`), `index.ts`, `events.test.ts`.',
    )
    lines.push(
      '- API: `apps/api/src/games/{adapter,registry,test-adapter,service}.ts` + `games.test.ts` (5), `routes/games.ts` (`GET /api/games`), `socket.ts`, `app.ts`; integration `tests/integration/games.test.ts` (10).',
    )
    lines.push(
      '- Web: `stores/game.ts` (+ `game.test.ts` 19), `stores/connection.ts`, `stores/matchmaking.ts`, `lib/game-engines.ts`, `lib/game-format.ts` (+ test 13), `lib/game-sound.ts`, `lib/room-sound.ts`, `lib/games-api.ts`, `lib/navigation.ts`, `components/games/{GameInviteOverlay,GameBoard,GamePanels,GamesView}.tsx` + `games.test.tsx` (29), `components/room/RoomLive.tsx`, `components/room/RoomPanels.tsx`, `components/status/MemberInboxBridge.tsx`, `app/games/page.tsx`, `styles/games.css`, `app/globals.css`.',
    )
    lines.push(
      '- Tests/visual: `tests/e2e/phase17-games.spec.ts` (4), `tests/e2e/playwright.config.ts` (`GAMES_TEST_ADAPTER=true`), `tests/e2e/phase08-member.spec.ts` and `phase09-profiles.spec.ts` (live `/games` link), `tests/visual/scenarios.mjs` (Phase 17 block: scenario 51), `artifacts/actual/51-game-invitation.png`.',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 22 new, change log now section 23 with a Phase 17 row), `docs/UI-COVERAGE.md` (Phase 17 status, row 51, change log), `tools/gen-progress.mjs` (`PHASE_17_STATUS`, snapshot, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`.',
    )
    lines.push('', '### Phase 17 unresolved decisions / risks', '')
    lines.push(
      '- **Real engines arrive in Phases 18-19.** The lifecycle is exercised through the deterministic test-only adapter (`test-race`), registered only when `NODE_ENV !== "production" && GAMES_TEST_ADAPTER === "true"`. Production exposes no adapter, so `GET /api/games` reports both games `ready: false` until the Ludo (Babylon.js, Phase 18) and Chess (Three.js, Phase 19) adapters are registered.',
    )
    lines.push(
      '- **Live game state is in-process here.** Game records and the per-room game lock run on the in-process `MemoryLiveState` because no Redis binary exists on this machine; multi-instance rooms need Redis (P01.05 / P11.02 gap unchanged).',
    )
    lines.push(
      '- **Guests play without persistence.** A guest seat plays under its ephemeral guest id; settlement only updates member seats, so guest games never create a durable identity or statistics.',
    )
    lines.push(
      '- **51 is sub-visible DIFF, not EXACT.** 424 pixels differ, none above a channel delta of 1 (frame anti-aliasing rows); the capture uses the isolated presentation-only overlay fixture over the generic blurred backdrop so the invitation copy matches the reference, while the live overlay is covered by E2E and component tests.',
    )
    lines.push(
      '- **Not in this phase:** real Ludo and Chess boards/rules (Phases 18-19), owner review and admin screens (Phases 19-21), Redis-backed multi-instance game state, mobile browser runs (desktop Edge only in the automated E2E suite).',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 gaps, minimum signup age 16 provisional, policy drafts pending owner review, artwork public-use rights open, 21 deliberate DIFF and 26/27/49/51 sub-visible DIFFs.',
    )
    lines.push('', '### Phase 17 resume step', '')
    lines.push(
      'Phase 17 is complete (UI17 + P17.01-P17.05 PASS; screen 51 captured, 40 / 54 EXACT + 5 DIFF, 9 UNVERIFIED; all gates green; full E2E 136). Do not repeat it. Start **Phase 18** with the matching `phases/18-*.txt` prompt (authoritative Ludo for two and four players, `docs/LUDO.md`, Babylon.js layer, screen 11 on `/room/:id/ludo`).',
      '',
    )
  }
  if (phase.id === '18') {
    lines.push('', '### Phase 18 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` | exit 0 (contracts, db, api, gateway, web production bundle incl. `/room/[id]/ludo`). |',
    )
    lines.push(
      '| 2 | `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | All exit 0; ESLint 0 errors / 0 warnings; Prettier "All matched files use Prettier code style!"; TypeScript 6.0.3 strict across all workspace packages. |',
    )
    lines.push(
      '| 3 | `pnpm test` | exit 0: contracts **133/133** (12 files), db **16/16** (2 files), api **166/166** (16 files; incl. new `src/games/ludo.test.ts` 30), web **540/540** (44 files; incl. new `lib/ludo.test.ts` 18, `lib/engines/ludo-plan.test.ts` 15, `lib/engines/ludo-mount.test.tsx` 10, `components/ludo/ludo.test.tsx` 11, `components/ludo/ludo-live.test.tsx` 25, `components/games/games.test.tsx` 33). |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **195/195** in 15 files (incl. new `tests/integration/ludo.test.ts` 2: seeded Duo game played to all_ranked with ranks, one-time settlement, rematch vote/decline/fresh consent and the refusal matrix; Squad game with turn order, crypto die, identical state on two fresh reconnecting sockets, abort on room:leave). |',
    )
    lines.push(
      '| 5 | `pnpm test:e2e` (`CI=1`) | exit 0: **138 passed** (3.2 m) through the real gateway topology with `GAMES_TEST_ADAPTER=true` and `GAMES_TEST_RACE_GAMES=chess` (real Ludo everywhere, deterministic race override only for Chess until Phase 19); incl. new `tests/e2e/phase18-ludo.spec.ts` 2 (Squad board route screen 11 with chat, a full live turn and Back to chat; Duo in-room board with a real reload preserving the pending roll and alternating turn), the rewritten Squad tail of `phase17-games.spec.ts` playing real Ludo, and a socket-ready retry guard on one `phase12-matchmaking.spec.ts` row click. |',
    )
    lines.push('| 6 | `pnpm smoke` | 6/6 checks passed. |')
    lines.push(
      '| 7 | `pnpm verify:design`, `pnpm test:visual:smoke` | "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified"; HARNESS SMOKE PASS. |',
    )
    lines.push(
      '| 8 | `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --only 11` then `node design/qa/compare.cjs artifacts/actual 11` and full `node design/qa/compare.cjs artifacts/actual` | 11 captured (2160x1440); 11 **DIFF sub-visible: 2 changed px / 0 over 16** (max channel delta 1). Full 54 rows: **40 EXACT + 6 DIFF + 8 UNVERIFIED**. |',
    )
    lines.push('', '### Phase 18 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/ludo.ts` (new: shared geometry and coordinate table helpers), `env.ts` (`GAMES_TEST_RACE_GAMES` = all | chess, optional, non-production test override only), built `dist` re-exported by the API.',
    )
    lines.push(
      '- API: `apps/api/src/games/ludo.ts` (new: `createLudoAdapter({ rollDie })`, `rollCryptoDie`, `createSeededLudoDie`, `legalLudoTokens`; default variant per docs/LUDO.md) + `ludo.test.ts` (30), `registry.ts` (real Ludo in every environment; race override narrowed by `GAMES_TEST_RACE_GAMES`), `test-adapter.ts`, `adapter.ts`, `games.test.ts`.',
    )
    lines.push(
      '- Web: `lib/ludo.ts` (+ `ludo.test.ts` 18), `lib/ludo-engine.ts`, `lib/engines/ludo.ts` (+ `ludo-plan.test.ts` 15, `ludo-mount.test.tsx` 10: lazy Babylon.js orthographic layer, plan, disposal, no-WebGL fallback), `components/ludo/{LudoBoard,LudoParts,LudoFixture,LudoLive,LudoRoom}.tsx` (+ `ludo.test.tsx` 11, `ludo-live.test.tsx` 25), `styles/ludo.css`, `app/room/[id]/ludo/page.tsx` (route `/room/:id/ludo`), `components/games/{GameBoard,GamePanels}.tsx` (real-Ludo stage branch, `legalActionLabel`, `Open Ludo board` link) + `games.test.tsx` (33).',
    )
    lines.push(
      '- Docs: `docs/LUDO.md` (new: rules, coordinate table, finishing, snapshot, screen-11 mapping).',
    )
    lines.push(
      '- Tests/visual: `tests/integration/ludo.test.ts` (new, 2), `tests/e2e/phase18-ludo.spec.ts` (new, 2), `tests/e2e/playwright.config.ts` (`GAMES_TEST_RACE_GAMES=chess`), `tests/e2e/phase17-games.spec.ts` (Squad tail plays real Ludo), `tests/e2e/phase12-matchmaking.spec.ts` (socket-ready retry), `tests/visual/scenarios.mjs` (scenario 11 registered `ready`, owner 18), `artifacts/tmp/start-cap.ps1` (`GAMES_TEST_RACE_GAMES=chess`).',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 23 new, change log now section 24 with a Phase 18 row), `docs/UI-COVERAGE.md` (Phase 18 status, row 11, change log), `tools/gen-progress.mjs` (`PHASE_18_STATUS`, `COMPLETED[18]`, this block), `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`.',
    )
    lines.push('', '### Phase 18 unresolved decisions / risks', '')
    lines.push(
      '- **11 is sub-visible DIFF, not EXACT.** 2 pixels differ (points (981,460) and (1089,460), max channel delta 1) on the centre-diamond conic edge; everything else matches the approved reference at 2160x1440. The capture uses the isolated presentation-only Ludo fixture over LudoLive; live play is covered by the integration and E2E suites.',
    )
    lines.push(
      '- **Chess still runs the deterministic race override in the E2E API.** Real Ludo is registered in every environment; `GAMES_TEST_RACE_GAMES=chess` narrows the test-only override to Chess until Phase 19 supplies the real Chess engine. Production registers no test adapter. `tests/integration/games.test.ts` is unchanged because it leaves `GAMES_TEST_RACE_GAMES` unset (override for both games).',
    )
    lines.push(
      '- **Live game state and locks stay in-process here.** No Redis binary exists on this machine, so the pending roll, the game record and the per-room game lock live in `MemoryLiveState`; multi-instance rooms still need Redis.',
    )
    lines.push(
      '- **Babylon.js layer is lazy and optional.** The engine chunk is imported only when a live game mounts on `/room/:id/ludo`; without WebGL, with reduced motion or if the chunk fails the same DOM board plays the game (`data-ludo-engine="unavailable"`). Mobile browser runs are still not in the automated E2E suite (desktop Edge only).',
    )
    lines.push(
      '- **Socket rate limit shapes long scripted games.** `game:command` / `game:action` / `game:sync` share one 120-events-per-minute bucket per socket; the integration play-out rotates a seat onto a fresh socket on `RATE_LIMITED`, and real play is far below that rate.',
    )
    lines.push(
      '- **Not in this phase:** real Chess (Phase 19), owner review and admin screens (Phases 20-21), Redis-backed multi-instance live state, mobile browser runs.',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 gaps, minimum signup age 16 provisional, policy drafts pending owner review, artwork public-use rights open owner decision.',
    )
    lines.push('', '### Phase 18 resume step', '')
    lines.push(
      'Phase 18 is complete (UI18 + P18.01-P18.05 PASS; screen 11 captured, 40 / 54 EXACT + 6 DIFF, 8 UNVERIFIED; all gates green; full E2E 138). Do not repeat it. Start **Phase 19** with the matching `phases/19-*.txt` contract.',
      '',
    )
  }
  if (phase.id === '19') {
    lines.push('', '### Phase 19 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` | exit 0 (contracts, db, api, gateway, web production bundle incl. `/room/[id]/chess`). |',
    )
    lines.push(
      '| 2 | `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | All exit 0; ESLint 0 errors / 0 warnings; Prettier "All matched files use Prettier code style!"; TypeScript 6.0.3 strict, noUncheckedIndexedAccess clean. |',
    )
    lines.push(
      '| 3 | `pnpm test` | exit 0: contracts **133/133** (12 files), db **16/16** (2 files), api **199/199** (18 files; incl. new `src/games/chess.test.ts` 33), web **641/641** (48 files; incl. Chess 101 in `lib/chess.test.ts`, `lib/engines/chess-mount.test.tsx`, `components/chess/chess.test.tsx`, `components/chess/chess-live.test.tsx`, and `components/games/games.test.tsx` 33 updated for the default Blitz 5 + 0 invitation and `timeControl: null` rematches). |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **201/201** in 16 files (incl. new `tests/integration/chess.test.ts` 6: Duo match with Scholar mate, settlement rows and rematch clock vote; agreed draw; resignation FORFEIT; two 30 s clocks timing out in parallel; Squad refuses Chess and clocked Ludo; reconnect then threefold repetition). |',
    )
    lines.push(
      '| 5 | `pnpm test:e2e` (`CI=1`) | exit 0: **142 passed** (3.6 m) through the real gateway topology with both real adapters and no test adapter: new `tests/e2e/phase19-chess.spec.ts` 4 (screen 12 Duo match with agreed 3 + 2 clock, rotate, chat, Scholar mate, frozen clocks and Rapid rematch; in-room underpromotion, draw offer declined then agreed, untimed rematch, resignation; WebGL blocked fallback; reduced motion) and the `tests/e2e/phase17-games.spec.ts` Duo test rewritten for real Chess. |',
    )
    lines.push('| 6 | `pnpm smoke` | 6/6 checks passed. |')
    lines.push(
      '| 7 | `pnpm verify:design`, `pnpm test:visual:smoke` | "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified"; HARNESS SMOKE PASS. |',
    )
    lines.push(
      '| 8 | `node tests/visual/capture.mjs 12 --base-url http://127.0.0.1:3100` twice, then `node tests/visual/capture.mjs --registered --base-url http://127.0.0.1:3100` and `node design/qa/compare.cjs artifacts/actual` | **12 EXACT** on two consecutive captures (0 changed pixels, 0 over 16, 2160x1440); 47/47 registered screens captured; full report **40 EXACT + 7 DIFF + 7 UNVERIFIED**. |',
    )
    lines.push('', '### Phase 19 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/chess.ts` (new: `CHESS_START_FEN`, colour/piece/promotion schemas, `CHESS_ACTION_TYPES`, `CHESS_END_REASONS`, strict move/clock/last-move/finished/snapshot schemas, `CHESS_DEFAULT_TIME_CONTROL`, `CHESS_TIME_CONTROL_PRESETS`, `chessPresetId`, `chessTimeControlLabel`, `chessTimeControlShort`), `games.ts` (`GameTimeControl`, `timeControl` on INVITE / REMATCH only, `GAME_LEGAL_ACTIONS_MAX` 256), `env.ts` (`GAMES_TEST_RACE_GAMES` removed, `GAMES_TEST_ADAPTER` is the test-only override). Rebuilt before the API and web.',
    )
    lines.push(
      '- API: `apps/api/src/games/chess.ts` (new: `createChessAdapter`, `replayMoves`, `activeColourOf`, `colourOfSeat`, `chessFinishFrom`, `chessMoveActions`; Duo only, seat 0 White, move-list state replayed from `CHESS_START_FEN`) + `chess.test.ts` (33), `games/service.ts` (server-owned clocks, one timer per room, `reconcileLocked` before every request, timeout settlement, late-move `GAME_CONFLICT`, `RESIGN` forfeit), `games/registry.ts` (real Ludo + real Chess in every environment; `test-race` only with `GAMES_TEST_ADAPTER=true` outside production), `games/service.test.ts` lint clean-up, `games/games.test.ts` unchanged.',
    )
    lines.push(
      '- Web: `lib/chess.ts` (+ `chess.test.ts`), `lib/chess-engine.ts`, `lib/engines/chess.ts` (+ `chess-mount.test.tsx`: lazy Three.js move layer, geometry/material sharing, disposal, reduced motion, no-WebGL fallback), `components/chess/ChessBoard.tsx` (approved flat board, check tint incl. the mated king, promotion dialog, keyboard), `ChessParts.tsx`, `ChessLive.tsx` (+ `chess.test.tsx`, `chess-live.test.tsx`), `ChessRoom.tsx`, `ChessFixture.tsx`, `app/room/[id]/chess/page.tsx`, `styles/chess.css` (`.tag.sel[data-chess-clock]` soft fill for the active clock), `components/games/GameBoard.tsx` + `GamePanels.tsx` (real Chess stage branch, picker + lobby + rematch time-control picker, draw and resign controls, `Open Chess board` link) (+ `games.test.tsx` 33).',
    )
    lines.push(
      '- Docs: `docs/CHESS.md` (new: seats and colours, intentions, move-list state, rules, draw priority and offer rules, clocks/timer/reconcile/race/disconnect, resignation and outcome mapping table, screen-12 rendering notes).',
    )
    lines.push(
      '- Tests/visual: `tests/integration/chess.test.ts` (new, 6), `tests/e2e/phase19-chess.spec.ts` (new, 4), `tests/e2e/phase17-games.spec.ts` (Duo test rewritten for real Chess; helpers restored and stale test-adapter comments removed), `tests/e2e/playwright.config.ts` (no test adapter; both real adapters registered), `tests/integration/ludo.test.ts`, `tests/visual/scenarios.mjs` (scenario 12 registered `ready`, owner 19).',
    )
    lines.push(
      '- Docs/tools: `docs/CONTRACTS.md` (section 24 new, change log now section 25 with a Phase 19 row), `docs/UI-COVERAGE.md` (Phase 19 status, row 12, change log), `tools/gen-progress.mjs` (`PHASE_19_STATUS`, Phase 19 block, snapshot).',
    )
    lines.push('', '### Phase 19 unresolved decisions / risks', '')
    lines.push(
      '- **12 is EXACT on this host only.** The board draws `Segoe UI Symbol` glyphs, which Windows provides; on a capture host without that font the glyph silhouettes fall back to Noto Sans Symbols 2 / DejaVu Sans and the board must be compared separately (the surrounding UI is unaffected). The first capture differed only on the active clock pill (6400 px / 0 over 16); it was fixed by matching the reference cascade (`.tag.sel[data-chess-clock]` soft fill), not by relaxing the comparator.',
    )
    lines.push(
      '- **Live clocks, timers and game state run in-process here.** No Redis binary exists on this machine, so the room timer, clock state and per-room lock live in `MemoryLiveState`; a multi-instance deployment needs the Redis adapter (and a single timer owner or equivalent) before clocks are shared across workers.',
    )
    lines.push(
      '- **Seat order is racy for simultaneous joins.** Seats follow room join order and seat 0 is White; the E2E specs therefore read each board orientation and derive White and Black per run instead of assuming the inviter is White. Rematches keep the same seats and colours.',
    )
    lines.push(
      '- **The room stage swaps the board for the result panel at game end.** The frozen final position stays on `/room/:id/chess`; the stage shows the result block, standings, rematch picker and the `Open Chess board` link (asserted in E2E).',
    )
    lines.push(
      '- **Two exploratory captures of other phases differ this run.** 19 (notifications) shows capture-time-relative fixture labels and 38 (custom 404) is 7 sub-visible pixels (0 over 16); both were EXACT on earlier runs and their code was not touched by Phase 19. Phase 19 screens 01-18, 20, 22-25, 28-30, 39-48 and 50-54 remain EXACT in the same full run.',
    )
    lines.push(
      '- **Not in this phase:** owner-only administration and review screens 31-37 (Phase 20), Redis-backed live clocks, mobile browser runs (desktop Edge only in the automated E2E suite).',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 gaps, minimum signup age 16 provisional, policy drafts pending owner review, artwork public-use rights open, `docs/DATA-COVERAGE.md` §13 gaps out of scope.',
    )
    lines.push('', '### Phase 19 resume step', '')
    lines.push(
      'Phase 19 is complete (UI19 + P19.01-P19.05 PASS; screen 12 captured EXACT, 40 / 54 EXACT + 7 DIFF, 7 UNVERIFIED; all gates green; full E2E 142). Do not repeat it. Start **Phase 20** with the matching prompt (`phases/20-owner-only-administration-and-review.txt`): owner-only administration and review, screens 31-37, prerequisites 02, 07, 13, 15 and 16.',
      '',
    )
  }
  if (phase.id === '20') {
    lines.push('', '### Phase 20 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` | exit 0 (contracts, db, api, gateway, web production bundle incl. `/admin`, `/admin/login`, `/admin/users`, `/admin/reports`, `/admin/feedback`, `/admin/penalties`). |',
    )
    lines.push(
      '| 2 | `pnpm format`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | All exit 0; ESLint 0 errors / 0 warnings; Prettier "All matched files use Prettier code style!"; TypeScript 6.0.3 strict, noUncheckedIndexedAccess clean. |',
    )
    lines.push(
      '| 3 | `pnpm test` | exit 0: contracts **133/133** (12 files; `events.test.ts` updated for `admin:subscribe`), db **25/25** (3 files), api **199/199** (18 files), web **661/661** (49 files; incl. new `lib/admin-api.test.ts` 20 and the extended `lib/public-links.test.ts` route list), gateway no test files. |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **225/225** in 17 files (200.17 s), incl. new `tests/integration/owner-admin.test.ts` 24 (CLI usage and real `tools/owner-cli.mjs` process, no access without enrolled MFA, provisioning, password + TOTP/recovery sign-in with replay and single use, rotate/recover, access matrix for anonymous/guest/member/forged-cookie/revoked-session callers on every admin route, CSRF, validation, socket `admin:subscribe` authorization and purge on logout, directory search/filter/pagination, masked detail, fresh-MFA enforcement and audited reveals, notes/warnings, owner protection and second-owner rejection, gated deletion, suspension with immediate session/socket/queue/room end, appeal grant/deny reversal, timed/permanent bans with server-clock expiry, report review, feedback review, handle lockout 5/900 s and address throttle 20), `reporting.test.ts` 4, and `data-model.test.ts` 23 (migration list adds `20261221110628_phase_20_owner_admin`; 37 -> 40 tables). |',
    )
    lines.push(
      '| 5 | `pnpm test:e2e` (`CI=1`) | exit 0: **151 passed** (4.5 m) through the real gateway topology incl. new `tests/e2e/phase20-owner-admin.spec.ts` 9 (tests 143-151; helper `tests/e2e/helpers/owner-fixtures.mjs`, isolated accounts, real CLI provisioning): deep-link and API refusals for anonymous, member, guest and forged-cookie visitors plus second-owner rejection; wrong code then current code at `/admin/login`; recovery-code sign-in once from a second context and sign-out; `/admin/users` pagination, search, masked DOB, audited reveal, warning, suspension with immediate session end; `/admin/reports` evidence, owner notes, start review, resolve, tab empty state; `/admin/feedback` rating filter, empty state, mark reviewed, archive, Archived tab; `/admin/penalties` appeal grant lifting the penalty and restoring sign-in, 7-day ban, early lift; audit rows and redaction (no password, recovery answer, recovery code or MFA secret); wrong dialog code keeping the dialog open, revoked session refused, re-sign-in with a current code. |',
    )
    lines.push(
      '| 6 | `pnpm smoke`, `pnpm verify:design`, `pnpm test:visual:smoke` | smoke 6/6 checks passed; "DESIGN KIT OK: 54 manifest entries, PNG/HTML pairs, assets and licenses verified."; HARNESS SMOKE PASS. |',
    )
    lines.push(
      '| 7 | `node tests/visual/capture.mjs --registered --base-url http://127.0.0.1:3100` (servers API 4000 + web 3000 + gateway 3100), then `node design/qa/compare.cjs artifacts/actual` | 52/52 registered screens captured; full report **43 EXACT + 9 DIFF + 2 UNVERIFIED**. Phase 20 screens: **31 EXACT** (0 px), **37 EXACT** (0 px), **33 DIFF sub-visible** 3 px / 0 over 16 (max channel delta 1), **34 DIFF sub-visible** 2 px / 0 over 16 (max delta 1), **36 DIFF sub-visible** 16 px / 0 over 16 (max delta 3, glyph-corner anti-aliasing; EXACT on an earlier sweep). Other DIFF: 19 (201/161, capture-time-relative labels), 21 (2578/2540, deliberate Effects switch), 26 (959/0), 27 (14/0), 49 (1841/0), 51 (424/0). UNVERIFIED: 32, 35 (Phase 21). Report: `artifacts/actual/comparison/report.json`. |',
    )
    lines.push(
      '| 8 | `node tools/owner-cli.mjs status` after the full E2E | "No owner is provisioned yet. Run: node tools/owner-cli.mjs provision <nickname#TAG>" - the E2E cleanup demoted and un-slotted the test owner (audit rows stay append-only). |',
    )
    lines.push('', '### Phase 20 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/admin.ts` (new: `ADMIN_COOKIE` `gc_admin`, `ADMIN_SESSION_SECONDS` 30 min, `ADMIN_TOUCH_INTERVAL_SECONDS` 60, `ADMIN_API_LIMIT` 240 / 15 min, `ADMIN_TOTP_PERIOD_SECONDS` 30, `ADMIN_LOGIN_FAILURE`, `ADMIN_LOGIN_MAX_FAILURES` 5, `ADMIN_LOCKOUT_SECONDS` 900, `ADMIN_LOGIN_IP_LIMIT` 20, `ADMIN_REAUTH_LIMIT` 10, `ADMIN_REAUTH_SECONDS` 300, `ADMIN_REAUTH_MESSAGE`, `ADMIN_SESSION_REQUIRED_MESSAGE` "Owner sign-in is required.", `ADMIN_SUSPEND_SECONDS`, `ADMIN_BAN_SECONDS`, `OWNER_SANCTION_RULES`, strict login/session/reauth/user/reveal/action/report/feedback/penalty/appeal/audit schemas), `events.ts` (`admin:subscribe` client event, `admin:update` server hint, neither public) + `events.test.ts` updated. Rebuilt before the API and web.',
    )
    lines.push(
      '- Database: `packages/db/prisma/migrations/20261221110628_phase_20_owner_admin/migration.sql` (new: `users.owner_slot` Boolean unique single-owner slot, `owner_credentials` with encrypted TOTP secret and `totp_last_used_step`, `owner_recovery_codes` hashed with `used_at`, `admin_sessions` with `token_hash` unique, expiry, revocation and reauth timestamps; 37 -> 40 tables, no destructive change; audit stays in the existing append-only `admin_audit_logs`), `packages/db/src/repositories/owner-admin.ts` (new: `provisionOwnerAccount`, `applyOwnerUserAction`, `resolveAdminAppeal`, `liftAdminPenalty`, `getAdminUserPersonalByRef`, `listUserModerationHistory`, `listAdminUsers` / `listAdminReports` / `listAdminFeedback` / `listAdminPenalties`, audit helpers, recovery-code issue/consume), `packages/db/src/owner-mfa.ts` (new: RFC 4226/6238 TOTP, Base32, `matchTotpStep`, `otpauth://` URI, hashed recovery codes), `packages/db/src/index.ts` exports.',
    )
    lines.push(
      '- API: `apps/api/src/admin/service.ts` (new: login with generic refusal, handle lockout and address throttle, `verifySecondFactor`, `consumeSecondFactorForAction`, `ensureFreshMfa`, `resolve` refusing revoked/expired/non-OWNER/non-ACTIVE sessions, `userAction`, `resolveAppeal`, `liftPenalty`, report/feedback transitions, `notifyAdminUpdate`), `apps/api/src/routes/admin.ts` (new: all `/api/admin/*` routes behind `requireAdmin`, per-session limiter and trusted-origin + `x-gc-client: web` CSRF on mutations), `apps/api/src/routes/safety.ts`, `apps/api/src/app.ts` wiring, `apps/api/src/socket.ts` (`admin:subscribe` room from a live admin cookie, `purgeAdminSockets`, content-free `admin:update` hints, immediate eviction on sanction/revocation).',
    )
    lines.push(
      '- CLI: `tools/owner-cli.mjs`, `tools/owner-cli-lib.mjs` (new: `help`, `status`, `provision <nickname#TAG>`, `rotate <nickname#TAG>`, `recover <nickname#TAG>`; requires `DATABASE_URL` and `APP_SECRET`, strict argument parsing, hidden password prompt, prints the secret and ten one-time recovery codes once, revokes old sessions; no shipped credentials).',
    )
    lines.push(
      '- Web: `apps/web/src/app/admin/{login,page,users,reports,feedback,penalties}/page.tsx` (new routes), `apps/web/src/components/admin/AdminUi.tsx`, `AdminLoginForm.tsx`, `AdminConsole.tsx`, `AdminActionDialog.tsx`, `AdminUsersView.tsx`, `AdminReportsView.tsx`, `AdminFeedbackView.tsx`, `AdminPenaltiesView.tsx`, `AdminOverviewView.tsx` (all new: 1170px shell with 162px navigation column and 46px gap, native dialog drawers, action dialogs with reason/duration/code, `MODERATION_ACTION_LABELS`, `AUDIT_ACTION_LABELS`, `formatCountdown`), `apps/web/src/lib/admin-api.ts` (+ `admin-api.test.ts` 20: `isAdminSessionLostError`, typed client), `apps/web/src/lib/public-links.test.ts` (`IMPLEMENTED_ROUTES` extended with the six admin routes).',
    )
    lines.push(
      '- Docs: `docs/OWNER-ADMIN.md` (new: enrollment, recovery, rotation, runbook, no secrets printed), `docs/CONTRACTS.md` (section 25 new "Owner administration contract (Phase 20)", change log now section 26 with a Phase 20 row), `docs/UI-COVERAGE.md` (Phase 20 status section, ledger rows 31/33/34/36/37, change log row), `tools/gen-progress.mjs` (`PHASE_20_STATUS`, `COMPLETED[20]`, snapshot, Phase 20 block), `PROJECT_PROGRESS.md` and `docs/REQUIREMENTS.md` regenerated.',
    )
    lines.push(
      '- Tests/visual: `tests/integration/owner-admin.test.ts` (new, 24), `tests/integration/data-model.test.ts` (migration list + 40 tables), `tests/integration/reporting.test.ts` (4, unchanged behaviour re-verified), `tests/e2e/phase20-owner-admin.spec.ts` (new, 9), `tests/e2e/helpers/owner-fixtures.mjs` (new ESM child-process helper: `totp`, `provision`, `fixtures`, `appeal`, `inspect`, `secondOwner`, `revoke`, `demote`, `cleanup`), `tests/visual/scenarios.mjs` (helper `adminScenario`, isolated `window.__GC_QA__.admin` fixtures, screens 31/33/34/36/37 registered `ready`, owner 20).',
    )
    lines.push('', '### Phase 20 unresolved decisions / risks', '')
    lines.push(
      '- **33, 34 and 36 are honest sub-visible DIFFs.** 33 differs on 3 single pixels (max channel delta 1 at status-badge rounded edges), 34 on 2 single glyph-edge pixels (max delta 1) and 36 on 16 pixels in four tiny glyph-corner clusters (max delta 3); all have 0 pixels over 16 and 36 was EXACT on an earlier sweep, so this is run-to-run text anti-aliasing. 31 and 37 are EXACT (0 differing pixels). No style switch or capture hack was added.',
    )
    lines.push(
      '- **Other DIFFs in the full sweep are carried, not introduced here.** 19 shows capture-time-relative fixture labels (201/161, exploratory, untouched); 21 is deliberate (2578/2540, Effects switch on the selected collection panel, untouched); 26 (959/0), 27 (14/0), 49 (1841/0) and 51 (424/0) are sub-visible carries. 38 and 11 were EXACT in this sweep.',
    )
    lines.push(
      '- **Throttle counters, lockouts, per-session API/reauth windows and admin socket-room membership live in-process** (`MemoryLiveState`) because no Redis binary exists on this machine: they reset on an API restart and are not shared across instances. Durable sessions, credentials, recovery codes, sanctions, appeals and audit are all in PostgreSQL. Back-to-back E2E reruns within 15 minutes can hit the 20-per-address sign-in bucket.',
    )
    lines.push(
      '- **Confirmed account deletion was gated in Phase 20** (`409 CLEANUP_NOT_READY`, audited `admin.user.delete_denied`, button disabled with the gating note). Phase 22 replaced that gate: the owner `DELETE` path now executes the deletion after fresh MFA and the member self-service path is live (see the Phase 22 evidence log and `docs/CONTRACTS.md` section 27.1); `CLEANUP_NOT_READY` stays reserved but no route returns it.',
    )
    lines.push(
      '- **Second factors are TOTP and one-time recovery codes only** (no WebAuthn/passkeys). There is exactly one owner by design; transferring ownership means clearing the owner slot out of band and provisioning again through the CLI.',
    )
    lines.push(
      '- **The E2E run works against the local development database and leaves its isolated member accounts behind** (random `Own…`/`Tgt…`/`Gst…` handles); the test owner, its credential, recovery codes, admin sessions, fixtures and owner penalties are removed by the helper cleanup, and `admin_audit_logs` rows stay because the table is append-only. `node tools/owner-cli.mjs status` confirms no owner is provisioned.',
    )
    lines.push(
      '- **Not in this phase:** owner dashboard, analytics and owner-only metrics including screens 32 and 35 (Phase 21), confirmed account deletion execution (Phase 22), Redis-backed shared throttle counters and admin presence, mobile browser runs (desktop Edge only in the automated E2E suite).',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 partials, minimum signup age 16 provisional, policy drafts pending owner review, artwork public-use rights open, `docs/DATA-COVERAGE.md` section 13 gaps out of scope.',
    )
    lines.push('', '### Phase 20 resume step', '')
    lines.push(
      'Phase 20 is complete (UI20 + P20.01-P20.05 PASS; screens 31 and 37 EXACT, 33/34/36 DIFF sub-visible anti-aliasing; full report 43 / 54 EXACT + 9 DIFF + 2 UNVERIFIED; all gates green; full E2E 151). Do not repeat it. The standing order ended at Phase 20. Start **Phase 21** only on a new instruction with the matching prompt (`phases/21-*.txt`): it owns screens 32 (`/admin`) and 35 (`/admin/analytics`) and the owner-only metrics left by UI20.',
      '',
    )
  }
  if (phase.id === '21') {
    lines.push('', '### Phase 21 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` (root: contracts, db, api, gateway, web production bundle) | exit 0 after the final source edits; web bundle includes `/admin` and `/admin/analytics`; API `dist` current. |',
    )
    lines.push(
      '| 2 | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | exit 0 each; Prettier "All matched files use Prettier code style!"; ESLint 0 errors / 0 warnings after removing unused test imports and an unused counter; TypeScript 6.0.3 strict clean in every package. |',
    )
    lines.push(
      '| 3 | `pnpm test` (unit) | exit 0: contracts **140/140** (13 files; new `analytics.test.ts` 7), db **25/25** (3 files), api **214/214** (19 files; new `analytics/analytics.test.ts` 15), web **681/681** (51 files; new `lib/analytics-chart.test.ts`, `lib/analytics-api.test.ts`, extended `lib/public-links.test.ts`), gateway no test files. |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **238/238** in 18 files (about 3.6 min); new `tests/integration/phase21-analytics.test.ts` 13 (controlled clock: rolling-rate decay, two tabs / Squad / replay dedupe, rejected and duplicate zero, Dhaka day boundary, live overview from real live-state fixtures, degraded service nulls, 30-day analytics against raw rows, matchmaking by room type and live waiting, cohort retention math, small-group folding, rollups idempotent, reconciliation mismatch, prune counts with rollups kept; real HTTP: 401 matrix, real feedback 201, real member socket moving `activeUsers`, presets, 92-day accept, every 400 copy); `data-model.test.ts` now expects 11 migrations and 45 tables. |',
    )
    lines.push(
      '| 5 | `CI=1 pnpm test:e2e` (single worker, built gateway topology: API 4000 + Next 3000 + gateway 3100, Edge 159) | exit 0: **154 passed** (about 4.5 min), including the new `tests/e2e/phase21-analytics.spec.ts` 3 and the Phase 20 `tests/e2e/phase20-owner-admin.spec.ts` updated for the real dashboard. Test-side fixes made while getting this green: `phase20-owner-admin.spec.ts` no longer closes the shared worker browser in `afterAll` (the next spec file in the same worker received a closed browser); the Phase 21 spec uses the real dashboard marker `.dash[data-ready="true"]`, the real fact labels (`Total feedback`, `Received today`, `Today`, `Per second`, `Per minute`) and the real cohort table caption, and asserts `activeUsers` / feedback counters instead of the short-lived presence lease for its real-event movement (`onlineMembers` is covered under a controlled clock in the integration suite because this topology sets `PRESENCE_LEASE_SECONDS=4` while the browser heartbeats every 20 s). |',
    )
    lines.push(
      '| 6 | `pnpm test:visual:smoke`, `pnpm verify:design` | exit 0: smoke 6/6; design kit verified OK. |',
    )
    lines.push(
      '| 7 | `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --only 32 --only 35` then `node design/qa/compare.cjs artifacts/actual 32 35`; full registered sweep `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered` then `node design/qa/compare.cjs artifacts/actual` | 54/54 registered screens captured from the rebuilt production bundle; **32 EXACT** (0 differing pixels, 0 over 16, 2160x1565 full page), **35 EXACT** (0 differing pixels, 0 over 16, 2160x1440); full report **46 EXACT + 8 DIFF + 0 UNVERIFIED** (19 201/161; 21 2578/2540 deliberate Effects switch; 26 112682/0; 27 14/0; 33 2/0; 34 2/0; 49 1841/0; 51 424/0). Report: `artifacts/actual/comparison/report.json`. |',
    )

    lines.push('', '### Phase 21 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/analytics.ts` (new: timezone constants, presets, channel and source vocabularies, Dhaka day helpers, percentile/mean, `resolveAnalyticsRange`, strict overview and analytics schemas) and `analytics.test.ts`; `src/index.ts` re-exports; `events.ts` unchanged (no new socket events).',
    )
    lines.push(
      '- Database: `packages/db/prisma/schema.prisma` (5 models: `MemberActivityDay`, `MemberActivityHour`, `MetricMessage`, `MatchWaitSample`, `MetricDailyRollup`), migration `packages/db/prisma/migrations/20261222100000_phase_21_metrics`, `packages/db/src/repositories/metrics.ts` (new, exported as `metricsRepository`) and `src/index.ts`.',
    )
    lines.push(
      '- API: `apps/api/src/analytics/tracker.ts` (new: acceptance ring, member-activity memo, background writes), `apps/api/src/analytics/service.ts` (new: live snapshot reader, small-group folding, overview, analytics, rollups, reconciliation), `apps/api/src/analytics/analytics.test.ts` (new); hooks in `apps/api/src/presence/service.ts` (connect + heartbeat `onMemberActive`), `matchmaking/service.ts` (`onWaitSample` on matched/abandoned entries), `messaging/service.ts` (`onMessageAccepted` for newly created DMs), `socket.ts` (`recordMessage` in `deliverRoomMessage`, tracker wired into presence and matchmaking), `server.ts` (tracker creation, analytics service wiring, flush on shutdown); `apps/api/src/routes/admin.ts` (`GET /api/admin/overview`, `GET /api/admin/analytics` with strict query keys and range copy).',
    )
    lines.push(
      '- Web: `apps/web/src/lib/analytics-chart.ts` (pure formatting, bar widths, area-chart geometry, range and axis labels), `lib/admin-api.ts` (`fetchAdminOverview`, `fetchAdminAnalytics`, `adminAnalyticsQueryString`), `lib/qa-fixture.ts` (`admin.overview`, `admin.overviewSeries`, `admin.analytics` fixture readers), `lib/navigation.ts` (`/admin/analytics`), `components/admin/AdminAreaChart.tsx`, `AdminDrill.tsx` (hit layer, toggles, tables, bars, sources), `AdminOverviewView.tsx`, `AdminAnalyticsView.tsx`, `app/admin/analytics/page.tsx`; CSS block + responsive rules at the end of `apps/web/src/styles/components.css` (900px / 640px / forced-colors); tests `lib/analytics-chart.test.ts`, `lib/analytics-api.test.ts`, extended `lib/public-links.test.ts`.',
    )
    lines.push(
      '- Tests and visual fixtures: `tests/integration/phase21-analytics.test.ts` (new), `tests/integration/data-model.test.ts` (11 migrations, 45 tables), `tests/e2e/phase21-analytics.spec.ts` (new), `tests/e2e/phase20-owner-admin.spec.ts` (updated for the real dashboard; shared browser no longer closed in `afterAll`), `tests/visual/scenarios.mjs` (`ADMIN_QA_*` data for 32 and 35, `ADMIN_SCENARIOS` 32 and 35 registered `ready`).',
    )
    lines.push(
      '- Docs/tools: `docs/METRICS.md` (new, P21.01), `docs/CONTRACTS.md` (section 26 "Live statistics and analytics contract (Phase 21)", change log now section 27), `docs/UI-COVERAGE.md` (Phase 21 status section, ledger rows 32/35, change log), `tools/gen-progress.mjs` (`PHASE_21_STATUS`, `COMPLETED[21]`, snapshot, this block), regenerated `PROJECT_PROGRESS.md` and `docs/REQUIREMENTS.md`; real captures `artifacts/actual/32-admin-dashboard.png`, `artifacts/actual/35-admin-analytics.png` and `artifacts/actual/comparison/report.json`.',
    )

    lines.push('', '### Phase 21 unresolved decisions / risks', '')
    lines.push(
      '- **Single API process owns the rolling rate and live snapshot.** Without a Redis binary the 1 s / 60 s message-rate ring, member-activity memo, live presence/room/queue/game snapshot and matchmaking wait emit run in the one API process. With several API processes each reports its own rolling rate while durable daily totals stay exact through the database unique keys.',
    )
    lines.push(
      '- **No scheduler is wired.** `pruneMetricEvents` (raw rows older than 90 days, rollups kept) and `refreshRollups` exist and are tested, but nothing calls them on a timer; the analytics HTTP call rewrites rollups for its requested range (`rollupsUpdatedAt` = that request time). Pruning shrinks the raw facts that trailing windows and old retention weeks can see.',
    )
    lines.push(
      '- **Queue wait samples are per finished queue entry (one per queued principal).** A Squad match of four principals writes four matched samples, one per principal with their own wait; `matches`, completion rate and p50/p95 are therefore counted over queue entries, while live queue waiting (`waiting.*`, `liveWaiting`) is reported separately and never mixed in.',
    )
    lines.push(
      '- **Breakdowns count role MEMBER only.** The promoted owner is excluded from interest, hobby, university and department breakdowns (account and live totals still show real live state as documented in `docs/METRICS.md`). Small groups below 5 members are folded into `Other` (or collapse to a single `Other` row when the whole base is below 5).',
    )
    lines.push(
      '- **Dashboard Latest reports reuses owner-only report rows.** It shows the three newest reports with report reason and target profile summary for the signed-in owner only; no metrics table or other analytics field carries message bodies, nicknames, handles, tags or feedback text.',
    )
    lines.push(
      '- **E2E data in the development database.** The Phase 21 spec creates two real member accounts, one becomes the owner and is demoted by the cleanup helper; its feedback row is removed; append-only audit rows stay. The isolated member accounts themselves follow the Phase 20 pattern and remain in the dev database.',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker/Redis, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 partials, minimum signup age 16 provisional, policy drafts pending owner review, artwork public-use rights open, `docs/DATA-COVERAGE.md` section 13 gaps out of scope.',
    )
    lines.push(
      '- **Not in this phase:** responsive/accessibility/privacy/speed sweep and confirmed account-deletion execution (Phase 22), full 54-screen audit (Phase 23), reproducible deployment (Phase 24), Redis-backed shared rate and live state, a scheduled prune/rollup job, CSV/export downloads, mobile-browser E2E (desktop Edge only in the automated suite).',
    )

    lines.push('', '### Phase 21 resume step', '')
    lines.push(
      'Phase 21 is complete (UI21 + P21.01-P21.05 PASS; screens 32 and 35 EXACT at 0 differing pixels; full report 46 / 54 EXACT + 8 DIFF + 0 UNVERIFIED; all gates green; full E2E 154). Do not repeat it. Start **Phase 22** only on a new instruction with the matching prompt (`phases/22-*.txt`): responsive layouts, accessibility, privacy and speed across the existing features, including the confirmed account-deletion execution left gated by Phase 20.',
      '',
    )
  }

  if (phase.id === '22') {
    lines.push('', '### Phase 22 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm build` (root: contracts, db, api, gateway, web production bundle) | exit 0 after the final source edits ("Compiled successfully" for the web bundle); API `dist` and web `.next` current. |',
    )
    lines.push(
      '| 2 | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | exit 0 each: "All matched files use Prettier code style!", ESLint clean, TypeScript clean. |',
    )
    lines.push(
      '| 3 | `pnpm test` (unit) | exit 0: contracts **143/143**, db **25/25**, api **224/224**, web **695/695** in 53 files (new `lib/navigation.test.ts` 5; `components/ui/ui.test.tsx` 21 including the new dialog Tab-wrap test; new `analytics`/`registration`/`public-content` cases). |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **243/243** in 19 files (about 4 min); new `tests/integration/account-cleanup.test.ts` (member self-delete, owner 409, wrong password, confirmation mismatch, owner delete with fresh MFA, retention cut-offs), `data-model.test.ts` now expects 13 migrations and the new report-target CHECK (MEMBER without target user allowed, GUEST without target guest ref rejected), `phase21-analytics.test.ts` uses four accounts so three stay `role = MEMBER` (the promoted owner is excluded from member counts). |',
    )
    lines.push(
      '| 5 | `CI=1 pnpm test:e2e` (single worker, built gateway topology: API 4000 + Next 3000 + gateway 3100, Edge 159) | exit 0: **173 passed (about 7.0 min)**, including the new `tests/e2e/phase22-responsive-a11y.spec.ts` (19 tests: route overflow at 360/390/430/768/1440, four themes at three widths, phone navigation sheet focus trap with Tab wrap and Escape focus return, footer dialogs, labelled sign-in fields, reduced motion, 200% zoom, large text, long IDs, Bangla sample text, missing room, loading/error/retry, empty/offline/permission states, restrained live regions). |',
    )
    lines.push(
      '| 6 | `pnpm test:visual:smoke`, `pnpm verify:design` | exit 0: smoke 6/6 (HARNESS SMOKE PASS); design kit verified OK. |',
    )
    lines.push(
      '| 7 | Responsive capture: `node tests/visual/responsive.mjs --base-url http://127.0.0.1:3100` | exit 0: **Captured 95/95; page-level horizontal overflow in 0; failed 0** - 19 screens (01, 03, 07, 09, 11, 12, 13, 18, 27, 28, 29, 33, 38, 39, 45, 49, 52, 53, 54) at 360x800, 390x844, 430x900, 768x1024 and 1440x960; `artifacts/phase22/responsive/<id>-<width>.png` + `responsive-report.json`. |',
    )
    lines.push(
      '| 8 | Full registered visual sweep and compare: `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered`, `node design/qa/compare.cjs artifacts/actual` | final registered sweep (rebuilt bundle): **41 EXACT + 10 DIFF + 3 SIZE = 54 captured, 0 UNVERIFIED**; DIFF 11 (2 px / 0 over 16, max delta 1), 14 (235 px / 0, max delta 13), 19 (1668 px / 163 over 16, capture-time-relative "Nm ago" labels), 21 (2578 px / 2540 over 16, deliberate), 26 (959 px / 0, max delta 7), 33 (1 px / 0), 34 (1 px / 0), 36 (16 px / 0), 49 (1841 px / 0), 51 (424 px / 0); SIZE 28, 29, 30 (finalised legal copy); EXACT includes 12 Chess, 27 feedback, 32, 35 and phone profiles 52 and 53. Screens 11, 14, 26, 27 and 36 flicker between EXACT and a few anti-aliased pixels across runs. A `capture.mjs` experiment that pre-decoded CSS background images through `new Image()` was reverted because it deterministically changed rasterised pixels (screens 01, 20, 52 and others flipped to DIFF). |',
    )
    lines.push(
      '| 9 | Performance measurements (before/after): `node tools/measure-perf.mjs`, `node tools/measure-db-plans.mjs` | `artifacts/phase22/perf-before.json`, `perf-after.json`, `db-plans.json`; results, measured-vs-target split and deferred items PF-01..PF-05 in `docs/PERFORMANCE.md`. Build 107 chunks 4.40 MB raw / 1.23 MB gz; eight cold routes request zero game-engine chunks (`engineChunksRequested: []`) except the shared Three.js only on the landing hero; memory after six `/` <-> `/privacy` scene switches stays in a 2.4 KB heap band with 0 canvases left; idle `/dashboard` 10 s issues 0 frames / 0 bytes / 0 requests; login throttles at the sixth attempt with 429; 12 DB plans all under 0.5 ms. |',
    )

    lines.push('', '### Phase 22 changed paths', '')
    lines.push(
      '- Contracts: `packages/contracts/src/registration.ts` (`ageGroupFor`, `calendarDateOf`, `ADULT_AGE_YEARS = 18`, `AgeGroup`, fail-closed minor), `registration.test.ts`; `env.ts` (`AGE_GROUP_MIXING_APPROVED`, default `false`); `profile-settings.ts` (`accountDeleteRequestSchema`, `ACCOUNT_DELETE_CONFIRMATION_MAX`, `deletionConfirmationMatches`, `accountDeleteResponseSchema`); `errors.ts` (`OWNER_PROTECTED`, `CLEANUP_NOT_READY` reserved); `index.ts` exports.',
    )
    lines.push(
      '- Database: migrations `20261222110000_phase_22_deletion_support` (drop `moderation_events_principal_check`; `appeals.user_id` ON DELETE CASCADE) and `20261222110100_phase_22_report_target_check` (reports CHECK: MEMBER/MESSAGE targets, or GUEST with `target_guest_ref`); `packages/db/src/repositories/cleanup.ts` (`RETENTION_POLICY`, `runRetentionCleanup`, `deleteMemberAccount`), `matchmaking.ts` (`MatchProfileRow.ageGroup`), `index.ts` exports; still 45 tables.',
    )
    lines.push(
      '- API: `apps/api/src/cleanup/service.ts` (new retention timer: `RETENTION_SWEEP_SECONDS`, 0..86400 default 21600, first sweep 15 s, non-overlapping, never throws) and `service.test.ts`; `routes/profile.ts` (`POST /api/settings/account/delete`); `routes/admin.ts` + `admin/service.ts` (owner `DELETE /api/admin/users/:publicRef` via the same repository call and fresh MFA); `server.ts` wires the retention service; `socket.ts`, `matchmaking/service.ts`, `matchmaking/scoring.ts` (+test) pass the age group and the mixing flag.',
    )
    lines.push(
      '- Web: `components/ui/use-modal-dialog.ts` (explicit Tab/Shift+Tab wrap so focus never leaves a native dialog), `Dialog.tsx`, `Drawer.tsx`, `ui.test.tsx`; `lib/engines/chess.ts` and `ludo.ts` (visibility pause/resume, Chess adaptive pixel scale 1 / 0.75 / 0.5, lazy engine registration); `lib/navigation.ts` + `navigation.test.ts` (new), `lib/public-content.ts` (+test), `styles/ludo.css` (phone overflow), `AccountSettingsView.tsx` (typed-confirmation delete flow), related settings/public components and tests touched for the final copy.',
    )
    lines.push(
      '- Tests and visual fixtures: `tests/e2e/phase22-responsive-a11y.spec.ts` (new, 19), updated expectations in `phase05-public-pages.spec.ts`, `phase08-member.spec.ts`, `phase11-realtime.spec.ts` (and `phase04-design-system.spec.ts`); `tests/integration/account-cleanup.test.ts` (new), `data-model.test.ts`, `phase21-analytics.test.ts`, `owner-admin.test.ts`; `tests/visual/responsive.mjs` (new), `capture.mjs` (comment: CSS background pre-decode tried and reverted because it changed rasterised pixels; font + image decode and settle wait kept), `scenarios.mjs`.',
    )
    lines.push(
      '- Docs/tools: `docs/POLICY.md` (LB-01..LB-13 blockers), `docs/DATA-RETENTION.md` (rewritten: deletion, retention table, backups, erasure), `docs/FEATURE-GATES.md` (resolved ledger, `play` retired), `docs/PERFORMANCE.md` (new: before/after measurements, targets), `docs/OWNER-ADMIN.md`, `docs/METRICS.md` (`totalAccounts`), `docs/CONTRACTS.md` (section 27 + change log), `docs/UI-COVERAGE.md`, `tools/measure-perf.mjs`, `tools/measure-db-plans.mjs`, `tools/gen-progress.mjs`, `artifacts/phase22/` (responsive PNGs + report, perf JSON).',
    )

    lines.push('', '### Phase 22 unresolved decisions / risks', '')
    lines.push(
      '- **Launch blockers LB-01..LB-13 are open for owner sign-off** (`docs/POLICY.md`): legal review of the privacy policy, terms and guidelines; final copy sign-off; emergency contact and reporting routes; age policy beyond the implemented 18+ / minor pool split; privacy contact and data-subject request handling; backup and erasure procedure (LB-08); log retention (LB-09); public-use rights for artwork (LB-10). No public launch until the owner confirms them.',
    )
    lines.push(
      '- **No backup or restore tooling is wired (LB-08).** The retention sweep only deletes rows past the documented cut-offs; database backups and the erasure procedure stay an operational task documented in `docs/DATA-RETENTION.md`.',
    )
    lines.push(
      '- **`CLEANUP_NOT_READY` is reserved only.** The error code exists in contracts for future use; no route returns it (deletion and retention are implemented and tested).',
    )
    lines.push(
      '- **Retention timer lives in the API process.** Default `RETENTION_SWEEP_SECONDS=21600` (6 h, first sweep 15 s after start, 0 disables); sweeps never overlap and failures are logged and retried next interval. If the API is down, sweeps resume on the next start.',
    )
    lines.push(
      "- **Age-group mixing is off by default.** `AGE_GROUP_MIXING_APPROVED=false` keeps minors in the minor pool; the real-world policy decision is still the owner's (LB-03).",
    )
    lines.push(
      '- **Performance observations PF-01..PF-05** (`docs/PERFORMANCE.md`): PF-01 Medium - large artwork PNGs (`hero.png` 1,484 KB, `anime.png` 2,837 KB, `sword.png` 1,430 KB) dominate cold loads; owner + LB-10. PF-02 Low - the login 429 response carries no `Retry-After`. PF-03 Low - the dashboard load briefly opens two sockets. PF-04 Low - live-room chess/Ludo frame time was not measured (hero probe only). PF-05 Low - real-phone CPU and INP were not measured (Edge desktop emulation only). Measured values and targets are kept separate in the table.',
    )
    lines.push(
      '- **In-process live state.** Rolling message rate, live snapshot, presence, queues and game rooms stay in the single API process (no Redis binary on this machine), unchanged from Phase 21.',
    )
    lines.push(
      '- **Carried risks unchanged:** no Docker, no git repository, P01.05 / P10.04 / P11.02 / P14.04 / P15.01 partials, `docs/DATA-COVERAGE.md` section 13 gaps out of scope; screens 28, 29 and 30 are SIZE (the finalised legal copy changed their height; the reference frames no longer match the real text).',
    )

    lines.push('', '### Phase 22 resume step', '')
    lines.push(
      'Phase 22 is complete (UI22 + P22.01-P22.05 PASS; no new screen; responsive 95/95 with 0 overflow; full report 41 / 54 EXACT + 10 DIFF + 3 SIZE + 0 UNVERIFIED; all gates green). Do not repeat it. Start **Phase 23** only on a new instruction with the matching `phases/23-audit-all-54-designs-and-every-working-feature.txt` (full 54-screen audit and every working feature), then Phase 24 (`phases/24-reproducible-deployment-and-handover.txt`).',
      '',
    )
  }

  if (phase.id === '23') {
    lines.push('', '### Phase 23 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `node tools/local-pg.mjs status`; `pnpm db:migrate` | exit 0; PostgreSQL 19 reachable at 127.0.0.1:5432; 13 migrations found, none pending. |',
    )
    lines.push(
      '| 2 | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | exit 0 each on the final tree (after the D23-01, D23-02 and D23-03 fixes and the docs): Prettier clean, ESLint clean, TypeScript clean. |',
    )
    lines.push(
      '| 3 | `pnpm test` (unit) | exit 0: contracts **143/143** (13 files), db **25/25** (3), api **224/224** (20), web **699/699** (54) - includes the new `apps/web/src/components/rooms/rooms.test.tsx` (4 tests, D23-03 regression). |',
    )
    lines.push(
      '| 4 | `pnpm test:integration` | exit 0: **244/244** in 19 files (211 s), one throw-away PostgreSQL database per file; includes the D23-01 regression in `tests/integration/registration.test.ts` (18 tests in that file). |',
    )
    lines.push(
      '| 5 | `pnpm build` | exit 0 after the final source edits; Next.js production build "Compiled successfully"; API and gateway dists current. |',
    )
    lines.push(
      '| 6 | `pnpm audit --audit-level moderate`, `pnpm audit --prod` | first moderate audit exited 1 (two high advisories in transitive dev dependencies of `prisma@7.10.1`: `effect@3.20.0` GHSA-7589-6fvf-x4pw, `mysql2@3.24.4` GHSA-f763-mv98-7rv9; prod clean) -> D23-02 overrides `effect: 3.22.6`, `mysql2: 3.27.0` in `pnpm-workspace.yaml`, `pnpm install`, `pnpm db:generate`, rebuild; both audit commands now exit 0. |',
    )
    lines.push(
      '| 7 | `pnpm catalog:check` | exit 0: manifest matches the saved sources (no drift); city 72/180, verified short name 24, derived 156, Bangla name 1, website 163; reconcile added 0, renamed 0, removed 0. |',
    )
    lines.push(
      '| 8 | `pnpm verify:design` | exit 0: DESIGN KIT OK - 54 manifest entries, PNG/HTML pairs, assets and licences verified. |',
    )
    lines.push(
      '| 9 | `pnpm test:visual:smoke` | exit 0: HARNESS SMOKE PASS - comparator self-check reported DIFF (144 changed pixels) for a deliberately altered reference copy. |',
    )
    lines.push(
      '| 10 | `pnpm smoke` | exit 0: 6/6 checks passed against the built gateway + API + web stack. |',
    )
    lines.push(
      '| 11 | Visual sweep in six batches: `node tests/visual/capture.mjs --base-url http://127.0.0.1:3100 --registered --only <ids>` and `node design/qa/compare.cjs artifacts/actual <ids>` per batch, then full compare | batches 01-10, 11-20, 21-30, 31-40, 41-48, 49-54: capture exit 0 every batch; compare exit 1 (non-EXACT rows present) on batches 1-4 and 6, exit 0 on 41-48; full report **38 EXACT + 13 DIFF + 3 SIZE, 0 UNVERIFIED**. DIFF: 02 26/0, 11 2/0, 19 201/161 (capture-time-relative labels), 21 2578/2540 (deliberate Effects switch), 23 4/0, 26 112682/0 (sub-visible frame-ring anti-aliasing), 27 14/0, 33 3/0, 34 1/0, 35 2/0, 38 6/0, 49 1841/0, 51 424/0; SIZE: 28 (2160x1494 vs 2160x1454), 29 (2160x1862), 30 (2160x1821). Report copied to `artifacts/phase23/visual-report.json`; output kept in `artifacts/phase23/visual-batches.log`; capture servers stopped afterwards. |',
    )
    lines.push(
      '| 12 | `node tools/measure-load.mjs` (local synthetic load on an isolated database, 26 registered accounts) | exit 0: baseline Duo match 70.23 / 71.67 ms; baseline chat ack p50 3.2 / p95 63.03 ms; load 8 Duo rooms / 16 senders, 192/192 acknowledged, errors {}, ack p50 11.66 / p95 15.61 / p99 16.53 / max 16.99 ms, peer delivery p50 11.49 / p95 15.36 / p99 16.32 ms, missing deliveries 0, 8.76 msg/s over 21.9 s; queue wave at +3513 ms: Duo 4 joins -> 2 rooms p50 71.52 / p95 76.15 ms, Squad 4 joins -> 1 room p50 80.31 / p95 82.53 ms, combined p50 76.15 / p95 82.53 ms; run errors []. The first run of the harness exposed D23-01. Results: `docs/LOAD.md`, `artifacts/phase23/load.json`. |',
    )
    lines.push(
      '| 13 | `CI=1 pnpm test:e2e` on a fresh throw-away database (`tools/isolated-db.mjs create --prefix e2e`, `$env:DATABASE_URL`), first run before the fixes | exit 1: **175 passed, 1 failed** (6.9 min) - `phase13-moderation` line 160 test stayed on `/rooms` instead of reaching `/penalty` after clicking Duo; investigation found D23-03. Isolated database dropped. |',
    )
    lines.push(
      '| 14 | After the D23-03 fix and rebuild: `phase13-moderation --repeat-each=2` on a fresh isolated database | exit 0: **2 passed** (14.8 s); database dropped. |',
    )
    lines.push(
      '| 15 | Final `CI=1 pnpm test:e2e` on a fresh isolated database | exit 0: **176 passed** (5.6 min), including `tests/e2e/phase23-audit.spec.ts` (3 defensive tests); database dropped; no listener left on ports 3000, 3100, 4000 or 8080. |',
    )
    lines.push(
      '| 16 | `node tools/gen-acceptance.mjs` then `pnpm exec prettier --write docs/ACCEPTANCE.md` | exit 0: `docs/ACCEPTANCE.md` written and formatted; counts requirements 119 (109 PASS / 5 PARTIAL / 0 FAIL / 5 UNVERIFIED), UI obligations 24 (23 PASS / 1 UNVERIFIED), screens visual 38 EXACT / 13 DIFF / 3 SIZE, screens functional 54 PASS. |',
    )
    lines.push(
      '| 17 | `pnpm exec prettier --write tools/gen-progress.mjs`; `node tools/gen-progress.mjs` | exit 0: `PROJECT_PROGRESS.md` regenerated from this script (with `docs/REQUIREMENTS.md`). |',
    )

    lines.push('', '### Phase 23 changed paths', '')
    lines.push(
      '- Workspace/dependencies: `pnpm-workspace.yaml` (`overrides: { effect: 3.22.6, mysql2: 3.27.0 }`), `pnpm-lock.yaml` refreshed by `pnpm install`. No change to `package.json` dependencies.',
    )
    lines.push(
      '- Database repository: `packages/db/src/repositories/registration.ts` (`upsertDepartment`, `upsertHobby` now atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, replacing Prisma nested `upsert`; D23-01). No schema or migration change (still 13 migrations).',
    )
    lines.push(
      '- Web: `apps/web/src/stores/connection-ready.ts` (new: `waitForConnection(signal)`), `apps/web/src/components/rooms/RoomsView.tsx` (Duo/Squad click waits for the realtime channel while the row shows busy, still routes `PENALTY_ACTIVE` to `/penalty`, aborts on unmount; D23-03), `apps/web/src/components/rooms/rooms.test.tsx` (new, 4 tests).',
    )
    lines.push(
      '- Tests: `tests/e2e/phase23-audit.spec.ts` (new, 3 defensive browser tests: literal markup in chat and profile bio; origin controls on login and Socket.IO polling; `.env.example` placeholders and no server-only values in public HTML/scripts); `tests/integration/registration.test.ts` (new concurrent-registration regression); `apps/web/src/components/rooms/rooms.test.tsx` (new).',
    )
    lines.push(
      '- Tools: `tools/isolated-db.mjs` (new: `create [--prefix audit] [--no-seed]`, `drop <name>`), `tools/measure-load.mjs` (new: synthetic load harness), `tools/acceptance-data.mjs` (new: audit judgements), `tools/gen-acceptance.mjs` (new: ledger generator), `tools/gen-progress.mjs` (Phase 23 status, evidence, snapshot).',
    )
    lines.push(
      '- Docs: `docs/ACCEPTANCE.md` (new, generated + Prettier-formatted: per-status counts, readiness verdicts, 119-requirement ledger, UI01-UI24, 54 screens in six batches, deviations, entry points, defensive matrix, load summary, defects, deferred items, gates, reproduction steps), `docs/LOAD.md` (new: method, results, limitations), `docs/CONTRACTS.md` (section 28 "Phase 23 audit tooling and behaviour changes" + change log), `docs/UI-COVERAGE.md` (Phase 23 status note), `PROJECT_PROGRESS.md` and `docs/REQUIREMENTS.md` regenerated.',
    )
    lines.push(
      '- Artifacts: `artifacts/phase23/load.json`, `artifacts/phase23/visual-report.json`, `artifacts/phase23/visual-batches.log`; command logs `artifacts/tmp/p23-*.log`; `artifacts/actual/` refreshed by the final sweep.',
    )

    lines.push('', '### Phase 23 unresolved decisions / risks', '')
    lines.push(
      '- **Launch blockers LB-01..LB-13 remain open for owner sign-off** (`docs/POLICY.md`): legal review of the Guidelines / Privacy Policy / Terms, age policy and `AGE_GROUP_MIXING_APPROVED=false`, retention confirmation, backup tooling (LB-08), public-use rights for the supplied artwork (LB-10). Public release stays **BLOCKED** until these are closed.',
    )
    lines.push(
      '- **Private staging is NOT READY** (status at the Phase 23 handoff, updated post-handoff): Docker and a Redis binary do not exist on this machine, so `compose.yaml`/Caddy TLS remain unexecuted here; post-handoff the Render Blueprint deployment went Live (commit `e3a0f86`, https://getconnected-mee4.onrender.com) with managed PostgreSQL and Key Value (`liveState: redis`), but the go-live checklist in `docs/DEPLOYMENT.md` sections 6-7 is unwalked (Google OAuth, owner provisioning, backups, domain/certificate, alerts) and LB-01..LB-13 stay open. Phase 24 evidence rows 18-20.',
    )
    lines.push(
      '- **Carried PARTIALs, unchanged and not hidden:** P01.05 (Compose/Docker not run), P10.04 (guest blocks on in-process live state; `clear()` wired on guest end/sign-in), P11.02 (Redis adapter compile-only), P14.04 (room buffer/typing/absence on in-process adapter), P15.01 (no Report entry on member profiles; rooms and DMs only). Owner/next-phase action is listed per row in `docs/ACCEPTANCE.md`.',
    )
    lines.push(
      '- **Visual deviations are recorded, not hidden:** 21 DIFF is the deliberate Phase 08 Effects switch; 19 DIFF varies with the clock because fixture labels are relative ("Nm ago"); 28-30 are SIZE because the finalised Phase 22 policy copy changed page height; the remaining DIFFs have 0 pixels over 16 (sub-visible anti-aliasing), including 26 at 112682 changed pixels on this sweep; 11, 14, 26, 27 and 36 flicker between EXACT and sub-visible DIFF across runs (14 and 36 were EXACT here). EXACT is claimed only for zero differing pixels.',
    )
    lines.push(
      '- **Load numbers are a local baseline, not a capacity plan:** one loopback API process with in-process live state (no Redis), isolated PostgreSQL, no gateway/browser/game traffic, one 22 s run; measured in `docs/LOAD.md` and `artifacts/phase23/load.json`. PF-01..PF-05 remain as recorded in `docs/PERFORMANCE.md` (PF-01 Medium artwork PNG weight; PF-02..PF-05 Low).',
    )
    lines.push(
      '- **No git repository or CI**: files and command output are the evidence; no commits exist. `docs/DATA-COVERAGE.md` section 13 gaps stay out of scope.',
    )

    lines.push('', '### Phase 23 resume step', '')
    lines.push(
      'Phase 23 is complete (UI23 + P23.01-P23.05 PASS; audit only, no new screen; docs/ACCEPTANCE.md: 109 PASS / 5 PARTIAL / 0 FAIL / 5 UNVERIFIED requirements, 23 PASS / 1 UNVERIFIED UI obligations, 54 functional PASS screens, visual 38 EXACT + 13 DIFF + 3 SIZE / 0 UNVERIFIED; D23-01, D23-02 and D23-03 fixed with regression tests; all gates green: integration 244 in 19 files, E2E 176). Do not repeat it. Start **Phase 24** only on a new instruction with `phases/24-reproducible-deployment-and-handover.txt`; it requires a Docker/Redis-capable environment for its remote/deployment checks and owner sign-off on LB-01..LB-13 before any public release.',
      '',
    )
  }

  if (phase.id === '24') {
    lines.push('', '### Phase 24 evidence log', '')
    lines.push('| # | Check | Observed |', '|---|---|---|')
    lines.push(
      '| 1 | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` on the final tree | exit 0 each: Prettier clean, ESLint 0 errors / 0 warnings, TypeScript clean across contracts, gateway, db, api and web. |',
    )
    lines.push(
      '| 2 | `pnpm test` (unit) | exit 0: **1,098 tests** - contracts **146/146** (16 files, incl. 3 new `RENDER_EXTERNAL_URL` origin tests in `env.test.ts`), gateway **3/3** (1 file, new `port.test.ts`), db **25/25** (3), api **225/225** (20; 224 observed in Phase 24 plus 1 `trust proxy` private-hop case added in the post-handoff deploy-hardening pass, row 15), web **699/699** (54). |',
    )
    lines.push(
      '| 3 | `pnpm test:integration` (after the env/gateway changes, isolated database per file) | exit 0: **244/244** in 19 files (222 s). |',
    )
    lines.push(
      '| 4 | `pnpm build`; `pnpm release:verify` | build exit 0 (Next.js 16.5.3 production build, API/gateway dists current); release:verify exit 0, **8/8 checks** (artifacts, public allowlist, six licence notices, no reference/harness/prompt markers in static + prerendered output, no HTML/scripts/maps/JSON/env in public or static, no server-only env values in browser output, fixture reader loopback-guarded, no source maps); value scan reported 1 server-only value checked against 283 files without printing it. |',
    )
    lines.push(
      '| 5 | `pnpm verify:design`; `pnpm catalog:check`; `pnpm test:visual:smoke` | verify:design OK (54 manifest entries, 54 PNG/HTML pairs, assets and licences); catalog:check OK (no drift); HARNESS SMOKE PASS. |',
    )
    lines.push(
      '| 6 | `pnpm smoke` on an isolated database | exit 0: **6/6** checks passed against the built gateway + API + web stack (driver memory). |',
    )
    lines.push(
      '| 7 | Encrypted backup -> restore drill on isolated databases (`pnpm backup`, `pnpm restore`) | backup: 45 tables, 333 rows, 132,784 encrypted bytes (AES-256-GCM + scrypt); restore with `--replace`: 45/45 tables, 333/333 rows verified, `replacedExistingRows: 13`, exit 0; wrong passphrase exit 1; populated target without `--replace` exit 1; target named in `.env` DATABASE_URL refused (guard reads `.env` after load). Backup file deleted and databases dropped afterwards. |',
    )
    lines.push(
      '| 8 | Owner provisioning + MFA drill (`artifacts/tmp/owner-drill.mjs`, isolated database, built stack started by `docker/start-stack.mjs` on port 18090) | register HTTP 201 -> provision ok (10 recovery codes shown) -> status shows owner, `MFA: enrolled`, `Unused recovery codes: 10 of 10`, no secret printed -> rotate with a wrong TOTP refused (`ok:false, code 1`) -> rotate ok -> recovery code accepted -> database: 1 owner row, no plaintext secret. Database dropped, ports free. |',
    )
    lines.push(
      '| 9 | Fresh isolated copy (`gc-fresh-24` temporary folder, later deleted): 852 files, no `.env`, `node_modules`, `dist`, `.next`, `.local`, `artifacts` or generated Prisma client | `pnpm install --frozen-lockfile` 7.5 s, `pnpm db:generate`, `pnpm build` exit 0; isolated database `--no-seed`: `pnpm db:migrate` exit 0 (13 migrations), `pnpm db:seed` twice exit 0 (universities 180, majors 87, interests 37, hobbies 14), `pnpm catalog:check` OK, `pnpm smoke` 6/6, `pnpm release:verify` 8/8. |',
    )
    lines.push(
      '| 10 | `docker/start-stack.mjs` with platform `PORT` fallback in the fresh copy (`PORT=18080`, web 13000, api 14000, isolated database) | gateway listening on 18080; `/__gateway/health` 200 (api + web ok); `/api/health/ready` 200 (driver memory, db ok); `/` 200 (23,454 bytes); `node docker/healthcheck.mjs` exit 0; stop -> no listeners left; database dropped. |',
    )
    lines.push(
      '| 11 | Production env fail-fast: `NODE_ENV=production node apps/gateway/dist/server.js` without `REDIS_URL` / https origins | process exits non-zero with `EnvValidationError` (field paths and rules only, values not echoed). |',
    )
    lines.push(
      '| 12 | Visual sweep (UI24) on the rebuilt bundle, isolated database, six batches of nine + retakes | 54/54 captured, 0 capture errors; first pass 40 EXACT / 11 DIFF / 3 SIZE -> retakes of 15, 18, 20: 18 EXACT, 15 and 20 still DIFF -> second retake of 15 and 20: both EXACT -> full compare: **43 EXACT + 8 DIFF + 3 SIZE, 0 UNVERIFIED**. DIFF: 11 1/0, 21 2578/2540, 26 959/0, 33 2/0, 34 45/0, 38 6/0, 49 1841/0, 51 424/0; SIZE: 28 (2160x1494 vs 2160x1454), 29 (2160x1862), 30 (2160x1821). Report `artifacts/phase24/visual-report.json`; logs `artifacts/phase24/capture-batch1..6.log`, `compare-full.log`, `visual-retakes.log`; capture servers stopped and the isolated database dropped afterwards. |',
    )
    lines.push(
      '| 13 | `node tools/gen-acceptance.mjs` then Prettier | exit 0: `docs/ACCEPTANCE.md` regenerated from `artifacts/phase24/visual-report.json` - requirements 119: **111 PASS / 8 PARTIAL / 0 FAIL / 0 UNVERIFIED**; UI obligations 24: **24 PASS**; screens visual 43 EXACT / 8 DIFF / 3 SIZE; screens functional 54 PASS. |',
    )
    lines.push(
      '| 14 | `node tools/gen-progress.mjs` | exit 0: `PROJECT_PROGRESS.md` and `docs/REQUIREMENTS.md` regenerated from this script. |',
    )
    lines.push(
      "| 15 | Post-handoff deploy hardening (after the Phase 24 handoff; prerequisites for the first GitHub Actions run and the first Render deploy) | (a) Found and fixed: the CI `test` job had no PostgreSQL service although `apps/api/src/app.test.ts` opens a real connection for the readiness checks - `app.test.ts` now reads `DATABASE_URL` from the environment (local fallback unchanged) and the `test` job runs a PostgreSQL 17 service; proved the override is live by pointing `DATABASE_URL` at a refused port: the two healthy-DB readiness tests failed as expected, then passed again on the real database. (b) Found and fixed: the CI `release` job ran `pnpm test:visual:smoke`, which launches a browser (Playwright, default channel `msedge`) and would fail on a runner without Edge - the job now sets `VISUAL_BROWSER_CHANNEL=chrome` (system Google Chrome on `ubuntu-latest`) and the step name says what it does. (c) Found and fixed: `trust proxy: 'loopback'` made `req.ip` the hosting router's private IP behind Render, so the `login-ip` / `guest-create-ip` throttles and recorded attempt addresses would have been shared by every visitor - now `'loopback, linklocal, uniquelocal'`, with 1 new api unit test on the compiled trust function (api 225/225; loopback and private hops trusted, public addresses rejected). (d) Added `.gitattributes` (`* text=auto eol=lf`, shell/YAML/TS forced LF, binaries marked `binary`) so a Windows push cannot turn `docker/entrypoint.sh` into CRLF. (e) Checked: `pnpm --filter @getconnected/web typecheck` with `.next` and `tsconfig.tsbuildinfo` moved aside exits 0 (fresh-checkout `static` job has no build output); all release files are LF (`crlf=0`); `render.yaml` fields checked against Render's Blueprint reference (`autoDeployTrigger: commit`, `type: keyvalue`, `ipAllowList: []`, `maxmemoryPolicy`) and Render's free-plan docs (0.1 CPU / 512 MB RAM, one free Postgres + one free Key Value per workspace, free web services can send private-network requests to their data stores). Not executed: the workflow itself on GitHub and any browser launch on a Linux runner. |",
    )
    lines.push(
      '| 16 | Post-handoff owner-requested change: logo mark (after the Phase 24 handoff) | `apps/web/src/components/Brand.tsx` `BrandMark` and `apps/web/src/app/icon.svg`: the heart inside the pixel speech bubble is replaced by three round typing dots (circles at x 10 / 16 / 22, y 15, r 2.1 on the 32-unit grid; bubble outline, wordmark, colours and `design/` unchanged). Re-verified on the changed tree: `pnpm format:check`, `pnpm lint`, `pnpm typecheck` exit 0; `pnpm test` **1,098** (contracts 146, gateway 3, db 25, api 225, web 699); `pnpm build` exit 0; `pnpm test:integration` **244/244** in 19 files; `pnpm smoke` 6/6 on an isolated database; `pnpm release:verify` 8/8; `pnpm verify:design` OK; `pnpm catalog:check` no drift; `pnpm test:visual:smoke` HARNESS SMOKE PASS (captures screen 01 and runs the comparator probe); full 54-screen sweep on the rebuilt bundle (`docker/start-stack.mjs` on gateway 3100, isolated `getconnected_logosweep_*` database created and dropped, six batches + one retake pass of 11 screens): **2 EXACT (52, 53) + 49 DIFF + 3 SIZE, 0 UNVERIFIED** - 38 screens differ only at the 25x14 device-px logo mark (198 px / 192 over 16, bbox `[125,62 - 149,75]`), 45 is the same 198 px with 189 over 16, the four dialog screens behind a blurred backdrop (26, 48, 49, 51) add a sub-visible 3,376-px halo around the blurred mark (max 4/255, 0 over 16), 21 keeps its deliberate Effects DIFF plus the mark (2776/2732), 33, 34, 35, 27, 38 add 1-14 sub-visible px, 28-30 stay SIZE. Report `artifacts/logo-sweep/visual-report.json`, logs `artifacts/logo-sweep/capture-batch1..6.log`, `capture-retake1.log`, `compare-full.log`; servers stopped and the isolated database dropped afterwards. E2E (176 tests, Phase 23) and `tools/measure-load.mjs` were not re-run (source change is the SVG mark only). |',
    )
    lines.push(
      '| 17 | Post-handoff owner-requested feature: mandatory Google student-email verification at signup | Member accounts now require a Google-verified university email address on signup step 3 (`docs/CONTRACTS.md` §30): `POST /api/auth/google` verifies a Google ID token (RS256 against Google JWKS via `node:crypto`) and returns a short-lived HMAC `verificationTicket` bound to the university and email domain; `POST /api/auth/register` requires the ticket and refuses a missing ticket (`400 VALIDATION_ERROR`) or a present-but-forged, expired, wrong-university or wrong-domain ticket (`400 VERIFICATION_REQUIRED`), and duplicate email or Google accounts (`409 ACCOUNT_EXISTS`); `UNIVERSITY_EMAIL_MISMATCH` (422) refuses off-domain accounts. New: `packages/contracts/src/google-verification.ts`, `packages/db/src/email-domains.ts` + `catalog/email-domains.json` (generated by `tools/gen-email-domains.mjs`; 165 domains for 162/180 universities, 3 curated, 18 unlisted), migration `20261222120000_phase_25_student_verification` (14 migrations; `User.email`, `emailVerifiedAt`, `googleSubjectId`), `apps/api/src/auth/google.ts`, `apps/web/src/components/signup/GoogleVerify.tsx`, `tools/verification-ticket-lib.mjs`; web copy in `apps/web/src/lib/public-content.ts` rewritten to disclose the check and its limits (email control only, never the Google password, no enrolment or student-ID check). Re-verified on the changed tree: `pnpm format:check`, `pnpm lint`, `pnpm typecheck` exit 0; `pnpm test` **1,148** (contracts 156 · gateway 3 · db 30 · api 253 · web 706); `pnpm test:integration` **257/257** in 20 files (218 s), incl. new `tests/integration/student-verification.test.ts` (13 tests with a local mock JWKS/token server); `pnpm build` exit 0 (`ƒ /signup` dynamic); `CI=1 pnpm test:e2e` on an isolated database **181 passed** (5.5 min; `phase06-signup.spec.ts` 10 tests incl. 5 verification cases with a stubbed GIS script); `pnpm smoke` 6/6; `pnpm release:verify` 8/8; `pnpm verify:design` OK; `pnpm catalog:check` no drift; `pnpm domains:check` OK (165 domains for 162/180 universities); `pnpm test:visual:smoke` PASS; `pnpm db:migrate` 14 migrations, none pending. Visual recapture on the rebuilt bundle through gateway 3100 (`artifacts/verification-sweep/`): **41 DIFF** (321,713 px / 166,755 over 16, ratio 0.103, same 2160x1440 - deliberate verification card in its verified fixture state), **28 SIZE** 2160x1494 (pixel-identical to the logo sweep), **29 SIZE** 2160x2025 (+163 device px), **30 SIZE** 2160x1943 (+122 device px); 40, 42, 43, 44 pixel-identical to the logo sweep, 02 differs by 26 px / 0 over 16. **Not executed:** live Google sign-in (no Google Cloud project or OAuth client ID on this machine; set `GOOGLE_CLIENT_ID` + Authorized JavaScript origin per `docs/DEPLOYMENT.md` §3.6 - signup stays closed until then); `tools/measure-load.mjs` / `tools/measure-perf.mjs` not re-run. |',
    )
    lines.push(
      '| 18 | Post-handoff deployment: GitHub push + CI repair (2026-12-23) | Clean copy (989 files; no `.env`, `node_modules`, `dist`, `.next`, `artifacts/tmp`, logs) extracted from the zip, initialized on `main` and pushed to the empty public repository https://github.com/muddydedd/get-connected as commit `b97c681` "Initial commit: getconnected (Minimal Retro v2) with Google student-email verification" (989 tree blobs verified through the GitHub API, no forbidden paths). GitHub Desktop bundled git 2.56.1 + stored credential; identity Mahdi Arab <muddyded@gmail.com>. **Run #1 failed** at `static` install: `ERR_PNPM_IGNORED_BUILDS` - `@embedded-postgres/linux-x64@19.0.0-beta.20` was ignored because `pnpm-workspace.yaml` `allowBuilds` listed only the Windows binary (the Prisma "only supports Node.js versions 20.19+, 22.12+, 24.0+" line is an npm preinstall warning on Node 26, not the failure). **Fix `3f5e4ca`**: `allowBuilds` lists all eight `@embedded-postgres/*` platform packages (its postinstall only rehydrates symlinks; lockfile unchanged) and the `integration` job builds contracts, db, api and gateway before the suites that spawn `dist/server.js`; header comment count corrected 244 -> 257. **Run #2**: Linux install, format and lint pass; `typecheck` fails because `@getconnected/contracts` and `@getconnected/db` resolve from `dist`. **Fix `7910028`**: `static`, `test` and `integration` jobs build the workspace libraries first. **Run #3** (https://github.com/muddydedd/get-connected/actions/runs/51218038763) completed **success** on `7910028`: all four jobs green - `static` 14/14 steps, `test` 14/14 (contracts 156, gateway 3, db 30, api 253, web 706 = 1,148 tests), `integration` 19/19 (PostgreSQL 17 + Redis 7 services; migrate, seed twice, catalog + domains checks OK; 20 files / 257 tests), `release` 21/21 (production build compiled in 15.2 s, smoke 6/6, verify:design OK, catalog + domains checks OK, test:visual:smoke HARNESS SMOKE PASS in system Google Chrome, release:verify 8/8, production env contract 13 tests). Locally after the fixes: `pnpm install --frozen-lockfile` (Windows; 3 dependencies built, 1 from the side-effects cache), `pnpm format:check` clean, the CI library build command exit 0, `pnpm test:integration -- tests/integration/stack.test.ts tests/integration/student-verification.test.ts` 19/19 passed, `catalog:check` and `domains:check` OK. `docs/ACCEPTANCE.md` regenerated: 119 requirements = **112 PASS / 7 PARTIAL** (P24.02 PASS; P24.01, P24.05, P01.05, P10.04, P11.02, P14.04, P15.01 PARTIAL). Still not executed: `docker build`, `compose.release.yaml`, Caddy TLS, live Redis runtime, Render Blueprint apply/deploy, live Google sign-in (the Docker image runs the same Linux `pnpm install` that now passes in CI, but the image build itself needs a Docker host). The zip predates this CI fix. |',
    )
    lines.push(
      '| 19 | Post-handoff Render deploy attempt + container preflight (2026-12-23) | First real Render deploy, observed in the dashboard: service `get-connected` in project "Get Connected" (manually created Web Service, not the Blueprint), manual deploy of commit `c8348c3`, 08:05 GMT+6, 3m 4s, "Exited with status 1 while running your code". The image build now succeeds on Linux (Render\'s builder built the Dockerfile; the earlier `ERR_PNPM_IGNORED_BUILDS` screenshot was a pre-fix build) and the container started. Full Render deploy log (2026-12-23, 15 KB): build 02:02:04-02:02:16 UTC from commit `c8348c3` - clone OK, `.dockerignore` 785 B, build context 18.79 MB, every Docker layer CACHED including `[deps 7/7] RUN pnpm install --frozen-lockfile` and `[build 2/2] RUN pnpm db:generate && pnpm build`, image exported and cache exported - i.e. the Dockerfile itself builds cleanly on Render\'s Linux builder with the fixed `allowBuilds` list. Deploy starts 02:02:18 UTC (`Setting WEB_CONCURRENCY=1`); first `$ prisma migrate deploy` 02:02:46 UTC; `Loaded Prisma config from prisma.config.ts.`; `Prisma schema loaded from prisma/schema.prisma.`; `Error: The datasource.url property is required in your Prisma config file when using prisma migrate deploy.` on every attempt. The entrypoint retried it 10 times between 02:02:46 and 02:04:48 UTC, each attempt taking about 9 s (pnpm + Prisma CLI cold start on the free instance), printing `[entrypoint] database not ready for migrations; retry N/10 in 3s` (misleading: the database was never contacted), then `[entrypoint] migrations failed after 10 attempts` at 02:05:01 UTC, `==> Exited with status 1` at 02:05:02 UTC and `Instance srv-dcli07uq1p3s73b66upg-l9w88 restarted` immediately - the restarted instance began the same 10-attempt loop again (`retry 2/10` at 02:05:12 UTC), so the service crash-loops about every 3 minutes. Render also logged `No open ports detected, continuing to scan...` at 02:03:24 and 02:04:26 UTC. Root cause: the manually created service has no `DATABASE_URL` / `REDIS_URL` - only a Blueprint apply of `render.yaml` wires them from `getconnected-db` / `getconnected-kv`; Prisma\'s message is misleading because `packages/db/prisma.config.ts` passes `process.env.DATABASE_URL` and the CLI reports an absent value as a config error. Reproduced locally on Windows: with `.env` hidden and `DATABASE_URL` unset, `pnpm --filter @getconnected/db migrate` prints exactly that error (`.env` restored afterwards). Repo changes: `docker/preflight.mjs` (new) runs first in `docker/entrypoint.sh` and exits 1 once naming the missing runtime variables (never values): always `DATABASE_URL` + `APP_SECRET`; in production also `REDIS_URL` and `WEB_ORIGIN` or `RENDER_EXTERNAL_URL` (verified: 4 env scenarios exit 1 / 1 / 0 / 0; `node --check` OK); `docs/DEPLOYMENT.md` section 3 gains a "use the Blueprint, not New + -> Web Service" warning and section 3.7 "Troubleshooting the first deploy" (Blueprint steps vs manual-service env table with `NODE_ENV`, `DATABASE_URL`, `REDIS_URL`, `APP_SECRET`, `LOG_LEVEL`, `AGE_GROUP_MIXING_APPROVED`, `RETENTION_SWEEP_SECONDS`, `RUN_MIGRATIONS`, `RUN_SEED`, optional `GOOGLE_CLIENT_ID`; other first-deploy errors table); `docs/OPERATIONS.md` section 11 rows, `README.md`, `docs/ARCHITECTURE.md` file map, `docs/CONTRACTS.md` section 29.2 + change log; `render.yaml` checked against the Render Blueprint spec (`fromService: { type: keyvalue, property: connectionString }`, `fromDatabase`, `ipAllowList: []` all valid). Follow-up CI (same day): run #5 on `3673cf5` failed one integration test - `ludo.test.ts:1015` got `RATE_LIMITED` on the post-game `REMATCH` because the raw `game:command` calls did not rotate onto a fresh socket (the prior `INVITE` filled the socket to its 120th event in the 60 s window); fixed in `21f1d5e` by routing `game:command`, `room:leave` and the Squad-test end calls through rotation-aware helpers (`swarmEmit`/`swarmCommand`/`swarmCommandOk`), verified locally (including a forced 30-event window run that logged the rotation and passed both Ludo tests) and CI run #6 on `21f1d5e` passed all four jobs. Re-run on Render with commit `2e3b362` (2026-12-23, 09:05 GMT+6): image exported from cache, container started, `[entrypoint] missing required environment variable(s): DATABASE_URL, APP_SECRET, REDIS_URL` at 03:06:08 UTC, `Exited with status 1` at 03:06:16 UTC, instance restarted into the same message - the preflight is verified on Render, and the manual service still has no environment variables. The Blueprint was applied later that morning and `getconnected` went Live on commit `e3a0f86` (row 20); P24.01/P24.05 stay PARTIAL because `docker compose -f compose.release.yaml up`, Caddy TLS and the section 6-7 go-live checklist are still unexecuted. |',
    )
    lines.push(
      '| 20 | Post-handoff Render Blueprint deploy Live (2026-12-23) | Observed through the Render dashboard in the signed-in browser session (the only automation channel available; no secrets were read or printed). The Blueprint from `render.yaml` created `getconnected` (Docker, free), `getconnected-db` (PostgreSQL 17, free) and `getconnected-kv` (Valkey 8, free) in Singapore. Deploy history on `getconnected`: Blueprint deploy of commit `1a017d3` failed at the catalog seed; manual redeploy of `1a017d3` failed the same way; auto-deploy of `83f324d` seeded completely and failed at the start-stack launch; auto-deploy of `e3a0f86` is Live. Failure 1 (commit `1a017d3`, fixed in `83f324d`): `PrismaClientKnownRequestError ... Invalid prisma.subject.upsert() invocation: Transaction API error: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms` in `seedCatalog` (`packages/db/src/seed.ts:139`), then `[entrypoint] catalog seed failed after 5 attempts`, `Exited with status 1` - the catalog seed is 180 universities + 87 majors + 37 interests + 14 hobbies + 2 metadata = 320 sequential upserts in one interactive transaction, which takes about 18 s on Render free PostgreSQL (the successful seed log runs 10:41:03 to 10:41:21 GMT+6), over the Prisma 5 s default. Fixed in `83f324d`: `SEED_TRANSACTION_OPTIONS = { timeout: 180_000, maxWait: 15_000 }` passed to `prisma.$transaction` in `runSeed`, plus `packages/db/src/seed.test.ts` (packages/db 31 tests in 5 files); local `pnpm --filter @getconnected/db build` exit 0, `pnpm --filter @getconnected/db test` 31/31, `pnpm --filter @getconnected/db seed` against local PostgreSQL 19 exit 0 (universities 180, majors 87, interests 37, hobbies 14). Failure 2 (commit `83f324d`, fixed in `e3a0f86`): seed succeeded (`Seed complete. system_metadata rows: 2`, `[entrypoint] catalog seed complete` at 10:36:50 GMT+6) then `Error: Cannot find module /app/tools/start-stack.mjs` (`MODULE_NOT_FOUND`), `Exited with status 1` - `docker/entrypoint.sh` had launched `tools/start-stack.mjs` since the initial commit; the launcher is `docker/start-stack.mjs`. Fixed in `e3a0f86` (`exec node docker/start-stack.mjs`, comment updated; `sh -n` exit 0, LF line endings confirmed). Live deploy of `e3a0f86` (2m 28s; log times GMT+6): `[entrypoint] migrations applied` (14 migrations, no pending, 10:41:03), `$ tsx prisma/seed.ts` -> `Seed complete. system_metadata rows: 2`, `app_name = getconnected`, `schema_baseline = phase-03`, `Catalog: universities 180, majors 87, interests 37, hobbies 14`, `[entrypoint] catalog seed complete` (10:41:21), `[start-stack] API, web and gateway started`, `gateway listening` origin `https://getconnected-mee4.onrender.com` host `0.0.0.0` port 10000 (10:41:28), Next.js 16.5.3 Ready in 4.5s (10:41:29), `socket redis adapter attached` (10:41:36), `api listening` port 4000 `liveState: redis` `nodeEnv: production` (10:41:36), `==> Your service is live` at 10:41:39 GMT+6 = 04:41:39 UTC, `retention cleanup completed` (10:41:52). One transient warning at 10:41:37: `matchmaking cycle failed ... Stream is not writeable and enableOfflineQueue options is false` (about a second before the Redis socket became writable); no further warn/error lines in the loaded log window. Verified from this machine on 2026-12-23 around 04:42-04:44 UTC: `/__gateway/health` 200 (`status` ok, `service` gateway, checks api ok and web ok), `/api/health/live` 200, `/api/health/ready` 200 (`status` ready, checks database ok and liveState ok with driver redis), `/` 200 23,766 bytes title `getconnected`, `/signup` 200 (`/api/health` is 404, the API exposes `/api/health/live` and `/api/health/ready`). Not walked: the `docs/DEPLOYMENT.md` section 6 go-live checklist (Google OAuth client + `GOOGLE_CLIENT_ID`, owner provisioning + MFA, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, alerts) and LB-01..LB-13; `GOOGLE_CLIENT_ID` is not set, so member signup stays closed. `docker compose -f compose.release.yaml up`, Caddy TLS and `docker build` on this machine remain unexecuted. CI run #10 on `e3a0f86` (https://github.com/muddydedd/get-connected/actions/runs/51248875443): all four jobs green - static 14/14, unit 14/14 (contracts 156, gateway 3, db 31 in 5 files, api 253, web 706 = 1,149), integration 19/19 (20 files, 257 tests), release 21/21. Docs updated: `docs/DEPLOYMENT.md` section 3.7 (two new error rows + first successful deploy note) and section 4 rows, `docs/OPERATIONS.md` section 11 (two rows), `tools/acceptance-data.mjs`, `tools/gen-progress.mjs`. Then, at the owner request, everything under getconnected was deleted from Render: the old manual `get-connected` service (which kept auto-deploying every push and failing for lack of `DATABASE_URL` - the failures visible in the dashboard), its **GetConnected** project, and the first Blueprint instance (web `srv-dclkiqs0916s739hub5g`, `getconnected-db`, `getconnected-kv`, Blueprint `exs-dclkhtvlot8c73fj9iog`). `render.yaml` was applied again from GitHub as Blueprint `get-connected` (`exs-dcln272fngtc73d4b6p0`, sync `exe-dcln27afngtc73d4b7n0`, commit `aea93a9`), creating `getconnected` (`srv-dcln2lifngtc73d4ck7g`), `getconnected-db` (`dpg-dcln2c2fngtc73d4bpl0-a`) and `getconnected-kv` (`red-dcln2c2fngtc73d4bp90`) in Singapore. Deploy `dep-dcln2lqfngtc73d4clf0` went Live in 4m 26s (12:59:35 to 01:04:02 GMT+6): `[entrypoint] migrations applied` (14 migrations), `Seed complete. system_metadata rows: 2`, `Catalog: universities 180, majors 87, interests 37, hobbies 14`, `[entrypoint] catalog seed complete` (01:03:40), `[start-stack] API, web and gateway started` (01:03:41), `gateway listening` origin `https://getconnected-mee4.onrender.com` port 10000 (01:03:48), Next.js 16.5.3 Ready in 5.2s (01:03:49), `socket redis adapter attached` (01:03:56), `api listening` port 4000 `liveState: redis` `nodeEnv: production` (01:03:56), `==> Your service is live` (01:04:01), `retention cleanup completed` (01:04:12). No error/failed/exited lines in the log; the only warning-level line is one transient `web upstream error` (path `/`, `ECONNREFUSED` at 07:03:49.315 UTC) logged because Render startup probe reached the gateway about a second before Next.js was Ready, plus Node `DEP0060` `util._extend` deprecation notice from a dependency. Verified from this machine at 07:04-07:06 UTC: `/__gateway/health` 200 (api ok 2 ms, web ok 4 ms), `/api/health/live` 200, `/api/health/ready` 200 (`database` ok, `liveState` ok `driver: redis`), `/`, `/signup`, `/login`, `/rooms` 200; the cached old URL `getconnected-3w1p.onrender.com` returns 404. The site was opened in a new Edge tab for the owner. |',
    )
    lines.push(
      '| 21 | Render clean re-apply + startup cleanup: fresh Blueprint `get-connected`, commit `16d4b60` Live (2026-12-23) | At the owner request the old manual `get-connected` service, its **GetConnected** project and the first Blueprint instance (web `srv-dclkiqs0916s739hub5g`, database, Key Value, Blueprint `exs-dclkhtvlot8c73fj9iog`) were deleted in the Render dashboard. `render.yaml` was applied again from GitHub as Blueprint `get-connected` (`exs-dcln272fngtc73d4b6p0`, sync `exe-dcln27afngtc73d4b7n0`, commit `aea93a9`): `getconnected` (`srv-dcln2lifngtc73d4ck7g`), `getconnected-db` (`dpg-dcln2c2fngtc73d4bpl0-a`), `getconnected-kv` (`red-dcln2c2fngtc73d4bp90`), Singapore; new URL https://getconnected-mee4.onrender.com (the old URL returns 404). Deploy `dep-dcln2lqfngtc73d4clf0` (commit `aea93a9`) Live in 4m 26s: 14 migrations, seed 180/87/37/14, gateway on port 10000, Next.js Ready in 5.2s, `socket redis adapter attached`, `api listening` `liveState: redis`, `==> Your service is live`; log free of error/failed lines, with one transient gateway `web upstream error` (`/`, `ECONNREFUSED` at 07:03:49.315 UTC) about a second before Next.js was Ready and Node `DEP0060` `util._extend` from `http-proxy@1.18.1`. Startup cleanup commit `16d4b60`: `apps/api/src/server.ts` waits up to 8 s for the Redis live-state ping before wiring the services, `docker/start-stack.mjs` starts the gateway only after the API and Next.js answer on loopback. Deploy `dep-dclna3rncjis73b7f1p0` (commit `16d4b60`) Live in 3m 42s: `api listening` `liveState: redis` 07:18:55 UTC, Next.js Ready in 4.3s, `[start-stack] API, web and gateway started`, `gateway listening` 07:19:04 UTC, `==> Your service is live`, `retention cleanup completed` 07:19:11 UTC (the 07:19:09 SIGTERM lines are the previous instance retiring). No warn/error lines from the new instance, no `matchmaking cycle failed`, no `web upstream error`; only the one-line `DEP0060` notice remained. The follow-up commit adds `--disable-warning=DEP0060` to the gateway child (targeted at that single `http-proxy` notice); local stack test: `/`, `/signup`, `/api/health/live` 200 through the gateway, stderr empty. Verified from this machine at 07:21 UTC: `/__gateway/health` 200 (uptime 138 s), `/api/health/live` 200, `/api/health/ready` 200 (`database` ok 2 ms, `liveState` ok 1 ms `driver: redis`), `/`, `/signup`, `/rooms` 200. CI run #13 on `16d4b60` (https://github.com/muddydedd/get-connected/actions/runs/51274023025): all four jobs green. Site opened in a new Edge tab for the owner. Not walked: section 6-7 go-live checklist, LB-01..LB-13; member signup stays closed until `GOOGLE_CLIENT_ID` is set. |',
    )
    lines.push(
      '| Not executed here | `docker compose -f compose.release.yaml up`, Caddy TLS, `docker build` on this machine; live Google sign-in (no Google Cloud project or OAuth client ID on this machine - token verification ran against a local mock JWKS server in `tests/integration/student-verification.test.ts` and `apps/api/src/auth/google.test.ts`, and the browser E2E stubs the Google script; `GOOGLE_CLIENT_ID` is not set on Render either, so member signup stays closed); `tools/measure-load.mjs` / `tools/measure-perf.mjs` (not re-run after the Phase 23 runs or the post-handoff changes). Done on Render instead (rows 19-21): the Dockerfile built in the Render builder, the Blueprint `getconnected` + `getconnected-db` + `getconnected-kv` was applied, then deleted and applied fresh at the owner request, the container ran migrations + seed + `docker/start-stack.mjs`, and the Redis-backed live state + Socket.IO Redis adapter ran against Render Key Value; commit `16d4b60` is Live at https://getconnected-mee4.onrender.com with a runtime log free of warn/error lines and health checks return 200 - GitHub Actions CI run #13 is green on that commit (rows 18-21). After the Phase 23 runs the full E2E suite was re-run for the student-email verification feature (181 passed, 5.5 min, isolated database); the earlier post-handoff source edits were the `trust proxy` line in `apps/api/src/app.ts`, the owner-requested logo mark in `apps/web/src/components/Brand.tsx` + `apps/web/src/app/icon.svg`, and the student-email verification feature (`docs/CONTRACTS.md` §30). |',
    )

    lines.push('', '### Phase 24 changed paths', '')
    lines.push(
      '- Boot config: `packages/contracts/src/env.ts` (`applyPlatformOrigins`: `WEB_ORIGIN` / `NEXT_PUBLIC_APP_ORIGIN` derived from `RENDER_EXTERNAL_URL` when unset; explicit wins), `packages/contracts/src/env.test.ts` (+3 tests); `apps/gateway/src/port.ts` (new: `resolveGatewayPort`), `apps/gateway/src/port.test.ts` (new: 3 tests), `apps/gateway/src/server.ts` (uses the resolved port, logs `host` and `port`).',
    )
    lines.push(
      '- Release packaging: `Dockerfile` (new), `.dockerignore` (new), `docker/entrypoint.sh` (new), `docker/start-stack.mjs` (new), `docker/healthcheck.mjs` (new), `docker/Caddyfile` (new), `compose.release.yaml` (new), `render.yaml` (new), `.github/workflows/ci.yml` (new).',
    )
    lines.push(
      '- Tooling: `tools/generate-secrets.mjs` (new), `tools/verify-release.mjs` (new), `tools/backup.mjs` (new), `tools/restore.mjs` (new); root `package.json` scripts `stack:start`, `release:verify`, `secrets:generate`, `backup`, `restore`; `.gitignore` adds `backups/`, `*.gcbak`, `.env.release`; `.env.example` documents `RENDER_EXTERNAL_URL` / `PORT` and the release variables.',
    )
    lines.push(
      "- Post-handoff deploy hardening: `.gitattributes` (new: LF normalisation so `docker/entrypoint.sh` stays runnable when the repo is pushed from Windows); `apps/api/src/app.ts` (`trust proxy: 'loopback, linklocal, uniquelocal'` so per-IP throttles and recorded addresses use the real client IP behind Render's private router), `apps/api/src/app.test.ts` (reads `DATABASE_URL` from the environment; +1 trust-proxy case); `.github/workflows/ci.yml` (`test` job gets a PostgreSQL 17 service + `DATABASE_URL`; `release` job sets `VISUAL_BROWSER_CHANNEL: chrome`; corrected step name and header comment); `docs/CONTRACTS.md` (section 1 trust proxy, section 29.3, change log row 24), `docs/DEPLOYMENT.md` (`.gitattributes`, CI jobs, free-tier rows, `checksPass` option, client-IP note), `docs/ARCHITECTURE.md` (repo map, unit totals, limits, CI row), `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`.",
    )
    lines.push(
      '- Post-handoff owner change: `apps/web/src/components/Brand.tsx` (three round dots replace the heart inside the bubble), `apps/web/src/app/icon.svg` (favicon matches), `docs/UI-COVERAGE.md` (post-handoff section, per-row `Post-handoff logo sweep` notes, change-log row), `README.md`, `docs/ARCHITECTURE.md`, `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`; `artifacts/logo-sweep/` (new: report, first-pass report, capture/compare logs); `artifacts/actual/` refreshed by the new sweep.',
    )
    lines.push(
      '- Post-handoff owner feature: `packages/contracts/src/google-verification.ts` (+test), `errors.ts` (new codes), `registration.ts`, `auth.ts` (`GOOGLE_VERIFY_IP_LIMIT`), `env.ts` (optional `GOOGLE_CLIENT_ID`, non-production `GOOGLE_JWKS_URL` / `GOOGLE_ISSUER`); `packages/db/prisma/schema.prisma` + migration `20261222120000_phase_25_student_verification`, `packages/db/catalog/email-domains.json` (generated) + `email-domain-overrides.json` + `tools/gen-email-domains.mjs`, `packages/db/src/email-domains.ts` (+test), `packages/db/src/repositories/registration.ts` (required verified identity, `ACCOUNT_EXISTS` constraint mapping); `apps/api/src/auth/google.ts` (+test), `apps/api/src/routes/auth.ts` (+tests); `apps/web/src/lib/signup.ts`, `signup-api.ts`, `qa-fixture.ts`, `public-content.ts` (+tests), `components/signup/GoogleVerify.tsx`, `SignupFlow.tsx` (+tests), `app/signup/page.tsx`, `components.css`; `tests/integration/helpers/verification.ts`, `tests/integration/student-verification.test.ts` (new), existing integration suites pass tickets; `tests/e2e/helpers/google.ts`, `verification.ts`, `phase06-signup.spec.ts` (+5 tests), API-registering E2E specs pass tickets; `.env.example`, `render.yaml`, `compose.release.yaml`, `.github/workflows/ci.yml`, `package.json` (`domains:gen` / `domains:check`), `tools/verification-ticket-lib.mjs`, `tests/visual/scenarios.mjs` (screen 41 `verifiedEmail`); docs `docs/CONTRACTS.md` §30, `docs/POLICY.md`, `docs/DEPLOYMENT.md` §3.6, `docs/ARCHITECTURE.md`, `docs/UI-COVERAGE.md`, `README.md`, `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`; `artifacts/verification-sweep/` (new: recapture, logs, report).',
    )
    lines.push(
      '- Post-handoff GitHub + CI: `.github/workflows/ci.yml` (`integration` job builds contracts, db, API and gateway; `static` and `test` jobs build contracts + db before typecheck/unit tests; header comment 257 integration tests), `pnpm-workspace.yaml` (`allowBuilds` lists all eight `@embedded-postgres/*` platform packages so Linux CI/Docker installs approve the same postinstall as Windows), `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`, `tools/gen-acceptance.mjs`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, `docs/OPERATIONS.md`, `docs/BUILD.md`, `docs/CONTRACTS.md`, `README.md`, regenerated `docs/ACCEPTANCE.md`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`.',
    )
    lines.push(
      '- Post-handoff Render deploy hardening: `docker/preflight.mjs` (new: missing-variable preflight, names only, exit 1 before migrations), `docker/entrypoint.sh` (runs `node docker/preflight.mjs` first), `docs/DEPLOYMENT.md` (§3 Blueprint-first warning, §3.7 troubleshooting with the Blueprint path and manual-service env table, §4 row), `docs/OPERATIONS.md` (§2.1 file list, §11 troubleshooting rows), `docs/ARCHITECTURE.md` (file map), `docs/CONTRACTS.md` (§29.2 entrypoint bullet, change log), `README.md` (Render warning, file map), `tests/integration/ludo.test.ts` (rotation-aware `game:command` / `room:leave` swarm helpers; CI run #5 flake fix), `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`, regenerated `docs/ACCEPTANCE.md`, `PROJECT_PROGRESS.md`.',
    )
    lines.push(
      '- Post-handoff Render Blueprint deploy fixes: `packages/db/src/seed.ts` (`SEED_TRANSACTION_OPTIONS` = 180 s timeout / 15 s maxWait passed to `prisma.$transaction` in `runSeed`, fixing the 5000 ms interactive-transaction expiry on Render free PostgreSQL), `packages/db/src/seed.test.ts` (new: 1 test guarding the budget; packages/db now 31 tests in 5 files), `docker/entrypoint.sh` (`exec node docker/start-stack.mjs` instead of `tools/start-stack.mjs`; comment updated), `docs/DEPLOYMENT.md` (§3.7 two new error rows + first successful deploy note, §4 container + blueprint rows), `docs/OPERATIONS.md` (§11 two rows), `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`, regenerated `docs/ACCEPTANCE.md`, `PROJECT_PROGRESS.md`, mirrored to the test workspace.',
    )
    lines.push(
      '- Post-handoff Render clean re-apply + startup cleanup: `apps/api/src/server.ts` (bounded 8 s wait for the Redis live-state ping before wiring services, so the first matchmaking sweep does not run against a half-open Redis connection), `docker/start-stack.mjs` (gateway starts only after the API and Next.js answer on loopback; gateway child launched with `--disable-warning=DEP0060` to silence the one-line `util._extend` notice from `http-proxy@1.18.1`), `docs/DEPLOYMENT.md` (section 3.7 startup cleanup note, fresh URL/ids, sections 4, 6.7 and 7 rows), `docs/OPERATIONS.md` (section 11 startup-warning row), `README.md`, `tools/gen-progress.mjs`, `tools/acceptance-data.mjs`, regenerated `docs/ACCEPTANCE.md`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md`.',
    )
    lines.push(
      '- Docs: `README.md` (rewritten), `docs/OPERATIONS.md` (new), `docs/DEPLOYMENT.md` (new), `docs/ARCHITECTURE.md` (new); `docs/CONTRACTS.md` (section 29 + change log row 24, environment contract notes), `docs/UI-COVERAGE.md` (Phase 24 status, per-screen ledger notes, change-log row), `tools/gen-progress.mjs`, `tools/gen-acceptance.mjs` (prefers the Phase 24 visual report), `tools/acceptance-data.mjs` (P24.01-P24.05, UI24, gates, deferred items, readiness), `docs/ACCEPTANCE.md`, `PROJECT_PROGRESS.md`, `docs/REQUIREMENTS.md` regenerated.',
    )
    lines.push(
      '- Artifacts: `artifacts/phase24/visual-report.json`, `artifacts/phase24/capture-batch1..6.log`, `artifacts/phase24/compare-full.log`, `artifacts/phase24/capture-retry-*.log`, `artifacts/phase24/visual-retakes.log`; `artifacts/actual/` refreshed by the final sweep; temporary drills under `artifacts/tmp/` (not shipped).',
    )

    lines.push('', '### Phase 24 unresolved decisions / risks', '')
    lines.push(
      '- **Compose, Caddy TLS and `docker build` on this machine were not executed here; the Render deployment was.** No Docker or Redis binary on this machine; the Render dashboard was reachable through the owner signed-in browser session (remote debugging enabled by the owner). GitHub Actions CI runs green on the latest code commit 16d4b60 (run #13, all four jobs; run #5 had failed on the Ludo socket-window flake fixed in the test, run #9 was cancelled by the next push, run #12 was superseded by the next push - P24.02 PASS). The manual Web Service get-connected (commits c8348c3, 2e3b362) built the image and failed at container start for lack of DATABASE_URL / REDIS_URL / APP_SECRET (row 19; docs/DEPLOYMENT.md section 3.7). The Blueprint was applied (getconnected + getconnected-db + getconnected-kv, Singapore); after fixing the catalog seed transaction timeout (83f324d) and the entrypoint start-stack path (e3a0f86), commit e3a0f86 went Live; at the owner request the old getconnected resources were then deleted and render.yaml was applied fresh (Blueprint get-connected), and commit 16d4b60 is Live at https://getconnected-mee4.onrender.com with migrations applied, seed complete, [start-stack] started, liveState redis, health checks 200 and a runtime log free of warn/error lines after the startup cleanup (8 s Redis ping wait in apps/api/src/server.ts; gateway started only once API and web answer on loopback) - rows 20-21. The follow-up commit launches the gateway child with --disable-warning=DEP0060 to silence the one-line http-proxy util._extend notice. The compose stack and Caddyfile have still not run under Docker and `docker build` has not run on this machine; P24.01/P24.05 stay PARTIAL because the section 6-7 go-live checklist (Google OAuth, owner provisioning, backups, domain/certificate, alerts) is unwalked; P01.05, P10.04, P11.02, P14.04 stay PARTIAL (the Redis adapter and live state now run on Render, but feature-level Redis behaviour and local Compose remain unverified).',
    )
    lines.push(
      '- **Free-tier caveats are documented, not solved:** the Render web service sleeps after 15 idle minutes (first request slow, WebSockets dropped); free Render PostgreSQL expires 30 days after creation with a 14-day grace period, 1 GB storage and no backups; free Key Value is 25 MB memory-only; free instances have no Shell, so owner provisioning uses a temporary `ipAllowList` entry and the External Database URL (docs/DEPLOYMENT.md section 5). Upgrade plans before any real launch.',
    )
    lines.push(
      '- **Owner decisions still open:** LB-01..LB-13 (`docs/POLICY.md`) - legal review, age policy (`SIGNUP_MIN_AGE_YEARS` 16 provisional, `AGE_GROUP_MIXING_APPROVED=false`), safeguarding, retention confirmation, backup/erasure policy, log retention and public-use rights for the supplied artwork (LB-10). P15.01 (no report entry on member profiles) is unchanged. Public release stays **BLOCKED**.',
    )
    lines.push(
      '- **Readiness (truthful):** local demo **READY with documented deviations**; GitHub Actions CI **green** on the latest code commit 16d4b60 (run #13, all four jobs; run #5 failed on a Ludo socket-window flake, fixed in the test - P24.02 PASS); the fresh Render Blueprint service getconnected is **Live** at https://getconnected-mee4.onrender.com (commit 16d4b60; migrations applied, seed complete, stack started, liveState redis, health checks 200, runtime log free of warn/error lines after the startup cleanup - rows 20-21), but private staging is **NOT READY** until the go-live checklist in docs/DEPLOYMENT.md sections 6-7 is walked on it (Google OAuth client + GOOGLE_CLIENT_ID, owner provisioning + MFA, backups before the free PostgreSQL 30-day expiry, custom domain/certificate, alerts, LB-01..LB-13); public release **BLOCKED**. The repository is public at github.com/muddydedd/get-connected; nothing was purchased and no owner account was provisioned in this session.',
    )
    lines.push(
      '- **Visual deviations unchanged in kind:** 28-30 SIZE (finalised Phase 22 legal copy), 21 DIFF deliberate (Effects switch), 26/49/51/11/33/34/38 sub-visible anti-aliasing with 0 pixels over 16; screens 15, 18, 20 flickered on first capture and were EXACT on retake. After the owner-requested logo change the current product measures 2 EXACT / 49 DIFF / 3 SIZE (`artifacts/logo-sweep/visual-report.json`): every measured header DIFF is the intentional logo mark (198 px / 192 over 16), the four blurred-backdrop dialog DIFFs are sub-visible (0 over 16), and the Phase 24 deviations above remain as recorded before the change. After the owner-requested mandatory Google student-email verification the recapture measures 41 DIFF (321,713 px / 166,755 over 16 - the deliberate verification card in its verified fixture state), 28 SIZE unchanged (2160x1494, pixel-identical to the logo sweep), 29 SIZE 2160x2025 and 30 SIZE 2160x1943 (rewritten policy copy), with 40/42/43/44 pixel-identical to the logo sweep and 02 differing by 26 px / 0 over 16 (`artifacts/verification-sweep/`); the other 44 screens were not re-captured and keep their logo-sweep status. PF-01..PF-05 stay as recorded in docs/PERFORMANCE.md.',
    )

    lines.push('', '### Phase 24 resume step', '')
    lines.push(
      'All 24 phases are complete - do not repeat Phase 24. GitHub push and CI are done (public repository muddydedd/get-connected; GitHub Actions run #13 green on commit 16d4b60, all four jobs) and the Render Blueprint is applied fresh: getconnected (with getconnected-db and getconnected-kv) is Live at https://getconnected-mee4.onrender.com on commit 16d4b60 (rows 19-21). Remaining work is owner deployment and sign-off: (1) create a Google OAuth web client, set `GOOGLE_CLIENT_ID` (no client secret needed) on getconnected and add `https://getconnected-mee4.onrender.com` as an Authorized JavaScript origin, then confirm the first live Google student-email signup (section 3.6; signup is closed until then); (2) provision the first owner and enrol MFA on the deployed instance using a temporary ipAllowList entry and the External Database URL (section 3.3 / section 5); (3) arrange backups before the free PostgreSQL reaches its 30-day expiry (section 6.2); (4) run the first-run verification (section 7) and record the observed results here; (5) close LB-01..LB-13 (docs/POLICY.md) before any public release. On a Docker host, `docker compose -f compose.release.yaml up --build` exercises Compose, Caddy TLS and the local Redis path (docs/OPERATIONS.md).',
      '',
    )
  }
}

lines.push('## How to resume in a fresh chat', '')
lines.push(
  '1. Open the project folder and read `PROJECT_PROGRESS.md` (this file), `docs/BUILD.md`, `docs/CONTRACTS.md` and the latest rows in `docs/UI-COVERAGE.md`.',
)
lines.push(
  '2. Run `pnpm install --frozen-lockfile`, `pnpm local:pg` (or `docker compose up -d`), `pnpm db:migrate`, `pnpm test`.',
)
lines.push(
  '3. Continue at the earliest phase whose table shows UNVERIFIED requirements. Prompts are in `phases/`, helpers in `helpers/`, or open `Guide.html`.',
)
lines.push(
  '4. Record commands, observed results and changed paths here before stopping at the next complete boundary.',
  '',
)

writeFileSync(resolve(repoRoot, 'PROJECT_PROGRESS.md'), lines.join('\n'))
console.log('Wrote PROJECT_PROGRESS.md')
