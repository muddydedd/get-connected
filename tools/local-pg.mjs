// Local PostgreSQL without Docker (detached: survives this terminal).
//
//   node tools/local-pg.mjs          # start (or report already running)
//   node tools/local-pg.mjs status   # is it accepting connections?
//   node tools/local-pg.mjs stop     # pg_ctl stop -m fast
//
// Connection string matches .env.example:
//   postgresql://getconnected:local_dev_only_change_me@127.0.0.1:5432/getconnected
// Data persists in .local/pg (git-ignored). Never used in production.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  isPortOpen,
  repoRoot,
  startLocalPostgresDetached,
  stopLocalPostgresDetached,
} from './local-pg-lib.mjs'

const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const command = (process.argv[2] ?? 'start').toLowerCase()
const port = Number(process.env.PG_LOCAL_PORT ?? 5432)

if (command === 'status') {
  const open = await isPortOpen(port)
  console.log(
    open
      ? `PostgreSQL is accepting connections on 127.0.0.1:${port}`
      : `PostgreSQL is NOT running on 127.0.0.1:${port}`,
  )
  process.exit(open ? 0 : 1)
}

if (command === 'stop') {
  const result = await stopLocalPostgresDetached()
  console.log(
    result.stopped ? 'Local PostgreSQL stopped.' : `Local PostgreSQL not stopped: ${result.reason}`,
  )
  process.exit(result.stopped ? 0 : 1)
}

if (command !== 'start') {
  console.error(`Unknown command "${command}". Use start, status or stop.`)
  process.exit(2)
}

let url = process.env.DATABASE_URL
let parsed
try {
  parsed = new URL(
    url ?? 'postgresql://getconnected:local_dev_only_change_me@127.0.0.1:5432/getconnected',
  )
} catch {
  console.error('DATABASE_URL in .env is not a valid URL.')
  process.exit(2)
}

const server = await startLocalPostgresDetached({
  port: Number(parsed.port || port),
  database: parsed.pathname.replace(/^\//, '') || 'getconnected',
  user: decodeURIComponent(parsed.username) || 'getconnected',
  password: decodeURIComponent(parsed.password) || 'local_dev_only_change_me',
})

console.log(
  server.alreadyRunning
    ? `PostgreSQL already running on 127.0.0.1:${server.port}`
    : `PostgreSQL started on 127.0.0.1:${server.port} (detached; log: .local/pg.log)`,
)
console.log(`Database: ${server.database}`)
console.log('Stop with: pnpm local:pg:stop')
