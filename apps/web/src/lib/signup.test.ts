import { describe, expect, it } from 'vitest'
import { HOBBY_LIMIT, RECOVERY_CODE_COUNT, type RegisterResponse } from '@getconnected/contracts'
import {
  RECOVERY_FILE_NAME,
  VERIFICATION_MISMATCH_MESSAGE,
  VERIFICATION_REQUIRED_MESSAGE,
  addHobbies,
  ageLine,
  emptySignupDraft,
  evaluateDateOfBirth,
  formatDateOfBirth,
  formatRecoveryCodesFile,
  mapServerIssues,
  parseDateOfBirthText,
  removeHobby,
  splitPastedHobbies,
  toRegisterRequest,
  validateCustomMajor,
  validateNickname,
  validateStep1,
  validateStep2,
  validateStep3,
  validateStep5,
  type SignupUniversityChoice,
} from './signup'

const NOW = new Date('2026-08-14T06:00:00.000Z')

describe('date of birth text parsing (P06.02)', () => {
  it('accepts the day-first forms written in Bangladesh plus ISO and US forms', () => {
    expect(parseDateOfBirthText('14 August 2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('14 Aug 2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('14 Aug. 2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('14/08/2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('14-08-2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('14.08.2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('August 14, 2003')).toBe('2003-08-14')
    expect(parseDateOfBirthText('Sept 5, 2003')).toBe('2003-09-05')
    expect(parseDateOfBirthText('2003-08-14')).toBe('2003-08-14')
    expect(parseDateOfBirthText('  14   August   2003  ')).toBe('2003-08-14')
    expect(parseDateOfBirthText('１４/０８/２００３')).toBe('2003-08-14') // full-width digits
  })

  it('handles leap days and rejects dates that do not exist', () => {
    expect(parseDateOfBirthText('29 February 2004')).toBe('2004-02-29')
    expect(parseDateOfBirthText('29/02/2000')).toBe('2000-02-29')
    expect(parseDateOfBirthText('29 February 2003')).toBeNull() // not a leap year
    expect(parseDateOfBirthText('29/02/1900')).toBeNull() // century, not leap
    expect(parseDateOfBirthText('31 April 2003')).toBeNull()
    expect(parseDateOfBirthText('31/04/2003')).toBeNull()
    expect(parseDateOfBirthText('00/08/2003')).toBeNull()
    expect(parseDateOfBirthText('14/13/2003')).toBeNull()
    expect(parseDateOfBirthText('2003-13-01')).toBeNull()
  })

  it('rejects nonsense and empty text', () => {
    expect(parseDateOfBirthText('')).toBeNull()
    expect(parseDateOfBirthText('   ')).toBeNull()
    expect(parseDateOfBirthText('yesterday')).toBeNull()
    expect(parseDateOfBirthText('14 Foo 2003')).toBeNull()
    expect(parseDateOfBirthText('14 August 03')).toBeNull()
    expect(parseDateOfBirthText('14 August 2003 extra')).toBeNull()
  })

  it('formats a canonical date the way the field shows it', () => {
    expect(formatDateOfBirth('2003-08-14')).toBe('14 August 2003')
    expect(formatDateOfBirth('2004-02-29')).toBe('29 February 2004')
    expect(formatDateOfBirth('not-a-date')).toBe('not-a-date')
  })
})

describe('date of birth evaluation and age recalculation (P06.02)', () => {
  it('shows the format hint while empty and the live age once valid', () => {
    const empty = evaluateDateOfBirth('', NOW)
    expect(empty.iso).toBeNull()
    expect(empty.error).toBeNull()
    expect(empty.hint).toContain('DD Month YYYY')

    const valid = evaluateDateOfBirth('14 August 2003', NOW)
    expect(valid.iso).toBe('2003-08-14')
    expect(valid.error).toBeNull()
    expect(valid.hint).toBe('Your age \u00B7 23 years')
    expect(ageLine(1)).toBe('Your age \u00B7 1 year')
  })

  it('reports impossible dates inline', () => {
    const state = evaluateDateOfBirth('29 February 2003', NOW)
    expect(state.iso).toBeNull()
    expect(state.error).toBe('Enter a real date of birth, like 14 August 2003.')
  })

  it('recalculates the age when the calendar day changes (Dhaka midnight)', () => {
    const before = evaluateDateOfBirth('14 August 2010', new Date('2026-08-13T17:59:00.000Z'))
    const after = evaluateDateOfBirth('14 August 2010', new Date('2026-08-13T18:00:00.000Z'))
    expect(before.iso).toBe('2010-08-14')
    expect(before.error).toBe('You must be at least 16 years old to create an account.')
    expect(before.hint).toBe('')
    expect(after.error).toBeNull()
    expect(after.hint).toBe('Your age \u00B7 16 years')
  })

  it('reaches a 29 February birthday on 1 March in non-leap years', () => {
    // A 29 February 2008 birthday reaches 18 on 1 March 2026, not 28 February.
    const feb28 = evaluateDateOfBirth('29 February 2008', new Date('2026-02-28T06:00:00.000Z'), 18)
    const mar1 = evaluateDateOfBirth('29 February 2008', new Date('2026-03-01T06:00:00.000Z'), 18)
    expect(feb28.error).toBe('You must be at least 18 years old to create an account.')
    expect(mar1.error).toBeNull()
    expect(mar1.hint).toBe('Your age \u00B7 18 years')
    // At the default minimum of 16 the same birthday is already eligible.
    expect(evaluateDateOfBirth('29 February 2008', new Date('2026-02-28T06:00:00.000Z')).hint).toBe(
      'Your age \u00B7 17 years',
    )
  })

  it('honours a configured minimum age and the 120-year plausibility limit', () => {
    const eighteen = evaluateDateOfBirth('15 August 2008', NOW, 18)
    expect(eighteen.error).toBe('You must be at least 18 years old to create an account.')
    expect(evaluateDateOfBirth('15 August 2008', NOW, 16).error).toBeNull()

    const future = evaluateDateOfBirth('15 August 2026', NOW)
    expect(future.error).toBe('Date of birth cannot be in the future.')
    const ancient = evaluateDateOfBirth('1 January 1900', NOW)
    expect(ancient.error).toMatch(/valid date of birth/i)
  })
})

describe('step validation (P06.01, P06.04)', () => {
  it('validates nickname, password and confirmation on step 1', () => {
    expect(validateNickname('')).toBe('Enter a nickname or name.')
    expect(validateNickname('Muddy#4Y22')).toBe('Name must not contain #')
    expect(validateNickname('A')).toBe('Nickname must be at least 2 characters')
    expect(validateNickname('Muddy')).toBeNull()
    expect(validateNickname('মুদ্দি')).toBeNull()

    expect(
      validateStep1({ nickname: 'Muddy', password: 'MuddyPass1', confirmPassword: 'MuddyPass1' }),
    ).toEqual({})
    expect(
      validateStep1({ nickname: 'Muddy', password: 'MuddyPass1', confirmPassword: 'MuddyPass2' }),
    ).toEqual({ confirmPassword: 'Passwords do not match.' })
    const wrong = validateStep1({
      nickname: 'M',
      password: 'short',
      confirmPassword: 'different',
    })
    expect(Object.keys(wrong).sort()).toEqual(['confirmPassword', 'nickname', 'password'])
    expect(
      validateStep1({ nickname: 'Muddy', password: 'MuddyPass1', confirmPassword: '' }),
    ).toEqual({ confirmPassword: 'Re-enter your password.' })
  })

  it('validates gender and date of birth on step 2', () => {
    expect(validateStep2({ gender: null, dobInput: '' }, NOW)).toEqual({
      gender: 'Choose Male or Female.',
      dateOfBirth: 'Enter your date of birth.',
    })
    expect(validateStep2({ gender: 'MALE', dobInput: '14 August 2003' }, NOW)).toEqual({})
    expect(validateStep2({ gender: 'FEMALE', dobInput: '14 August 2015' }, NOW)).toEqual({
      dateOfBirth: 'You must be at least 16 years old to create an account.',
    })
  })

  it('validates university and major on step 3, including custom majors', () => {
    expect(validateStep3({ university: null, major: null, majorQuery: '' })).toEqual({
      university: 'Choose your university.',
      major: 'Choose a department or major.',
    })
    expect(validateCustomMajor('  Software   Engineering  ')).toEqual({
      ok: true,
      name: 'Software Engineering',
    })
    expect(validateCustomMajor('রোবোটিক্স')).toEqual({ ok: true, name: 'রোবোটিক্স' })
    expect(validateCustomMajor('a')).toMatchObject({ ok: false })
    expect(validateCustomMajor('Bad#Major')).toMatchObject({ ok: false })
  })

  it('requires a Google-verified student email for the chosen university on step 3', () => {
    const nsu: SignupUniversityChoice = {
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
      label: 'North South University (NSU)',
    }
    const major = {
      kind: 'catalog' as const,
      slug: 'cse',
      name: 'Computer Science and Engineering',
    }
    const verification = {
      ticket: 'ticket-value-for-tests-1234567890',
      email: 'student@northsouth.edu',
      universitySlug: 'north-south-university',
      expiresAt: '2099-01-01T00:00:00.000Z',
    }
    // Verification is mandatory once a university is chosen.
    expect(validateStep3({ university: nsu, major, majorQuery: '', verification: null })).toEqual({
      verification: VERIFICATION_REQUIRED_MESSAGE,
    })
    expect(validateStep3({ university: nsu, major, majorQuery: '' })).toEqual({
      verification: VERIFICATION_REQUIRED_MESSAGE,
    })
    expect(validateStep3({ university: nsu, major, majorQuery: '', verification })).toEqual({})
    // A ticket issued for another university is refused.
    expect(
      validateStep3({
        university: nsu,
        major,
        majorQuery: '',
        verification: { ...verification, universitySlug: 'brac-university' },
      }),
    ).toEqual({ verification: VERIFICATION_MISMATCH_MESSAGE })
    // Without a university only the university error is shown.
    expect(validateStep3({ university: null, major, majorQuery: '' })).toEqual({
      university: 'Choose your university.',
    })
  })

  it('requires a recovery answer and accepted terms on step 5', () => {
    expect(validateStep5({ recoveryAnswer: '  ', acceptedTerms: false })).toEqual({
      recoveryAnswer: 'Enter your answer.',
      acceptedTerms: 'You must accept the terms and privacy policy.',
    })
    expect(validateStep5({ recoveryAnswer: 'x', acceptedTerms: true })).toEqual({
      recoveryAnswer: 'Enter your answer',
    })
    expect(validateStep5({ recoveryAnswer: 'Biryani', acceptedTerms: true })).toEqual({})
  })
})

describe('hobby hashtags (P06.03)', () => {
  it('splits pasted text on spaces, commas, semicolons and new lines', () => {
    expect(splitPastedHobbies('#Gardening, #Chess\n#রান্না;  #Coding ')).toEqual([
      '#Gardening',
      '#Chess',
      '#রান্না',
      '#Coding',
    ])
    expect(splitPastedHobbies('   ')).toEqual([])
  })

  it('adds hobbies with Unicode-aware duplicate prevention and keeps the first spelling', () => {
    const first = addHobbies([], ['#Gardening', '#Chess'])
    expect(first.added).toBe(2)
    expect(first.error).toBeNull()
    expect(first.hobbies).toEqual([
      { key: 'gardening', tag: '#Gardening' },
      { key: 'chess', tag: '#Chess' },
    ])

    // Same hobby in different case and full-width forms is a duplicate.
    const duplicate = addHobbies(first.hobbies, ['#GARDENING', '#Ｃｈｅｓｓ', '#reading'])
    expect(duplicate.added).toBe(1)
    expect(duplicate.error).toBe('#gardening is already in your hobbies.')
    expect(duplicate.hobbies.map((hobby) => hobby.tag)).toEqual([
      '#Gardening',
      '#Chess',
      '#reading',
    ])

    const bangla = addHobbies([], ['#রান্না', ' রান্না '])
    expect(bangla.added).toBe(1)
    expect(bangla.hobbies).toEqual([{ key: 'রান্না', tag: '#রান্না' }])
  })

  it('reports the first invalid token and skips it while keeping valid ones', () => {
    const result = addHobbies([], ['#has space', '#Coding', 'x'])
    expect(result.added).toBe(1)
    expect(result.error).toBe('A hobby is one word without spaces')
    expect(result.hobbies).toEqual([{ key: 'coding', tag: '#Coding' }])
  })

  it('enforces the hobby limit and removes by key', () => {
    const many = Array.from({ length: HOBBY_LIMIT + 2 }, (_, index) => `#hobby${index}`)
    const result = addHobbies([], many, HOBBY_LIMIT)
    expect(result.hobbies).toHaveLength(HOBBY_LIMIT)
    expect(result.added).toBe(HOBBY_LIMIT)
    expect(result.error).toBe(`Add at most ${HOBBY_LIMIT} hobbies.`)

    const trimmed = removeHobby(result.hobbies, 'hobby3')
    expect(trimmed).toHaveLength(HOBBY_LIMIT - 1)
    expect(trimmed.some((hobby) => hobby.key === 'hobby3')).toBe(false)
  })
})

describe('request assembly and server issue mapping (P06.04)', () => {
  const university: SignupUniversityChoice = {
    slug: 'north-south-university',
    name: 'North South University',
    shortName: 'NSU',
    label: 'North South University (NSU)',
  }

  it('never sends the confirmation or the display date text', () => {
    const draft = {
      ...emptySignupDraft(),
      nickname: 'Muddy',
      password: 'MuddyPass1',
      confirmPassword: 'MuddyPass1',
      gender: 'MALE' as const,
      dobInput: '14 August 2003',
      dobIso: '2003-08-14',
      university,
      major: { kind: 'catalog' as const, slug: 'cse', name: 'Computer Science and Engineering' },
      interests: ['gaming', 'music'],
      hobbies: [{ key: 'gardening', tag: '#Gardening' }],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
    }
    const ticket = 'signed-verification-ticket-value-1234567890'
    const body = toRegisterRequest(draft, {
      gender: 'MALE',
      dateOfBirth: '2003-08-14',
      universitySlug: university.slug,
      major: { kind: 'catalog', slug: 'cse' },
      verificationTicket: ticket,
    })
    expect(body).toEqual({
      nickname: 'Muddy',
      password: 'MuddyPass1',
      gender: 'MALE',
      dateOfBirth: '2003-08-14',
      universitySlug: 'north-south-university',
      major: { kind: 'catalog', slug: 'cse' },
      interests: ['gaming', 'music'],
      hobbies: ['#Gardening'],
      recoveryAnswer: 'Biryani',
      acceptedTerms: true,
      verificationTicket: ticket,
    })
    expect(body).not.toHaveProperty('confirmPassword')
    expect(body).not.toHaveProperty('dobInput')
  })

  it('maps server issues onto fields and jumps to the earliest failing step', () => {
    const mapped = mapServerIssues([
      { path: 'recoveryAnswer', message: 'Enter your answer' },
      { path: 'nickname', message: 'Nickname contains unsupported characters' },
      { path: 'hobbies.0', message: 'Use letters, numbers or _ in a hobby' },
    ])
    expect(mapped).toEqual({
      errors: {
        nickname: 'Nickname contains unsupported characters',
        hobbies: 'Use letters, numbers or _ in a hobby',
        recoveryAnswer: 'Enter your answer',
      },
      step: 1,
    })

    const unknown = mapServerIssues([{ path: '', message: 'Unexpected field' }])
    expect(unknown).toEqual({ errors: { form: 'Unexpected field' }, step: 5 })

    // A verification-ticket complaint lands on the step-3 verification block.
    expect(mapServerIssues([{ path: 'verificationTicket', message: 'Verify again' }])).toEqual({
      errors: { verification: 'Verify again' },
      step: 3,
    })
  })
})

describe('recovery codes file (P06.06)', () => {
  it('lists the account handle, every code and the save reminder', () => {
    const codes = Array.from(
      { length: RECOVERY_CODE_COUNT },
      (_, index) => `ABCD-EFGH-JK${String(index).padStart(2, '0')}`,
    )
    const text = formatRecoveryCodesFile('Muddy#4Y22', codes)
    expect(RECOVERY_FILE_NAME).toBe('getconnected-recovery-codes.txt')
    expect(text).toContain('Account: Muddy#4Y22')
    for (const code of codes) expect(text).toContain(`  ${code}`)
    expect(text).toContain('Each code works once')
    expect(text).toContain('shown once')
    expect(text.endsWith('\n')).toBe(true)
  })

  it('the completion fixture type matches the response shape', () => {
    const sample: RegisterResponse = {
      account: {
        publicRef: '8f6c2a6e-2f0d-4a4e-9a0b-1b3c7d9e0f12',
        nickname: 'Muddy',
        tag: '4Y22',
        handle: 'Muddy#4Y22',
        avatarKey: 'av-01',
        gender: 'MALE',
        university: {
          slug: 'north-south-university',
          name: 'North South University',
          shortName: 'NSU',
        },
        department: { slug: 'cse', name: 'Computer Science and Engineering', isCustom: false },
        interests: ['Gaming'],
        hobbies: [],
      },
      recoveryCodes: ['ABCD-EFGH-JKLM'],
    }
    expect(sample.account.handle).toBe('Muddy#4Y22')
  })
})
