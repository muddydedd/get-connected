/**
 * Public copy (Phase 05, P05.04).
 *
 * Policy drafts (references 28-30) reproduce the approved copy word for word;
 * they describe the behaviour the rest of the kit specifies. The `/safety`
 * page and the footer explanation dialogs are original copy for views that
 * have no reference PNG, written from the same behaviour.
 *
 * Phase 22 (P22.02): the copy below was finalised against the data flows the
 * code actually implements - temporary stranger rooms, optional report
 * evidence, feedback, guest limits, account recovery, the configurable age
 * minimum, separate minor/adult matching pools and immediate confirmed
 * account deletion. The five headings of references 28-30 are unchanged so
 * the layout stays identical; the bodies changed, so those three captures are
 * expected to differ from the reference PNGs.
 *
 * Post-handoff owner feature (mandatory student-email verification): creating
 * a member account now requires signing in with Google on a university email
 * domain, and the account stores that email address and a Google account
 * identifier. The copy below says so and keeps the limit explicit: this shows
 * control of a university email address; it does not verify enrolment, a
 * student ID or student status. `public-content.test.ts` guards that wording.
 * The bodies of the three policy captures changed again and remain expected
 * DIFFs against the kit references.
 *
 * POLICY REVIEW: the documents still await owner and legal review. The open
 * decisions are listed in docs/POLICY.md; `POLICY_REVIEW` records the status
 * so the ledger, progress file and tests can point at it.
 */

export const POLICY_REVIEW = {
  status: 'draft',
  note: 'Reviewed against current data flows; owner and legal review pending before public launch.',
} as const

export interface PolicySection {
  readonly heading: string
  readonly body: string
}

export interface PolicyDocument {
  /** Route slug without the leading slash. */
  readonly slug: 'guidelines' | 'privacy' | 'terms'
  readonly path: string
  /** Short label used in navigation. */
  readonly label: string
  /** Page title and h1. */
  readonly title: string
  /** Document title used in metadata. */
  readonly metaTitle: string
  readonly sections: readonly PolicySection[]
}

/** Reference 28 - Community guidelines. */
export const GUIDELINES: PolicyDocument = {
  slug: 'guidelines',
  path: '/guidelines',
  label: 'Community guidelines',
  title: 'Community guidelines',
  metaTitle: 'Community guidelines',
  sections: [
    {
      heading: 'Respect everyone',
      body: 'Be kind across campuses. Do not harass, threaten or target someone for who they are, and never ask for money, photos or personal contact details. If a conversation feels uncomfortable, leave the room.',
    },
    {
      heading: 'Protect your privacy',
      body: 'Keep addresses, student IDs, passwords and recovery codes private. Ask before sharing another person\u2019s information, and do not share screenshots of a private chat.',
    },
    {
      heading: 'Play fairly',
      body: 'No spam, impersonation or attempts to disrupt a game. Let everyone in a Squad room take a turn, and do not open a new guest session to get around a pause or penalty.',
    },
    {
      heading: 'Four lifelines',
      body: 'Each abusive message costs a lifeline. A fifth violation ends the chat and pauses matching for 10 minutes, including friend rooms.',
    },
    {
      heading: 'Report a concern',
      body: 'Use the menu beside a name to report a message or block someone. Only the messages you choose are kept as evidence, and you can appeal a penalty from its notice.',
    },
  ],
}

/** Reference 29 - Privacy policy. */
export const PRIVACY: PolicyDocument = {
  slug: 'privacy',
  path: '/privacy',
  label: 'Privacy policy',
  title: 'Privacy policy',
  metaTitle: 'Privacy policy',
  sections: [
    {
      heading: 'Account information',
      body: 'We use your nickname, academic details and selected interests to create your profile and find matches. Creating an account requires Google student-email verification: you sign in with Google, and we receive and store your university email address and a Google account identifier, never your Google password. Other members never see your email address. Your date of birth stays private: it is used only to confirm the age minimum (16 or older by default), to recover your account and to keep members under 18 in their own matching pool. Recovery uses your recovery answer and one-time recovery codes.',
    },
    {
      heading: 'What others see',
      body: 'Students in your room see your public ID, avatar, university abbreviation, department and gender. Guests appear with a nickname and a Guest label. Your university and major are your own entries. Registration requires Google student-email verification, which shows you control a university email address; getconnected does not verify enrolment or student IDs.',
    },
    {
      heading: 'Guest sessions',
      body: 'Your guest nickname and session are temporary. Guests can join rooms but cannot send friend requests, keep friend messages or use profile effects. A browser reference kept for safety can hold a room pause after you leave. Guest access is intended for adults (18+) while guest eligibility is under review.',
    },
    {
      heading: 'Messages and reports',
      body: 'Stranger chats are deleted when the room ends; only a short-lived record of who met whom stays for reports. Friend messages are saved until you or the other person deletes them. If you report a message, only the messages you select are kept as evidence. Closed reports, evidence, penalties and moderation records are deleted after their retention period.',
    },
    {
      heading: 'Your controls',
      body: 'Choose what you share in Privacy settings. You can review and revoke sessions, block users and change your password or date of birth with re-authentication. Deleting your account is immediate and permanent: your profile, friendships, friend messages, invitations and sessions are erased, while reports, evidence, moderation and audit records stay without a link to you. You can raise privacy questions through the feedback form.',
    },
  ],
}

/** Reference 30 - Terms and conditions. */
export const TERMS: PolicyDocument = {
  slug: 'terms',
  path: '/terms',
  label: 'Terms and conditions',
  title: 'Terms and conditions',
  metaTitle: 'Terms and conditions',
  sections: [
    {
      heading: 'Using getconnected',
      body: 'Use the service responsibly and follow our community guidelines. Never impersonate another student or use someone else\u2019s account. You must be at least 16 to register; this minimum is configurable and will be confirmed before public launch. Creating an account requires Google student-email verification with an address on your selected university\u2019s domain; this shows control of that email address, not your enrolment or student status.',
    },
    {
      heading: 'Accounts and guests',
      body: 'Protect your sign-in details, recovery answer and one-time recovery codes: anyone who holds them can recover your account. Each member account is tied to one university email address verified with Google and one Google account. Guest access is temporary and does not include friend requests, saved friend messages or personalized profile effects. Guest mode is intended for adults (18+) while guest eligibility is under review.',
    },
    {
      heading: 'Chat and games',
      body: 'Room size depends on your selection. Matches depend on who is available, and members under 18 are matched only with other under-18 members unless the operator has approved mixed rooms. Die rolls and game results are settled on the server. Follow the rules of each game and respect other players.',
    },
    {
      heading: 'Safety and access',
      body: 'We may block harmful messages or limit access after violations. Each abusive message costs a lifeline, and a fifth violation ends the chat and pauses matching for 10 minutes. You can ask for a review of a penalty from its notice. Moderators see masked personal details only when necessary, and every reveal is recorded.',
    },
    {
      heading: 'Leaving the service',
      body: 'You can leave a room at any time. To remove a registered account, go to Account settings and choose Delete account: after you re-enter your password and type your full Account ID, the account and its connections are deleted immediately. Records kept for safety and audit stay without a link to the deleted account.',
    },
  ],
}

export const POLICY_DOCUMENTS: readonly PolicyDocument[] = [GUIDELINES, PRIVACY, TERMS]

/** Original copy for /safety (no reference PNG; same single-column layout). */
export const SAFETY = {
  path: '/safety',
  metaTitle: 'Safety',
  title: 'Staying safe',
  sections: [
    {
      heading: 'Share less than you think',
      body: 'Never post passwords, recovery codes, student IDs or home addresses in a room. Nobody from getconnected needs your password or a sign-in code to help you.',
    },
    {
      heading: 'In rooms and games',
      body: 'Rooms are for the students who matched into them. Members under 18 are matched only with other under-18 members, and guests never join their rooms. Leave a room at any time if a conversation feels wrong, and let everyone in a Squad room take a turn.',
    },
    {
      heading: 'Report and block',
      body: 'Use the menu beside a name to report a message or block someone. Only the messages you choose are kept as evidence for review.',
    },
    {
      heading: 'Lifelines and pauses',
      body: 'Each abusive message costs one of four lifelines. A fifth violation ends the chat and pauses matching for 10 minutes. You can ask for a review of a penalty.',
    },
    {
      heading: 'Your account and data',
      body: 'Privacy settings control what others see. You can manage sessions, block users or delete a registered account from your settings; deletion takes effect immediately once you re-enter your password and type your Account ID. Guests can end a temporary session at any time.',
    },
  ],
} as const

export interface InfoSection {
  readonly heading: string
  readonly paragraphs?: readonly string[]
  readonly points?: readonly string[]
}

export interface InfoTab {
  readonly id: string
  readonly label: string
  readonly sections: readonly InfoSection[]
}

/** "How it works" dialog (footer): Duo/Squad, matching, profiles and FAQ. */
export const HOW_IT_WORKS: readonly InfoTab[] = [
  {
    id: 'rooms',
    label: 'Duo & Squad',
    sections: [
      {
        heading: 'Duo',
        paragraphs: [
          'A Duo room is a one-to-one chat with another student. Talk, share music, or start a two-player game such as Chess or Ludo once you both agree.',
        ],
      },
      {
        heading: 'Squad',
        paragraphs: [
          'A Squad room holds up to four students. Everyone gets a turn, and Ludo can be played with two to four players. Chess stays a two-player game, so it is only started from a Duo room.',
        ],
      },
    ],
  },
  {
    id: 'matching',
    label: 'Matching',
    sections: [
      {
        heading: 'Interest-first matching',
        paragraphs: [
          'Matching looks at the interests you choose first, then at who is available. Pick Duo for two people or Squad for a group of up to four.',
          'Matches depend on who is available at that moment. When a match is found, you enter the room together.',
        ],
      },
      {
        heading: 'Time-outs',
        paragraphs: [
          'Each abusive message costs a lifeline. A fifth violation ends the chat and pauses matching for 10 minutes.',
        ],
      },
      {
        heading: 'Guests and members',
        paragraphs: [
          'Guests choose a nickname and can join rooms straight away. A registered account adds friend requests, saved friend messages and personalized profile effects.',
          'Members under 18 are matched only with other under-18 members. Guests have no date of birth on file, so they are placed in the adult pool and never share a room with an under-18 member.',
        ],
      },
    ],
  },
  {
    id: 'profiles',
    label: 'Profiles',
    sections: [
      {
        heading: 'What a profile shows',
        paragraphs: [
          'Students in your room see your public ID, avatar, university abbreviation and gender. Your date of birth stays private.',
        ],
      },
      {
        heading: 'Guests',
        paragraphs: ['Guests appear with a nickname and a Guest label only.'],
      },
      {
        heading: 'About your university',
        paragraphs: [
          'You choose your university, major and interests yourself. Before you can create an account, you verify your university email with Google, which shows you control a university email address; getconnected does not verify student status or student IDs.',
        ],
      },
    ],
  },
  {
    id: 'faq',
    label: 'FAQ',
    sections: [
      {
        heading: 'Do I need an account to start?',
        paragraphs: [
          'No. Guests pick a nickname and can join a room. A registered account adds friend requests, saved friend messages and personalized profile effects.',
        ],
      },
      {
        heading: 'Who can I be matched with?',
        paragraphs: [
          'Members under 18 are matched only with other under-18 members. Adults and guests share the adult pool, because guests have no date of birth on file. The operator can approve mixed rooms, but only when that is safe and lawful.',
        ],
      },
      {
        heading: 'What is a full ID?',
        paragraphs: [
          'Your full ID is your nickname plus a #TAG, which keeps it unique. Share it with friends so they can find you.',
        ],
      },
      {
        heading: 'What happens if someone is abusive?',
        paragraphs: [
          'Each abusive message costs a lifeline. A fifth violation ends the chat and pauses matching for 10 minutes.',
        ],
      },
      {
        heading: 'How do I report or block someone?',
        paragraphs: [
          'Use the menu beside a name to report a student or block them. You can ask for a review of a penalty.',
        ],
      },
      {
        heading: 'How do I leave?',
        paragraphs: [
          'You can leave a room at any time. To remove a registered account, go to Account settings and choose Delete account. After you re-enter your password and type your full Account ID, the account is deleted straight away.',
        ],
      },
    ],
  },
]

/** "Games" dialog (footer): what Ludo and Chess are and how a game starts. */
export const GAMES_INFO: readonly InfoTab[] = [
  {
    id: 'ludo',
    label: 'Ludo',
    sections: [
      {
        heading: 'Ludo',
        paragraphs: [
          'A turn-based board game for two players in a Duo room or up to four players in a Squad room. Roll the die, move your four tokens around the board and bring them all home first.',
          'The die is rolled on the server, so nobody can choose their own number. Sixes and captures earn another roll.',
        ],
      },
    ],
  },
  {
    id: 'chess',
    label: 'Chess',
    sections: [
      {
        heading: 'Chess',
        paragraphs: [
          'A two-player game played in a Duo room: one player takes White, the other Black. You can play untimed or agree a time control before the first move.',
          'Chess is never started in a Squad room, where more than two players would be present.',
        ],
      },
    ],
  },
  {
    id: 'starting',
    label: 'Starting a game',
    sections: [
      {
        heading: 'Invite and agree',
        paragraphs: [
          'Open the gamepad inside a room to invite the people who are there. Every required player has to accept before a game starts, and only one game runs in a room at a time.',
        ],
      },
      {
        heading: 'Finishing and rematches',
        paragraphs: [
          'You can leave a game or return to chat at any time. A rematch needs everyone to agree again, and the server settles the result of every finished game.',
        ],
      },
    ],
  },
]
