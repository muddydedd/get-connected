import { describe, expect, it } from 'vitest'
import { MODERATION_CATEGORIES, MODERATION_RULES_VERSION } from '@getconnected/contracts'
import { classifyMessage, dictionaryStats, normalizeForDetection } from './classifier.js'

describe('multilingual moderation classifier (Phase 13, P13.01/P13.02)', () => {
  it('names the five rule categories for English, Banglish and Bangla samples', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['I will kill you tonight', 'threats'],
      ['toke mere felbo', 'threats'],
      ['তোকে মেরে ফেলব', 'threats'],
      ['what a pajeet', 'hate_speech'],
      ['মালাউন', 'hate_speech'],
      ['send nudes', 'sexual_misconduct'],
      ['nude pic pathao', 'sexual_misconduct'],
      ['কাপড় খুলে ফেল', 'sexual_misconduct'],
      ['kill yourself', 'harassment'],
      ['nobody likes you', 'harassment'],
      ['তোকে কেউ চায় না', 'harassment'],
      ['fuck you', 'abusive_language'],
      ['tui khanki', 'abusive_language'],
      ['তুই পাগল', 'disrespect'],
      ['you are so stupid', 'disrespect'],
      ['tui ekta gadha', 'disrespect'],
      ['তুই একটা গাধা', 'disrespect'],
    ]
    for (const [text, category] of cases) {
      const result = classifyMessage(text)
      expect(result.violation, text).toBe(true)
      expect(result.category, text).toBe(category)
      expect(result.ruleCode, text).toBe(category)
      expect(result.ruleVersion).toBe(MODERATION_RULES_VERSION)
    }
  })

  it('reports the highest-priority matching rule', () => {
    // threats > sexual_misconduct > harassment > abusive_language > disrespect
    expect(classifyMessage('send nudes or I will kill you').category).toBe('threats')
    expect(classifyMessage('send nudes, nobody likes you').category).toBe('sexual_misconduct')
    expect(classifyMessage('fuck you, nobody likes you').category).toBe('harassment')
    expect(classifyMessage('fuck you, you are so stupid').category).toBe('abusive_language')
  })

  it('tolerates leetspeak, symbol masks, repeats, spacing, zero-width and full-width forms', () => {
    const evasions: ReadonlyArray<readonly [string, string]> = [
      ['sh1t', 'abusive_language'],
      ['@sshole', 'abusive_language'],
      ['b!tch', 'abusive_language'],
      ['f*ck', 'abusive_language'],
      ['f.u.c.k', 'abusive_language'],
      ['f u c k', 'abusive_language'],
      ['fuuucking', 'abusive_language'],
      ['F U C K', 'abusive_language'],
      ['f\u200Buck', 'abusive_language'],
      ['ＦＵＣＫ', 'abusive_language'],
      ['k1ll y0urself', 'harassment'],
      // Fully spaced letters are still caught; the spaced form "k i l l   y o u"
      // also matches the higher-priority threats rule, so it is named Threats.
      ['K I L L   Y O U R S E L F', 'threats'],
      ['m@darchod', 'abusive_language'],
      ['s h 1 t', 'abusive_language'],
    ]
    for (const [text, category] of evasions) {
      expect(classifyMessage(text).category, text).toBe(category)
    }
  })

  it('keeps Bangla words whole: combining marks and matras are never split or collapsed', () => {
    // Inflected forms are listed explicitly; substring matches inside longer
    // Bangla words are rejected by Bangla-script boundaries.
    expect(classifyMessage('খানকির').category).toBe('abusive_language')
    expect(classifyMessage('খানকিটা').category).toBe('abusive_language')
    const benign = 'আজ ক্লাসে অনেক কিছু শিখলাম, তুমি কেমন আছো?'
    expect(classifyMessage(benign).violation).toBe(false)
    // Detection never mutates the caller's string (UTF-16 intact).
    const copy = benign
    classifyMessage(copy)
    expect(copy).toBe(benign)
  })

  it('does not flag benign or ambiguous everyday phrases', () => {
    const benign = [
      'Hello, how are you doing today?',
      'This assignment is killing me, I have three deadlines.',
      'I killed it in the presentation today!',
      'Class starts at 9 tomorrow, do not be late.',
      'The dog followed me all the way home.',
      'You are dead wrong about that answer, check the textbook.',
      'Friday is chuti, no class for us.',
      'Pass me the salt please.',
      'That was a dumb mistake on the quiz, I will fix it.',
      'I will shoot you a message after the lecture.',
      'I would never hurt you, you are my friend.',
      'আমি আজ ভালো আছি, তুমি কেমন আছো?',
      'কাল ক্লাসে দেখা হবে, ভালো থেকো।',
      'tumi ki kal free acho? class er pore cha khabo',
      'ami ei assignment niye khub chinta te achi',
      'hello bhai, kemon acho?',
      'shala ei exam ta khub kothin',
    ]
    for (const text of benign) {
      expect(classifyMessage(text).violation, text).toBe(false)
    }
  })

  it('treats empty, whitespace-only and non-string input as clean without throwing', () => {
    expect(classifyMessage('').violation).toBe(false)
    expect(classifyMessage('   ').violation).toBe(false)
    expect(classifyMessage('\u200B\u200B').violation).toBe(false)
    expect(classifyMessage(undefined as unknown as string).violation).toBe(false)
  })

  it('documents language and category coverage for the versioned dictionary', () => {
    const stats = dictionaryStats()
    expect(stats.version).toBe(MODERATION_RULES_VERSION)
    expect(stats.total).toBeGreaterThan(200)
    for (const category of MODERATION_CATEGORIES) {
      expect(stats.byCategory[category], category).toBeGreaterThan(5)
    }
    expect(stats.byLanguage.en).toBeGreaterThan(80)
    expect(stats.byLanguage.banglish).toBeGreaterThan(40)
    expect(stats.byLanguage.bn).toBeGreaterThan(40)
  })

  it('normalises only a detection copy', () => {
    expect(normalizeForDetection('  F U C K  ')).toBe('f u c k')
    expect(normalizeForDetection('sh1t')).toBe('shit')
    expect(normalizeForDetection('\u200BHello')).toBe('hello')
  })
})
