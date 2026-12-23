#!/usr/bin/env node
/**
 * Out-of-band owner provisioning CLI (Phase 20, P20.01).
 *
 *   node tools/owner-cli.mjs provision <nickname#TAG>
 *   node tools/owner-cli.mjs rotate <nickname#TAG>
 *   node tools/owner-cli.mjs recover <nickname#TAG>
 *   node tools/owner-cli.mjs status
 *
 * Reads DATABASE_URL and APP_SECRET from the repo-root .env (never printed).
 * See docs/OWNER-ADMIN.md for the enrollment, recovery and rotation runbook.
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadRootDotEnv } from '@getconnected/contracts'
import { createPrismaClient } from '@getconnected/db'
import { runOwnerCli } from './owner-cli-lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
loadRootDotEnv(resolve(repoRoot, '.env'))

const argv = process.argv.slice(2)
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
  const { runOwnerCli: run } = await import('./owner-cli-lib.mjs')
  await run(['help'], { prisma: null, env: {} })
  process.exit(0)
}

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  process.stderr.write('error: DATABASE_URL is not set (check the repo-root .env).\n')
  process.exit(1)
}

const prisma = createPrismaClient({ connectionString: databaseUrl, logLevels: ['error'] })
let result
try {
  result = await runOwnerCli(argv, {
    prisma,
    env: { APP_SECRET: process.env.APP_SECRET ?? '' },
  })
} finally {
  await prisma.$disconnect().catch(() => undefined)
}
process.exitCode = result?.code ?? 1
