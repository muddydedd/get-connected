// Visual capture scenarios keyed by two-digit screen ID.
//
// Each scenario prepares the *real* product state for a screen before the
// screenshot is taken (roles, fixtures, theme, navigation via real controls).
// Phase 01 has no implemented screens: every entry is pending with its owner
// phase. Owner phases register their scenarios here as the UI is built.
//
// Shape:
//   '01': {
//     owner: '05',
//     status: 'pending' | 'ready' | 'blocked',
//     route?: '/custom-route',           // overrides screens.json route
//     prepare?: async (page, ctx) => {}, // runs before navigation/screenshot
//     waitFor?: string,                  // selector that proves the state is ready
//     note?: string,
//   }

/**
 * Warms Edge's text raster cache before a pixel-exact capture.
 *
 * The first pages a fresh Edge process paints use a cold glyph raster path;
 * LCD-antialiased glyph edges then land 1/255 off in one channel on a handful
 * of pixels compared with the supplied reference PNG (which was rendered with
 * a warm browser). Rendering the same reference HTML in a fresh browser shows
 * the identical cold/warm spread, so this is renderer warm-up, not a page
 * difference: the DOM and computed styles are identical in both states.
 * Opening and painting a few throwaway contexts in the same browser makes the
 * measured screenshot deterministic without touching the page under test.
 */
async function warmTextRaster(page, ctx, rounds = 6) {
  const browser = page.context().browser()
  if (!browser) return
  const route = ctx?.route ?? '/missing'
  const baseUrl = (ctx?.baseUrl ?? '').replace(/\/$/, '')
  // Most screens have an h1; the signup steps use an h2 inside the column.
  const ready = ctx?.selector ?? 'h1'
  const prepareScript = ctx?.initScript
  for (let i = 0; i < rounds; i += 1) {
    const warm = await browser.newContext({
      viewport: { width: 1440, height: 960 },
      deviceScaleFactor: 1.5,
      isMobile: false,
      locale: 'en-US',
      timezoneId: 'Asia/Dhaka',
      reducedMotion: 'no-preference',
      colorScheme: 'dark',
    })
    const warmPage = await warm.newPage()
    if (prepareScript) await warmPage.addInitScript(prepareScript, ctx?.initArg)
    await warmPage.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' })
    await warmPage.waitForSelector(ready)
    // Runs in the browser page context, where `document` exists.
    /* global document */
    await warmPage.evaluate(async () => {
      await document.fonts.ready
    })
    await warmPage.waitForTimeout(80)
    await warmPage.screenshot({
      fullPage: true,
      scale: 'device',
      animations: 'disabled',
      caret: 'hide',
    })
    await warm.close()
  }
}

/** @type {Record<string, { owner: string, status: 'pending' | 'ready' | 'blocked', route?: string, prepare?: (page: any, ctx: any) => Promise<void>, waitFor?: string, note?: string }>} */
export const scenarios = {
  // Phase 04 — screen 38: the custom 404 is what an unknown route renders.
  // `/missing` is intentionally not a route file, so it exercises the real
  // not-found boundary (HTTP 404) instead of a special page.
  38: {
    owner: '04',
    status: 'ready',
    route: '/missing',
    waitFor: 'h1',
    prepare: async (page, ctx) => warmTextRaster(page, { ...ctx, route: '/missing' }),
    note: 'Custom 404 via an unknown route (app/not-found.tsx), default Crimson Night. Prepare warms Edge text rasterisation (see warmTextRaster).',
  },
  // Phase 04 - screen 39: the offline boundary (device has no network). The
  // route renders the same OfflineScreen the root OfflineBoundary swaps in
  // when the browser reports no connection; the capture is online, so it
  // opens the boundary directly. Phase 11 keeps the two failure states
  // separate: 39 is the device-offline boundary and sits outermost, while 50
  // is the service-failure boundary below it.
  39: {
    owner: '04',
    status: 'ready',
    route: '/offline',
    waitFor: 'h1',
    note: 'Offline boundary, device offline (components/status/OfflineScreen.tsx inside OfflineBoundary): "You\'re offline" with the Try again action; distinct from 50 (service connection failure).',
  },
  // Phase 11 - screen 50: the service-failure boundary. The route renders the
  // same ConnectionScreen the root RealtimeBoundary swaps in after three
  // consecutive failed realtime connection attempts; the capture is online,
  // so it opens the boundary directly. `/connection` is exempt from the
  // provider auto-start, exactly like the boundary it mirrors.
  50: {
    owner: '11',
    status: 'ready',
    route: '/connection',
    waitFor: 'h1',
    note: 'Connection error boundary, service unavailable (components/status/ConnectionScreen.tsx inside RealtimeBoundary at app/connection/page.tsx): "Connection interrupted" with the Reconnect action; short drops stay on the page with the Reconnecting pill instead.',
  },
  // Phase 05 - screen 01: the landing page. The reference state shows the
  // footer count "1,284 online", which the product only renders from a real
  // presence value (Phase 11) or from the QA-only fixture installed here.
  '01': {
    owner: '05',
    status: 'ready',
    route: '/',
    waitFor: 'h1',
    prepare: async (page, ctx) => {
      await page.addInitScript(() => {
        // Runs in the page; globalThis is typed as Node's global in this .mjs file.
        globalThis.__GC_QA__ = { onlineCount: 1284 }
      })
      await warmTextRaster(page, { ...ctx, route: '/' })
    },
    note: 'Landing page (app/page.tsx, LandingHero + PublicFooter). "1,284 online" is the isolated visual-QA fixture (window.__GC_QA__.onlineCount); production renders the real aggregate supplied by the Phase 11 realtime channel (fixture pages open no socket and never invent a number). Prepare warms Edge text rasterisation and installs the fixture.',
  },
  // Phase 05 - screens 28-30: single-column policy drafts in the public shell.
  28: {
    owner: '05',
    status: 'ready',
    route: '/guidelines',
    waitFor: 'h1',
    prepare: async (page, ctx) => warmTextRaster(page, { ...ctx, route: '/guidelines' }),
    note: 'Community guidelines (app/guidelines/page.tsx). Draft copy pending policy review; legal-documents links are reachable by keyboard/screen reader and from the footer Guidelines dialog without changing the reference composition.',
  },
  29: {
    owner: '05',
    status: 'ready',
    route: '/privacy',
    waitFor: 'h1',
    prepare: async (page, ctx) => warmTextRaster(page, { ...ctx, route: '/privacy' }),
    note: 'Privacy policy (app/privacy/page.tsx). Draft copy pending policy review.',
  },
  30: {
    owner: '05',
    status: 'ready',
    route: '/terms',
    waitFor: 'h1',
    prepare: async (page, ctx) => warmTextRaster(page, { ...ctx, route: '/terms' }),
    note: 'Terms and conditions (app/terms/page.tsx). Draft copy pending policy review.',
  },
}

// Phase 06 - screens 02 and 40-44: the six signup steps. Each capture opens
// the real /signup route with the shared visual-QA fixture installed before
// load (window.__GC_QA__.signup), which pre-fills the reference draft and
// opens the step directly. The fixture never touches storage or the API and
// is absent for real visitors. Step 6 receives a fake completion payload so
// the reference handle "Muddy#4Y22" renders; its recovery codes are only in
// the fixture result, never in the DOM at rest (the codes block renders only
// after the member clicks Download recovery codes).
const SIGNUP_BASE = {
  nickname: 'Muddy',
  // 12 characters: the reference password field shows twelve mask dots.
  password: 'MuddyPass123',
  confirmPassword: 'MuddyPass123',
  gender: 'MALE',
  dateOfBirth: '2003-08-14',
  dateOfBirthText: '14 August 2003',
  university: {
    slug: 'north-south-university',
    name: 'North South University',
    shortName: 'NSU',
    label: 'North South University (NSU)',
  },
  major: { slug: 'cse', name: 'Computer Science and Engineering' },
  interests: ['gaming', 'music', 'anime'],
  hobbies: [
    { key: 'gardening', tag: '#Gardening' },
    { key: 'chess', tag: '#Chess' },
  ],
  interestOptions: [
    { slug: 'gaming', label: 'Gaming' },
    { slug: 'music', label: 'Music' },
    { slug: 'anime', label: 'Anime' },
    { slug: 'photography', label: 'Photography' },
    { slug: 'movies', label: 'Movies' },
    { slug: 'technology', label: 'Technology' },
    { slug: 'football', label: 'Football' },
    { slug: 'books', label: 'Books' },
    { slug: 'cricket', label: 'Cricket' },
  ],
}

function signupScenario(step, extra = {}) {
  return {
    owner: '06',
    status: 'ready',
    route: '/signup',
    waitFor: 'main.signup[data-ready="true"]',
    prepare: async (page, ctx) => {
      const fixture = { step, ...SIGNUP_BASE, ...extra }
      const initScript = (value) => {
        globalThis.__GC_QA__ = { signup: value }
      }
      await page.addInitScript(initScript, fixture)
      await warmTextRaster(
        page,
        {
          ...ctx,
          route: '/signup',
          selector: 'main.signup[data-ready="true"]',
          initScript: (value) => initScript(value),
        },
        6,
      )
    },
    note:
      'Signup step ' +
      step +
      ' of 6 (app/signup/page.tsx, components/signup/SignupFlow.tsx) opened from the shared isolated visual-QA fixture (window.__GC_QA__.signup).',
  }
}

scenarios['02'] = signupScenario(1, {
  note: 'Step 1 "Create your account"; password fields show the reference dot mask (12 dots), the strength meter stays hidden until real typing.',
})
scenarios['40'] = signupScenario(2, {
  note: 'Step 2 "About you"; age line is computed from the fixture birthday (14 August 2003) against the real current date.',
})
scenarios['41'] = signupScenario(3, {
  // Post-handoff owner feature: creating an account now requires the
  // university email to be verified with Google on step 3. The fixture shows
  // the verified state (no Google script is loaded and no network call is
  // made); the card itself is a deliberate difference from the reference.
  verifiedEmail: 'student@northsouth.edu',
  note: 'Step 3 "Your campus"; both comboboxes are closed at rest, and the student-email verification block is shown in its verified state (isolated visual-QA fixture, no Google script or network call).',
})
scenarios['42'] = signupScenario(4, {
  note: 'Step 4 "What do you love?"; nine catalog interest chips with icons, three selected, two typed hobbies.',
})
scenarios['43'] = signupScenario(5, {
  note: 'Step 5 "Protect your account"; terms checkbox unchecked at rest, answer field empty.',
})
scenarios['44'] = signupScenario(6, {
  result: {
    account: {
      publicRef: '00000000-0000-4000-8000-000000000044',
      nickname: 'Muddy',
      tag: '4Y22',
      handle: 'Muddy#4Y22',
      avatarKey: 'runner',
      gender: 'MALE',
      university: {
        slug: 'north-south-university',
        name: 'North South University',
        shortName: 'NSU',
      },
      department: { slug: 'cse', name: 'Computer Science and Engineering', isCustom: false },
      interests: ['gaming', 'music', 'anime'],
      hobbies: ['#Gardening', '#Chess'],
    },
    // Isolated fixture values only; they are never rendered at rest.
    recoveryCodes: [
      'QQQQ-QQQQ-QQQQ',
      'RRRR-RRRR-RRRR',
      'SSSS-SSSS-SSSS',
      'TTTT-TTTT-TTTT',
      'UUUU-UUUU-UUUU',
      'VVVV-VVVV-VVVV',
      'WWWW-WWWW-WWWW',
      'XXXX-XXXX-XXXX',
    ],
  },
  note: 'Step 6 "You\u2019re all set!"; recovery codes are delivered only by the Download action and are not in the DOM at rest.',
})

// Phase 07 - screens 03-06 and 49: login, recovery, guest nickname entry and
// the guest signup prompt. Each capture opens the real route with the shared
// isolated visual-QA fixture installed before load (window.__GC_QA__.auth),
// which fills the reference values without touching storage or the API. The
// fixture is absent for real visitors. Screen 49 also installs the isolated
// room fixture (window.__GC_QA__.room), the only context in which /room/:id
// renders sample chat until Phase 14 ships live rooms.
function authScenario(id, { route, fixture, note }) {
  const auth = {
    owner: '07',
    status: 'ready',
    route,
    waitFor: 'main.signup[data-ready="true"]',
    prepare: async (page, ctx) => {
      const initScript = (value) => {
        globalThis.__GC_QA__ = value
      }
      await page.addInitScript(initScript, fixture)
      await warmTextRaster(
        page,
        { ...ctx, route, selector: auth.waitFor, initScript, initArg: fixture },
        6,
      )
    },
    note,
  }
  return [id, auth]
}

const AUTH_SCENARIOS = [
  authScenario('03', {
    route: '/login',
    fixture: {
      auth: {
        login: { handle: 'Muddy#4Y22', password: 'MuddyPass123', rememberMe: true },
      },
    },
    note: 'Login (app/login/page.tsx, components/auth/LoginForm.tsx): known full ID, 12-dot password mask, Remember me ticked. Values come from the isolated visual-QA fixture.',
  }),
  authScenario('04', {
    route: '/forgot-password',
    fixture: {
      auth: {
        forgot: {
          handle: 'Muddy#4Y22',
          dateOfBirthText: '14 August 2003',
          university: {
            slug: 'north-south-university',
            label: 'North South University (NSU)',
          },
          answer: '',
          universityOptions: [
            {
              slug: 'north-south-university',
              label: 'North South University (NSU)',
              city: 'Dhaka',
            },
          ],
        },
      },
    },
    note: 'Forgot password (app/forgot-password/page.tsx): saved ID, DOB and university from the fixture, favourite-food answer empty. The recovery-code protection note is attached to the submit button and shown on focus or after a failed attempt.',
  }),
  authScenario('05', {
    route: '/reset-password',
    fixture: {
      auth: {
        reset: { password: 'MuddyPass123', confirmPassword: 'MuddyPass123' },
      },
    },
    note: 'Reset password (app/reset-password/page.tsx): one-time recovery code field empty, both password fields masked (12 dots). The protection explanation is always attached to the code field and becomes visible on focus or after an error.',
  }),
  authScenario('06', {
    route: '/guest',
    fixture: { auth: { guest: { nickname: 'NightOwl' } } },
    note: 'Guest nickname entry (app/guest/page.tsx, components/auth/GuestForm.tsx): only a nickname (NightOwl from the fixture) and the one-session note.',
  }),
]

for (const [id, scenario] of AUTH_SCENARIOS) scenarios[id] = scenario

scenarios['49'] = {
  owner: '07',
  status: 'ready',
  route: '/room/squad',
  waitFor: '.dialog[open]',
  prepare: async (page, ctx) => {
    const fixture = { auth: { role: 'guest' }, room: { openPrompt: true } }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      { ...ctx, route: '/room/squad', selector: '.dialog[open]', initScript, initArg: fixture },
      6,
    )
  },
  note: 'Guest signup prompt (components/auth/GuestSignupDialog.tsx) over the isolated room fixture (components/room/RoomView.tsx, window.__GC_QA__.room) until Phase 14 ships live rooms; opened by a guest restricted action (add friend).',
}

// Phase 08 - screens 13, 15, 20-24 and 54: dashboard, edit profile, the five
// other settings sections and the avatar gallery.
//
// Each capture opens the real member route with the shared isolated visual-QA
// fixture installed before load (window.__GC_QA__): the visitor is a member
// and the fixture carries the reference copy, avatar, theme and timestamps
// ("12m", "Yesterday", "Last changed 22 days ago") computed relative to the
// moment the page boots. No request is made to the API in fixture mode and a
// real visitor never has this global.
function memberScenario(id, { route, avatarPickerOpen = false, waitFor, note }) {
  return [
    id,
    {
      owner: '08',
      status: 'ready',
      route,
      waitFor,
      prepare: async (page, ctx) => {
        const spec = { avatarPickerOpen }
        const initScript = (boot) => {
          const HOUR = 3_600_000
          const DAY = 24 * HOUR
          const now = Date.now()
          const ago = (ms) => new Date(now - ms).toISOString()
          /** @type {any} */
          const g = globalThis
          const settings = {
            theme: 'CRIMSON_NIGHT',
            profileCollection: 'CRIMSON_SAMURAI',
            effectsEnabled: true,
            reduceMotion: false,
            ageVisibility: 'HIDDEN',
            discoverable: true,
            showPresence: true,
            shareCommonInterests: true,
          }
          const self = {
            publicRef: '00000000-0000-4000-8000-000000000013',
            nickname: 'Muddy',
            tag: '4Y22',
            avatarKey: 'av-01',
            bio: 'Chess after class?',
            gender: 'MALE',
            universityShortName: 'NSU',
            departmentName: 'CSE',
            interests: ['Gaming', 'Music', 'Anime'],
            profileCollection: 'CRIMSON_SAMURAI',
            effectsEnabled: true,
            presence: 'ONLINE',
            dateOfBirth: '2003-08-14',
            status: 'ACTIVE',
            universityId: '00000000-0000-4000-8000-0000000000a1',
            departmentId: '00000000-0000-4000-8000-0000000000b1',
            academic: {
              university: {
                slug: 'north-south-university',
                name: 'North South University',
                shortName: 'NSU',
              },
              department: {
                slug: 'cse',
                name: 'Computer Science and Engineering',
                shortName: 'CSE',
                isCustom: false,
              },
            },
            hobbies: ['#Coding', '#Chess', '#Gardening'],
            joinedAt: '2024-08-12T10:00:00.000Z',
            settings,
            deletionRequestedAt: null,
          }
          const chat = (
            index,
            nickname,
            tag,
            avatarKey,
            universityShortName,
            presence,
            minutes,
          ) => ({
            conversationRef: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
            other: {
              publicRef: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, '0')}`,
              nickname,
              tag,
              avatarKey,
              universityShortName,
              presence,
            },
            preview: null,
            lastMessageAt: ago(minutes * 60_000),
          })
          const dashboard = {
            profile: self,
            recentChats: [
              chat(1, 'Nadia', 'K7Q2', 'av-02', 'BRACU', 'ONLINE', 12),
              chat(2, 'Rafi', 'M3XW', 'av-03', 'BUET', 'ONLINE', 60),
              chat(3, 'Tisha', 'B9ND', 'av-04', 'DU', 'ONLINE', 26 * 60),
            ],
            stats: { friends: 0 },
          }
          const profileOptions = {
            interests: [
              { slug: 'gaming', label: 'Gaming' },
              { slug: 'music', label: 'Music' },
              { slug: 'anime', label: 'Anime' },
              { slug: 'photography', label: 'Photography' },
              { slug: 'movies', label: 'Movies' },
              { slug: 'technology', label: 'Technology' },
              { slug: 'football', label: 'Football' },
              { slug: 'books', label: 'Books' },
              { slug: 'cricket', label: 'Cricket' },
              { slug: 'art', label: 'Art' },
              { slug: 'ai', label: 'AI' },
              { slug: 'travel', label: 'Travel' },
            ],
            popularHobbies: [
              { slug: 'drawing', label: 'Drawing', tag: '#Drawing' },
              { slug: 'singing', label: 'Singing', tag: '#Singing' },
              { slug: 'football', label: 'Football', tag: '#Football' },
              { slug: 'cycling', label: 'Cycling', tag: '#Cycling' },
              { slug: 'reading', label: 'Reading', tag: '#Reading' },
            ],
          }
          const security = {
            security: {
              passwordChangedAt: ago(22 * DAY),
              recoveryQuestion: 'What is your favorite food?',
              hasRecoveryAnswer: true,
              unusedRecoveryCodes: 0,
            },
            sessions: [
              {
                id: '00000000-0000-4000-8000-0000000000c1',
                deviceLabel: 'Windows \u00b7 Edge',
                locationLabel: 'Dhaka, Bangladesh',
                isCurrent: true,
                createdAt: ago(3 * DAY),
                lastUsedAt: ago(60_000),
                expiresAt: new Date(now + 30 * DAY).toISOString(),
              },
              {
                id: '00000000-0000-4000-8000-0000000000c2',
                deviceLabel: 'Android \u00b7 Chrome',
                locationLabel: 'Dhaka, Bangladesh',
                isCurrent: false,
                createdAt: ago(2 * DAY),
                lastUsedAt: ago(26 * HOUR),
                expiresAt: new Date(now + 28 * DAY).toISOString(),
              },
            ],
          }
          g.__GC_QA__ = {
            auth: { role: 'member' },
            signup: {
              step: 1,
              university: {
                slug: 'north-south-university',
                name: 'North South University',
                shortName: 'NSU',
                label: 'North South University (NSU)',
              },
              major: { slug: 'cse', name: 'Computer Science and Engineering', shortName: 'CSE' },
            },
            member: {
              avatarKey: 'av-01',
              profile: self,
              dashboard,
              options: profileOptions,
              security,
              ...(boot.avatarPickerOpen ? { avatarPickerOpen: true } : {}),
            },
          }
        }
        await page.addInitScript(initScript, spec)
        await warmTextRaster(
          page,
          { ...ctx, route, selector: waitFor, initScript, initArg: spec },
          6,
        )
      },
      note,
    },
  ]
}

const MEMBER_FIXTURE_NOTE =
  ' Isolated visual-QA fixture (window.__GC_QA__): member "Muddy" with the reference copy, avatar and timestamps; production renders the real API data instead.'

const MEMBER_SCENARIOS = [
  memberScenario('13', {
    route: '/dashboard',
    waitFor: '.dash[data-ready="true"]',
    note:
      'Member dashboard (app/dashboard/page.tsx, components/dashboard/DashboardView.tsx): profile row, katana banner with "Find a room", three recent chats. "Find a room", "View all" and the chat rows are staged links until rooms (Phase 12) and messages (Phase 16) ship.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('15', {
    route: '/settings/profile',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Edit profile (app/settings/profile/page.tsx, components/settings/ProfileSettingsView.tsx): avatar row with "Change avatar" (opens reference 54), read-only unique tag, academic comboboxes, gender select, bio and Save.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('20', {
    route: '/settings/interests',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Interests & hobbies (app/settings/interests/page.tsx, components/settings/InterestsSettingsView.tsx): twelve illustrated chips (Gaming, Music, Anime selected), typed hobby tags (#Coding, #Chess, #Gardening) and popular suggestions.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('21', {
    route: '/settings/appearance',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Appearance (app/settings/appearance/page.tsx, components/settings/AppearanceSettingsView.tsx): Crimson Night selected, Crimson Samurai collection selected with its effects on/off switch, reduced-motion switch.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('22', {
    route: '/settings/account',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Account (app/settings/account/page.tsx, components/settings/AccountSettingsView.tsx): copyable account ID, date of birth with "Verify to edit", log out and the staged account-deletion request (removal runs in Phase 22).' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('23', {
    route: '/settings/privacy',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Privacy (app/settings/privacy/page.tsx, components/settings/PrivacySettingsView.tsx): age hidden, profile discovery, online status and common interests on; "Manage" for blocked users is a staged link until Phase 10.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('24', {
    route: '/settings/security',
    waitFor: '.settings-main > [data-ready="true"]',
    note:
      'Security (app/settings/security/page.tsx, components/settings/SecuritySettingsView.tsx): password, security question, recovery codes and real active sessions. Session sub-lines show only what the server stores (device and sign-in time), never an invented location.' +
      MEMBER_FIXTURE_NOTE,
  }),
  memberScenario('54', {
    route: '/settings/profile',
    avatarPickerOpen: true,
    waitFor: '.gallery[data-ready="true"]',
    note:
      'Avatar gallery (components/settings/ProfileSettingsView.tsx, AvatarGallery): the sixteen allowlisted avatars in sprite order, the current avatar (av-01) ringed, Save persists the choice.' +
      MEMBER_FIXTURE_NOTE,
  }),
]

for (const [id, scenario] of MEMBER_SCENARIOS) scenarios[id] = scenario

// Phase 09 - screens 14, 45-47, 52 and 53: the two exclusive profile scenes
// (Crimson Samurai and Sakura Cassette) on desktop and phone.
//
// The isolated visual-QA fixture plays the signed-in viewer (`member.profile`,
// which drives the header / phone-bottom avatar and the viewer's account
// theme) and supplies the viewed profile (`member.profileViews`). The viewed
// profile carries `effectsEnabled: false` so the live WebGL scene stays
// unmounted for the static reference capture and the cover is the untouched
// reference artwork; the live scenes, stored preferences and reduced motion
// are exercised against the real API in tests/e2e/phase09-profiles.spec.ts.
const QA_MUDDY_PERSON = {
  publicRef: '00000000-0000-4000-8000-000000000014',
  nickname: 'Muddy',
  tag: '4Y22',
  avatarKey: 'av-01',
  gender: 'MALE',
  universityShortName: 'NSU',
  departmentName: 'CSE',
  university: { slug: 'north-south-university', name: 'North South University', shortName: 'NSU' },
  bio: 'late nights, slow music.',
  interests: ['Music', 'Gaming', 'Anime'],
  collection: 'CRIMSON_SAMURAI',
  hobbies: ['#Coding', '#Chess', '#Gardening'],
}

const QA_NADIA_PERSON = {
  publicRef: '00000000-0000-4000-8000-000000000045',
  nickname: 'Nadia',
  tag: 'Y82A',
  avatarKey: 'av-02',
  gender: 'FEMALE',
  universityShortName: 'BRACU',
  departmentName: 'CSE',
  university: { slug: 'brac-university', name: 'BRAC University', shortName: 'BRACU' },
  bio: 'lo-fi, late nights & ludo \u2661',
  interests: ['Music', 'Gaming', 'Anime'],
  collection: 'SAKURA_CASSETTE',
  hobbies: ['#Drawing', '#Singing'],
}

/** The viewer's own profile (`GET /api/profile`) for a Phase 09 capture. */
function qaProfileSelf(person, theme) {
  return {
    publicRef: person.publicRef,
    nickname: person.nickname,
    tag: person.tag,
    avatarKey: person.avatarKey,
    bio: person.bio,
    gender: person.gender,
    universityShortName: person.universityShortName,
    departmentName: person.departmentName,
    interests: person.interests,
    profileCollection: person.collection,
    effectsEnabled: true,
    presence: 'ONLINE',
    dateOfBirth: '2003-08-14',
    status: 'ACTIVE',
    universityId: '00000000-0000-4000-8000-0000000000a1',
    departmentId: '00000000-0000-4000-8000-0000000000b1',
    academic: {
      university: person.university,
      department: {
        slug: 'cse',
        name: 'Computer Science and Engineering',
        shortName: 'CSE',
        isCustom: false,
      },
    },
    hobbies: person.hobbies,
    joinedAt: '2024-08-12T10:00:00.000Z',
    settings: {
      theme,
      profileCollection: person.collection,
      effectsEnabled: true,
      reduceMotion: false,
      ageVisibility: 'HIDDEN',
      discoverable: true,
      showPresence: true,
      shareCommonInterests: true,
    },
    deletionRequestedAt: null,
  }
}

/** The viewed member's profile (`GET /api/profiles/:ref`) for a capture. */
function qaProfileView(person, { relationship, mutualFriends = 2, mutualFriendAvatars = [] }) {
  return {
    profile: {
      publicRef: person.publicRef,
      nickname: person.nickname,
      tag: person.tag,
      avatarKey: person.avatarKey,
      bio: person.bio,
      gender: person.gender,
      universityShortName: person.universityShortName,
      departmentName: person.departmentName,
      interests: person.interests,
      profileCollection: person.collection,
      // Static capture: keeps the live WebGL overlay unmounted so the cover
      // is the untouched reference image (live scenes are tested in E2E).
      effectsEnabled: false,
      presence: 'ONLINE',
    },
    details: {
      publicRef: person.publicRef,
      academic: {
        university: { ...person.university, type: 'PRIVATE', city: 'Dhaka' },
        department: { name: 'Computer Science and Engineering', isCustom: false },
      },
      age: null,
      hobbies: person.hobbies,
      joinedAt: '2024-08-12T10:00:00.000Z',
      connections: 12,
      mutualFriends,
      mutualFriendAvatars,
      gamesPlayed: 4,
      wins: 1,
      commonInterests: ['Music', 'Gaming', 'Anime'],
    },
    isSelf: relationship === 'SELF',
    detailsVisible: true,
    relationship,
  }
}

function profileScenario(id, { viewer, viewed, theme, note }) {
  return [
    id,
    {
      owner: '09',
      status: 'ready',
      route: `/profile/${encodeURIComponent(`${viewed.person.nickname}#${viewed.person.tag}`)}`,
      waitFor: '.profileCard[data-ready="true"]',
      prepare: async (page, ctx) => {
        const spec = {
          self: qaProfileSelf(viewer, theme),
          view: qaProfileView(viewed.person, viewed.options),
          viewKey: `${viewed.person.nickname}#${viewed.person.tag}`,
        }
        const initScript = (boot) => {
          /** @type {any} */
          const g = globalThis
          g.__GC_QA__ = {
            auth: { role: 'member' },
            member: {
              avatarKey: boot.self.avatarKey,
              profile: boot.self,
              profileViews: { [boot.viewKey]: boot.view },
            },
          }
        }
        await page.addInitScript(initScript, spec)
        await warmTextRaster(
          page,
          {
            ...ctx,
            route: `/profile/${encodeURIComponent(spec.viewKey)}`,
            selector: '.profileCard[data-ready="true"]',
            initScript,
            initArg: spec,
          },
          6,
        )
      },
      note,
    },
  ]
}

const PROFILE_FIXTURE_NOTE =
  ' Isolated visual-QA fixture (window.__GC_QA__): the signed-in viewer and the viewed profile with the reference copy, avatars, theme and collection; effects stay off for the static capture (live R3F scenes are tested separately) and production renders the real API data instead.'

const PROFILE_SCENARIOS = [
  profileScenario('14', {
    viewer: QA_NADIA_PERSON,
    viewed: { person: QA_MUDDY_PERSON, options: { relationship: 'NONE' } },
    theme: 'CRIMSON_NIGHT',
    note:
      'Member profile, desktop (app/profile/[id]/page.tsx, components/profile/ProfileView.tsx): 660px retro window titled muddy.profile with the Crimson Samurai katana cover, 111px avatar and pixel sword badge, name/tag/copy, NSU · CSE · M, bio, Music/Gaming/Anime, Add friend + chat actions, Back and More about Muddy. Add friend and chat open their staged notices until Phases 10 and 13; More about expands the details panel.' +
      PROFILE_FIXTURE_NOTE,
  }),
  profileScenario('45', {
    viewer: QA_MUDDY_PERSON,
    viewed: { person: QA_NADIA_PERSON, options: { relationship: 'NONE' } },
    theme: 'SAKURA_PINK',
    note:
      'Sakura profile, desktop (components/profile/ProfileView.tsx, scene/ExclusiveCover.tsx, CollectionBadge.tsx): nadia.profile window tinted by the Sakura Pink theme, cassette cover, kitty avatar with the pixel bow badge, Add friend + chat actions; the cover keeps the supplied artwork at its reference crop and saturation at rest.' +
      PROFILE_FIXTURE_NOTE,
  }),
  profileScenario('46', {
    viewer: QA_MUDDY_PERSON,
    viewed: { person: QA_MUDDY_PERSON, options: { relationship: 'SELF' } },
    theme: 'MONOCHROME',
    note:
      'Self-view profile, Monochrome (components/profile/ProfileView.tsx): the same 660px window with a single wide Edit profile button to /settings/profile; the Monochrome theme desaturates the page while the katana cover stays in the Crimson Samurai collection.' +
      PROFILE_FIXTURE_NOTE,
  }),
  profileScenario('47', {
    viewer: QA_MUDDY_PERSON,
    viewed: { person: QA_MUDDY_PERSON, options: { relationship: 'SELF' } },
    theme: 'PURE_LIGHT',
    note:
      'Self-view profile, Pure Light (components/profile/ProfileView.tsx): same layout and Edit profile action as 46 on the light theme, with the katana cover rendered fully desaturated (saturate(0)) for Pure Light.' +
      PROFILE_FIXTURE_NOTE,
  }),
  profileScenario('52', {
    viewer: QA_MUDDY_PERSON,
    viewed: {
      person: QA_NADIA_PERSON,
      options: {
        relationship: 'NONE',
        mutualFriends: 3,
        mutualFriendAvatars: ['av-04', 'av-05', 'av-06'],
      },
    },
    theme: 'SAKURA_PINK',
    note:
      'Sakura profile on phone (components/shell/ProfileShell.tsx, components/profile/ProfileView.tsx): 72px top bar (back, "Profile", menu), full-bleed card with the 146px cassette cover and 102px kitty avatar, bow badge, actions, mutual-friends row with three 32px avatars and the bottom bar (rooms, games, chats, viewer avatar) pinned to the bottom of the 900px screen.' +
      PROFILE_FIXTURE_NOTE,
  }),
  profileScenario('53', {
    viewer: QA_NADIA_PERSON,
    viewed: {
      person: QA_MUDDY_PERSON,
      options: {
        relationship: 'NONE',
        mutualFriends: 3,
        mutualFriendAvatars: ['av-04', 'av-05', 'av-06'],
      },
    },
    theme: 'CRIMSON_NIGHT',
    note:
      'Crimson Samurai profile on phone (components/shell/ProfileShell.tsx, components/profile/ProfileView.tsx): the phone layout on the dark theme for Muddy with the 146px katana cover, 102px anime avatar and sword badge, mutual friends and the bottom bar with the viewer\u2019s kitty avatar.' +
      PROFILE_FIXTURE_NOTE,
  }),
]

for (const [id, scenario] of PROFILE_SCENARIOS) scenarios[id] = scenario

// Phase 10 - screens 16 and 17: the 736px Friends list and Friend requests
// views (references 16-friends and 17-friend-requests).
//
// The isolated visual-QA fixture plays the signed-in member (window.__GC_QA__:
// member.profile drives the header avatar and the Crimson Night theme) and
// supplies the whole `GET /api/friends` overview (`member.friends`) with the
// reference names, avatars, presence and counts. Nothing hits the network in
// fixture mode; live behaviour (full-handle lookup, send, accept, decline,
// cancel, remove, block, unblock, privacy and guest denial) is exercised
// against the real API in tests/e2e/phase10-friends.spec.ts.
const QA_FRIEND_FARAH = {
  publicRef: '00000000-0000-4000-8000-000000000163',
  nickname: 'Farah',
  tag: 'Q91T',
  avatarKey: 'av-06',
  gender: 'FEMALE',
  universityShortName: 'IUB',
  presence: 'ONLINE',
}

/** Six friends for reference 16, in the reference order. */
const QA_FRIENDS_LIST = [
  {
    publicRef: '00000000-0000-4000-8000-000000000161',
    nickname: 'Nadia',
    tag: 'Y82A',
    avatarKey: 'av-02',
    gender: 'FEMALE',
    universityShortName: 'BRACU',
    presence: 'ONLINE',
    friendsSince: '2025-02-14T10:00:00.000Z',
  },
  {
    publicRef: '00000000-0000-4000-8000-000000000162',
    nickname: 'Rafi',
    tag: 'R81X',
    avatarKey: 'av-03',
    gender: 'MALE',
    universityShortName: 'BUET',
    presence: 'ONLINE',
    friendsSince: '2025-03-02T10:00:00.000Z',
  },
  { ...QA_FRIEND_FARAH, friendsSince: '2025-04-19T10:00:00.000Z' },
  {
    publicRef: '00000000-0000-4000-8000-000000000164',
    nickname: 'Tahmid',
    tag: '6A18',
    avatarKey: 'av-09',
    gender: 'MALE',
    universityShortName: 'AUST',
    presence: 'ONLINE',
    friendsSince: '2025-06-08T10:00:00.000Z',
  },
  {
    publicRef: '00000000-0000-4000-8000-000000000165',
    nickname: 'Zara',
    tag: 'P284',
    avatarKey: 'av-10',
    gender: 'FEMALE',
    universityShortName: 'NSU',
    presence: 'ONLINE',
    friendsSince: '2025-07-21T10:00:00.000Z',
  },
  {
    publicRef: '00000000-0000-4000-8000-000000000166',
    nickname: 'Imran',
    tag: '3K12',
    avatarKey: 'av-11',
    gender: 'MALE',
    universityShortName: 'BRACU',
    presence: 'ONLINE',
    friendsSince: '2025-09-05T10:00:00.000Z',
  },
]

/**
 * Three incoming requests for reference 17: Tisha (3 shared interests),
 * Farah (2) and Arif (1). Presences are OFFLINE so the request rows show no
 * green dot, exactly like the reference; the reference 17 avatars use the
 * mascots sheet for Tisha and Farah and the anime sheet for Arif.
 */
const QA_REQUESTS_INCOMING = [
  {
    publicRef: '00000000-0000-4000-8000-000000000171',
    nickname: 'Tisha',
    tag: '9BC2',
    avatarKey: 'av-04',
    gender: 'FEMALE',
    universityShortName: 'DU',
    presence: 'OFFLINE',
    requestId: '00000000-0000-4000-8000-0000000001a1',
    sharedInterests: 3,
    createdAt: '2026-12-17T09:00:00.000Z',
  },
  {
    ...QA_FRIEND_FARAH,
    presence: 'OFFLINE',
    requestId: '00000000-0000-4000-8000-0000000001a2',
    sharedInterests: 2,
    createdAt: '2026-12-18T09:00:00.000Z',
  },
  {
    publicRef: '00000000-0000-4000-8000-000000000173',
    nickname: 'Arif',
    tag: '42AB',
    avatarKey: 'av-07',
    gender: 'MALE',
    universityShortName: 'EWU',
    presence: 'OFFLINE',
    requestId: '00000000-0000-4000-8000-0000000001a3',
    sharedInterests: 1,
    createdAt: '2026-12-18T15:00:00.000Z',
  },
]

const QA_FRIENDS_OVERVIEW_16 = {
  friends: QA_FRIENDS_LIST,
  incoming: QA_REQUESTS_INCOMING,
  outgoing: [],
  blocked: [],
  counts: { friends: 6, incoming: 3, outgoing: 0, blocked: 0 },
}

const QA_FRIENDS_OVERVIEW_17 = {
  friends: QA_FRIENDS_LIST,
  incoming: QA_REQUESTS_INCOMING,
  outgoing: [],
  blocked: [],
  counts: { friends: 6, incoming: 3, outgoing: 0, blocked: 0 },
}

function friendsScenario(id, { route, overview, note }) {
  return [
    id,
    {
      owner: '10',
      status: 'ready',
      route,
      waitFor: '.friends-view[data-ready="true"]',
      prepare: async (page, ctx) => {
        const spec = {
          self: qaProfileSelf(QA_MUDDY_PERSON, 'CRIMSON_NIGHT'),
          overview,
        }
        const initScript = (boot) => {
          /** @type {any} */
          const g = globalThis
          g.__GC_QA__ = {
            auth: { role: 'member' },
            member: {
              avatarKey: boot.self.avatarKey,
              profile: boot.self,
              friends: boot.overview,
            },
          }
        }
        await page.addInitScript(initScript, spec)
        await warmTextRaster(
          page,
          {
            ...ctx,
            route,
            selector: '.friends-view[data-ready="true"]',
            initScript,
            initArg: spec,
          },
          6,
        )
      },
      note,
    },
  ]
}

const FRIENDS_FIXTURE_NOTE =
  ' Isolated visual-QA fixture (window.__GC_QA__): the signed-in member and the GET /api/friends overview with the reference names, avatars, presence and counts; production renders the real API data instead and the live behaviour is tested separately.'

const FRIEND_SCENARIOS = [
  friendsScenario('16', {
    route: '/friends',
    overview: QA_FRIENDS_OVERVIEW_16,
    note:
      'Friends list, desktop (app/friends/page.tsx, components/friends/FriendsView.tsx, components/shell/FriendsShell.tsx): full member header with the Friends glyph accented, 736px column with the Friends heading and Add friend button, the Friends / Requests (3) / Blocked tabs with the search glyph, and six list rows (Nadia#Y82A, Rafi#R81X, Farah#Q91T, Tahmid#6A18, Zara#P284, Imran#3K12) with 45px avatars, presence dots, university/gender lines, chat glyph and overflow menu (invite, remove, block).' +
      FRIENDS_FIXTURE_NOTE,
  }),
  friendsScenario('17', {
    route: '/friends/requests',
    overview: QA_FRIENDS_OVERVIEW_17,
    note:
      'Friend requests, desktop (app/friends/requests/page.tsx, components/friends/FriendsView.tsx): the same shell and 736px view with the Friend requests heading, Requests (3) active, and three incoming rows (Tisha#9BC2, Farah#Q91T, Arif#42AB) with 45px avatars, university/gender/shared-interests lines and Decline / Accept decision actions; outgoing requests and their Cancel action live under this tab too.' +
      FRIENDS_FIXTURE_NOTE,
  }),
]

for (const [id, scenario] of FRIEND_SCENARIOS) scenarios[id] = scenario

// ---------------------------------------------------------------------------
// Phase 16 - screens 18 and 19: private messages, notifications.
//
// Reference 18 shows the DM with Nadia (five bubbles, "Today, 8:41 PM",
// "Nadia is typing."), the five-row inbox (Nadia, Rafi, Farah, Tahmid, Zara)
// and the 59px composer. Reference 19 shows five notifications (Tisha 8m ago,
// Farah 15m ago, Rafi 1h ago, Tahmid 2h ago, Zara Yesterday). Both fixtures
// are isolated to visual QA and unit tests (window.__GC_QA__.member.messages /
// .notifications); production renders the server-authorized API data and the
// live behaviour (sockets, cursors, invites) is covered in the Phase 16 tests.
// ---------------------------------------------------------------------------

const QA_DM_MEMBER = {
  nadia: {
    publicRef: '00000000-0000-4000-8000-000000000161',
    nickname: 'Nadia',
    tag: 'Y82A',
    avatarKey: 'av-02',
    universityShortName: 'BRACU',
    gender: 'FEMALE',
    online: true,
  },
  rafi: {
    publicRef: '00000000-0000-4000-8000-000000000162',
    nickname: 'Rafi',
    tag: 'R81X',
    avatarKey: 'av-03',
    universityShortName: 'BUET',
    gender: 'MALE',
    online: true,
  },
  farah: {
    publicRef: '00000000-0000-4000-8000-000000000163',
    nickname: 'Farah',
    tag: 'Q91T',
    avatarKey: 'av-06',
    universityShortName: 'IUB',
    gender: 'FEMALE',
    online: true,
  },
  tahmid: {
    publicRef: '00000000-0000-4000-8000-000000000164',
    nickname: 'Tahmid',
    tag: '6A18',
    avatarKey: 'av-09',
    universityShortName: 'AUST',
    gender: 'MALE',
    online: true,
  },
  zara: {
    publicRef: '00000000-0000-4000-8000-000000000165',
    nickname: 'Zara',
    tag: 'P284',
    avatarKey: 'av-10',
    universityShortName: 'NSU',
    gender: 'FEMALE',
    online: true,
  },
}

const QA_DM_NADIA_REF = '00000000-0000-4000-8000-000000000181'

function qaDmConversation(ref, other, updatedAt, lastBody) {
  return {
    ref,
    other,
    lastMessage: { body: lastBody, sentAt: updatedAt, mine: false, kind: 'TEXT' },
    unreadCount: 0,
    canSend: true,
    updatedAt,
  }
}

function messagesFixtureSpec() {
  // Local time today at 20:41 so the day divider reads "Today, 8:41 PM".
  const at = new Date()
  at.setHours(20, 41, 0, 0)
  const todayIso = at.toISOString()
  const earlier = new Date(at.getTime() - 26 * 60 * 60 * 1000).toISOString()
  const self = qaProfileSelf(QA_MUDDY_PERSON, 'CRIMSON_NIGHT')
  const conversations = [
    qaDmConversation(QA_DM_NADIA_REF, QA_DM_MEMBER.nadia, todayIso, 'See you there!'),
    qaDmConversation(
      '00000000-0000-4000-8000-000000000182',
      QA_DM_MEMBER.rafi,
      earlier,
      'Lab report is due Friday.',
    ),
    qaDmConversation(
      '00000000-0000-4000-8000-000000000183',
      QA_DM_MEMBER.farah,
      earlier,
      'Saved you a seat.',
    ),
    qaDmConversation(
      '00000000-0000-4000-8000-000000000184',
      QA_DM_MEMBER.tahmid,
      earlier,
      'Send the notes when you can.',
    ),
    qaDmConversation(
      '00000000-0000-4000-8000-000000000185',
      QA_DM_MEMBER.zara,
      earlier,
      'That movie was so good.',
    ),
  ]
  const lines = [
    [false, 'Hey! Are you going to the coding meetup?'],
    [true, 'Yeah, just wrapping up a lab.'],
    [false, 'A few of us are meeting at the caf\u00e9 first.'],
    [true, 'Sounds good. Around 4?'],
    [false, 'See you there!'],
  ]
  const activeMessages = lines.map(([mine, body], index) => ({
    ref: `00000000-0000-4000-8000-00000000019${index + 1}`,
    conversationRef: QA_DM_NADIA_REF,
    kind: 'TEXT',
    body,
    senderRef: mine ? self.publicRef : QA_DM_MEMBER.nadia.publicRef,
    clientMessageId: null,
    mine,
    sentAt: new Date(at.getTime() + index * 15_000).toISOString(),
  }))
  return {
    self,
    messages: {
      conversations,
      activeRef: QA_DM_NADIA_REF,
      activeMessages,
      typingNickname: 'Nadia',
    },
  }
}

function notificationsFixtureSpec() {
  const now = Date.now()
  const iso = (msAgo) => new Date(now - msAgo).toISOString()
  const MIN = 60_000
  const HOUR = 60 * MIN
  const read = (createdAt) => new Date(Date.parse(createdAt) + 20_000).toISOString()
  const actor = (member) => ({
    publicRef: member.publicRef,
    nickname: member.nickname,
    tag: member.tag,
    avatarKey: member.avatarKey,
  })
  const rows = [
    {
      ref: '00000000-0000-4000-8000-0000000001b1',
      type: 'FRIEND_REQUEST',
      actor: actor({
        ...QA_DM_MEMBER.tahmid,
        publicRef: '00000000-0000-4000-8000-000000000171',
        nickname: 'Tisha',
        tag: '9BC2',
        avatarKey: 'av-04',
      }),
      actionText: 'sent you a friend request',
      title: 'Friend request',
      body: null,
      createdAt: iso(8 * MIN + 50_000),
      target: 'FRIEND_REQUEST',
      data: { requestId: '00000000-0000-4000-8000-0000000001a1' },
      expiresAt: null,
    },
    {
      ref: '00000000-0000-4000-8000-0000000001b2',
      type: 'GAME_INVITE',
      actor: actor(QA_DM_MEMBER.farah),
      actionText: 'invited you to play Ludo',
      title: 'Game invitation',
      body: null,
      createdAt: iso(15 * MIN + 50_000),
      target: 'INVITE',
      data: { inviteRef: '00000000-0000-4000-8000-0000000001c2', gameType: 'LUDO' },
      expiresAt: null,
    },
    {
      ref: '00000000-0000-4000-8000-0000000001b3',
      type: 'FRIEND_ACCEPTED',
      actor: actor(QA_DM_MEMBER.rafi),
      actionText: 'accepted your request',
      title: 'Friend request accepted',
      body: null,
      createdAt: iso(HOUR + 50_000),
      target: 'FRIEND_ACCEPTED',
      data: {},
      expiresAt: null,
    },
    {
      ref: '00000000-0000-4000-8000-0000000001b4',
      type: 'MESSAGE',
      actor: actor(QA_DM_MEMBER.tahmid),
      actionText: 'sent you a message',
      title: 'New message',
      body: null,
      createdAt: iso(2 * HOUR + 50_000),
      target: 'CONVERSATION',
      data: { conversationRef: '00000000-0000-4000-8000-000000000184' },
      expiresAt: null,
    },
    {
      ref: '00000000-0000-4000-8000-0000000001b5',
      type: 'ROOM_INVITE',
      actor: actor(QA_DM_MEMBER.zara),
      actionText: 'invited you to a Duo room',
      title: 'Room invitation',
      body: null,
      createdAt: iso(25 * HOUR),
      target: 'INVITE',
      data: { inviteRef: '00000000-0000-4000-8000-0000000001c5', roomType: 'duo' },
      expiresAt: null,
    },
  ].map((row) => ({ ...row, readAt: read(row.createdAt) }))
  return {
    self: qaProfileSelf(QA_MUDDY_PERSON, 'CRIMSON_NIGHT'),
    notifications: { items: rows, unreadCount: 0, tab: 'all' },
  }
}

function inboxScenario(id, { route, waitFor, fixtureKey, spec, note }) {
  return [
    id,
    {
      owner: '16',
      status: 'ready',
      route,
      waitFor,
      prepare: async (page, ctx) => {
        const initScript = (boot) => {
          /** @type {any} */
          const g = globalThis
          g.__GC_QA__ = {
            auth: { role: 'member' },
            member: {
              avatarKey: boot.self.avatarKey,
              profile: boot.self,
              [boot.fixtureKey]: boot.payload,
            },
          }
        }
        const initArg = { ...spec, fixtureKey, payload: spec[fixtureKey] }
        await page.addInitScript(initScript, initArg)
        await warmTextRaster(page, { ...ctx, route, selector: waitFor, initScript, initArg }, 6)
      },
      note,
    },
  ]
}

const INBOX_FIXTURE_NOTE =
  ' Isolated visual-QA fixture (window.__GC_QA__): the signed-in member and the reference conversation / notification data; production renders the server-authorized API data and realtime updates instead, and the live behaviour is exercised separately.'

const INBOX_SCENARIOS = [
  inboxScenario('18', {
    route: `/messages/${QA_DM_NADIA_REF}`,
    waitFor: '.messages-view[data-ready="true"]',
    fixtureKey: 'messages',
    spec: messagesFixtureSpec(),
    note:
      'Private messages, desktop (app/messages/[id]/page.tsx, components/messages/MessagesView.tsx): full member header with the Chats glyph accented, 980px view with a slim 219px inbox column (Messages heading and Nadia, Rafi, Farah, Tahmid, Zara rows with 36px avatars, the open conversation in full text and the rest muted), a hairline divider, and the 731px conversation with the online Nadia header, report and overflow actions, the "Today, 8:41 PM" divider, five incoming/outgoing bubbles, the "Nadia is typing." line and the 59px composer with bubble glyph, Message. placeholder and accent send glyph.' +
      INBOX_FIXTURE_NOTE,
  }),
  inboxScenario('19', {
    route: '/notifications',
    waitFor: '.notifications-view[data-ready="true"]',
    fixtureKey: 'notifications',
    spec: notificationsFixtureSpec(),
    note:
      'Notifications, desktop (app/notifications/page.tsx, components/notifications/NotificationsView.tsx): full member header with the bell glyph accented, 736px view with the Notifications heading and Mark all read, the All activity / Unread tabs, and five rows (Tisha sent you a friend request, 8m ago; Farah invited you to play Ludo, 15m ago; Rafi accepted your request, 1h ago; Tahmid sent you a message, 2h ago; Zara invited you to a Duo room, Yesterday) with 45px avatars and the chevron; opening a row follows its decision, and dismissing it hides it from the resting row.' +
      INBOX_FIXTURE_NOTE,
  }),
]

for (const [id, scenario] of INBOX_SCENARIOS) scenarios[id] = scenario

// Phase 12 - screens 07 and 08: room selection and the matchmaking search.
//
// Isolated visual-QA fixture (window.__GC_QA__): the visitor is a signed-in
// member (rail avatar av-01, Rooms glyph accented) and `matchmaking` fixes the
// capture state. No socket is opened in fixture mode, no queue entry is made
// and the search clock is frozen: 07 is the idle 640px chooser, 08 is a Duo
// search at the fixed test elapsed time of 8 seconds ("Duo room · 00:08") with
// the static hero motif inside the ring. Real visitors get the live queue.
function matchmakingScenario(
  id,
  { route, state, roomType = 'duo', elapsedSeconds = 0, waitFor, note },
) {
  return [
    id,
    {
      owner: '12',
      status: 'ready',
      route,
      waitFor,
      prepare: async (page, ctx) => {
        const spec = { state, roomType, elapsedSeconds }
        const initScript = (boot) => {
          /** @type {any} */
          const g = globalThis
          g.__GC_QA__ = {
            auth: { role: 'member' },
            member: { avatarKey: 'av-01' },
            matchmaking: {
              state: boot.state,
              roomType: boot.roomType,
              elapsedSeconds: boot.elapsedSeconds,
            },
          }
        }
        await page.addInitScript(initScript, spec)
        await warmTextRaster(
          page,
          { ...ctx, route, selector: waitFor, initScript, initArg: spec },
          6,
        )
      },
      note,
    },
  ]
}

const MATCHMAKING_SCENARIOS = [
  matchmakingScenario('07', {
    route: '/rooms',
    state: 'idle',
    waitFor: '.rooms-stack',
    note: 'Room selection (app/rooms/page.tsx, components/rooms/RoomsView.tsx): the 640px chooser with "Choose a room." and two selectable rows - Duo (2 people · Chat, Chess and Ludo; kitty + anime avatars) and Squad (4 people · Chat and Ludo; the same two plus mascot and anime avatars) - each with the accent arrow, then "You can leave a room at any time." Choosing a row sends the real queue:join and opens /matchmaking. Isolated visual-QA fixture (window.__GC_QA__): member session and frozen idle state; the illustrated avatar groups are decorative and never claim real students are waiting.',
  }),
  matchmakingScenario('08', {
    route: '/matchmaking',
    state: 'queued',
    roomType: 'duo',
    elapsedSeconds: 8,
    waitFor: '.mm-col',
    note: 'Matchmaking search (app/matchmaking/page.tsx, components/rooms/MatchmakingView.tsx): 728px stage centring the 285px plate with the 250px dashed search ring and the 151px hero motif inside it, "Finding a match.", "Duo room · 00:08" and Cancel. Isolated visual-QA fixture (window.__GC_QA__): frozen queued state at the fixed test elapsed time of 8 seconds; no socket, no invented participant and no motion in the capture. Cancel dismisses at once on the real queue.',
  }),
]

for (const [id, scenario] of MATCHMAKING_SCENARIOS) scenarios[id] = scenario

// Phase 13 - screens 25 and 48: the penalty countdown and the private final
// warning.
//
// Isolated visual-QA fixture (window.__GC_QA__):
//   - 25 (/penalty) is a signed-in member whose penalty countdown is frozen at
//     the reference test time: 582 of 600 seconds remaining -> "09:42" on the
//     ring. No socket is opened and no request is made; real visitors see the
//     server deadline and the live re-sync loop.
//   - 48 (/room/squad) is a guest in the isolated room fixture with the fourth
//     (final) warning open: "Final warning", the rule named, four broken
//     hearts and "0 lifelines remaining" over the blurred Squad room.
scenarios['25'] = {
  owner: '13',
  status: 'ready',
  route: '/penalty',
  waitFor: '.penalty-frame[data-penalty-state="penalized"]',
  prepare: async (page, ctx) => {
    const fixture = {
      auth: { role: 'member' },
      member: { avatarKey: 'av-01' },
      penalty: { remainingSeconds: 582, penaltySeconds: 600, lifelinesRemaining: 0 },
    }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/penalty',
        selector: '.penalty-frame[data-penalty-state="penalized"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Penalty countdown (app/penalty/page.tsx, components/moderation/PenaltyView.tsx): the 508px "room rules" frame centred in a 785px stage with "Chat paused", the copy, the 190px conic ring frozen at 09:42 (582 of 600 seconds), "Minutes remaining", "Review room rules" and "Request a review". Isolated visual-QA fixture (window.__GC_QA__.penalty): frozen test time; live behavior (server deadline, expiry re-sync, appeal form) is tested separately.',
}

scenarios['48'] = {
  owner: '13',
  status: 'ready',
  route: '/room/squad',
  waitFor: '.mod-overlay[role="alertdialog"]',
  prepare: async (page, ctx) => {
    const fixture = {
      auth: { role: 'guest' },
      room: {
        warning: { ruleLabel: 'Abusive language', lifelinesRemaining: 0, finalWarning: true },
      },
    }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/squad',
        selector: '.mod-overlay[role="alertdialog"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Private final warning on /room/:id (components/moderation/WarningOverlay.tsx over the isolated room fixture): the 508px "room rules" frame with "Final warning", the blocked rule, four broken hearts and "0 lifelines remaining", "I understand" and "Read the guidelines". Isolated visual-QA fixture (window.__GC_QA__.room.warning); strikes 1-3 reuse the same geometry with whole hearts and a written count. Dismissing only hides the modal - the server sanction stays.',
}

// Phase 17 - screen 51: the "Ready for a game?" invitation over the blurred
// Squad scene. Isolated visual-QA fixture only (window.__GC_QA__.room.gameInvite):
// the real overlay is driven by the shared multiplayer runtime and is captured
// by the Phase 17 E2E spec against the live server.
scenarios['51'] = {
  owner: '17',
  status: 'ready',
  route: '/room/squad',
  waitFor: '.game-invite-overlay[role="alertdialog"]',
  prepare: async (page, ctx) => {
    const fixture = {
      auth: { role: 'guest' },
      room: { gameInvite: { inviter: 'Nadia', gameType: 'CHESS' } },
    }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/squad',
        selector: '.game-invite-overlay[role="alertdialog"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Game invitation (components/games/GameInviteOverlay.tsx over the isolated Squad room fixture): the blurred Squad scene, then the 508px "game invite" frame with "Ready for a game?", "Nadia invited you to play Chess.", the 187px plate with the chess illustration from games.png, the wide "Accept invitation" button and the quiet "Decline" action. Isolated visual-QA fixture (window.__GC_QA__.room.gameInvite); the live overlay is pushed by the shared multiplayer runtime and answered against the real server.',
}

// Phase 18 - screen 11: the multiplayer Ludo board beside the chat.
// Isolated visual-QA fixture only (window.__GC_QA__.ludo): a guest at the
// reference resting state - Squad / 4 players, the approved 570px board with
// one token of each colour on the track and three in their base slots,
// "Your turn" with Roll dice, and the slim chat on the right ("Nadia  Who
// goes first?" / "You  Looks like me!"). Real games at /room/:id/ludo are
// driven by the authoritative game view and the room chat; the fixture never
// exists for a visitor and mounts no WebGL layer.
scenarios['11'] = {
  owner: '18',
  status: 'ready',
  route: '/room/squad/ludo',
  waitFor: '.ludo-board[data-ludo-board]',
  prepare: async (page, ctx) => {
    const fixture = { auth: { role: 'guest' }, ludo: { roomType: 'squad' } }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/squad/ludo',
        selector: '.ludo-board[data-ludo-board]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Multiplayer Ludo (components/ludo/LudoFixture.tsx with the approved board art in components/ludo/LudoBoard.tsx): the 570px 15x15 board (four colour bases with white 2x2 slot panels, coloured starts and home lanes, four safe stars, conic centre diamond, muted tokens) with You / Nadia / Rafi / Tisha seat labels, "Your turn" and the Roll dice action, and the slim Chat column with two messages and the Message composer. Isolated visual-QA fixture (window.__GC_QA__.ludo); live games are pushed by the authoritative Ludo adapter and the Babylon.js layer animates only actual rolls and moves.',
}

// Phase 19 - screen 12: the multiplayer Chess board beside the chat.
// Isolated visual-QA fixture only (window.__GC_QA__.chess): a guest at the
// reference resting state - Blitz / 5 min, the position after
// 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 with White to play, Black's strip (Nadia #Y82A,
// 04:42) above the approved 576px board and White's (Muddy #4Y22, 04:38)
// below it, "Your turn", the three move pairs, Offer draw / Resign and the
// slim Chat column ("Nadia  Good luck!" / "You  You too!"). Real games at
// /room/:id/chess are driven by the authoritative Chess adapter and the room
// chat; the fixture never exists for a visitor and mounts no WebGL layer.
scenarios['12'] = {
  owner: '19',
  status: 'ready',
  route: '/room/duo/chess',
  waitFor: '.chess-board[data-chess-board]',
  prepare: async (page, ctx) => {
    const fixture = { auth: { role: 'guest' }, chess: { roomId: 'duo' } }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/duo/chess',
        selector: '.chess-board[data-chess-board]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Multiplayer Chess (components/chess/ChessFixture.tsx + ChessBoard.tsx): the 988px play area with the 576px 8x8 board of 72px cells and an 89px gutter to the side column. Light squares #eed9bd, dark squares #855f61, last-move squares g8/f6 #bd8277, solid Unicode glyphs coloured #201b24 (Black) / #fff8ec (White) with a 1px stroke, empty cells in their row ink, and 12px Space Grotesk rank/file coordinates. Black strip Nadia #Y82A 04:42 and White strip Muddy #4Y22 04:38 with clock tags; "Chess" / "Blitz  /  5 min", "Your turn", 1.  e4  e5 / 2. Nf3 Nc6 / 3. Bc4 Nf6, Offer draw and Resign, and the slim Chat column with two messages. Isolated visual-QA fixture (window.__GC_QA__.chess); live games come from the authoritative server snapshot and the lazy Three.js layer only animates actual accepted moves.',
}

// Phase 14 - screens 09 and 10: the Duo and Squad chat rooms.
//
// Isolated visual-QA fixture (window.__GC_QA__.room): a guest in the resting
// room fixture, crisp (no overlay), with the reference conversation.
//   - 09 Duo: 45px live avatar + "Nadia#Y82A" / "BRACU · F", one message
//     column without avatars or sender labels, "Nadia is typing…";
//   - 10 Squad: 40px avatar group + "Squad" / "4 connected", labelled incoming
//     rows ("Nadia · BRACU · F"), "Rafi is typing…".
// Real rooms at /room/:id are live for matched members and guests; the
// fixture only exists for this capture and the isolated E2E specs.
scenarios['09'] = {
  owner: '14',
  status: 'ready',
  route: '/room/duo',
  waitFor: '.room-fixture[data-fixture-kind="duo"][data-ready="true"]',
  prepare: async (page, ctx) => {
    const fixture = { auth: { role: 'guest' }, room: { kind: 'duo' } }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/duo',
        selector: '.room-fixture[data-fixture-kind="duo"][data-ready="true"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Duo chat (components/room/RoomFixture.tsx kind="duo"): the 754px centred column with the 45px live avatar, "Nadia#Y82A" and "BRACU · F", rail, hairline, "Matched over music and gaming", one message column (five bubbles, no avatars or labels), "Nadia is typing…" and the 59px composer. Isolated visual-QA fixture (window.__GC_QA__.room.kind); the live room is tested over real sockets.',
}

scenarios['10'] = {
  owner: '14',
  status: 'ready',
  route: '/room/squad',
  waitFor: '.room-fixture[data-fixture-kind="squad"][data-ready="true"]',
  prepare: async (page, ctx) => {
    const fixture = { auth: { role: 'guest' }, room: { kind: 'squad' } }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/squad',
        selector: '.room-fixture[data-fixture-kind="squad"][data-ready="true"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Squad chat (components/room/RoomFixture.tsx kind="squad"): the 754px centred column with the overlapping 40px avatar group, "Squad" / "4 connected", rail, hairline, "Matched over music and gaming", five messages (incoming rows carry the 31px avatar and the "Name · University · Gender" label; own bubble right-aligned), "Rafi is typing…" and the composer. Isolated visual-QA fixture (window.__GC_QA__.room.kind); the live room is tested over real sockets.',
}

// Phase 15 - screens 26 and 27: the Report window and the private feedback
// form.
//
// Both are isolated visual-QA fixtures (window.__GC_QA__):
//   - 26 (/room/squad): a guest in the Squad room fixture with the Report
//     window open over the blurred scene - Rafi#R81X (BUET . M), category
//     Harassment, the reference description, the single incoming message from
//     Rafi ticked as evidence and "Also block Rafi" unticked.
//   - 27 (/feedback): an anonymous visitor with the feedback form pre-filled
//     with the reference values (Muddy, 4 of 5 stars, Matchmaking, the note).
// Real reports open from a participant's menu inside a live room; the real
// feedback form sends to the owner review queue only and is never published.
scenarios['26'] = {
  owner: '15',
  status: 'ready',
  route: '/room/squad',
  waitFor: '.report-dialog[open] .safety-form',
  prepare: async (page, ctx) => {
    const fixture = {
      auth: { role: 'guest' },
      room: {
        kind: 'squad',
        report: {
          targetNickname: 'Rafi',
          targetTag: 'R81X',
          targetMeta: 'BUET  \u00b7  M',
          category: 'HARASSMENT',
          reason: 'They kept sending personal insults after I asked them to stop.',
          includeEvidence: true,
          block: false,
        },
      },
    }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/room/squad',
        selector: '.report-dialog[open] .safety-form',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Report window (components/safety/ReportDialog.tsx over the isolated Squad room fixture): the 508px "report" frame with "Report a user", the privacy line, Rafi#R81X / BUET . M, Category Harassment, "What happened?" with the reference description, the ticked evidence row for the selected incoming message, "Also block Rafi" and Submit report / Cancel. Isolated visual-QA fixture (window.__GC_QA__.room.report); the live flow (participant menu, real messages as evidence, server receipt) is tested separately.',
}

scenarios['27'] = {
  owner: '15',
  status: 'ready',
  route: '/feedback',
  waitFor: '.safety-stage[data-feedback-ready="true"]',
  prepare: async (page, ctx) => {
    const fixture = {
      auth: { role: 'anonymous' },
      feedback: {
        nickname: 'Muddy',
        rating: 4,
        category: 'MATCHMAKING',
        body: 'I\u2019d love to see more suggested hobbies.',
      },
    }
    const initScript = (value) => {
      globalThis.__GC_QA__ = value
    }
    await page.addInitScript(initScript, fixture)
    await warmTextRaster(
      page,
      {
        ...ctx,
        route: '/feedback',
        selector: '.safety-stage[data-feedback-ready="true"]',
        initScript,
        initArg: fixture,
      },
      6,
    )
  },
  note: 'Private feedback form (app/feedback/page.tsx, components/safety/FeedbackView.tsx): the public header with theme toggle, Log in and Sign up, then the 508px "feedback" frame centred in the 785px stage - "Your feedback", the privacy line, four of five filled stars, Nickname (Muddy) and Category (Matchmaking) side by side, the Feedback note and Send feedback / Cancel. Isolated visual-QA fixture (window.__GC_QA__.feedback); the live form stores submissions for the owner review queue only and never publishes them.',
}
// Phase 20 - screens 31, 33, 34, 36 and 37: the owner sign-in frame and the
// four owner queues (users, reports, feedback, penalties).
//
// Like the earlier phases these are isolated visual-QA fixtures installed as
// window.__GC_QA__.admin before the page loads; the fixture console makes no
// API calls and the fixture views disable every account-changing action. The
// admin route gate (`proxy.ts`) only checks that the `gc_admin` cookie is
// present, so the fixture init script sets a dummy `gc_admin=qa-fixture`
// cookie for the console routes and re-enters the requested route once. The
// real gate (session lookup + per-request authorization) is exercised by the
// integration and E2E tests, not here.
const ADMIN_QA_NOW = Date.UTC(2026, 11, 21, 12, 0, 0)
const adminQaRef = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const adminQaIso = (ms) => new Date(ms).toISOString()
const adminQaMinutesAgo = (minutes) => adminQaIso(ADMIN_QA_NOW - minutes * 60_000)

const ADMIN_QA_UNIVERSITIES = [
  { slug: 'nsu', shortName: 'NSU', name: 'North South University' },
  { slug: 'bracu', shortName: 'BRACU', name: 'BRAC University' },
  { slug: 'buet', shortName: 'BUET', name: 'Bangladesh University of Engineering and Technology' },
  { slug: 'du', shortName: 'DU', name: 'University of Dhaka' },
  { slug: 'aiub', shortName: 'AIUB', name: 'American International University-Bangladesh' },
  { slug: 'iub', shortName: 'IUB', name: 'Independent University, Bangladesh' },
  { slug: 'ewu', shortName: 'EWU', name: 'East West University' },
  { slug: 'uiu', shortName: 'UIU', name: 'United International University' },
  { slug: 'aust', shortName: 'AUST', name: 'Ahsanullah University of Science and Technology' },
  { slug: 'diu', shortName: 'DIU', name: 'Daffodil International University' },
  { slug: 'kuet', shortName: 'KUET', name: 'Khulna University of Engineering & Technology' },
  { slug: 'ju', shortName: 'JU', name: 'Jahangirnagar University' },
]

/** Builds an AdminUserSummary for the fixture rows. */
function adminQaUser(
  ref,
  { nickname, tag, avatarKey, universityShort, departmentShort, status = 'ACTIVE', joined },
) {
  const university = ADMIN_QA_UNIVERSITIES.find((option) => option.shortName === universityShort)
  return {
    publicRef: adminQaRef(ref),
    handle: `${nickname}#${tag}`,
    nickname,
    tag,
    avatarKey,
    status,
    role: 'member',
    universityShort,
    universityName: university?.name ?? null,
    departmentShort,
    departmentName: departmentShort,
    createdAt: `${joined}T06:00:00.000Z`,
  }
}

// Screen 33 - the first page of the user directory (reference order).
const ADMIN_QA_USER_ROWS = [
  adminQaUser(101, {
    nickname: 'Muddy',
    tag: '4Y22',
    avatarKey: 'av-01',
    universityShort: 'NSU',
    departmentShort: 'CSE',
    joined: '2026-12-16',
  }),
  adminQaUser(102, {
    nickname: 'Nadia',
    tag: 'Y82A',
    avatarKey: 'av-02',
    universityShort: 'BRACU',
    departmentShort: 'CSE',
    joined: '2026-12-15',
  }),
  adminQaUser(103, {
    nickname: 'Rafi',
    tag: 'R81X',
    avatarKey: 'av-03',
    universityShort: 'BUET',
    departmentShort: 'EEE',
    joined: '2026-12-14',
  }),
  adminQaUser(104, {
    nickname: 'Tisha',
    tag: '9BC2',
    avatarKey: 'av-04',
    universityShort: 'DU',
    departmentShort: 'English',
    joined: '2026-12-13',
  }),
  adminQaUser(105, {
    nickname: 'Sami',
    tag: '280X',
    avatarKey: 'av-05',
    universityShort: 'AIUB',
    departmentShort: 'BBA',
    status: 'SUSPENDED',
    joined: '2026-12-12',
  }),
  adminQaUser(106, {
    nickname: 'Farah',
    tag: 'Q91T',
    avatarKey: 'av-06',
    universityShort: 'IUB',
    departmentShort: 'Law',
    joined: '2026-12-11',
  }),
  adminQaUser(107, {
    nickname: 'Arif',
    tag: '42AB',
    avatarKey: 'av-07',
    universityShort: 'EWU',
    departmentShort: 'CSE',
    joined: '2026-12-10',
  }),
  adminQaUser(108, {
    nickname: 'Sadia',
    tag: 'U6F9',
    avatarKey: 'av-08',
    universityShort: 'UIU',
    departmentShort: 'Finance',
    joined: '2026-12-09',
  }),
]

// Screens 34 and 37 - the accounts shown in the report and penalty queues.
const ADMIN_QA_RAFI = adminQaUser(103, {
  nickname: 'Rafi',
  tag: 'R81X',
  avatarKey: 'av-03',
  universityShort: 'BUET',
  departmentShort: 'EEE',
  joined: '2026-12-14',
})
const ADMIN_QA_FARAH = adminQaUser(106, {
  nickname: 'Farah',
  tag: 'Q91T',
  avatarKey: 'av-06',
  universityShort: 'IUB',
  departmentShort: 'Law',
  joined: '2026-12-11',
})
const ADMIN_QA_ARIF = adminQaUser(107, {
  nickname: 'Arif',
  tag: '42AB',
  avatarKey: 'av-07',
  universityShort: 'EWU',
  departmentShort: 'CSE',
  joined: '2026-12-10',
})
const ADMIN_QA_TAHMID = adminQaUser(109, {
  nickname: 'Tahmid',
  tag: '6A18',
  avatarKey: 'av-09',
  universityShort: 'AUST',
  departmentShort: 'CSE',
  joined: '2026-12-08',
})
const ADMIN_QA_IMRAN = adminQaUser(110, {
  nickname: 'Imran',
  tag: '3K12',
  avatarKey: 'av-11',
  universityShort: 'BRACU',
  departmentShort: 'BBA',
  joined: '2026-12-07',
})
const ADMIN_QA_MALIHA = adminQaUser(111, {
  nickname: 'Maliha',
  tag: '44X9',
  avatarKey: 'av-12',
  universityShort: 'DIU',
  departmentShort: 'Software Engineering',
  joined: '2026-12-06',
})
const ADMIN_QA_RIYA = adminQaUser(112, {
  nickname: 'Riya',
  tag: '55DC',
  avatarKey: 'av-14',
  universityShort: 'BUET',
  departmentShort: 'Architecture',
  joined: '2026-12-05',
})
const ADMIN_QA_NABIL = adminQaUser(113, {
  nickname: 'Nabil',
  tag: '872T',
  avatarKey: 'av-15',
  universityShort: 'KUET',
  departmentShort: 'Mechanical Engineering',
  joined: '2026-12-04',
})
const ADMIN_QA_AYESHA = adminQaUser(114, {
  nickname: 'Ayesha',
  tag: 'R789',
  avatarKey: 'av-16',
  universityShort: 'JU',
  departmentShort: 'Economics',
  joined: '2026-12-03',
})

/** Builds an AdminReportRow for the fixture queue (reference order). */
function adminQaReport(ref, user, { gender, category, status, minutesAgo, reason }) {
  const createdAt = adminQaMinutesAgo(minutesAgo)
  return {
    publicRef: adminQaRef(ref),
    status,
    category,
    reason,
    targetKind: 'member',
    targetRef: `member:${user.handle}`,
    targetProfile: {
      publicRef: user.publicRef,
      handle: user.handle,
      nickname: user.nickname,
      tag: user.tag,
      avatarKey: user.avatarKey,
      universityShort: user.universityShort,
      gender,
      status: user.status,
      role: 'member',
    },
    evidenceCount: 1,
    reporterKind: 'member',
    reporterRef: 'member:Reporter#7Q2M',
    createdAt,
    updatedAt: createdAt,
    reviewedAt: status === 'UNDER_REVIEW' ? adminQaMinutesAgo(Math.max(0, minutesAgo - 3)) : null,
    resolvedAt: null,
  }
}

// Screen 34 - the report queue (reference order and ages at ADMIN_QA_NOW).
const ADMIN_QA_REPORTS = [
  adminQaReport(201, ADMIN_QA_RAFI, {
    gender: 'M',
    category: 'HARASSMENT',
    status: 'PENDING',
    minutesAgo: 2,
    reason: 'Kept sending unwanted messages after I asked them to stop.',
  }),
  adminQaReport(202, ADMIN_QA_ARIF, {
    gender: 'M',
    category: 'SPAM',
    status: 'UNDER_REVIEW',
    minutesAgo: 8,
    reason: 'Posted the same room invite over and over in every chat.',
  }),
  adminQaReport(203, ADMIN_QA_TAHMID, {
    gender: 'M',
    category: 'BULLYING',
    status: 'UNDER_REVIEW',
    minutesAgo: 16,
    reason: 'Made fun of another member in the room chat.',
  }),
  adminQaReport(204, ADMIN_QA_IMRAN, {
    gender: 'M',
    category: 'IMPERSONATION',
    status: 'PENDING',
    minutesAgo: 22,
    reason: 'Pretending to be a moderator to ask people for their passwords.',
  }),
  adminQaReport(205, ADMIN_QA_MALIHA, {
    gender: 'F',
    category: 'ABUSIVE_LANGUAGE',
    status: 'UNDER_REVIEW',
    minutesAgo: 41,
    reason: 'Used insulting language after losing a chess match.',
  }),
  adminQaReport(206, ADMIN_QA_RIYA, {
    gender: 'F',
    category: 'OTHER',
    status: 'UNDER_REVIEW',
    minutesAgo: 60,
    reason: 'Sharing someone else\u2019s profile details without consent.',
  }),
]

/** Builds an AdminFeedbackRow for the fixture inbox. */
function adminQaFeedback(ref, { user, label, category, rating, body, hoursAgo }) {
  return {
    publicRef: adminQaRef(ref),
    status: 'NEW',
    rating,
    category,
    body,
    authorKind: user ? 'member' : 'guest',
    authorRef: user ? `member:${user.handle}` : null,
    authorLabel: user ? user.nickname : label,
    authorTag: user ? user.tag : null,
    createdAt: adminQaMinutesAgo(hoursAgo * 60),
    reviewedAt: null,
    archivedAt: null,
  }
}

// Screen 36 - the feedback inbox (reference order; ages read "N hours ago").
const ADMIN_QA_FEEDBACK = [
  adminQaFeedback(301, {
    user: ADMIN_QA_USER_ROWS[1],
    category: 'MATCHMAKING',
    rating: 5,
    body: 'Love how quickly I found someone who likes anime.',
    hoursAgo: 1,
  }),
  adminQaFeedback(302, {
    label: 'Guest',
    category: 'GENERAL_FEEDBACK',
    rating: 4,
    body: 'Can we get a rematch button right on the results screen?',
    hoursAgo: 2,
  }),
  adminQaFeedback(303, {
    user: ADMIN_QA_USER_ROWS[3],
    category: 'BUG_REPORT',
    rating: 3,
    body: 'The typing indicator stays visible after someone leaves.',
    hoursAgo: 3,
  }),
  adminQaFeedback(304, {
    user: ADMIN_QA_USER_ROWS[4],
    category: 'FEATURE_REQUEST',
    rating: 4,
    body: 'I\u2019d like to pick a different theme for each profile.',
    hoursAgo: 4,
  }),
  adminQaFeedback(305, {
    user: ADMIN_QA_FARAH,
    category: 'GAMES',
    rating: 4,
    body: 'The chess clock is hard to read on a small screen.',
    hoursAgo: 5,
  }),
]

/** Builds an AdminPenaltyRow for the active penalties queue. */
function adminQaPenalty(ref, user, { secondsLeft, appealRef, violations = 5 }) {
  return {
    publicRef: adminQaRef(ref),
    user,
    guestLabel: null,
    reason: 'Chat abuse',
    ruleCode: null,
    kind: 'chat',
    permanent: false,
    startsAt: adminQaIso(ADMIN_QA_NOW - 6 * 60 * 60_000),
    expiresAt: adminQaIso(ADMIN_QA_NOW + secondsLeft * 1000),
    liftedAt: null,
    liftReason: null,
    violations,
    appeal: appealRef
      ? { publicRef: adminQaRef(appealRef), status: 'OPEN', createdAt: adminQaMinutesAgo(20) }
      : null,
  }
}

// Screen 37 - active penalties with the frozen remaining times (09:42 ...).
const ADMIN_QA_PENALTIES = [
  adminQaPenalty(401, ADMIN_QA_RAFI, { secondsLeft: 9 * 60 + 42 }),
  adminQaPenalty(402, ADMIN_QA_FARAH, { secondsLeft: 8 * 60 + 51, appealRef: 501 }),
  adminQaPenalty(403, ADMIN_QA_TAHMID, { secondsLeft: 7 * 60 + 24 }),
  adminQaPenalty(404, ADMIN_QA_MALIHA, { secondsLeft: 5 * 60 + 11 }),
  adminQaPenalty(405, ADMIN_QA_RIYA, { secondsLeft: 4 * 60 + 56, appealRef: 502 }),
  adminQaPenalty(406, ADMIN_QA_NABIL, { secondsLeft: 2 * 60 + 39 }),
  adminQaPenalty(407, ADMIN_QA_AYESHA, { secondsLeft: 1 * 60 + 8 }),
]

/**
 * Owner console scenario: installs the isolated `admin` fixture before load
 * and warms Edge's text raster cache on the same route. Console routes are
 * entered through the `gc_admin` dummy cookie (see the note above).
 */
function adminScenario(id, { route, waitFor, admin, note }) {
  const fixture = {
    admin: { ownerLabel: 'Owner', reportsCount: 8, frozenNow: ADMIN_QA_NOW, ...admin },
  }
  const entry = {
    owner: '20',
    status: 'ready',
    route,
    waitFor,
    prepare: async (page, ctx) => {
      const initScript = (value) => {
        try {
          globalThis.__GC_QA__ = value.fixture
          const here = globalThis.location
          if (
            value.route &&
            here &&
            here.pathname !== value.route &&
            here.pathname.indexOf('/admin') === 0
          ) {
            document.cookie = 'gc_admin=qa-fixture; path=/'
            here.replace(value.route)
          }
        } catch {
          // The fixture must never break the page.
        }
      }
      const arg = { route, fixture }
      await page.addInitScript(initScript, arg)
      await warmTextRaster(page, { ...ctx, route, selector: waitFor, initScript, initArg: arg }, 6)
    },
    note,
  }
  return [id, entry]
}

// Screens 32 and 35 - owner statistics fixtures (Phase 21). Chart series
// reproduce the reference curves point for point: 26 values for the "Active
// users" area (axis ceiling 1,600) and 20 values for "Weekly active users"
// (axis ceiling 8,000). Isolated test data only: it is never written to the
// database and never mixed with real counters.
const ADMIN_QA_OVERVIEW_SERIES = [
  360, 250, 320, 180, 160, 250, 480, 550, 720, 640, 1050, 920, 900, 770, 610, 710, 920, 820, 1130,
  1070, 1370, 1220, 1430, 1320, 1140, 1230,
]
const ADMIN_QA_WEEKLY_SERIES = [
  1000, 1750, 800, 2300, 2150, 2900, 3100, 3350, 2950, 4900, 4500, 5100, 4800, 6050, 5350, 6650,
  5750, 6950, 6650, 7450,
]
// Days chosen so seven evenly sampled axis labels land on the reference
// ticks: Nov 19, Nov 24, Nov 29, Dec 04, Dec 09, Dec 14, Dec 18.
const ADMIN_QA_WEEKLY_DAYS = [
  '2026-11-19',
  '2026-11-20',
  '2026-11-21',
  '2026-11-22',
  '2026-11-24',
  '2026-11-25',
  '2026-11-27',
  '2026-11-29',
  '2026-11-30',
  '2026-12-02',
  '2026-12-04',
  '2026-12-05',
  '2026-12-07',
  '2026-12-09',
  '2026-12-11',
  '2026-12-12',
  '2026-12-14',
  '2026-12-15',
  '2026-12-17',
  '2026-12-18',
]

function adminQaDayList(from, count) {
  const start = Date.parse(`${from}T00:00:00.000Z`)
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10),
  )
}

const ADMIN_QA_SOURCES = [
  ['live', 'Live presence and rooms'],
  ['messages', 'Accepted messages'],
  ['activity', 'Member activity'],
  ['matchmaking', 'Matchmaking waits'],
  ['games', 'Game settlements'],
  ['reports', 'Reports'],
  ['penalties', 'Penalties'],
  ['feedback', 'Feedback'],
].map(([key, label]) => ({ key, label, status: 'ok', updatedAt: adminQaIso(ADMIN_QA_NOW) }))

// Screen 32 - the live dashboard snapshot at ADMIN_QA_NOW (18:00 Dhaka).
const ADMIN_QA_OVERVIEW = {
  generatedAt: adminQaIso(ADMIN_QA_NOW),
  day: '2026-12-21',
  timezone: 'Asia/Dhaka',
  status: 'live',
  live: {
    activeUsers: 8420,
    onlineMembers: 921,
    onlineGuests: 363,
    totalAccounts: 12480,
    activeRooms: { duo: 328, squad: 96, total: 424 },
    waiting: { total: 24, duo: 17, squad: 7, averageWaitMs: 3400, oldestWaitMs: 11200 },
    messages: {
      perSecond: 86,
      perMinute: 3120,
      today: 184620,
      byChannel: [
        { channel: 'room_duo', messages: 132840 },
        { channel: 'room_squad', messages: 38920 },
        { channel: 'dm', messages: 12860 },
      ],
    },
    reports: { receivedToday: 14, pending: 5, inReview: 3, open: 8, total: 264 },
    penalties: { active: 12, uniqueSanctioned: 11, permanentBans: 1, issuedToday: 3 },
    games: { inProgress: 67, settledToday: 214 },
    feedback: { total: 92, new: 5, today: 2 },
    matchmaking: {
      matchedToday: 418,
      abandonedToday: 37,
      completionRatePct: 91.9,
      averageWaitMs: 4200,
      p50WaitMs: 3100,
      p95WaitMs: 11800,
    },
  },
  activeUsersByHour: ADMIN_QA_OVERVIEW_SERIES.slice(1, 25),
  latestReports: ADMIN_QA_REPORTS.slice(0, 3),
  sources: ADMIN_QA_SOURCES,
}

const ADMIN_QA_ANALYTICS_DAYS = adminQaDayList('2026-11-22', 30)

// Screen 35 - the 30-day analytics payload ending 21 Dec 2026.
const ADMIN_QA_ANALYTICS = {
  generatedAt: adminQaIso(ADMIN_QA_NOW),
  rollupsUpdatedAt: adminQaIso(ADMIN_QA_NOW),
  range: {
    preset: '30d',
    from: '2026-11-22',
    to: '2026-12-21',
    days: 30,
    timezone: 'Asia/Dhaka',
  },
  headline: { dailyActive: 3842, newMembers: 986, avgWaitMs: 4200, sevenDayRetentionPct: 62 },
  totals: {
    wau: 6520,
    mau: 11840,
    messages: 5120400,
    matches: 12040,
    gamesSettled: 6280,
    reports: 264,
    penalties: 148,
    feedback: 92,
  },
  daily: ADMIN_QA_ANALYTICS_DAYS.map((day, index) => ({
    day,
    activeUsers: 3700 + ((index * 37) % 280),
    newMembers: 24 + ((index * 7) % 18),
    messages: 160000 + ((index * 1300) % 24000),
    matches: 380 + ((index * 11) % 60),
    gamesSettled: 185 + ((index * 9) % 50),
    reports: 5 + (index % 9),
    penalties: 3 + (index % 6),
    feedback: 1 + (index % 4),
  })),
  weeklyActive: ADMIN_QA_WEEKLY_DAYS.map((day, index) => ({
    day,
    value: ADMIN_QA_WEEKLY_SERIES[index],
  })),
  peakHours: Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'AM' : 'PM'}`,
    activeUsers: 1600 + ((hour * 173) % 2600),
  })),
  interests: [
    { label: 'Gaming', users: 640, pct: 64, suppressed: false },
    { label: 'Music', users: 530, pct: 53, suppressed: false },
    { label: 'Movies', users: 380, pct: 38, suppressed: false },
    { label: 'Anime', users: 310, pct: 31, suppressed: false },
  ],
  hobbies: [
    { label: 'Reading', users: 280, pct: 28, suppressed: false },
    { label: 'Photography', users: 220, pct: 22, suppressed: false },
    { label: 'Travel', users: 180, pct: 18, suppressed: false },
    { label: 'Other', users: 120, pct: 12, suppressed: true },
  ],
  universities: [
    { label: 'NSU', users: 230, pct: 23, suppressed: false },
    { label: 'BRACU', users: 190, pct: 19, suppressed: false },
    { label: 'BUET', users: 150, pct: 15, suppressed: false },
  ],
  departments: [
    { label: 'CSE', users: 310, pct: 31, suppressed: false },
    { label: 'BBA', users: 210, pct: 21, suppressed: false },
    { label: 'EEE', users: 140, pct: 14, suppressed: false },
  ],
  smallGroupThreshold: 5,
  matchmaking: {
    matched: 12040,
    abandoned: 1042,
    completionRatePct: 92,
    averageWaitMs: 4200,
    p50WaitMs: 3100,
    p95WaitMs: 11800,
    byRoomType: [
      {
        roomType: 'duo',
        matched: 8187,
        abandoned: 709,
        completionRatePct: 92,
        averageWaitMs: 3900,
        p50WaitMs: 2800,
        p95WaitMs: 10400,
        sharePct: 68,
      },
      {
        roomType: 'squad',
        matched: 3853,
        abandoned: 333,
        completionRatePct: 92,
        averageWaitMs: 4800,
        p50WaitMs: 3600,
        p95WaitMs: 13900,
        sharePct: 32,
      },
    ],
    liveWaiting: { total: 24, averageWaitMs: 3400, oldestWaitMs: 11200 },
  },
  games: [
    { gameType: 'LUDO', settled: 3580, players: 7160, sharePct: 57 },
    { gameType: 'CHESS', settled: 2700, players: 5400, sharePct: 43 },
  ],
  reports: {
    total: 264,
    pending: 5,
    inReview: 3,
    resolved: 210,
    dismissed: 46,
    byCategory: [
      { label: 'HARASSMENT', count: 72 },
      { label: 'SPAM', count: 64 },
      { label: 'ABUSIVE_LANGUAGE', count: 48 },
      { label: 'BULLYING', count: 37 },
      { label: 'IMPERSONATION', count: 24 },
      { label: 'OTHER', count: 19 },
    ],
  },
  penalties: {
    issued: 148,
    activeNow: 12,
    uniqueSanctioned: 11,
    permanentBans: 1,
    lifted: 26,
    byKind: [
      { label: 'CHAT_MUTE', count: 84 },
      { label: 'CHAT_SUSPEND', count: 41 },
      { label: 'BAN_TEMPORARY', count: 19 },
      { label: 'BAN_PERMANENT', count: 4 },
    ],
  },
  feedback: {
    total: 92,
    new: 5,
    reviewed: 64,
    archived: 23,
    averageRating: 4.21,
    ratingsCount: 88,
    byCategory: [
      { label: 'MATCHMAKING', count: 28 },
      { label: 'GENERAL_FEEDBACK', count: 22 },
      { label: 'BUG_REPORT', count: 18 },
      { label: 'FEATURE_REQUEST', count: 14 },
      { label: 'GAMES', count: 10 },
    ],
  },
  retention: {
    sevenDayPct: 62,
    thirtyDayPct: 41,
    cohorts: [
      {
        cohort: '2026-11-23',
        size: 214,
        weeks: [
          { week: 0, retained: 136, pct: 63.6 },
          { week: 1, retained: 121, pct: 56.5 },
          { week: 2, retained: 112, pct: 52.3 },
          { week: 3, retained: 104, pct: 48.6 },
          { week: 4, retained: 0, pct: null },
        ],
      },
      {
        cohort: '2026-11-30',
        size: 238,
        weeks: [
          { week: 0, retained: 152, pct: 63.9 },
          { week: 1, retained: 134, pct: 56.3 },
          { week: 2, retained: 124, pct: 52.1 },
          { week: 3, retained: 0, pct: null },
          { week: 4, retained: 0, pct: null },
        ],
      },
      {
        cohort: '2026-12-07',
        size: 226,
        weeks: [
          { week: 0, retained: 141, pct: 62.4 },
          { week: 1, retained: 121, pct: 53.5 },
          { week: 2, retained: 0, pct: null },
          { week: 3, retained: 0, pct: null },
          { week: 4, retained: 0, pct: null },
        ],
      },
      {
        cohort: '2026-12-14',
        size: 201,
        weeks: [
          { week: 0, retained: 127, pct: 63.2 },
          { week: 1, retained: 0, pct: null },
          { week: 2, retained: 0, pct: null },
          { week: 3, retained: 0, pct: null },
          { week: 4, retained: 0, pct: null },
        ],
      },
    ],
  },
  reconciliation: {
    friendships: 5120,
    profileConnections: 10240,
    expectedProfileConnections: 10240,
    profileGamesPlayed: 6280,
    sourceGamesPlayed: 6280,
    profileWins: 3140,
    sourceWins: 3140,
    mismatches: 0,
    ok: true,
  },
  sources: ADMIN_QA_SOURCES,
}

const ADMIN_SCENARIOS = [
  adminScenario('31', {
    route: '/admin/login',
    waitFor: 'main.signup[data-ready="true"]',
    admin: { login: { handle: 'Muddy#4Y22', password: 'qa-dummy-123', code: '' } },
    note: 'Owner sign-in frame (app/admin/login/page.tsx, components/admin/AdminLoginForm.tsx): the public-style header with Home, the 792px stage and the 422px column - "Owner access" with the keyhole shield, "Owner sign-in" / "Access is restricted to the platform owner.", Account ID (Muddy#4Y22), Password, Authenticator code ("6-digit code"), the authenticator hint and "Verify and sign in". Isolated visual-QA fixture (window.__GC_QA__.admin.login); the form is anonymous and grants no role - only a matching account ID, password and current authenticator or unused recovery code sets the dedicated gc_admin session.',
  }),
  adminScenario('33', {
    route: '/admin/users',
    waitFor: '.admin-table[aria-label="Users"]',
    admin: {
      users: { items: ADMIN_QA_USER_ROWS, nextCursor: null, universities: ADMIN_QA_UNIVERSITIES },
    },
    note: 'Owner user directory, first page (app/admin/users/page.tsx, components/admin/AdminUsersView.tsx): the 1170px console with the 162px Admin column (Reports badge 8), "Users" with the 320x45 search, All users / University / Status filters, eight accounts with avatars, joined dates, university, department, status badges and View actions, and "Page 1" with the two pager buttons. Rows open the owner-only detail drawer with masked personal fields; isolated visual-QA fixture (window.__GC_QA__.admin.users).',
  }),
  adminScenario('34', {
    route: '/admin/reports',
    waitFor: '.admin-table[aria-label="Reports"]',
    admin: { reports: { items: ADMIN_QA_REPORTS, nextCursor: null } },
    note: 'Owner report queue (app/admin/reports/page.tsx, components/admin/AdminReportsView.tsx): "Reports" with search, All reports / Pending / In review / Resolved / Dismissed tabs, six reports with avatar, "University · Gender", reason, received age (2 min ago ... 1 hr ago), status badge and Review action, then "Page 1". Review opens the owner-only drawer (evidence, notes, transitions); isolated visual-QA fixture (window.__GC_QA__.admin.reports) with a frozen clock.',
  }),
  adminScenario('36', {
    route: '/admin/feedback',
    waitFor: '.admin-feedback-list',
    admin: { feedback: { items: ADMIN_QA_FEEDBACK, nextCursor: null } },
    note: 'Owner feedback inbox (app/admin/feedback/page.tsx, components/admin/AdminFeedbackView.tsx): "Feedback" with search, Inbox / Reviewed / Archived tabs and the All categories filter, then five items - member handle and category (or Guest with none), star ratings 5, 4, 3, 4 and 4 out of 5 (gold vs muted stars), the message, the age (1 hours ago ... 5 hours ago) and Mark reviewed. Isolated visual-QA fixture (window.__GC_QA__.admin.feedback) with a frozen clock.',
  }),
  adminScenario('37', {
    route: '/admin/penalties',
    waitFor: '.admin-table[aria-label="Penalties"]',
    admin: { penalties: { items: ADMIN_QA_PENALTIES, nextCursor: null, appealsCount: 2 } },
    note: 'Owner penalty queue (app/admin/penalties/page.tsx, components/admin/AdminPenaltiesView.tsx): "Penalties" with search, Active / Appeals · 2 / History tabs, seven active chat penalties with avatar, "5 violations", "Chat abuse", the frozen remaining time (09:42 ... 01:08), the appeal state (None or Pending) and Review, then "Page 1". Isolated visual-QA fixture (window.__GC_QA__.admin.penalties) with a frozen clock.',
  }),
  adminScenario('32', {
    route: '/admin',
    waitFor: '[data-admin-overview="ready"]',
    admin: { overview: ADMIN_QA_OVERVIEW, overviewSeries: ADMIN_QA_OVERVIEW_SERIES },
    note: 'Owner live dashboard (app/admin/page.tsx, components/admin/AdminOverviewView.tsx): "Overview" with the Today period button, four tiles (Online now 1,284, Messages / sec 86, Open reports 8, Active penalties 12), the Active users area chart (1.6k...0 axis, 12 AM...Now labels) beside the Live panel (Accounts 12,480, Members online 921, Guests online 363, Duo / Squad rooms 328 / 96, In queue 24, Games in progress 67) and Latest reports (Rafi#R81X, Arif#42AB, Tahmid#6A18 with 2 / 8 / 16 min ago and Pending / In review). Every tile and panel opens the owner-only details drawer (messages per minute, queues, report and penalty totals, games, feedback, per-hour table, data sources) so the page keeps the reference height. Isolated visual-QA fixture (window.__GC_QA__.admin.overview) with a frozen clock.',
  }),
  adminScenario('35', {
    route: '/admin/analytics',
    waitFor: '[data-admin-analytics="ready"]',
    admin: { analytics: ADMIN_QA_ANALYTICS },
    note: 'Owner analytics (app/admin/analytics/page.tsx, components/admin/AdminAnalyticsView.tsx): "Analytics" with the Last 30 days period button, four tiles (Daily active 3,842, New members 986, Avg. wait 4.2 s, 7-day retention 62%), the Weekly active users area chart (8k...0 axis, Nov 19...Dec 18 labels), Top interests bars (Gaming 64%, Music 53%, Movies 38%, Anime 31%) and the bottom row Universities (NSU 23%, BRACU 19%, BUET 15%), Games played (Ludo 57%, Chess 43%) and Room preference (Duo 68%, Squad 32%). The period button and every card open the owner-only details drawer (period presets + custom dates, WAU/MAU, daily and peak-hour tables, community breakdowns with small-group folding, match speed and completion, room size, game popularity, reports, penalties, feedback, cohort retention, reconciliation and data sources). Isolated visual-QA fixture (window.__GC_QA__.admin.analytics) with a frozen clock.',
  }),
]

for (const [id, scenario] of ADMIN_SCENARIOS) scenarios[id] = scenario

/**
 * Returns the capture plan for a screen. Screens without a registered scenario
 * are still capturable in "explore" mode (plain route capture) but are marked
 * as unregistered so their output is never mistaken for a verified state.
 */
export function planFor(screen) {
  const entry = scenarios[screen.id]
  if (!entry) {
    return { registered: false, owner: screen.owner, status: 'unregistered', route: screen.route }
  }
  return {
    registered: true,
    owner: entry.owner ?? screen.owner,
    status: entry.status,
    route: entry.route ?? screen.route,
    prepare: entry.prepare,
    waitFor: entry.waitFor,
    note: entry.note,
  }
}
