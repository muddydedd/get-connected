/**
 * Minimal structured JSON logger with secret redaction.
 * One JSON object per line on stdout/stderr keeps logs machine-readable and
 * avoids pulling a logging framework into the foundation.
 */
export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 100,
}

const REDACT_KEY = /pass|secret|token|cookie|authorization|session|answer|otp|code/i
const REDACT_VALUE = /(postgres(ql)?|redis|rediss):\/\/\S+/gi

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]'
  if (typeof value === 'string') {
    return value.replace(REDACT_VALUE, '[redacted-url]').slice(0, 2000)
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (value instanceof Error) {
    return { name: value.name, message: value.message.slice(0, 500) }
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, depth + 1))
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = REDACT_KEY.test(key) ? '[redacted]' : redactValue(item, depth + 1)
    }
    return result
  }
  return undefined
}

export interface Logger {
  trace(message: string, fields?: Record<string, unknown>): void
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
  fatal(message: string, fields?: Record<string, unknown>): void
  child(bindings: Record<string, unknown>): Logger
}

function write(
  level: LogLevel,
  message: string,
  bindings: Record<string, unknown>,
  fields?: Record<string, unknown>,
): void {
  const record: Record<string, unknown> = {
    level,
    time: new Date().toISOString(),
    service: 'api',
    ...(redactValue(bindings) as Record<string, unknown>),
    msg: message,
    ...(fields ? (redactValue(fields) as Record<string, unknown>) : {}),
  }
  const line = JSON.stringify(record)
  if (level === 'error' || level === 'fatal') process.stderr.write(line + '\n')
  else process.stdout.write(line + '\n')
}

export function createLogger(level: LogLevel, bindings: Record<string, unknown> = {}): Logger {
  const threshold = LEVEL_WEIGHT[level]
  const make = (level: LogLevel): Logger => ({
    trace: (m, f) => LEVEL_WEIGHT.trace >= threshold && write('trace', m, bindings, f),
    debug: (m, f) => LEVEL_WEIGHT.debug >= threshold && write('debug', m, bindings, f),
    info: (m, f) => LEVEL_WEIGHT.info >= threshold && write('info', m, bindings, f),
    warn: (m, f) => LEVEL_WEIGHT.warn >= threshold && write('warn', m, bindings, f),
    error: (m, f) => LEVEL_WEIGHT.error >= threshold && write('error', m, bindings, f),
    fatal: (m, f) => LEVEL_WEIGHT.fatal >= threshold && write('fatal', m, bindings, f),
    child: (extra) => createLogger(level, { ...bindings, ...extra }),
  })
  return make(level)
}

export type { LogLevel as LoggerLevel }
