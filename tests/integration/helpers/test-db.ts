/**
 * Isolated test database helper (P02.05).
 *
 * Creates a uniquely named database on the configured PostgreSQL server (same
 * host/credentials as DATABASE_URL, maintenance database `postgres`), applies
 * the repository migrations with `prisma migrate deploy`, and drops ONLY that
 * database afterwards. The development database named in DATABASE_URL is never
 * touched, reset or migrated by this helper.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import pg from 'pg'

export const repoRoot = resolve(import.meta.dirname, '../../..')
export const dbPackageDir = resolve(repoRoot, 'packages/db')

const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

export interface CommandResult {
  status: number
  output: string
}

export interface IsolatedDatabase {
  url: string
  name: string
  migrate(): CommandResult
  migrateStatus(): CommandResult
  seedCli(): CommandResult
  drop(): Promise<void>
}

function requireFromDb(id: string): string {
  const require = createRequire(resolve(dbPackageDir, 'package.json'))
  return require.resolve(id)
}

function runDbCommand(id: string, args: string[], databaseUrl: string): CommandResult {
  const cli = requireFromDb(id)
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: dbPackageDir,
    env: { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: 'test' },
    encoding: 'utf8',
    windowsHide: true,
  })
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

export async function createIsolatedDatabase(): Promise<IsolatedDatabase> {
  const configured = process.env['DATABASE_URL']
  if (!configured) throw new Error('DATABASE_URL is required to create an isolated test database')
  const adminUrl = new URL(configured)
  adminUrl.pathname = '/postgres'

  const name = `getconnected_test_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
  const admin = new pg.Client({ connectionString: adminUrl.toString() })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.end()
  }

  const testUrl = new URL(configured)
  testUrl.pathname = `/${name}`
  const url = testUrl.toString()

  return {
    url,
    name,
    migrate: () => runDbCommand('prisma/build/index.js', ['migrate', 'deploy'], url),
    migrateStatus: () => runDbCommand('prisma/build/index.js', ['migrate', 'status'], url),
    seedCli: () => runDbCommand('tsx/cli', ['prisma/seed.ts'], url),
    drop: async () => {
      const cleanup = new pg.Client({ connectionString: adminUrl.toString() })
      await cleanup.connect()
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      } finally {
        await cleanup.end()
      }
    },
  }
}
