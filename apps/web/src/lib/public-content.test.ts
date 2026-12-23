import { describe, expect, it } from 'vitest'
import {
  GAMES_INFO,
  GUIDELINES,
  HOW_IT_WORKS,
  POLICY_DOCUMENTS,
  POLICY_REVIEW,
  PRIVACY,
  SAFETY,
  TERMS,
} from './public-content'

/**
 * Phase 05 unit tests: policy copy and footer explanations (P05.04).
 */

function fullText(doc: {
  title: string
  sections: ReadonlyArray<{ heading: string; body: string }>
}): string {
  return [doc.title, ...doc.sections.flatMap((section) => [section.heading, section.body])].join(
    '\n',
  )
}

describe('policy drafts', () => {
  it('flags every policy as a draft pending review', () => {
    expect(POLICY_REVIEW.status).toBe('draft')
    expect(POLICY_REVIEW.note.length).toBeGreaterThan(0)
    expect(POLICY_REVIEW.note.toLowerCase()).toContain('review')
  })

  it('keeps the three reference documents in their fixed order and routes', () => {
    expect(POLICY_DOCUMENTS.map((doc) => doc.path)).toEqual(['/guidelines', '/privacy', '/terms'])
    expect(GUIDELINES.title).toBe('Community guidelines')
    expect(PRIVACY.title).toBe('Privacy policy')
    expect(TERMS.title).toBe('Terms and conditions')
    expect(SAFETY.path).toBe('/safety')
    expect(SAFETY.title).toBe('Staying safe')
  })

  it('keeps the five reference section headings in order (28-30)', () => {
    expect(GUIDELINES.sections.map((section) => section.heading)).toEqual([
      'Respect everyone',
      'Protect your privacy',
      'Play fairly',
      'Four lifelines',
      'Report a concern',
    ])
    expect(PRIVACY.sections.map((section) => section.heading)).toEqual([
      'Account information',
      'What others see',
      'Guest sessions',
      'Messages and reports',
      'Your controls',
    ])
    expect(TERMS.sections.map((section) => section.heading)).toEqual([
      'Using getconnected',
      'Accounts and guests',
      'Chat and games',
      'Safety and access',
      'Leaving the service',
    ])
    expect(SAFETY.sections).toHaveLength(5)
  })

  it('reproduces the reference typographic apostrophes (U+2019) in 28 and 30', () => {
    const guidelines = GUIDELINES.sections[1]?.body ?? ''
    expect(guidelines).toContain('another person\u2019s information,')
    expect(guidelines).not.toContain("person's")
    const terms = TERMS.sections[0]?.body ?? ''
    expect(terms).toContain('someone else\u2019s account.')
    expect(terms).not.toContain("else's")
  })

  it('mentions verification only as Google student-email verification or as a denial of enrolment checks', () => {
    // Post-handoff owner feature: registration requires signing in with
    // Google on a university email domain. Every mention of verification must
    // either describe that email check or deny enrolment/student-status checks.
    const allowed =
      /google (?:student-email )?verification|verified with google|verify your university email with google|does not verify|never claims?|not verified/i
    const emailCheck =
      /google (?:student-email )?verification|verified with google|verify your university email with google/i
    let denials = 0
    let emailChecks = 0
    for (const doc of [
      ...POLICY_DOCUMENTS,
      { title: SAFETY.title, sections: [...SAFETY.sections] },
      {
        title: 'How it works',
        sections: HOW_IT_WORKS.flatMap((tab) =>
          tab.sections.map((section) => ({
            heading: section.heading,
            body: (section.paragraphs ?? []).join(' '),
          })),
        ),
      },
    ]) {
      const text = fullText(doc)
      const sentences = text.match(/[^.!?]*\b(?:verif\w*|student status)\b[^.!?]*[.!?]/gi) ?? []
      for (const sentence of sentences) {
        expect(sentence).toMatch(allowed)
        if (/does not verify|never claims?|not verified/i.test(sentence)) denials += 1
        if (emailCheck.test(sentence)) emailChecks += 1
      }
    }
    // Both kinds of sentence exist: the email check is described, and the
    // limit (no enrolment or student-status check) is denied in several places.
    expect(denials).toBeGreaterThanOrEqual(2)
    expect(emailChecks).toBeGreaterThanOrEqual(4)
    expect(fullText(PRIVACY)).toContain('getconnected does not verify enrolment or student IDs.')
    expect(fullText(PRIVACY)).toContain('Guests appear with a nickname and a Guest label.')
  })

  it('matches the finalised copy to the actual data flows (P22.02)', () => {
    const privacy = fullText(PRIVACY)
    const terms = fullText(TERMS)
    const guidelines = fullText(GUIDELINES)
    const safety = fullText({ title: SAFETY.title, sections: SAFETY.sections })
    const howItWorks = fullText({
      title: 'How it works',
      sections: HOW_IT_WORKS.flatMap((tab) =>
        tab.sections.map((section) => ({
          heading: section.heading,
          body: [...(section.paragraphs ?? []), ...(section.points ?? [])].join(' '),
        })),
      ),
    })

    // Temporary stranger rooms versus saved friend messages.
    expect(privacy).toContain('Stranger chats are deleted when the room ends')
    expect(privacy).toContain(
      'Friend messages are saved until you or the other person deletes them.',
    )
    // Evidence is optional: only the messages the reporter selects are kept.
    expect(privacy).toContain('only the messages you select are kept as evidence')
    expect(safety).toContain('Only the messages you choose are kept as evidence')
    expect(guidelines).toContain('Only the messages you choose are kept as evidence')
    // Feedback, guest limits, account recovery.
    expect(privacy).toContain('feedback form')
    expect(privacy).toContain(
      'cannot send friend requests, keep friend messages or use profile effects',
    )
    expect(terms).toContain(
      'does not include friend requests, saved friend messages or personalized profile effects',
    )
    expect(privacy).toContain('recovery answer and one-time recovery codes')
    expect(terms).toContain('recovery answer and one-time recovery codes')
    // Configurable age minimum, separate age pools, guests in the adult pool.
    expect(terms).toContain('at least 16 to register')
    expect(terms).toContain('configurable')
    expect(terms).toContain('members under 18 are matched only with other under-18 members')
    expect(privacy).toContain('members under 18 in their own matching pool')
    expect(privacy).toContain('intended for adults (18+)')
    expect(howItWorks).toContain('Guests have no date of birth on file')
    expect(howItWorks).toContain('matched only with other under-18 members')
    // Immediate, confirmed deletion and what stays without a link.
    expect(privacy).toContain('immediate and permanent')
    expect(terms).toContain('re-enter your password and type your full Account ID')
    expect(terms).toContain('stay without a link to the deleted account')
    expect(safety).toContain('deletion takes effect immediately')
    // Retention is described without promising a period the code does not keep.
    expect(privacy).toContain('deleted after their retention period')
    expect(privacy).not.toMatch(/\bforever\b|\bnever deleted\b/i)
    // Appeals are explained wherever penalties are.
    expect(guidelines).toContain('appeal a penalty')
    expect(terms).toContain('review of a penalty')
    // Student-email verification (post-handoff owner feature): what Google
    // verification covers and the two things stored from it are disclosed.
    expect(privacy).toContain('Google student-email verification')
    expect(privacy).toContain(
      'store your university email address and a Google account identifier, never your Google password',
    )
    expect(privacy).toContain('Other members never see your email address.')
    expect(terms).toContain('Each member account is tied to one university email address')
    expect(terms).toContain('verified with Google')
    expect(terms).toContain('not your enrolment or student status')
    expect(howItWorks).toContain('verify your university email with Google')
  })
})

describe('footer explanations', () => {
  it('covers Duo/Squad, matching, profiles and FAQ under How it works', () => {
    expect(HOW_IT_WORKS.map((tab) => tab.label)).toEqual([
      'Duo & Squad',
      'Matching',
      'Profiles',
      'FAQ',
    ])
    expect(HOW_IT_WORKS.map((tab) => tab.id)).toEqual(['rooms', 'matching', 'profiles', 'faq'])
    for (const tab of HOW_IT_WORKS) {
      expect(tab.sections.length).toBeGreaterThan(0)
      for (const section of tab.sections) {
        expect(section.heading.length).toBeGreaterThan(0)
        expect((section.paragraphs?.length ?? 0) + (section.points?.length ?? 0)).toBeGreaterThan(0)
      }
    }
  })

  it('says plainly that Google verification covers a university email, not student status', () => {
    const profiles = HOW_IT_WORKS.find((tab) => tab.id === 'profiles')
    const text = profiles?.sections.flatMap((section) => section.paragraphs ?? []).join(' ') ?? ''
    expect(text).toContain('verify your university email with Google')
    expect(text).toContain('does not verify student status or student IDs')
  })

  it('explains Ludo, Chess and how a game starts under Games', () => {
    expect(GAMES_INFO.map((tab) => tab.label)).toEqual(['Ludo', 'Chess', 'Starting a game'])
    expect(GAMES_INFO.map((tab) => tab.id)).toEqual(['ludo', 'chess', 'starting'])
    const chess = GAMES_INFO.find((tab) => tab.id === 'chess')
    const chessText = chess?.sections.flatMap((section) => section.paragraphs ?? []).join(' ') ?? ''
    expect(chessText).toContain('two-player')
    expect(chessText).toContain('never started in a Squad room')
    const ludo = GAMES_INFO.find((tab) => tab.id === 'ludo')
    const ludoText = ludo?.sections.flatMap((section) => section.paragraphs ?? []).join(' ') ?? ''
    expect(ludoText).toContain('rolled on the server')
  })
})
