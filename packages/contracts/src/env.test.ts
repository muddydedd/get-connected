import { describe, expect, it } from 'vitest'
import {
  EnvValidationError,
  formatFullHandle,
  normalizeLookupKey,
  parseServerEnv,
} from './index.js'

const base = {
  DATABASE_URL: 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:5432/getconnected',
  APP_SECRET: 'local-test-secret-that-is-long-enough-1234',
}

describe('server environment validation', () => {
  it('applies documented defaults for a minimal development environment', () => {
    const env = parseServerEnv(base)
    expect(env.NODE_ENV).toBe('development')
    expect(env.GATEWAY_PORT).toBe(8080)
    expect(env.WEB_PORT).toBe(3000)
    expect(env.API_PORT).toBe(4000)
    expect(env.WEB_ORIGIN).toBe('http://localhost:8080')
    expect(env.REDIS_URL).toBeUndefined()
  })

  it('derives the browser origins from RENDER_EXTERNAL_URL when they are unset', () => {
    const env = parseServerEnv({
      ...base,
      NODE_ENV: 'production',
      APP_SECRET: 'a-real-production-secret-value-0123456789abcdef',
      DATABASE_URL: 'postgresql://getconnected:real-db-password@db.internal:5432/getconnected',
      REDIS_URL: 'redis://red-abc123:6379',
      RENDER_EXTERNAL_URL: 'https://getconnected-demo.onrender.com',
    })
    expect(env.WEB_ORIGIN).toBe('https://getconnected-demo.onrender.com')
    expect(env.NEXT_PUBLIC_APP_ORIGIN).toBe('https://getconnected-demo.onrender.com')
  })

  it('keeps explicit origins even when RENDER_EXTERNAL_URL is present', () => {
    const env = parseServerEnv({
      ...base,
      RENDER_EXTERNAL_URL: 'https://getconnected-demo.onrender.com',
      WEB_ORIGIN: 'https://social.example.edu',
    })
    expect(env.WEB_ORIGIN).toBe('https://social.example.edu')
    expect(env.NEXT_PUBLIC_APP_ORIGIN).toBe('https://getconnected-demo.onrender.com')
  })

  it('still rejects a plain-http RENDER_EXTERNAL_URL in production', () => {
    expect(() =>
      parseServerEnv({
        ...base,
        NODE_ENV: 'production',
        APP_SECRET: 'a-real-production-secret-value-0123456789abcdef',
        DATABASE_URL: 'postgresql://getconnected:real-db-password@db.internal:5432/getconnected',
        REDIS_URL: 'redis://red-abc123:6379',
        RENDER_EXTERNAL_URL: 'http://getconnected-demo.onrender.com',
      }),
    ).toThrow(EnvValidationError)
  })

  it('treats empty strings as unset', () => {
    const env = parseServerEnv({ ...base, REDIS_URL: '', VISUAL_BASE_URL: '  ' })
    expect(env.REDIS_URL).toBeUndefined()
    expect(env.VISUAL_BASE_URL).toBeUndefined()
  })

  it('rejects a missing or malformed database URL', () => {
    expect(() => parseServerEnv({ APP_SECRET: base.APP_SECRET })).toThrow(EnvValidationError)
    expect(() => parseServerEnv({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/)
  })

  it('rejects a short secret and reports the offending path', () => {
    try {
      parseServerEnv({ ...base, APP_SECRET: 'short' })
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError)
      expect((error as EnvValidationError).issues.map((i) => i.path)).toContain('APP_SECRET')
    }
  })

  it('never includes secret values in the validation error message', () => {
    try {
      parseServerEnv({ ...base, APP_SECRET: 'too-short-secret-value', REDIS_URL: 'http://nope' })
      expect.unreachable('should have thrown')
    } catch (error) {
      expect((error as Error).message).not.toContain('too-short-secret-value')
      expect((error as Error).message).not.toContain('nope')
    }
  })

  it('rejects an invalid port and an invalid log level', () => {
    expect(() => parseServerEnv({ ...base, API_PORT: '70000' })).toThrow(/API_PORT/)
    expect(() => parseServerEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/)
  })

  it('requires Redis, https origin and non-example secrets in production', () => {
    const production = {
      ...base,
      NODE_ENV: 'production',
      WEB_ORIGIN: 'http://getconnected.example',
      APP_SECRET: 'replace-with-at-least-32-random-characters-local-only',
    }
    try {
      parseServerEnv(production)
      expect.unreachable('should have thrown')
    } catch (error) {
      const paths = (error as EnvValidationError).issues.map((i) => i.path)
      expect(paths).toEqual(
        expect.arrayContaining(['REDIS_URL', 'WEB_ORIGIN', 'APP_SECRET', 'DATABASE_URL']),
      )
    }

    const valid = parseServerEnv({
      ...base,
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://getconnected.example',
      APP_SECRET: 'a-real-production-secret-value-0123456789abcdef',
      DATABASE_URL: 'postgresql://gc:realStrongPassword@db:5432/getconnected',
      REDIS_URL: 'rediss://:realRedisPassword@cache:6379',
    })
    expect(valid.NODE_ENV).toBe('production')
  })

  it('treats the Google student-verification settings as optional but validates their shape', () => {
    // Absent or blank: verification is simply not configured (fails closed at runtime).
    expect(parseServerEnv(base).GOOGLE_CLIENT_ID).toBeUndefined()
    expect(parseServerEnv({ ...base, GOOGLE_CLIENT_ID: '   ' }).GOOGLE_CLIENT_ID).toBeUndefined()
    // A valid web client ID and the non-production test seams are accepted.
    const configured = parseServerEnv({
      ...base,
      GOOGLE_CLIENT_ID: '123456789012-abc123def.apps.googleusercontent.com',
      GOOGLE_JWKS_URL: 'http://127.0.0.1:4999/certs',
      GOOGLE_ISSUER: 'https://accounts.google.com',
    })
    expect(configured.GOOGLE_CLIENT_ID).toBe('123456789012-abc123def.apps.googleusercontent.com')
    expect(configured.GOOGLE_JWKS_URL).toBe('http://127.0.0.1:4999/certs')
    expect(configured.GOOGLE_ISSUER).toBe('https://accounts.google.com')
    // A value that is not a Google client ID is a configuration error, and the
    // error never echoes the value.
    for (const bad of ['not-a-client-id', 'abc.apps.googleusercontent.com.evil.example']) {
      try {
        parseServerEnv({ ...base, GOOGLE_CLIENT_ID: bad })
        expect.unreachable('should have thrown')
      } catch (error) {
        expect(error).toBeInstanceOf(EnvValidationError)
        expect((error as EnvValidationError).issues.map((issue) => issue.path)).toContain(
          'GOOGLE_CLIENT_ID',
        )
        expect(JSON.stringify((error as EnvValidationError).issues)).not.toContain(bad)
      }
    }
    expect(() => parseServerEnv({ ...base, GOOGLE_JWKS_URL: 'not a url' })).toThrow(
      EnvValidationError,
    )
  })
})

describe('identity helpers', () => {
  it('normalizes lookup keys case-insensitively with collapsed spaces', () => {
    expect(normalizeLookupKey('  NaDiA   Rahman ')).toBe('nadia rahman')
    expect(normalizeLookupKey('নadia')).toBe('নadia')
  })

  it('formats the full handle', () => {
    expect(formatFullHandle('Muddy', '7K2Q')).toBe('Muddy#7K2Q')
  })
})
