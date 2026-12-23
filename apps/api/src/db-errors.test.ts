import { describe, expect, it } from 'vitest'
import { DbError } from '@getconnected/db'
import { toApiError } from './db-errors.js'

describe('database error → API error mapping', () => {
  it('maps repository DbError kinds to the public error codes', () => {
    expect(toApiError(new DbError('UNIQUE_VIOLATION', 'Already exists'))).toMatchObject({
      status: 409,
      code: 'CONFLICT',
    })
    expect(toApiError(new DbError('FOREIGN_KEY_VIOLATION', 'Missing reference'))).toMatchObject({
      status: 409,
      code: 'CONFLICT',
    })
    expect(toApiError(new DbError('CHECK_VIOLATION', 'Bad value'))).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    expect(toApiError(new DbError('NOT_FOUND', 'Gone'))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    })
  })

  it('classifies Prisma known-request codes and raw SQLSTATE without exposing driver text', () => {
    const unique = Object.assign(new Error('Unique constraint failed on the fields: (`tag`)'), {
      code: 'P2002',
      meta: { target: ['tag'] },
    })
    const mappedUnique = toApiError(unique)
    expect(mappedUnique).toMatchObject({ status: 409, code: 'CONFLICT' })
    expect(mappedUnique?.message).not.toContain('tag')

    const fk = Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' })
    expect(toApiError(fk)).toMatchObject({ status: 409, code: 'CONFLICT' })

    // Prisma 7 driver-adapter shape: raw statements (P2010) and model writes (P2039).
    const check = Object.assign(
      new Error('Raw query failed. Code: `23514`. Message: `new row violates check constraint`'),
      {
        code: 'P2010',
        meta: {
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: {
              originalCode: '23514',
              originalMessage:
                'new row for relation "users" violates check constraint "users_tag_format_check"',
            },
          },
        },
      },
    )
    const mappedCheck = toApiError(check)
    expect(mappedCheck).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect(mappedCheck?.message).not.toContain('users_tag_format_check')

    const modelCheck = Object.assign(new Error('Database error. Code: `23514`.'), {
      code: 'P2039',
      meta: { modelName: 'Report', driverAdapterError: { cause: { originalCode: '23514' } } },
    })
    expect(toApiError(modelCheck)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    const pgDirect = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    })
    expect(toApiError(pgDirect)).toMatchObject({ status: 409, code: 'CONFLICT' })
  })

  it('returns null for unrelated errors so the handler answers INTERNAL_ERROR', () => {
    expect(toApiError(new Error('socket closed'))).toBeNull()
    expect(toApiError('nope')).toBeNull()
  })
})
