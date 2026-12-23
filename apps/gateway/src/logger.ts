export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'

const WEIGHT: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: 100,
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void
  info(message: string, fields?: Record<string, unknown>): void
  warn(message: string, fields?: Record<string, unknown>): void
  error(message: string, fields?: Record<string, unknown>): void
}

/** Safe one-line JSON logger for the gateway; never logs headers or bodies. */
export function createLogger(level: LogLevel): Logger {
  const threshold = WEIGHT[level]
  const emit = (lvl: LogLevel, message: string, fields?: Record<string, unknown>) => {
    if (WEIGHT[lvl] < threshold) return
    const line = JSON.stringify({
      level: lvl,
      time: new Date().toISOString(),
      service: 'gateway',
      msg: message,
      ...fields,
    })
    if (lvl === 'error' || lvl === 'fatal') process.stderr.write(line + '\n')
    else process.stdout.write(line + '\n')
  }
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  }
}
