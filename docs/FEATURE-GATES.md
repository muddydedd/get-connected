# docs/FEATURE-GATES.md - navigation, route and feature-gate ledger (Phase 22, P22.03)

Final state after Phase 22: **no staged notice is reachable in the production build.** Every navigation target, footer control, call to action and authentication return goes to a real route. The gate mechanism stays in the code as the honest fallback for any future destination that is registered before it is built, and the few genuine restrictions (owner console, guest limits, development gallery, QA fixture channel, unready game adapters) stay visible with a plain explanation.

## 1. How the gate works

- `IMPLEMENTED_ROUTES` (`apps/web/src/lib/navigation.ts`) lists every route the running build serves. `isImplemented(href)` checks a path (ignoring `?query` and `#hash`) against it.
- `StagedLink` (`apps/web/src/components/public/StagedLink.tsx`) renders a real Next.js `<Link>` when `isImplemented(href)` is true; otherwise it renders a button that opens an honest "not open yet" notice (`StagedNoticeHost` + `STAGED_NOTICES`). `prefetchFor(href)` only prefetches implemented routes so a missing route never logs a 404 during prefetch.
- `STAGED_LINKS` (`apps/web/src/lib/public-links.ts`) is the single registry of gated entry points with the phase that shipped each route. Unit test `apps/web/src/lib/public-links.test.ts` asserts that every registry entry is live and prefetchable.

## 2. Entry-point ledger (resolved)

| Key             | Control / where                                                 | Route                  | Shipped | Status in Phase 22 build                         |
| --------------- | --------------------------------------------------------------- | ---------------------- | ------- | ------------------------------------------------ |
| `signup`        | Header "Sign up"                                                | `/signup`              | 06      | **LIVE** - real link                             |
| `login`         | Header "Log in"; signup footer link                             | `/login`               | 07      | **LIVE** - real link                             |
| `guest`         | Landing hero CTA for anonymous visitors and guests              | `/guest`               | 07      | **LIVE** - real link                             |
| `rooms`         | Landing hero CTA for members; account view; profile shell; rail | `/rooms`               | 12      | **LIVE** - real link                             |
| `dashboard`     | Signup completion; account view                                 | `/dashboard`           | 13      | **LIVE** - real link                             |
| `feedback`      | Footer "Feedback"                                               | `/feedback`            | 15      | **LIVE** - real link                             |
| `chats`         | Dashboard "View all"; account menu; mobile nav                  | `/messages`            | 16      | **LIVE** - real link                             |
| `notifications` | Account menu; profile shell; rail                               | `/notifications`       | 16      | **LIVE** - real link                             |
| `friends`       | Account menu; profile shell; rail; dashboard                    | `/friends`             | 10      | **LIVE** - real link                             |
| `games`         | Account menu; profile shell; rail                               | `/games`               | 17      | **LIVE** - real link                             |
| `blocks`        | Privacy settings "Manage" (Blocked users)                       | `/friends?tab=blocked` | 10      | **LIVE** - real link (tab handled by `/friends`) |

**Retired in Phase 22:** the `play` key. It never had a route (`href: null`) and no production control referenced it; games start from the gamepad inside a room (Phase 17). Its registry entry, notice copy and test key were removed.

### Member destinations (`MEMBER_DESTINATIONS`)

Every routable destination (`rooms`, `games`, `friends`, `chats`, `notifications`, `blocks`) is live. `statistics` has no standalone route by design: it is the "More about" section of the member's own profile (`/profile/[id]#more-about`) and is never rendered as a link.

### Public footer and legal links

| Control                                                            | Target                                               | Status                                                                    |
| ------------------------------------------------------------------ | ---------------------------------------------------- | ------------------------------------------------------------------------- |
| How it works / Games / Guidelines (dialogs)                        | Accessible dialogs in `PublicFooter` - no navigation | LIVE, real buttons with `aria-haspopup="dialog"`                          |
| Feedback                                                           | `/feedback`                                          | LIVE                                                                      |
| Community guidelines, Safety, Privacy policy, Terms and conditions | `/guidelines`, `/safety`, `/privacy`, `/terms`       | LIVE (legal strip on policy pages is focus-revealed; inline on `/safety`) |
| "Back to home" on policy pages                                     | `/`                                                  | LIVE                                                                      |

## 3. Genuine restrictions kept visible with an explanation

| Area                     | Restriction                                                                                                                                                                                                                                                                                                                                  | How it is shown                                                                                                                                                               | Where verified                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Owner console            | `/admin/*` (except `/admin/login`) needs the HttpOnly `gc_admin` cookie; without it the proxy redirects to `/admin/login`. Every admin API call and live subscription is re-authorized by the API.                                                                                                                                           | Redirect to sign-in; 401/403 from the API with a clear message; console shows the sign-in screen again on revocation.                                                         | `tests/e2e/phase20-owner-admin.spec.ts`, `tests/integration/owner-admin.test.ts`                             |
| Owner account protection | The owner account cannot be suspended, banned, penalised or deleted.                                                                                                                                                                                                                                                                         | `409 OWNER_PROTECTED`, copy: "The owner account is protected from moderation and deletion." User-detail deletion row is disabled with that note.                              | `tests/integration/owner-admin.test.ts`, `tests/integration/account-cleanup.test.ts`                         |
| Guest limits             | Guests can join rooms and play, but have no friends, saved direct messages, notifications or profile effects; member-only pages ask them to create an account.                                                                                                                                                                               | `GuestSignupDialog` ("Create an account to add friends and use exclusive profile effects.") and the guest banner on `/account`; `/rooms` and room play stay open to guests.   | `tests/e2e/phase07-auth.spec.ts`, `phase08-member.spec.ts`, `phase11-realtime.spec.ts`                       |
| Age pools                | Members under 18 are matched only with other under-18 members unless the owner sets `AGE_GROUP_MIXING_APPROVED=true`; guests sit in the adult pool.                                                                                                                                                                                          | Explained on `/safety`, `/privacy`, `/terms` and the footer FAQ "Who can I be matched with?". No UI control can bypass it.                                                    | `apps/api/src/matchmaking/service.test.ts` (age-group separation), `apps/web/src/lib/public-content.test.ts` |
| Game adapters            | A game is offered only when the server reports `ready: true` for every room size it allows (`GET /api/games`).                                                                                                                                                                                                                               | `/games` shows "Ready" or "Not open yet" per game; an unready game is never a playable button. Ludo and Chess adapters are both registered, so both show Ready in this build. | `tests/e2e/phase17-games.spec.ts`, `tests/integration/games*.test.ts`                                        |
| Policy drafts            | Public policy documents await owner and legal review.                                                                                                                                                                                                                                                                                        | `POLICY_REVIEW.note` on `/safety` and in the footer Guidelines dialog; blockers in `docs/POLICY.md`.                                                                          | `tests/e2e/phase05-public-pages.spec.ts`                                                                     |
| Development gallery      | `/lab` and `/lab/shells/[variant]` are development-only.                                                                                                                                                                                                                                                                                     | `notFound()` when `NODE_ENV === 'production'` - the custom 404 in every built app.                                                                                            | `tests/e2e/phase04-design-system.spec.ts` ("not reachable in the production build")                          |
| QA fixture channel       | `window.__GC_QA__` is a capture-only adapter. Since Phase 22 it is honoured only when the bundle is built with `NEXT_PUBLIC_VISUAL_QA=1` or served from a loopback origin (`localhost`, `127.0.0.1`, `[::1]`). On any deployed hostname `readVisualQaFixture()` returns `null`, so a visitor cannot switch on fixture data from the console. | Silent - no UI. Capture servers and E2E run on loopback, so references and tests are unaffected.                                                                              | `apps/web/src/lib/qa-fixture.ts`; unit test below                                                            |
| Room membership          | `/room/[id]`, `/room/[id]/chess`, `/room/[id]/ludo` require a live seat in that room; anyone else gets the room's not-found / not-a-member state with a way back.                                                                                                                                                                            | `RoomView` permission states.                                                                                                                                                 | `tests/e2e/phase14-chat.spec.ts`, `phase17-games.spec.ts`                                                    |
| Penalised accounts       | Members inside a moderation penalty cannot join a room or send messages until the server deadline passes.                                                                                                                                                                                                                                    | `/penalty` countdown with the rules and the appeal form; API refuses with a clear code.                                                                                       | `tests/e2e/phase13-moderation.spec.ts`                                                                       |

## 4. Route and CTA audit (Phase 22)

Method: a literal-href scan of `apps/web/src` (all `href`, `to`, `router.push/replace`, `redirect` targets) against the routes the App Router serves (44 page routes + `/api/*`), plus the existing E2E suites that click through every screen. Findings and repairs:

| Finding                                                                                                    | Resolution                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `StatusScreen` "Need help?" linked to `/help`, which does not exist (offline, connection and 404 screens). | Points to `/safety` (practical help: share less, report, block). `tests/e2e/phase11-realtime.spec.ts` updated to expect `/safety`. |
| `/room/[id]` metadata said "getconnected rooms open in a later update."                                    | Now "Talk, play and stay in the room you matched into."                                                                            |
| `/settings/account` metadata said "request account deletion", stale after confirmed deletion shipped.      | Now "permanently delete your account".                                                                                             |
| Unused `play` staged key and notice.                                                                       | Retired from the registry, notices and tests.                                                                                      |
| Stale "later phase" comments in `navigation.ts` and `public-links.ts`.                                     | Replaced with the Phase 22 ledger status.                                                                                          |
| `qa-fixture.ts` fixture channel active on every origin.                                                    | Limited to capture builds and loopback origins.                                                                                    |

Result: 41 literal internal targets scanned; the only non-route targets are the four `/fonts/*.woff2` files served from `apps/web/public/fonts` and `/missing` inside the development gallery (404 in production by design). No broken internal link remains.

### Screens (01-54) and states

All 39 core screens and 15 variants are implemented and captured in `docs/UI-COVERAGE.md`. Phase 22 adds no screen. States checked during the audit and in the responsive spec (`tests/e2e/phase22-responsive-a11y.spec.ts`): loading, error, offline, reconnection, empty and permission-denied states on the routes that can produce them, plus 404 (`/missing`) and the 200% zoom views.

### Demo data, console output and unfinished markers

- No demo or seed users, counters or fixtures ship in `apps/web/src` outside the QA fixture channel (inert on deployed origins, section 3). Every page reads the real API; an empty database shows empty states, not sample rows.
- The only `console.*` call in web source is `console.error(error)` in `apps/web/src/app/error.tsx` (Next.js error boundary; it reports the caught render error to the developer console of that browser only, no user data beyond the error object).
- No `TODO`, `FIXME`, `HACK` or `XXX` markers remain in `apps/web/src` or `apps/api/src` outside explanatory comments about placeholder text attributes in forms.
- `/lab` and `/lab/shells/*` answer 404 in production.

## 5. Verification

- `apps/web/src/lib/public-links.test.ts` - every registry entry is live and prefetchable; `play` retired.
- `apps/web/src/lib/navigation.test.ts` (Phase 22) - route matching, every rail/settings/owner/member destination resolves to a live route, and unknown routes stay behind the not-open-yet gate.
- `apps/web/src/lib/qa-fixture.test.ts` (Phase 22) - the fixture reader returns null without the global; channel gating on loopback and the build flag.
- `tests/e2e/phase04-design-system.spec.ts` - `/lab` 404 in the production build.
- `tests/e2e/phase22-responsive-a11y.spec.ts` - route coverage across breakpoints, footer and CTA checks, error/offline/permission states.
- `artifacts/tmp/p22-href-audit.cjs` - the literal-href scan (scratch tool, results recorded in section 4).
