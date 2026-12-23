import { describe, expect, it, vi } from 'vitest'
import { createLogger } from './logger.js'

function capture(level: 'debug' | 'info' | 'error' | 'silent', fn: () => void): string[] {
  const lines: string[] = []
  const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  try {
    fn()
  } finally {
    out.mockRestore()
    err.mockRestore()
  }
  return lines
}

describe('structured logger', () => {
  it('writes one JSON line with level, service and bound fields', () => {
    const logger = createLogger('info').child({ component: 'test' })
    const lines = capture('info', () => logger.info('hello', { count: 2 }))
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(record).toMatchObject({
      level: 'info',
      service: 'api',
      component: 'test',
      msg: 'hello',
      count: 2,
    })
  })

  it('drops messages below the configured level', () => {
    const logger = createLogger('warn')
    expect(capture('warn', () => logger.info('quiet'))).toHaveLength(0)
    expect(capture('warn', () => logger.warn('loud'))).toHaveLength(1)
  })

  it('redacts secret-looking keys and connection URLs', () => {
    const logger = createLogger('info')
    const lines = capture('info', () =>
      logger.info('db', {
        databaseUrl: 'postgresql://user:secret@localhost:5432/db',
        password: 'hunter2',
        nested: { answer: 'blue', url: 'redis://:pw@127.0.0.1:6379' },
        safe: 'visible',
      }),
    )
    const text = lines.join('')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('secret@')
    expect(text).not.toContain('blue')
    expect(text).not.toContain('pw@')
    expect(text).toContain('visible')
    expect(text).toContain('[redacted]')
    expect(text).toContain('[redacted-url]')
  })

  it('serializes errors without stack traces', () => {
    const logger = createLogger('error')
    const lines = capture('error', () => logger.error('boom', { error: new Error('bad thing') }))
    const record = JSON.parse(lines[0] ?? '{}') as { error: Record<string, unknown> }
    expect(record.error).toEqual({ name: 'Error', message: 'bad thing' })
    expect(lines[0]).not.toContain('at ')
  })
})
