import { describe, expect, it } from 'vitest'
import {
  CATALOG_PAGE_DEFAULT_LIMIT,
  CATALOG_PAGE_MAX_LIMIT,
  catalogSearchQuerySchema,
  createUniversityRequestSchema,
  customMajorInputSchema,
  formatHobbyTag,
  normalizeCatalogTerm,
  toCatalogSlug,
  buildCatalogSearchText,
  universityRequestReceiptSchema,
  universityOptionSchema,
} from './catalog.js'

describe('catalog normalisation (P03.06 shared function)', () => {
  it('folds case, strips a leading # and trims/collapses whitespace', () => {
    expect(normalizeCatalogTerm('  #Gardening  ')).toBe('gardening')
    expect(normalizeCatalogTerm('#GAMING')).toBe('#gaming'.slice(1))
    expect(normalizeCatalogTerm('CSE')).toBe(normalizeCatalogTerm('cse'))
    expect(normalizeCatalogTerm('  Computer   Science  ')).toBe('computer science')
    expect(normalizeCatalogTerm('###')).toBe('')
    expect(normalizeCatalogTerm('   ')).toBe('')
  })

  it('treats case-equivalent hobby tags as one term', () => {
    const tags = ['#Gardening', 'gardening', 'GARDENING', '  #gardening ']
    expect(new Set(tags.map(normalizeCatalogTerm)).size).toBe(1)
    expect(formatHobbyTag('#Coding')).toBe('#coding')
    expect(formatHobbyTag('  WatchingAnime ')).toBe('#watchinganime')
  })

  it('preserves Bangla Unicode and folds the two spellings of য় with NFKC', () => {
    const precomposed =
      '\u09A2\u09BE\u0995\u09BE \u09AC\u09BF\u09B6\u09CD\u09AC\u09AC\u09BF\u09A6\u09CD\u09AF\u09BE\u09B2\u09DF' // ...লয় (U+09DF)
    const decomposed =
      '\u09A2\u09BE\u0995\u09BE \u09AC\u09BF\u09B6\u09CD\u09AC\u09AC\u09BF\u09A6\u09CD\u09AF\u09BE\u09B2\u09AF\u09BC' // ...লয + ়
    expect(normalizeCatalogTerm(precomposed)).toBe(normalizeCatalogTerm(decomposed))
    expect(normalizeCatalogTerm(precomposed)).toContain('\u09A2\u09BE\u0995\u09BE') // ঢাকা preserved
    expect(normalizeCatalogTerm('  বাংলা  ')).toBe('বাংলা')
    expect(toCatalogSlug('বাংলা')).toBe('বাংলা')
    expect(toCatalogSlug('Computer Science & Engineering')).toBe('computer-science-engineering')
  })

  it('builds space-padded, deduplicated search text', () => {
    expect(
      buildCatalogSearchText([
        'North South University',
        'NSU',
        'north south university',
        null,
        '  ',
      ]),
    ).toBe(' north south university nsu ')
    expect(buildCatalogSearchText([])).toBe(' ')
    // A phrase inside the text can be matched with a leading space (word prefix).
    expect(buildCatalogSearchText(['Computer Science and Engineering', 'CSE'])).toContain(' cse ')
  })

  it('toCatalogSlug is bounded and never ends with a dash', () => {
    const long = toCatalogSlug('a'.repeat(120), 96)
    expect(long.length).toBeLessThanOrEqual(96)
    expect(long.endsWith('-')).toBe(false)
    expect(toCatalogSlug('---')).toBe('')
  })
})

describe('catalog query schemas (P03.06)', () => {
  it('applies bounded defaults and coerces limit from a query string', () => {
    expect(catalogSearchQuerySchema.parse({})).toEqual({
      limit: CATALOG_PAGE_DEFAULT_LIMIT,
    })
    expect(catalogSearchQuerySchema.parse({ limit: '5' }).limit).toBe(5)
    expect(catalogSearchQuerySchema.parse({ q: '   ' }).q).toBeUndefined()
    expect(catalogSearchQuerySchema.parse({ q: '  NSU ' }).q).toBe('NSU')
  })

  it('rejects limits over the catalog bound and over-long queries', () => {
    expect(catalogSearchQuerySchema.safeParse({ limit: CATALOG_PAGE_MAX_LIMIT + 1 }).success).toBe(
      false,
    )
    expect(catalogSearchQuerySchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(catalogSearchQuerySchema.safeParse({ limit: 'abc' }).success).toBe(false)
    expect(catalogSearchQuerySchema.safeParse({ q: 'x'.repeat(81) }).success).toBe(false)
    // The longest official UGC name is 72 characters and must fit inside the bound.
    const longName = 'Bangladesh Army International University of Science & Technology,Comilla'
    expect(longName.length).toBe(72)
    expect(catalogSearchQuerySchema.safeParse({ q: longName }).success).toBe(true)
    expect(catalogSearchQuerySchema.safeParse({ q: 'x'.repeat(80) }).success).toBe(true)
    expect(catalogSearchQuerySchema.safeParse({ q: 'x'.repeat(81) }).success).toBe(false)
  })
})

describe('catalog write contracts', () => {
  it('validates a missing-university request and rejects bad input', () => {
    const ok = createUniversityRequestSchema.parse({
      name: '  Example University of Science  ',
      city: 'Sylhet',
      website: 'example.edu.bd',
    })
    expect(ok).toEqual({
      name: 'Example University of Science',
      city: 'Sylhet',
      website: 'example.edu.bd',
    })
    expect(createUniversityRequestSchema.safeParse({ name: 'X' }).success).toBe(false)
    expect(
      createUniversityRequestSchema.safeParse({
        name: 'Valid Name',
        website: 'javascript:alert(1)',
      }).success,
    ).toBe(false)
    expect(
      createUniversityRequestSchema.safeParse({ name: 'Valid Name', extra: true }).success,
    ).toBe(false)
    expect(createUniversityRequestSchema.safeParse({ name: 'a'.repeat(161) }).success).toBe(false)
  })

  it('receipts can only be PENDING', () => {
    const receipt = {
      publicRef: '00000000-0000-4000-8000-000000000000',
      name: 'Example University',
      status: 'PENDING' as const,
      createdAt: '2026-12-18T00:00:00.000Z',
    }
    expect(universityRequestReceiptSchema.parse(receipt)).toEqual(receipt)
    expect(
      universityRequestReceiptSchema.safeParse({ ...receipt, status: 'APPROVED' }).success,
    ).toBe(false)
  })

  it('accepts validated custom majors and rejects markup or too-short names', () => {
    expect(customMajorInputSchema.parse({ name: '  Robotics and Automation  ' }).name).toBe(
      'Robotics and Automation',
    )
    expect(customMajorInputSchema.safeParse({ name: 'বাংলা ভাষা ও সাহিত্য' }).success).toBe(true)
    expect(customMajorInputSchema.safeParse({ name: 'B.Sc. in CSE (Hons.)' }).success).toBe(true)
    expect(customMajorInputSchema.safeParse({ name: 'A' }).success).toBe(false)
    expect(customMajorInputSchema.safeParse({ name: '<script>alert(1)</script>' }).success).toBe(
      false,
    )
    expect(customMajorInputSchema.safeParse({ name: 'x'.repeat(121) }).success).toBe(false)
  })

  it('university options expose a stable slug plus an accessible label', () => {
    const option = universityOptionSchema.parse({
      slug: 'north-south-university',
      name: 'North South University',
      shortName: 'NSU',
      nameBn: null,
      label: 'North South University (NSU)',
      type: 'PRIVATE',
      city: 'Dhaka',
    })
    expect(option.label).toBe('North South University (NSU)')
    expect(universityOptionSchema.safeParse({ ...option, type: 'OTHER' }).success).toBe(false)
    expect(universityOptionSchema.safeParse({ ...option, slug: '' }).success).toBe(false)
  })
})
