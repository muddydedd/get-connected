#!/usr/bin/env node
// Restore an encrypted logical backup produced by tools/backup.mjs into a
// PostgreSQL database whose schema is already migrated (Phase 24, P24.03).
//
//   BACKUP_PASSPHRASE='…' node tools/restore.mjs \
//     --in backups/getconnected-2026-12-22.gcbak \
//     --database-url postgresql://getconnected:…@127.0.0.1:5432/getconnected_restore_drill \
//     --replace
//
// Safety rules (deliberate):
//   - The target URL must be passed explicitly with --database-url. The
//     database named in .env (DATABASE_URL) is refused by name, so a restore
//     drill can never overwrite the working database by accident.
//   - The target must already have the Prisma migration table; apply
//     `pnpm db:migrate` (or run tools/isolated-db.mjs create --no-seed) first.
//     Example drill target:
//       node tools/isolated-db.mjs create --prefix restore --no-seed
//   - A target with existing rows is refused unless --replace is given, which
//     truncates every backed-up table inside the restore transaction.
//   - Rows are inserted parents-first (foreign keys), in one transaction, and
//     the restored row count of every table must match the backup exactly.
//
// Exit 0 only when every table matches the backup manifest.
import { createDecipheriv, scryptSync } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)
// Read after .env is loaded so the configured database is protected even when
// DATABASE_URL is not exported in the shell.
const configuredUrl = process.env.DATABASE_URL

const argv = process.argv.slice(2)
function option(name) {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const input = option('--in')
const targetUrl = option('--database-url')
const replace = argv.includes('--replace')
if (!input || !targetUrl) {
  console.error(
    'usage: node tools/restore.mjs --in <backup.gcbak> --database-url <target url> [--replace]',
  )
  process.exit(1)
}
const passphrase = process.env.BACKUP_PASSPHRASE ?? process.env.GCBAK_PASSPHRASE ?? ''
if (passphrase.length < 12) {
  console.error('error: set BACKUP_PASSPHRASE (or GCBAK_PASSPHRASE) for the backup passphrase')
  process.exit(1)
}

function databaseName(url) {
  try {
    return new URL(url).pathname.replace(/^\//, '')
  } catch {
    return ''
  }
}
const configuredName = configuredUrl ? databaseName(configuredUrl) : ''
if (configuredName && databaseName(targetUrl) === configuredName) {
  console.error(
    `refusing to restore into "${configuredName}": that is the database named in .env. Use an isolated target.`,
  )
  process.exit(1)
}

const quoteIdent = (name) => `"${name.replaceAll('"', '""')}"`

function decrypt(file) {
  const lines = readFileSync(resolve(process.cwd(), file), 'utf8').split(/\r?\n/).filter(Boolean)
  if (lines[0] !== 'getconnected-backup-v1' || !lines[1]) {
    throw new Error('not a getconnected-backup-v1 file')
  }
  const envelope = Buffer.from(lines[1], 'base64')
  if (envelope.length < 16 + 12 + 16 + 2) throw new Error('backup file is truncated')
  const salt = envelope.subarray(0, 16)
  const iv = envelope.subarray(16, 28)
  const tag = envelope.subarray(28, 44)
  const ciphertext = envelope.subarray(44)
  const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 })
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from('getconnected-backup-v1'))
  decipher.setAuthTag(tag)
  try {
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
      'utf8',
    )
    return JSON.parse(plaintext)
  } catch {
    throw new Error('decryption failed: wrong passphrase or corrupted backup file')
  }
}

let manifest
try {
  manifest = decrypt(input)
} catch (error) {
  console.error(`restore failed: ${error instanceof Error ? error.message : 'unknown error'}`)
  process.exit(1)
}
if (manifest?.format !== 'getconnected-backup' || !Array.isArray(manifest.tables)) {
  console.error('restore failed: unexpected backup payload')
  process.exit(1)
}

const client = new pg.Client({ connectionString: targetUrl })
try {
  await client.connect()
  const migrated = await client.query("SELECT to_regclass('public._prisma_migrations') AS name")
  if (!migrated.rows[0]?.name) {
    throw new Error('target schema is not migrated: apply migrations first (pnpm db:migrate)')
  }

  // Column types so json/jsonb values are sent as JSON text, not as PG arrays.
  const { rows: columnRows } = await client.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'",
  )
  const jsonColumns = new Set(
    columnRows
      .filter((c) => c.data_type === 'json' || c.data_type === 'jsonb')
      .map((c) => `${c.table_name}.${c.column_name}`),
  )
  const { rows: existingTables } = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  )
  const targetTables = new Set(existingTables.map((r) => r.table_name))
  const newTables = new Map(manifest.tables.map((t) => [t.name, t]))
  for (const name of newTables.keys()) {
    if (!targetTables.has(name)) {
      throw new Error(
        `target schema has no table "${name}": apply migrations from the same release`,
      )
    }
  }

  // Existing rows? Refuse unless --replace.
  const existingCounts = {}
  let existingTotal = 0
  for (const name of newTables.keys()) {
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${quoteIdent(name)}`)
    existingCounts[name] = rows[0].n
    existingTotal += rows[0].n
  }
  if (existingTotal > 0 && !replace) {
    throw new Error(
      `target already holds ${existingTotal} row(s) across ${newTables.size} table(s); pass --replace to overwrite them`,
    )
  }

  // Parent-first order from foreign keys (Kahn). Cycles fall back to catalogue order.
  const { rows: fkRows } = await client.query(
    `SELECT DISTINCT tc.table_name AS child, ccu.table_name AS parent
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`,
  )
  const names = [...newTables.keys()]
  const deps = new Map(names.map((n) => [n, new Set()]))
  for (const { child, parent } of fkRows) {
    if (child !== parent && deps.has(child) && deps.has(parent)) deps.get(child).add(parent)
  }
  const ordered = []
  const seen = new Set()
  while (ordered.length < names.length) {
    const ready = names.filter((n) => !seen.has(n) && [...deps.get(n)].every((p) => seen.has(p)))
    const next = ready.length > 0 ? ready : names.filter((n) => !seen.has(n))
    for (const n of next) {
      seen.add(n)
      ordered.push(n)
    }
  }

  await client.query('BEGIN')
  try {
    if (replace) {
      await client.query(
        `TRUNCATE TABLE ${ordered.map(quoteIdent).join(', ')} RESTART IDENTITY CASCADE`,
      )
    }
    let restoredRows = 0
    for (const name of ordered) {
      const table = newTables.get(name)
      const rows = table.rows ?? []
      if (rows.length === 0) continue
      const columns = Object.keys(rows[0])
      const columnList = columns.map(quoteIdent).join(', ')
      const chunkSize = 200
      for (let start = 0; start < rows.length; start += chunkSize) {
        const chunk = rows.slice(start, start + chunkSize)
        const params = []
        const tuples = chunk.map((row) => {
          const placeholders = columns.map((column) => {
            let value = row[column]
            if (
              value !== null &&
              jsonColumns.has(`${name}.${column}`) &&
              typeof value !== 'string'
            ) {
              value = JSON.stringify(value)
            }
            params.push(value)
            return `$${params.length}`
          })
          return `(${placeholders.join(', ')})`
        })
        await client.query(
          `INSERT INTO ${quoteIdent(name)} (${columnList}) VALUES ${tuples.join(', ')}`,
          params,
        )
      }
      restoredRows += rows.length
    }

    // Reset sequences of serial columns to the restored maximum.
    for (const { table_name: name, column_name: column } of columnRows) {
      if (!newTables.has(name)) continue
      const { rows } = await client.query(`SELECT pg_get_serial_sequence($1, $2) AS seq`, [
        `public.${quoteIdent(name)}`,
        column,
      ])
      const seq = rows[0]?.seq
      if (!seq) continue
      await client.query(
        `SELECT setval($1::regclass, COALESCE((SELECT MAX(${quoteIdent(column)}) FROM ${quoteIdent(name)}), 1), (SELECT MAX(${quoteIdent(column)}) IS NOT NULL FROM ${quoteIdent(name)}))`,
        [seq],
      )
    }

    // The restored database must match the manifest exactly.
    for (const table of manifest.tables) {
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM ${quoteIdent(table.name)}`,
      )
      if (rows[0].n !== table.rowCount) {
        throw new Error(
          `row count mismatch for "${table.name}": backup ${table.rowCount}, restored ${rows[0].n}`,
        )
      }
    }
    await client.query('COMMIT')
    console.log(
      JSON.stringify({
        restored: true,
        target: databaseName(targetUrl),
        backupCreatedAt: manifest.createdAt,
        tables: ordered.length,
        rows: restoredRows,
        replacedExistingRows: replace ? existingTotal : 0,
        verified: 'row counts match the manifest for every table',
      }),
    )
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
} catch (error) {
  console.error(`restore failed: ${error instanceof Error ? error.message : 'unknown error'}`)
  process.exitCode = 1
} finally {
  await client.end().catch(() => undefined)
}
