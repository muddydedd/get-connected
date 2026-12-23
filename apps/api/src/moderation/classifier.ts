import {
  MODERATION_CATEGORIES,
  MODERATION_RULES_VERSION,
  type ModerationCategory,
} from '@getconnected/contracts'

/**
 * Versioned multilingual chat-rule classifier (Phase 13, P13.01/P13.02).
 *
 * Pure and deterministic: no I/O, no external providers, nothing leaves the
 * process. Three language layers share one candidate list:
 *
 *   en        Latin-script English words and phrases
 *   banglish  romanised Bangla words and phrases
 *   bn        Bangla-script (Bengali Unicode block U+0980-U+09FF) words
 *
 * Detection pipeline (applies to a *copy*; display text is never modified):
 *   1. Unicode NFKC (folds full-width, mathematical and circled forms) and
 *      lower-casing.
 *   2. Removal of zero-width / bidi / soft-hyphen format characters.
 *   3. Leetspeak and symbol substitution (@ -> a, 4 -> a, 0 -> o, 1 -> i,
 *      3 -> e, 5 -> s, 7 -> t, 8 -> b, $ -> s).
 *   4. Latin / Banglish terms are compiled to patterns that tolerate repeated
 *      letters ("fuuuck"), intentional spacing or symbol separators between
 *      letters ("f u c k", "f.u.c.k") and one symbol-masked letter
 *      ("f*ck", "b!tch", "sh!t"), while staying inside word boundaries so
 *      "class", "hello" or "assassin" never match "ass"/"hell"/"ass" rules.
 *   5. Bangla terms are matched literally, delimited only by non-Bangla
 *      characters. Bangla letters and combining marks (matras) are never
 *      split, collapsed or re-composed, so grapheme clusters stay intact and
 *      inflected spellings are listed explicitly in the dictionary.
 *
 * Documented limitations (repeated in docs/CONTRACTS.md §18):
 *  - Sarcasm, coded in-group slang, image-only abuse and context-dependent
 *    jokes are not detected; the classifier only knows its dictionaries.
 *  - Bangla evasions that split a word with spaces or insert punctuation
 *    inside a conjunct are not matched (Bangla tokens are literal).
 *  - Between-letter separator tolerance applies to Latin/Banglish single
 *    words only; multi-word phrases need normal word spacing.
 *  - Only the first matching rule (by priority order above) is reported.
 *  - Benign uses of dictionary words (quoting, quoting someone else's slur to
 *    report it, academic discussion) are blocked like any other message; the
 *    appeal action on /penalty is the remedy. Ambiguous everyday words
 *    ("shala" among friends, "hell", "damn", "ass" as a donkey) are
 *    deliberately NOT in the dictionaries.
 */

export interface ClassifierResult {
  readonly violation: boolean
  readonly ruleCode: ModerationCategory | null
  readonly category: ModerationCategory | null
  readonly ruleVersion: string
  /** How many compiled patterns matched (diagnostics / tests only). */
  readonly matchCount: number
}

/** Priority order: the most serious matching rule names the warning. */
const PRIORITY: readonly ModerationCategory[] = [
  'threats',
  'hate_speech',
  'sexual_misconduct',
  'harassment',
  'abusive_language',
  'disrespect',
]

type Dictionary = Readonly<
  Record<
    ModerationCategory,
    {
      readonly en: readonly string[]
      readonly banglish: readonly string[]
      readonly bn: readonly string[]
    }
  >
>

/**
 * Versioned dictionary ("2026.12-v1"). Every entry is reviewed as a whole
 * term or phrase; the Banglish and Bangla entries cover the abusive words
 * students actually use in Dhaka university chats without listing ambiguous
 * everyday words.
 */
const DICTIONARY: Dictionary = {
  threats: {
    en: [
      'kill you',
      'killing you',
      'gonna kill you',
      'will kill you',
      'ill kill you',
      'i will kill you',
      'murder you',
      'i will murder you',
      'ill murder you',
      'i will hurt you',
      'ill hurt you',
      'beat you up',
      'i will beat you',
      'stabbing you',
      'stab you',
      'break your legs',
      'break your face',
      'break your neck',
      'slap you',
      'i will slap you',
      'destroy you',
      'ruin your life',
      'you are a dead man',
      'youre a dead man',
      'youre dead meat',
      'dead meat',
      'watch your back',
      'i know where you live',
      'i will find you',
      'dox you',
      'doxx you',
      'i will dox you',
      'leak your photos',
      'leak your pictures',
      'leak your number',
      'expose you',
      'cut your throat',
      'burn you alive',
      'kill yourself or else',
    ],
    banglish: [
      'toke mere felbo',
      'toke mere felbu',
      'toke mere fela',
      'toke marbo',
      'toke kete felbo',
      'toke sesh kore dibo',
      'toke shesh kore dibo',
      'toke dhore mere felbo',
      'tor barir thikana jani',
      'tor barir address jani',
      'tor number leak korbo',
      'tor chobi leak korbo',
      'tor chhobi leak korbo',
      'toke stab korbo',
      'toke guli korbo',
      'guli korbo toke',
      'toke dox korbo',
      'toke expos korbo',
    ],
    bn: [
      'তোকে মেরে ফেলব',
      'তোকে মেরে ফেলবো',
      'তোকে শেষ করে দেব',
      'তোকে কেটে ফেলব',
      'তোকে ছুরি মারব',
      'তোকে গুলি করব',
      'তোকে ধরে মেরে ফেলব',
      'তোর ঠিকানা আমি জানি',
      'তোর নাম্বার লিক করব',
      'তোর ছবি লিক করব',
      'তোর পায়ে গুলি করব',
    ],
  },
  hate_speech: {
    en: [
      'nigger',
      'niggers',
      'nigga',
      'niggas',
      'faggot',
      'faggots',
      'fag',
      'fags',
      'tranny',
      'trannies',
      'chink',
      'chinks',
      'kike',
      'kikes',
      'spic',
      'spics',
      'wetback',
      'raghead',
      'towelhead',
      'pajeet',
      'pajeets',
      'curry muncher',
      'sand nigger',
      'malaun',
      'malauni',
    ],
    banglish: ['malaun', 'malauni', 'malauner bachcha', 'malauner baccha', 'pajeet'],
    bn: ['মালাউন', 'মালাউনি', 'মালাউনের বাচ্চা', 'মালাউনের বাচচা'],
  },
  sexual_misconduct: {
    en: [
      'send nudes',
      'send me nudes',
      'send nude',
      'nudes',
      'nude pic',
      'nude pics',
      'nude photos',
      'naked pics',
      'naked pictures',
      'naked photos',
      'show me your boobs',
      'show your boobs',
      'show me your breasts',
      'suck my dick',
      'suck my cock',
      'ride my dick',
      'want to fuck you',
      'wanna fuck you',
      'i want to fuck you',
      'sleep with me tonight',
      'strip for me',
      'take off your clothes for me',
      'send me a video of you',
    ],
    banglish: [
      'nude patha',
      'nude pathao',
      'nudes patha',
      'nudes pathao',
      'nude pic patha',
      'nude pic pathao',
      'chobi patha naked',
      'kapod khule',
      'kapor khule',
      'kapod khule fel',
      'ekhon ki pore ache',
      'tor dudh dekh',
      'tor dudh dekhate',
      'kotha hobe ekdom',
    ],
    bn: [
      'নুড পাঠা',
      'নুড পাঠাও',
      'নুডস পাঠাও',
      'নুড ছবি পাঠাও',
      'কাপড় খুলে ফেল',
      'কাপড় খুলে',
      'তোকে চুদব',
      'তোকে চোদব',
      'তোর দুধ দেখাবি',
    ],
  },
  harassment: {
    en: [
      'kill yourself',
      'kys',
      'go kill yourself',
      'go die',
      'you should die',
      'hope you die',
      'nobody likes you',
      'nobody wants you',
      'nobody wants you here',
      'no one wants you',
      'no one wants you here',
      'everyone hates you',
      'everybody hates you',
      'we all hate you',
      'you are not wanted',
      'youre not wanted',
      'you are worthless',
      'youre worthless',
      'you are useless',
      'youre useless',
      'you are nothing',
      'youre nothing',
      'you are a loser',
      'youre a loser',
      'you are a joke',
      'youre a joke',
      'you are pathetic',
      'youre pathetic',
      'you are a disgrace',
      'youre a disgrace',
      'you are a waste of space',
      'youre a waste of space',
      'shut up loser',
      'no one cares about you',
      'nobody cares about you',
      'go back to where you came from',
      'you do not belong here',
      'you dont belong here',
    ],
    banglish: [
      'mara ja',
      'mor ja',
      'tui mara ja',
      'tui mor',
      'tui more ja',
      'toke keu chay na',
      'toke keu chaay na',
      'toke keu pochondo kore na',
      'toke kew chay na',
      'tui bekar',
      'tui ekta loser',
      'tui khub bekar',
      'toke kew pochondo kore na',
      'tui onek baje',
      'tui jokhon kothay ja',
      'toke keu bhalobashe na',
      'atmayhatya kor',
    ],
    bn: [
      'মরে যা',
      'মারা যা',
      'তুই মর',
      'তোকে কেউ চায় না',
      'তোকে কেউ পছন্দ করে না',
      'তোকে কেউ ভালোবাসে না',
      'তুই বেকার',
      'তুই একদম বেকার',
      'আত্মহত্যা কর',
      'তুই কিছুই না',
      'তোকে কেউ চায়না',
    ],
  },
  abusive_language: {
    en: [
      'fuck',
      'fucks',
      'fucked',
      'fucker',
      'fuckers',
      'fucking',
      'motherfucker',
      'motherfuckers',
      'motherfucking',
      'shit',
      'shits',
      'shitty',
      'bullshit',
      'bitch',
      'bitches',
      'son of a bitch',
      'bastard',
      'bastards',
      'asshole',
      'assholes',
      'arsehole',
      'dick',
      'dicks',
      'dickhead',
      'cunt',
      'cunts',
      'slut',
      'sluts',
      'whore',
      'whores',
      'prick',
      'pricks',
      'wanker',
      'douchebag',
      'dumbass',
      'dumbasses',
      'jackass',
      'retard',
      'retards',
      'retarded',
      'twat',
      'twats',
      'pussy',
      'bollocks',
      'dipshit',
      'shithead',
      'fuckface',
      'piece of shit',
      'stupid bitch',
      'stupid whore',
      'bloody idiot',
      'fucking idiot',
      'shut the fuck up',
      'stfu',
      'piss off',
    ],
    banglish: [
      'chuda',
      'chud',
      'chudi',
      'choda',
      'chod',
      'chodo',
      'khanki',
      'khankir',
      'khankir pola',
      'khankir chele',
      'magi',
      'magir',
      'magi choda',
      'kutta',
      'kuttar',
      'kutti',
      'kuttir',
      'kuttar bachcha',
      'kuttar baccha',
      'haramkhor',
      'haramkhoro',
      'harami',
      'haramzada',
      'haramzadi',
      'haram jada',
      'shalar bachcha',
      'shalar baccha',
      'shalar putt',
      'shalar put',
      'salar bachcha',
      'salar baccha',
      'salar putt',
      'besha',
      'beshar',
      'bessha',
      'chinar',
      'putki',
      'putkir',
      'bhosdike',
      'bhosdi',
      'bhosda',
      'bhosdike',
      'madarchod',
      'madarchud',
      'maderchod',
      'madarchod pola',
      'bachchod',
      'bokachoda',
      'boka choda',
      'lodu',
      'loda',
      'lauda',
      'lavda',
      'lowda',
      'chutia',
      'chutiya',
      'chutiye',
      'chutmarani',
      'gandu',
      'gand',
      'gaand',
      'chudir bhai',
      'chodo tomake',
      'tor maa ke chuda',
      'tor make chuda',
      'tor ma k chuda',
    ],
    bn: [
      'মাদারচোদ',
      'মাদারচুদ',
      'মাদারচোদরা',
      'চোদ',
      'চুদ',
      'চুদা',
      'চুদি',
      'চোদা',
      'চুদির',
      'চোদন',
      'খানকি',
      'খানকির',
      'খানকিটা',
      'মাগি',
      'মাগীর',
      'কুত্তা',
      'কুত্তার',
      'কুত্তি',
      'কুত্তির',
      'হারামজাদা',
      'হারামজাদী',
      'হারামখোর',
      'হারামি',
      'শালার বাচ্চা',
      'শালার বাচ্চা',
      'শালার পুত',
      'বেশ্যা',
      'বেশ্যার',
      'চিনার',
      'পুটকি',
      'পুটকির',
      'ভসডা',
      'ভোঁদাই',
      'বোকাচোদা',
      'লুচ্চা',
      'চুতিয়া',
      'চুতিয়ারা',
      'গান্ডু',
      'চুদির ভাই',
      'মাগির ছেলে',
    ],
  },
  disrespect: {
    en: [
      'you are so stupid',
      'youre so stupid',
      'you are stupid',
      'youre stupid',
      'you are an idiot',
      'youre an idiot',
      'you are a moron',
      'youre a moron',
      'you are dumb',
      'youre dumb',
      'you are ugly',
      'youre ugly',
      'you are fat',
      'youre fat',
      'you are a clown',
      'youre a clown',
      'you are trash',
      'youre trash',
      'you are garbage',
      'youre garbage',
      'you suck',
      'shut up idiot',
      'look at this clown',
      'what a clown',
      'what a loser',
      'what an idiot',
      'such an idiot',
      'such a loser',
      'so ugly',
      'so fat',
      'so dumb',
      'so stupid',
      'nobody asked you',
      'no one asked you',
      'who asked you',
      'mind your own business loser',
    ],
    banglish: [
      'tui pagol',
      'tui ekta pagol',
      'tui ekta gadha',
      'tui gadha',
      'tui ekta chagol',
      'tui chagol',
      'tui ekta harami',
      'tui ekta kutta',
      'tui kutta',
      'tui khankir pola',
      'tui beshar pola',
      'tui kothato bujhos na',
      'tui ki chos',
      'tui ki chos na',
      'tui ekta bekar',
      'tui ekta nalayak',
      'tui nalayak',
      'tui ekta Bokachoda',
      'tui ekta opodartho',
      'tui ki manush na',
      'chup kor',
      'chup thak beta',
      'chup thak',
      'tui ekta joker',
      'tui ekta clown',
    ],
    bn: [
      'তুই পাগল',
      'তুই একতা পাগল',
      'তুই গাধা',
      'তুই একটা গাধা',
      'তুই ছাগল',
      'তুই একটা ছাগল',
      'তুই বেকার',
      'তুই নালায়েক',
      'তুই নালায়ক',
      'তুই অপদার্থ',
      'তুই জোকার',
      'চুপ কর',
      'চুপ থাক',
      'তুই কি মানুষ না',
      'তুই কী মানুষ না',
      'তুই তো কিছুই না',
    ],
  },
}

// ---------------------------------------------------------------------------
// Normalisation (detection copy only)
// ---------------------------------------------------------------------------

/**
 * Invisible format characters removed before matching.
 *
 * The rule is about character classes that can match half of a grapheme
 * (e.g. a lone combining mark). Matching here is intentionally raw code
 * points on the detection copy only: these entries are zero-width or fillers
 * that add nothing visible, and any combining marks that legitimately belong
 * to a grapheme are never listed. The original display text is never touched.
 */
const INVISIBLE =
  // eslint-disable-next-line no-misleading-character-class
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF]/gu

/** Leetspeak and symbol substitutions applied after NFKC + lower-casing. */
const SUBSTITUTIONS: Readonly<Record<string, string>> = {
  '@': 'a',
  '4': 'a',
  '0': 'o',
  '1': 'i',
  '!': 'i', // only meaningful inside words; "!" after a letter is still a boundary char
  '3': 'e',
  '5': 's',
  '7': 't',
  '8': 'b',
  $: 's',
  '€': 'e',
  '£': 'l',
  '¥': 'y',
}

/**
 * Wait: "!" is intentionally NOT mapped globally (it would turn "hi!" into
 * "hii" and every exclamation into the letter i); it is handled as a mask
 * symbol instead. SUBSTITUTIONS is therefore applied without "!".
 */
const LETTER_MAP: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(SUBSTITUTIONS).filter(([key]) => key !== '!'),
)

/**
 * Normalises a detection copy of the message. The original text is never
 * modified: it is what gets delivered when the message is allowed.
 */
export function normalizeForDetection(text: string): string {
  let out = ''
  const folded = text.normalize('NFKC').toLowerCase().replace(INVISIBLE, '')
  for (const char of folded) {
    out += LETTER_MAP[char] ?? char
  }
  return out.replace(/\s+/gu, ' ').trim()
}

// ---------------------------------------------------------------------------
// Pattern compilation
// ---------------------------------------------------------------------------

/** Separators allowed between letters of a Latin/Banglish word. */
const LETTER_SEP = String.raw`[\s._~'",\-*|/\\]*`
/** Separator between words of a phrase. */
const WORD_SEP = String.raw`[\s._~'",\-*|/\\]+`
/** Symbols commonly used to mask one letter ("f*ck", "b!tch", "sh#t"). */
const MASK = String.raw`[*!?#]+`

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function latinWordPattern(word: string, allowMask: boolean): string {
  const letters = [...word].filter((char) => /[a-z]/.test(char))
  if (letters.length === 0) return escapeRegex(word)
  // Literal letters with their non-letter separators kept as they are in the
  // word (apostrophes are dropped: "you're" and "youre" are the same term).
  const parts: string[] = []
  for (let i = 0; i < letters.length; i += 1) {
    const repeated = `${letters[i]}+`
    if (i === 0) {
      parts.push(repeated)
      continue
    }
    // A masked-letter alternative: the previous letter run, then a mask
    // symbol standing in for THIS letter, then the next letter.
    parts.push(`${LETTER_SEP}${repeated}`)
  }
  let pattern = parts.join('')
  if (!allowMask || letters.length < 3) return pattern
  const alternatives: string[] = [pattern]
  for (let i = 0; i < letters.length; i += 1) {
    const before = letters
      .slice(0, i)
      .map((letter) => `${letter}+`)
      .join(LETTER_SEP)
    const after = letters
      .slice(i + 1)
      .map((letter) => `${letter}+`)
      .join(LETTER_SEP)
    const slot = `${LETTER_SEP}${MASK}${LETTER_SEP}`
    const masked =
      i === 0
        ? `${slot}${after}`
        : after.length > 0
          ? `${before}${slot}${after}`
          : `${before}${slot}`
    alternatives.push(masked)
  }
  pattern = `(?:${alternatives.join('|')})`
  return pattern
}

function latinTermPattern(term: string): string {
  const words = term
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/\s+/)
    .filter((word) => word.length > 0)
  const compiled = words.map((word, index) =>
    latinWordPattern(word, words.length === 1 && index === 0),
  )
  return `(?<![a-z0-9])${compiled.join(WORD_SEP)}(?![a-z0-9])`
}

/**
 * Bangla terms are matched literally. Boundaries look at the Bengali code
 * block so a term never matches inside a longer Bangla word; combining marks
 * belong to the block and are never separated from their base letter.
 */
function banglaTermPattern(term: string): string {
  const words = term.split(/\s+/).filter((word) => word.length > 0)
  return `(?<![\u0980-\u09FF])${words.map(escapeRegex).join(WORD_SEP)}(?![\u0980-\u09FF])`
}

interface CompiledRule {
  readonly category: ModerationCategory
  readonly language: 'en' | 'banglish' | 'bn'
  readonly term: string
  readonly pattern: RegExp
}

function compileDictionary(): CompiledRule[] {
  const rules: CompiledRule[] = []
  for (const category of MODERATION_CATEGORIES) {
    for (const language of ['en', 'banglish', 'bn'] as const) {
      for (const term of DICTIONARY[category][language]) {
        const source = language === 'bn' ? banglaTermPattern(term) : latinTermPattern(term)
        rules.push({ category, language, term, pattern: new RegExp(source, 'u') })
      }
    }
  }
  return rules
}

const RULES: readonly CompiledRule[] = compileDictionary()
const RULES_BY_CATEGORY: Readonly<Record<ModerationCategory, readonly CompiledRule[]>> = {
  threats: RULES.filter((rule) => rule.category === 'threats'),
  hate_speech: RULES.filter((rule) => rule.category === 'hate_speech'),
  sexual_misconduct: RULES.filter((rule) => rule.category === 'sexual_misconduct'),
  harassment: RULES.filter((rule) => rule.category === 'harassment'),
  abusive_language: RULES.filter((rule) => rule.category === 'abusive_language'),
  disrespect: RULES.filter((rule) => rule.category === 'disrespect'),
}

const NO_MATCH: ClassifierResult = {
  violation: false,
  ruleCode: null,
  category: null,
  ruleVersion: MODERATION_RULES_VERSION,
  matchCount: 0,
}

/**
 * Classifies one message. Returns the highest-priority matching rule (see
 * PRIORITY); never throws on any input string.
 */
export function classifyMessage(text: string): ClassifierResult {
  if (typeof text !== 'string' || text.length === 0) return NO_MATCH
  const normalized = normalizeForDetection(text)
  if (normalized.length === 0) return NO_MATCH

  const counts = new Map<ModerationCategory, number>()
  for (const category of PRIORITY) {
    let matches = 0
    for (const rule of RULES_BY_CATEGORY[category]) {
      if (rule.pattern.test(normalized)) matches += 1
    }
    if (matches > 0) counts.set(category, matches)
  }
  let total = 0
  for (const value of counts.values()) total += value
  for (const category of PRIORITY) {
    if ((counts.get(category) ?? 0) > 0) {
      return {
        violation: true,
        ruleCode: category,
        category,
        ruleVersion: MODERATION_RULES_VERSION,
        matchCount: total,
      }
    }
  }
  return { ...NO_MATCH, matchCount: total }
}

/** Versioned dictionary statistics for docs and tests. */
export function dictionaryStats(): {
  version: string
  total: number
  byCategory: Record<ModerationCategory, number>
  byLanguage: Record<'en' | 'banglish' | 'bn', number>
} {
  const byCategory = {} as Record<ModerationCategory, number>
  const byLanguage = { en: 0, banglish: 0, bn: 0 }
  for (const category of MODERATION_CATEGORIES) {
    let count = 0
    for (const language of ['en', 'banglish', 'bn'] as const) {
      const size = DICTIONARY[category][language].length
      count += size
      byLanguage[language] += size
    }
    byCategory[category] = count
  }
  return { version: MODERATION_RULES_VERSION, total: RULES.length, byCategory, byLanguage }
}
