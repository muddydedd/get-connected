import type {
  AdminAnalytics,
  AdminFeedbackList,
  AdminOverview,
  AdminPenaltyList,
  AdminReportList,
  AdminUniversityOption,
  AdminUserList,
  DashboardResponse,
  DeletionRequestResponse,
  DmConversationSummary,
  DmMessage,
  FeedbackCategory,
  FriendsOverview,
  NotificationTab,
  NotificationView,
  ProfileOptions,
  ProfileView,
  RegisterResponse,
  ReportCategory,
  RoomMember,
  RoomSnapshot,
  RoomType,
  SecurityResponse,
  SelfProfile,
} from '@getconnected/contracts'
import type { IconName } from '@/components/PixelIcon'

/**
 * Visual-QA fixture channel (Phase 05, extended in Phase 06).
 *
 * Reference captures such as 01-landing-page show an online count ("1,284
 * online") that is explicitly marked "only in test". The capture scenario
 * injects that value through `window.__GC_QA__` before the page loads; the
 * product only reads it to seed the presence store for that isolated browser
 * context. A normal visitor never has this global, so production shows the
 * truthful staged label until Phase 11 supplies the real count.
 */

/** Catalog-shaped options the signup fixture supplies instead of calling the API. */
export interface SignupFixtureInterest {
  readonly slug: string
  readonly label: string
  readonly category?: string
}

export interface SignupFixtureHobby {
  readonly slug: string
  readonly label: string
  readonly tag: string
}

export interface SignupFixtureUniversity {
  readonly slug: string
  readonly name: string
  readonly shortName: string
  readonly label: string
}

export interface SignupFixtureMajor {
  /** Department abbreviation shown in the edit-profile field (reference 15, "CSE"). */
  readonly shortName?: string
  /** Catalog slug, or omitted when the fixture major is a custom entry. */
  readonly slug?: string
  readonly name: string
  readonly label?: string
}

/**
 * Pre-filled draft used only by visual captures (references 02 and 40-44).
 * It lets a capture open a later step directly with the reference copy,
 * theme and values. The draft never touches storage.
 */
export interface SignupQaFixture {
  /** 1-based step to open (1..6). */
  readonly step: 1 | 2 | 3 | 4 | 5 | 6
  readonly nickname?: string
  readonly password?: string
  readonly confirmPassword?: string
  readonly gender?: 'MALE' | 'FEMALE' | null
  /** ISO calendar date, e.g. `2003-08-14`. */
  readonly dateOfBirth?: string
  /** Text shown in the date field, e.g. `14 August 2003`. */
  readonly dateOfBirthText?: string
  readonly university?: SignupFixtureUniversity | null
  readonly major?: SignupFixtureMajor | null
  readonly majorIsCustom?: boolean
  /**
   * Pre-verified student email for the fixture (for example
   * `student@northsouth.edu`). When absent, step 3 renders the verification
   * block in its unverified fixture state; no Google script is loaded.
   */
  readonly verifiedEmail?: string
  readonly interests?: readonly string[]
  readonly hobbies?: ReadonlyArray<{ readonly key: string; readonly tag: string }>
  readonly recoveryAnswer?: string
  readonly acceptedTerms?: boolean
  readonly interestOptions?: readonly SignupFixtureInterest[]
  readonly hobbyOptions?: readonly SignupFixtureHobby[]
  /** Completion payload for step 6 (fake account only in the isolated fixture). */
  readonly result?: RegisterResponse | null
}

/**
 * Auth fixture for references 03-06 and 49 (Phase 07).
 *
 * Only the reference copy/values live here. The role decides what the session
 * store assumes instead of calling the API, and the per-screen blocks
 * pre-fill the fields shown in the reference PNGs. Nothing is persisted.
 */
export interface AuthQaFixture {
  /** Visitor kind the page renders as (no network request is made). */
  readonly role?: 'anonymous' | 'guest' | 'member'
  /** Reference 03: filled Account ID, 12-character mask, Remember me ticked. */
  readonly login?: {
    readonly handle?: string
    readonly password?: string
    readonly rememberMe?: boolean
  }
  /** Reference 04: saved ID, DOB and university, answer field empty. */
  readonly forgot?: {
    readonly handle?: string
    readonly dateOfBirth?: string
    readonly dateOfBirthText?: string
    readonly university?: { readonly slug: string; readonly label: string } | null
    readonly answer?: string
    readonly universityOptions?: ReadonlyArray<{
      readonly slug: string
      readonly label: string
      readonly city?: string
    }>
  }
  /** Reference 05: optional dotted masks; code stays empty unless set. */
  readonly reset?: {
    readonly code?: string
    readonly password?: string
    readonly confirmPassword?: string
  }
  /** Reference 06: guest nickname value (`NightOwl`). */
  readonly guest?: {
    readonly nickname?: string
  }
}

/**
 * Isolated chat fixture for reference 49 (`/room/:id`) until Phase 14 wires
 * the real rooms. It never reaches production state: a visitor without the
 * fixture (and without a guest or member session) sees only the truthful
 * interim notice, never these messages or names.
 */
export interface RoomQaFixture {
  /**
   * Which reference scene to draw (Phase 14): `duo` is reference 09 (one
   * message column, `Nadia#Y82A`), `squad` is reference 10 (overlapping
   * avatar group, labelled incoming rows). Defaults to `squad`, which is also
   * the backdrop of references 48 and 49.
   */
  readonly kind?: 'duo' | 'squad'
  /** Opens the guest signup prompt on mount, as if a restricted action was used. */
  readonly openPrompt?: boolean
  /** Guest nickname assumed for the viewer (defaults to NightOwl). */
  readonly viewerNickname?: string
  /**
   * Opens the private moderation warning over the blurred room (reference 48,
   * Phase 13). Only the isolated capture installs this: real warnings arrive
   * from the server as `moderation:warning` events.
   */
  readonly warning?: {
    readonly ruleLabel?: string
    readonly lifelinesRemaining?: number
    readonly finalWarning?: boolean
  }
  /**
   * Opens the Report window over the blurred Squad scene (reference 26,
   * Phase 15). Only the isolated capture installs this: real reports are
   * opened from a participant's menu inside a live room.
   */
  readonly report?: ReportQaFixture
  /**
   * Opens the "Ready for a game?" invitation over the blurred Squad scene
   * (reference 51, Phase 17). Presentation only: live invitations arrive from
   * the server as `game:update` and are answered against the real runtime.
   */
  readonly gameInvite?: GameInviteQaFixture
}

/** Reference 51 prefill: Nadia invites the viewer to play Chess. */
export interface GameInviteQaFixture {
  readonly inviter?: string
  readonly gameType?: 'LUDO' | 'CHESS'
}

/** Reference 26 prefill: Rafi from Squad, category chosen, evidence ticked. */
export interface ReportQaFixture {
  readonly targetNickname?: string
  readonly targetTag?: string
  readonly targetMeta?: string
  readonly category?: ReportCategory
  readonly reason?: string
  readonly includeEvidence?: boolean
  readonly block?: boolean
}

/**
 * Reference 27 prefill for the private feedback form (Phase 15): `Muddy`,
 * 4 stars, Matchmaking, the reference note. With it installed the form never
 * calls the API.
 */
export interface FeedbackQaFixture {
  readonly nickname?: string
  readonly rating?: number
  readonly category?: FeedbackCategory
  readonly body?: string
}

/**
 * Penalty countdown fixture for reference 25 (`/penalty`), Phase 13. With it
 * installed the countdown is frozen at the reference test time (582 s ->
 * "09:42") and no socket or HTTP request is made. Real visitors always see
 * the server deadline and the live re-sync loop.
 */
export interface PenaltyQaFixture {
  /** Frozen remaining seconds (reference 25 uses 582 -> "09:42"). */
  readonly remainingSeconds?: number
  /** Total penalty length the ring proportion is drawn against (600). */
  readonly penaltySeconds?: number
  /** Lifelines shown on the frame (0 while paused). */
  readonly lifelinesRemaining?: number
  /** Rule named in the accessible summary ("Abusive language"). */
  readonly ruleLabel?: string
  /** Opens the appeal form at rest (never used by the reference capture). */
  readonly appealOpen?: boolean
}

/**
 * Member data for the Phase 08 captures (references 13, 15, 20-24, 54).
 *
 * Only the reference copy, values, avatar, theme and timestamps live here.
 * When `member` is present no `/api/profile`, `/api/dashboard` or settings
 * request is made: every view reads these values instead. Nothing is
 * persisted and the fixture never exists for a real visitor. Timestamps are
 * built by the capture scenario relative to the moment of capture so
 * relative labels ("12m", "Yesterday", "22 days ago") match the references.
 */
export interface MemberQaFixture {
  /** Avatar shown in the member rail (reference captures use `av-01`). */
  readonly avatarKey?: string
  /** The signed-in member's own profile (GET /api/profile). */
  readonly profile?: SelfProfile
  /** Signed-in home payload (GET /api/dashboard) for reference 13. */
  readonly dashboard?: DashboardResponse
  /** Another member's profile view (GET /api/profiles/:ref) for /profile/[id]. */
  readonly profileViews?: Readonly<Record<string, ProfileView>>
  /** Friends overview (GET /api/friends) for references 16 and 17 (Phase 10). */
  readonly friends?: FriendsOverview
  /** Interest and hobby options (GET /api/profile/options) for reference 20. */
  readonly options?: ProfileOptions
  /** Security and session payload (GET /api/settings/security) for reference 24. */
  readonly security?: SecurityResponse
  /** Pending account-deletion request (GET /api/settings/account/deletion). */
  readonly deletion?: DeletionRequestResponse
  /** Opens the avatar gallery (reference 54) on /settings/profile. */
  readonly avatarPickerOpen?: boolean
  /** Direct messages (GET /api/conversations + history) for reference 18 (Phase 16). */
  readonly messages?: MessagesQaFixture
  /** Scoped notifications (GET /api/notifications) for reference 19 (Phase 16). */
  readonly notifications?: NotificationsQaFixture
}

/**
 * Isolated DM fixture for reference 18 (`/messages/:id`), Phase 16.
 *
 * With it installed the messages view never calls `/api/conversations*` and
 * never opens a socket: the inbox rows, the open conversation's history and
 * the typing line come from these reference values only.
 */
export interface MessagesQaFixture {
  /** Left-column inbox rows, in reference order (first = active). */
  readonly conversations: readonly DmConversationSummary[]
  /** Open conversation (defaults to the first inbox row). */
  readonly activeRef?: string
  /** Oldest-first history of the open conversation. */
  readonly activeMessages?: readonly DmMessage[]
  /** Frozen typing line for the open conversation (`Nadia is typing.`). */
  readonly typingNickname?: string
}

/** Isolated notifications fixture for reference 19 (`/notifications`), Phase 16. */
export interface NotificationsQaFixture {
  /** Rows in reference order (newest first). */
  readonly items: readonly NotificationView[]
  /** Unread counter shown next to the Unread tab (0 = plain label). */
  readonly unreadCount?: number
  /** Tab opened first (defaults to `all`). */
  readonly tab?: NotificationTab
}

/**
 * Matchmaking fixture for references 07 (`/rooms`) and 08 (`/matchmaking`),
 * Phase 12. Only the reference screen state lives here: with a fixture
 * installed, no socket is opened and no join is sent, and the elapsed label
 * stays frozen at `elapsedSeconds` so the capture shows a fixed test time.
 * Real visitors never have this global and get the live queue instead.
 */
export interface MatchmakingQaFixture {
  /** Screen state to stand in for (default `idle`: the 640px chooser). */
  readonly state?: 'idle' | 'queued' | 'reserved' | 'in_room'
  /** Room type shown in the searching label (default `duo`). */
  readonly roomType?: RoomType
  /** Frozen elapsed search seconds (08 uses 8 -> "00:08"). */
  readonly elapsedSeconds?: number
  /** Optional room and self view for the `in_room` state. */
  readonly room?: RoomSnapshot
  readonly self?: RoomMember
}

/**
 * Isolated Ludo fixture for reference 11 (`/room/:id/ludo`), Phase 18.
 *
 * Only when this block is installed does the route draw the reference resting
 * state (Squad, four seats, approved board, "Your turn" with Roll dice and the
 * visible chat). Real visitors always get the live screen driven by the
 * authoritative game view; no fixture value is ever sent or stored.
 */
export interface LudoQaFixture {
  /** Room shape line under the title (`Squad  /  4 players`). */
  readonly roomType?: 'duo' | 'squad'
}

/**
 * Isolated Chess fixture for reference 12 (`/room/:id/chess`), Phase 19.
 *
 * Only when this block is installed does the route draw the reference resting
 * state (Blitz 5 min, the position after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Nf6 with
 * White to play, Nadia 04:42 above the board and Muddy 04:38 below it, "Your
 * turn", the move pairs and the chat). The clocks are frozen visual values
 * here only: a real game's clocks are owned by the server. Real visitors always
 * get the live screen; no fixture value is ever sent or stored.
 */
export interface ChessQaFixture {
  /** Optional room id line; the route parameter is used when absent. */
  readonly roomId?: string
}

/**
 * Isolated owner-console fixture for references 31, 33, 34, 36 and 37
 * (Phase 20). Only when this block is installed do the admin pages skip the
 * `/api/admin/*` calls and draw the reference directory / queue rows from
 * sanitized fixture data in `window.__GC_QA__`; they still need the scenario's
 * dummy `gc_admin` cookie only to pass the web route gate, and the API never
 * sees that cookie as a session. Real visitors never have this global.
 */
export interface AdminQaFixture {
  /** Owner label in the header (the reference screens read `Owner`). */
  readonly ownerLabel?: string
  /** Count shown on the Reports tab badge (reference screens show 8). */
  readonly reportsCount?: number
  /** Screen 31: values pre-filled into the owner sign-in form. */
  readonly login?: { readonly handle?: string; readonly password?: string; readonly code?: string }
  /** Screen 33: first page of the user directory and the filter options. */
  readonly users?: AdminUserList & { readonly universities?: readonly AdminUniversityOption[] }
  /** Screen 34: the report queue rows (already in reference order). */
  readonly reports?: AdminReportList
  /** Screen 36: the feedback inbox rows. */
  readonly feedback?: AdminFeedbackList
  /** Screen 37: the active penalties with their frozen `expiresAt` deadlines. */
  readonly penalties?: AdminPenaltyList
  /** Screen 32: the live dashboard snapshot (Phase 21). */
  readonly overview?: AdminOverview
  /**
   * Screen 32 chart curve override: the 26 reference test points of the
   * "Active users" area. Only the isolated capture installs it; a real
   * dashboard always plots `overview.activeUsersByHour` (24 hourly counts).
   */
  readonly overviewSeries?: readonly number[]
  /** Screen 35: the 30-day analytics payload (Phase 21). */
  readonly analytics?: AdminAnalytics
  /**
   * Frozen clock (ms since epoch) the fixture views use for age labels and
   * the countdown. Set by the capture scenario at prepare time so the
   * reference times (2 min ago, 09:42) do not drift during the capture.
   */
  readonly frozenNow?: number
}

export interface VisualQaFixture {
  /** Online count shown in the footer for the reference state. */
  readonly onlineCount?: number
  /** Signup draft/step for references 02 and 40-44. */
  readonly signup?: SignupQaFixture
  /** Auth state for references 03-06 (Phase 07). */
  readonly auth?: AuthQaFixture
  /** Isolated chat fixture for reference 49 (Phase 07). */
  readonly room?: RoomQaFixture
  /** Isolated member data for the Phase 08 captures. */
  readonly member?: MemberQaFixture
  /** Matchmaking screen state for references 07 and 08 (Phase 12). */
  readonly matchmaking?: MatchmakingQaFixture
  /** Penalty countdown state for reference 25 (Phase 13). */
  readonly penalty?: PenaltyQaFixture
  /** Feedback form prefill for reference 27 (Phase 15). */
  readonly feedback?: FeedbackQaFixture
  /** Isolated Ludo board fixture for reference 11 (Phase 18). */
  readonly ludo?: LudoQaFixture
  /** Isolated Chess board fixture for reference 12 (Phase 19). */
  readonly chess?: ChessQaFixture
  /** Isolated owner-console fixture for references 31, 33, 34, 36, 37 (Phase 20). */
  readonly admin?: AdminQaFixture
}

declare global {
  interface Window {
    __GC_QA__?: VisualQaFixture
  }
}

/**
 * The fixture channel is a test-only adapter and is dead in a deployed
 * release (Phase 22, P22.03). It is honoured only when
 *  - the bundle was built expressly for visual capture
 *    (`NEXT_PUBLIC_VISUAL_QA=1`, never set for a release build), or
 *  - the page is served from a loopback origin (local preview, E2E and the
 *    capture servers on 127.0.0.1 / localhost).
 * On any deployed hostname `readVisualQaFixture()` returns null even if a
 * visitor sets `window.__GC_QA__` in their own browser console.
 */
function fixtureChannelEnabled(): boolean {
  if (process.env.NEXT_PUBLIC_VISUAL_QA === '1') return true
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'
}

export function readVisualQaFixture(): VisualQaFixture | null {
  if (typeof window === 'undefined') return null
  if (!fixtureChannelEnabled()) return null
  const value = window.__GC_QA__
  return value && typeof value === 'object' ? value : null
}

/**
 * Interest chip icons (reference 42 and screen 20). Only the nine illustrated
 * interests have a reference glyph; every other catalog interest renders as
 * a text-only chip.
 */
export const INTEREST_ICONS: Readonly<Record<string, IconName>> = {
  gaming: 'gaming',
  music: 'musicNote',
  anime: 'anime',
  photography: 'photography',
  movies: 'movies',
  technology: 'technology',
  football: 'football',
  books: 'books',
  cricket: 'cricket',
}
