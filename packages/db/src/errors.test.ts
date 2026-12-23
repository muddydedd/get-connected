import { describe, expect, it } from 'vitest'
import { classifyDatabaseError } from './errors.js'

// ---------------------------------------------------------------------------
// P06.05 - tag unique-constraint detection used by the registration retry loop
// ---------------------------------------------------------------------------

describe('classifyDatabaseError: P2002 unique violations (P06.05)', () => {
  it('reads the constraint from Prisma 7 driver-adapter P2002 errors', () => {
    // Shape produced by Prisma 7 for a unique index collision on users.tag.
    const error = {
      code: 'P2002',
      meta: {
        driverAdapterError: {
          cause: {
            originalCode: '23505',
            originalMessage: 'duplicate key value violates unique constraint "users_tag_key"',
            code: '23505',
            message: 'Unique constraint failed on the constraint: `users_tag_key`',
            constraint: { fields: ['tag'], index: 'users_tag_key' },
          },
        },
      },
    }
    const classified = classifyDatabaseError(error)
    expect(classified).toMatchObject({ kind: 'UNIQUE_VIOLATION', constraint: 'users_tag_key' })
  })

  it('reads the target field list or index name when Prisma reports it directly', () => {
    expect(classifyDatabaseError({ code: 'P2002', meta: { target: ['tag'] } })).toMatchObject({
      kind: 'UNIQUE_VIOLATION',
      constraint: 'tag',
    })
    expect(
      classifyDatabaseError({ code: 'P2002', meta: { target: 'users_tag_key' } }),
    ).toMatchObject({ kind: 'UNIQUE_VIOLATION', constraint: 'users_tag_key' })
    expect(
      classifyDatabaseError({ code: 'P2002', meta: { constraint: 'users_tag_key' } }),
    ).toMatchObject({ kind: 'UNIQUE_VIOLATION', constraint: 'users_tag_key' })
  })

  it('keeps a different constraint distinguishable and never guesses on P2002', () => {
    const other = classifyDatabaseError({
      code: 'P2002',
      meta: {
        driverAdapterError: {
          cause: { message: 'Unique constraint failed on the constraint: `users_public_ref_key`' },
        },
      },
    })
    expect(other).toMatchObject({ kind: 'UNIQUE_VIOLATION', constraint: 'users_public_ref_key' })

    const bare = classifyDatabaseError({ code: 'P2002', meta: {} })
    expect(bare).toMatchObject({ kind: 'UNIQUE_VIOLATION' })
    expect(bare?.constraint).toBeUndefined()
  })

  it('extracts a quoted constraint name from PostgreSQL SQLSTATE errors', () => {
    const classified = classifyDatabaseError({
      code: '23505',
      message: 'duplicate key value violates unique constraint "users_tag_key"',
    })
    expect(classified).toMatchObject({ kind: 'UNIQUE_VIOLATION', constraint: 'users_tag_key' })
  })
})
