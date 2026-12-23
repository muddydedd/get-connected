import { describe, expect, it } from 'vitest'
import { SEED_TRANSACTION_OPTIONS } from './seed.js'

// ---------------------------------------------------------------------------
// Render free PostgreSQL: the catalog seed is ~320 sequential upserts and
// exceeded Prisma's 5 s interactive-transaction default (deploy of commit
// 1a017d3, 2026-12-23: "A query cannot be executed on an expired transaction.
// The timeout for this transaction was 5000 ms"). The seed must keep an
// explicit budget well above that default.
// ---------------------------------------------------------------------------

describe('seed transaction budget', () => {
  it('gives the catalog seed far more than the 5 s Prisma default', () => {
    expect(SEED_TRANSACTION_OPTIONS.timeout).toBeGreaterThanOrEqual(120_000)
    expect(SEED_TRANSACTION_OPTIONS.maxWait).toBeGreaterThanOrEqual(5_000)
  })
})
