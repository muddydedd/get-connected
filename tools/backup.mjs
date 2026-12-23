#!/usr/bin/env node
// Encrypted logical backup of the getconnected PostgreSQL database (Phase 24,
// P24.03). Works without pg_dump: reads every public table through the pg
// driver and writes one AES-256-GCM encrypted file.
//
//   BACKUP_PASSPHRASE='a long secret from your vault' \
//     node tools/backup.mjs --out backups/getconnected-2026-12-22.gcbak
//
// Options:
//   --out <file>            required; ciphertext file (set GCBAK_PASSPHRASE for vaults)
//   --database-url <url>    optional; default DATABASE_URL from env or .env
//   --passphrase-env <name> optional; env var holding the passphrase
//                           (default BACKUP_PASSPHRASE; GCBAK_PASSPHRASE also accepted)
//
// File format: line 1 "getconnected-backup-v1", line 2 base64(salt[16] ||
// iv[12] || authTag[16] || ciphertext). Key = scrypt(passphrase, salt, 32).
// The file contains every row of every table including password hashes and
// private messages: store it encrypted, off the database host, and keep the
// passphrase in a separate secret store. Nothing secret is printed.
//
// Restore with tools/restore.mjs; procedure and drill: docs/OPERATIONS.md.
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const rootEnv = resolve(repoRoot, '.env')
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

const argv = process.argv.slice(2)
function option(name) {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const out = option('--out')
if (!out) {
  console.error(
    'usage: node tools/backup.mjs --out <file> [--database-url <url>] [--passphrase-env NAME]',
  )
  process.exit(1)
}
const passphraseEnv = option('--passphrase-env') ?? 'BACKUP_PASSPHRASE'
const passphrase = process.env[passphraseEnv] ?? process.env.GCBAK_PASSPHRASE ?? ''
if (passphrase.length < 12) {
  console.error(
    `error: set ${passphraseEnv} (or GCBAK_PASSPHRASE) to a passphrase of at least 12 characters`,
  )
  process.exit(1)
}
const connectionString = option('--database-url') ?? process.env.DATABASE_URL
if (!connectionString) {
  console.error('error: DATABASE_URL is not set and --database-url was not given')
  process.exit(1)
}

const quoteIdent = (name) => `"${name.replaceAll('"', '""')}"`
const client = new pg.Client({ connectionString })
try {
  await client.connect()
  const { rows: tableRows } = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  )
  const tables = []
  let rowCount = 0
  for (const { table_name: name } of tableRows) {
    const result = await client.query(`SELECT * FROM ${quoteIdent(name)}`)
    tables.push({ name, rowCount: result.rows.length, rows: result.rows })
    rowCount += result.rows.length
  }
  const manifest = {
    format: 'getconnected-backup',
    version: 1,
    createdAt: new Date().toISOString(),
    tables,
  }
  const plaintext = Buffer.from(JSON.stringify(manifest), 'utf8')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 })
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('getconnected-backup-v1'))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const envelope = Buffer.concat([salt, iv, cipher.getAuthTag(), ciphertext])
  const target = resolve(process.cwd(), out)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `getconnected-backup-v1\n${envelope.toString('base64')}\n`, { mode: 0o600 })
  console.log(
    JSON.stringify({
      out: target,
      tables: tables.length,
      rows: rowCount,
      plaintextBytes: plaintext.length,
      encryptedBytes: envelope.length,
      encryption: 'aes-256-gcm/scrypt',
    }),
  )
} catch (error) {
  console.error(`backup failed: ${error instanceof Error ? error.message : 'unknown error'}`)
  process.exitCode = 1
} finally {
  await client.end().catch(() => undefined)
}
