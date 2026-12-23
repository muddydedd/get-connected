import { z } from 'zod'

/**
 * Shared identity formats. Public account tags are four uppercase A-Z/0-9
 * characters. Accounts display as `nickname#TAG`. The tag is stored as text and
 * is globally unique; it is never the internal primary key.
 */
export const ACCOUNT_TAG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
export const ACCOUNT_TAG_LENGTH = 4

export const accountTagSchema = z
  .string()
  .regex(/^[A-Z0-9]{4}$/, 'Account tag must be 4 uppercase letters or digits')

// Letters, digits, combining marks (Bangla vowel signs and other kars), space,
// underscore, dot and hyphen. Marks are required so names such as "মুদ্দি" pass.
export const nicknameSchema = z
  .string()
  .trim()
  .min(2, 'Nickname must be at least 2 characters')
  .max(20, 'Nickname must be at most 20 characters')
  .regex(/^[\p{L}\p{N}\p{M} _.-]+$/u, 'Nickname contains unsupported characters')

export const fullHandleSchema = z
  .string()
  .trim()
  .regex(/^[\p{L}\p{N}\p{M} _.-]{2,20}#[A-Z0-9]{4}$/u, 'Use the format nickname#TAG')

export type FullHandle = z.infer<typeof fullHandleSchema>

/** Normalization used for nickname lookups and duplicate detection. */
export function normalizeLookupKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')
}

export function formatFullHandle(nickname: string, tag: string): string {
  return `${nickname}#${tag}`
}

export function requestIdSchema() {
  return z.string().min(8).max(64)
}
