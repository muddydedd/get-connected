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
