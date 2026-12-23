import { z } from 'zod'
import { universityTypeSchema } from './dto.js'
import { pageSchema } from './pagination.js'

/**
 * Catalog contracts (P03.01 - P03.06, UI03).
 *
 * Shared normalisation is used by the importer, the seed, the repositories and
 * the search endpoints so "CSE", "cse" and "Cse" or "#Gardening" and
 * "#gardening" are the same term everywhere. Bangla text is preserved as
 * Unicode; NFKC only folds compatibility forms.
 */

/** Normalise a search term or tag: NFKC, strip leading '#', trim, collapse spaces, lowercase. */
export function normalizeCatalogTerm(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/^[#\s]+/u, '')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLocaleLowerCase('en-US')
}

/**
 * Build the text stored in `search_text` columns. Tokens are space padded so
 * SQL `contains ' term'` matches the start of any word (or phrase) without
 * needing extension-dependent full-text search.
 */
export function buildCatalogSearchText(values: ReadonlyArray<string | null | undefined>): string {
  const parts = values
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(normalizeCatalogTerm)
    .filter(Boolean)
  const unique = [...new Set(parts)]
  return unique.length > 0 ? ` ${unique.join(' ')} ` : ' '
}

/** Slug for a catalog entry or custom major. Keeps Unicode letters (e.g. Bangla). */
export function toCatalogSlug(value: string, maxLength = 96): string {
  const slug = normalizeCatalogTerm(value)
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  const sliced = slug.slice(0, maxLength).replace(/-+$/u, '')
  return sliced
}

/** Tag form shown in the UI, e.g. "gardening" -> "#Gardening" is left to the UI; this returns "#gardening". */
export function formatHobbyTag(slugOrLabel: string): string {
  return `#${normalizeCatalogTerm(slugOrLabel)}`
}

export const CATALOG_PAGE_MAX_LIMIT = 50
export const CATALOG_PAGE_DEFAULT_LIMIT = 20
export const CATALOG_QUERY_MAX_LENGTH = 80

export const catalogPaginationSchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CATALOG_PAGE_MAX_LIMIT)
    .default(CATALOG_PAGE_DEFAULT_LIMIT),
})

const queryText = z
  .string()
  .trim()
  .max(
    CATALOG_QUERY_MAX_LENGTH,
    `Search text must be at most ${CATALOG_QUERY_MAX_LENGTH} characters`,
  )
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined))

export const catalogSearchQuerySchema = catalogPaginationSchema.extend({
  q: queryText,
})

export const interestQuerySchema = catalogSearchQuerySchema.extend({
  category: z
    .string()
    .trim()
    .max(48)
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
})

export type CatalogSearchQuery = z.infer<typeof catalogSearchQuerySchema>
export type InterestQuery = z.infer<typeof interestQuerySchema>

// `universityTypeSchema` and `UniversityType` come from ./dto.js (re-exported
// through the package barrel) so there is one definition of the enum.
export const universityOptionSchema = z
  .object({
    slug: z.string().min(1).max(64),
    name: z.string().min(1).max(160),
    shortName: z.string().min(1).max(16),
    nameBn: z.string().min(1).max(160).nullable(),
    label: z.string().min(1).max(200),
    type: universityTypeSchema,
    city: z.string().min(1).max(64).nullable(),
  })
  .strict()
export type UniversityOption = z.infer<typeof universityOptionSchema>

export const universityDetailSchema = universityOptionSchema.extend({
  aliases: z.array(z.string().min(1).max(160)).max(20),
  website: z.string().min(1).max(200).nullable(),
})
export type UniversityDetail = z.infer<typeof universityDetailSchema>

export const majorOptionSchema = z
  .object({
    slug: z.string().min(1).max(96),
    name: z.string().min(1).max(120),
    shortName: z.string().min(1).max(24),
    category: z.string().min(1).max(48),
    label: z.string().min(1).max(180),
  })
  .strict()
export type MajorOption = z.infer<typeof majorOptionSchema>

export const interestOptionSchema = z
  .object({
    slug: z.string().min(1).max(48),
    label: z.string().min(1).max(64),
    category: z.string().min(1).max(32),
  })
  .strict()
export type InterestOption = z.infer<typeof interestOptionSchema>

export const hobbyOptionSchema = z
  .object({
    slug: z.string().min(1).max(48),
    label: z.string().min(1).max(40),
    tag: z.string().min(2).max(41),
    isSuggested: z.boolean(),
  })
  .strict()
export type HobbyOption = z.infer<typeof hobbyOptionSchema>

export const universityPageSchema = pageSchema(universityOptionSchema)
export const majorPageSchema = pageSchema(majorOptionSchema)
export const interestPageSchema = pageSchema(interestOptionSchema)
export const hobbyPageSchema = pageSchema(hobbyOptionSchema)

/** Missing-university request (P03.03). Requests are stored as PENDING; never auto-verified. */
const websiteInput = z
  .string()
  .trim()
  .max(200)
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined))
  .refine(
    (value) =>
      value === undefined ||
      /^(https?:\/\/)?[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(\/[^\s]*)?$/.test(
        value,
      ),
    'Website must be a valid http(s) address or domain',
  )

export const createUniversityRequestSchema = z
  .object({
    name: z.string().trim().min(2, 'University name is too short').max(160),
    city: z
      .string()
      .trim()
      .max(64)
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    website: websiteInput,
    note: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
  })
  .strict()
export type CreateUniversityRequestInput = z.infer<typeof createUniversityRequestSchema>

export const universityRequestReceiptSchema = z
  .object({
    publicRef: z.string().uuid(),
    name: z.string().min(2).max(160),
    status: z.literal('PENDING'),
    createdAt: z.string().datetime(),
  })
  .strict()
export type UniversityRequestReceipt = z.infer<typeof universityRequestReceiptSchema>

/** Validated custom major (P03.04, P06.03). */
export const customMajorInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Major name must be at least 2 characters')
      .max(120, 'Major name must be at most 120 characters')
      // Letters, combining marks (Bangla vowel signs/kars), digits and common punctuation.
      .regex(/^[\p{L}\p{N}\p{M} &(),./+-]+$/u, 'Major name contains unsupported characters'),
  })
  .strict()
export type CustomMajorInput = z.infer<typeof customMajorInputSchema>
