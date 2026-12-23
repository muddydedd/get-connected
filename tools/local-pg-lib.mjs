// Local PostgreSQL without Docker.
//
// The prescribed path for local services is compose.yaml (PostgreSQL + Redis).
// On machines without Docker this helper runs a REAL PostgreSQL cluster from
// the bundled embedded-postgres binaries so migrations, seeds, tests and the
// built stack run against genuine PostgreSQL. It is development-only.
//
// Two modes:
//   startLocalPostgresDetached()  -> uses pg_ctl so the server survives the
//                                    calling terminal/process (CLI default)
//   startLocalPostgres()          -> in-process lifecycle for tests (stops on exit)
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(here, '..')

const DEFAULTS = {
  port: 5432,
  user: 'getconnected',
  password: 'local_dev_only_change_me',
  database: 'getconnected',
  dataDir: '.local/pg',
}

function absoluteDataDir(value) {
  return isAbsolute(value) ? value : resolve(repoRoot, value)
}

/**
 * Locate the bundled PostgreSQL binaries (pg_ctl, initdb) exposed by the
 * platform package of embedded-postgres. Deep paths are blocked by that
 * package's "exports" map, so its public module is imported instead.
 */
export async function getPgTools() {
  const require = createRequire(import.meta.url)
  // Node reports "win32" while the npm package is "@embedded-postgres/windows-x64".
  const osName = process.platform === 'win32' ? 'windows' : process.platform
  const platformPackage = `@embedded-postgres/${osName}-${process.arch}`
  try {
    const epEntry = require.resolve('embedded-postgres')
    const resolved = createRequire(epEntry).resolve(platformPackage)
    const tools = await import(pathToFileURL(resolved).href)
    if (tools.pg_ctl && tools.initdb) return { pg_ctl: tools.pg_ctl, initdb: tools.initdb }
  } catch {
    // fall through to the error below
  }
  throw new Error(
    `Bundled PostgreSQL binaries (${platformPackage}) were not found. Run pnpm install, or use Docker: docker compose up -d`,
  )
}

function runPgCtl(pgCtlPath, args, { quiet = false } = {}) {
  // stdio must NOT be piped: pg_ctl launches the postgres server, which would
  // inherit the pipes and keep the caller waiting forever. Output goes to the
  // -l log file instead.
  const result = spawnSync(pgCtlPath, args, { stdio: 'ignore', windowsHide: true })
  if (result.error && !quiet) process.stderr.write(`pg_ctl error: ${result.error.message}\n`)
  return result
}

/** True when TCP 127.0.0.1:port accepts connections. */
export async function isPortOpen(port) {
  const net = await import('node:net')
  return new Promise((resolveOpen) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolveOpen(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolveOpen(false)
    })
    socket.once('error', () => resolveOpen(false))
  })
}

/**
 * Start (or reuse) the local cluster detached via pg_ctl. Returns a handle with
 * the connection URL. Never deletes existing data.
 */
export async function startLocalPostgresDetached(options = {}) {
  const port = options.port ?? DEFAULTS.port
  const user = options.user ?? DEFAULTS.user
  const password = options.password ?? DEFAULTS.password
  const database = options.database ?? DEFAULTS.database
  const dataDir = absoluteDataDir(options.dataDir ?? DEFAULTS.dataDir)
  const logFile = resolve(dataDir, '..', 'pg.log')

  if (await isPortOpen(port)) {
    return {
      url: `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`,
      port,
      database,
      alreadyRunning: true,
    }
  }

  const tools = await getPgTools()
  const initialised = existsSync(resolve(dataDir, 'PG_VERSION'))
  if (!initialised) {
    mkdirSync(dataDir, { recursive: true })
    const pwFile = resolve(dataDir, '..', 'pg-init-password.txt')
    writeFileSync(pwFile, password, 'utf8')
    try {
      const init = spawnSync(
        tools.initdb,
        [
          '-D',
          dataDir,
          '-U',
          user,
          '--auth=scram-sha-256',
          `--pwfile=${pwFile}`,
          '--encoding=UTF8',
          '--locale=C',
        ],
        { encoding: 'utf8', windowsHide: true },
      )
      if (init.status !== 0) throw new Error(`initdb failed: ${init.stderr || init.stdout}`)
    } finally {
      // The temporary password file is removed immediately after cluster creation.
      try {
        const { rmSync } = await import('node:fs')
        rmSync(pwFile, { force: true })
      } catch {
        // ignore cleanup failure
      }
    }
    // Loopback-only listen address for the local cluster.
    const confPath = resolve(dataDir, 'postgresql.conf')
    writeFileSync(
      confPath,
      readFileSync(confPath, 'utf8') +
        `\n# getconnected local-only\nlisten_addresses = '127.0.0.1'\nport = ${port}\n`,
    )
  }

  const start = runPgCtl(tools.pg_ctl, ['-D', dataDir, '-l', logFile, '-w', '-t', '30', 'start'])
  if (start.status !== 0) {
    throw new Error(`pg_ctl start failed. See ${logFile}`)
  }

  // Ensure the application database exists (default maintenance DB is "postgres").
  const { default: pg } = await import('pg')
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user,
    password,
    database: 'postgres',
  })
  await client.connect()
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])
    if (existing.rowCount === 0)
      await client.query(`CREATE DATABASE "${database.replace(/"/g, '""')}"`)
  } finally {
    await client.end()
  }

  return {
    url: `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`,
    port,
    database,
    alreadyRunning: false,
  }
}

/** Stop the detached local cluster started by startLocalPostgresDetached(). */
export async function stopLocalPostgresDetached(options = {}) {
  const dataDir = absoluteDataDir(options.dataDir ?? DEFAULTS.dataDir)
  if (!existsSync(resolve(dataDir, 'postmaster.pid')))
    return { stopped: false, reason: 'not running' }
  const tools = await getPgTools()
  const result = runPgCtl(tools.pg_ctl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], {
    quiet: true,
  })
  return {
    stopped: result.status === 0,
    reason: result.status === 0 ? 'stopped' : 'pg_ctl stop failed',
  }
}

/**
 * In-process lifecycle for automated tests: starts a dedicated cluster
 * (temporary data directory, non-persistent) and returns a stop() handle.
 */
export async function startLocalPostgres(options = {}) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres')
  const port = options.port ?? 55432
  const user = options.user ?? DEFAULTS.user
  const password = options.password ?? DEFAULTS.password
  const database = options.database ?? 'getconnected_test'
  const dataDir = absoluteDataDir(options.dataDir ?? '.local/test-pg')
  const persistent = options.persistent ?? false
  const quiet = options.quiet ?? true

  mkdirSync(dirname(dataDir), { recursive: true })
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user,
    password,
    persistent,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: quiet ? () => {} : (message) => process.stdout.write(`[pg] ${message}\n`),
    onError: quiet ? () => {} : (message) => process.stderr.write(`[pg] ${String(message)}\n`),
  })
  if (options.fresh) {
    const { rmSync } = await import('node:fs')
    rmSync(dataDir, { recursive: true, force: true })
    mkdirSync(dataDir, { recursive: true })
  }
  if (!existsSync(resolve(dataDir, 'PG_VERSION'))) await pg.initialise()
  await pg.start()
  try {
    await pg.createDatabase(database)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!/already exists/i.test(message)) throw error
  }
  return {
    url: `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`,
    port,
    database,
    stop: async () => {
      await pg.stop()
    },
  }
}
