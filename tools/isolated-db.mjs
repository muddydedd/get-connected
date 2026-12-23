#!/usr/bin/env node
// Phase 23 audit helper: creates or drops a throw-away PostgreSQL database on
// the configured server (same host/credentials as DATABASE_URL, maintenance
// database `postgres`). The development database named in .env is never
// touched, reset or migrated here.
//
// Usage:
//   node tools/isolated-db.mjs create [--prefix audit] [--no-seed]
//       -> creates the database, applies every migration (`prisma migrate
//          deploy`) and optionally runs the idempotent catalog seed; prints one
//          JSON line { name, url, migrate, seed } on stdout.
//   node tools/isolated-db.mjs drop <name>
//       -> DROP DATABASE IF EXISTS "<name>" WITH (FORCE); only names starting
//          with `getconnected_` are accepted.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dbPackageDir = resolve(repoRoot, 'packages/db')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const args = process.argv.slice(2)
const command = args[0]

function requireFromDb(id) {
  const require = createRequire(resolve(dbPackageDir, 'package.json'))
  return require.resolve(id)
}

function runDbCommand(id, cliArgs, databaseUrl) {
  const cli = requireFromDb(id)
  const result = spawnSync(process.execPath, [cli, ...cliArgs], {
    cwd: dbPackageDir,
    env: { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: 'test' },
    encoding: 'utf8',
    windowsHide: true,
  })
  return { status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

function adminUrlFor(configured) {
  const adminUrl = new URL(configured)
  adminUrl.pathname = '/postgres'
  return adminUrl.toString()
}

async function create() {
  const configured = process.env.DATABASE_URL
  if (!configured) throw new Error('DATABASE_URL is required')
  const prefixIndex = args.indexOf('--prefix')
  const prefix = prefixIndex >= 0 && args[prefixIndex + 1] ? String(args[prefixIndex + 1]) : 'audit'
  const safePrefix = prefix.replace(/[^a-z0-9_]/gi, '').toLowerCase() || 'audit'
  const name = `getconnected_${safePrefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
  const adminUrl = adminUrlFor(configured)
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.end()
  }
  const testUrl = new URL(configured)
  testUrl.pathname = `/${name}`
  const url = testUrl.toString()
  const migrate = runDbCommand('prisma/build/index.js', ['migrate', 'deploy'], url)
  if (migrate.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${migrate.output}`)
  }
  let seed = null
  if (!args.includes('--no-seed')) {
    seed = runDbCommand('tsx/cli', ['prisma/seed.ts'], url)
    if (seed.status !== 0) throw new Error(`seed failed:\n${seed.output}`)
  }
  console.log(
    JSON.stringify({
      name,
      url,
      migrate: migrate.output.trim().split(/\r?\n/).slice(-3),
      seed: seed ? seed.output.trim().split(/\r?\n/).slice(-2) : null,
    }),
  )
}

async function drop() {
  const name = args[1]
  if (!name || !/^getconnected_[a-z0-9_]+$/i.test(name)) {
    throw new Error('drop requires a database name starting with getconnected_')
  }
  const configured = process.env.DATABASE_URL
  if (!configured) throw new Error('DATABASE_URL is required')
  const admin = new pg.Client({ connectionString: adminUrlFor(configured) })
  await admin.connect()
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
  } finally {
    await admin.end()
  }
  console.log(JSON.stringify({ dropped: name }))
}

try {
  if (command === 'create') await create()
  else if (command === 'drop') await drop()
  else {
    console.error(
      'Usage: node tools/isolated-db.mjs create [--prefix audit] [--no-seed] | drop <name>',
    )
    process.exitCode = 2
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
