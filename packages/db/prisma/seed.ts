/**
 * Idempotent seed entry point. Running it twice must leave the database in the
 * same state. The body lives in src/seed.ts so tests can run the exact same
 * code; this entry only wires environment, client and console output.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

// prisma/ -> packages/db -> packages -> repo root
const rootEnv = resolve(import.meta.dirname, '../../../.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const connectionString = process.env['DATABASE_URL']
if (!connectionString) {
  console.error('DATABASE_URL is required to run the seed.')
  process.exit(1)
}

const { createPrismaClient } = await import('../src/client.js')
const { runSeed } = await import('../src/seed.js')
const prisma = createPrismaClient({ connectionString, maxConnections: 2 })

try {
  const all = await runSeed(prisma)
  console.log(`Seed complete. system_metadata rows: ${all.length}`)
  for (const row of all) console.log(`  ${row.key} = ${row.value}`)
  const [universities, majors, interests, hobbies] = await Promise.all([
    prisma.university.count(),
    prisma.subject.count(),
    prisma.interest.count(),
    prisma.hobby.count(),
  ])
  console.log(
    `Catalog: universities ${universities}, majors ${majors}, interests ${interests}, hobbies ${hobbies}`,
  )
} finally {
  await prisma.$disconnect()
}
