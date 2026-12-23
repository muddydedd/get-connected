#!/usr/bin/env node
// Phase 22 (P22.05) database plans for representative product queries.
//
// Usage: node tools/measure-db-plans.mjs [--out artifacts/phase22/db-plans.json]
//
// Every statement runs inside BEGIN ... ROLLBACK, so the local database is
// never modified. EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) reports the real plan
// and timing on the data currently in the development database.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
process.loadEnvFile(resolve(repoRoot, '.env'))

function arg(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const outPath = arg('--out', 'artifacts/phase22/db-plans.json')
const outFile = isAbsolute(outPath) ? outPath : resolve(repoRoot, outPath)

const client = new Client({ connectionString: process.env.DATABASE_URL })
await client.connect()

const one = async (sql, params = []) => (await client.query(sql, params)).rows[0] ?? null
const counts = {}
for (const table of [
  'users',
  'sessions',
  'conversations',
  'messages',
  'notifications',
  'reports',
  'evidence',
  'moderation_events',
  'penalties',
  'room_invites',
  'admin_audit_logs',
]) {
  const row = await one(`SELECT count(*)::int AS n FROM ${table}`)
  counts[table] = row?.n ?? null
}

const sampleUser = await one(
  'SELECT id, nickname_lookup, tag, public_ref FROM users ORDER BY created_at LIMIT 1',
)
const sampleConversation = await one(
  'SELECT conversation_id FROM conversation_participants LIMIT 1',
)

const plans = []

async function explain(name, sql, params = [], note = '') {
  await client.query('BEGIN')
  try {
    const result = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`, params)
    await client.query('ROLLBACK')
    const lines = result.rows.map((row) => row['QUERY PLAN'])
    const scanNodes = lines
      .map((line) => line.trim())
      .filter((line) => /Scan|Bitmap|Sort Method|Execution Time|Planning Time/.test(line))
    const executionMs = Number(
      (lines.find((line) => line.startsWith('Execution Time')) ?? '').replace(/[^0-9.]/g, ''),
    )
    const planningMs = Number(
      (lines.find((line) => line.startsWith('Planning Time')) ?? '').replace(/[^0-9.]/g, ''),
    )
    plans.push({
      name,
      note,
      kind: /^(DELETE|UPDATE|INSERT)/i.test(sql.trim()) ? 'write (rolled back)' : 'read',
      executionMs,
      planningMs,
      scanNodes,
      plan: lines,
    })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    plans.push({ name, note, error: error instanceof Error ? error.message : String(error) })
  }
}

await explain(
  'sign-in: account lookup by nickname + tag',
  'SELECT id, status FROM users WHERE nickname_lookup = $1 AND tag = $2',
  [sampleUser?.nickname_lookup ?? 'nobody', sampleUser?.tag ?? 'ZZZZ'],
  'Lookup columns for the account handle (nickname#TAG).',
)
await explain(
  'profile route: account by public ref',
  'SELECT id FROM users WHERE public_ref = $1',
  [sampleUser?.public_ref ?? '00000000-0000-0000-0000-000000000000'],
  'Unique index on users.public_ref.',
)
await explain(
  'dashboard: recent conversations for a member',
  'SELECT c.id FROM conversations c JOIN conversation_participants p ON p.conversation_id = c.id WHERE p.user_id = $1 LIMIT 20',
  [sampleUser?.id ?? '00000000-0000-0000-0000-000000000000'],
)
await explain(
  'messages: a page of a conversation ordered by time',
  'SELECT id FROM messages WHERE conversation_id = $1 ORDER BY created_at, id LIMIT 50',
  [sampleConversation?.conversation_id ?? '00000000-0000-0000-0000-000000000000'],
  'Uses messages(conversation_id, created_at, id).',
)
await explain(
  'notifications: inbox for a member',
  'SELECT id FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20',
  [sampleUser?.id ?? '00000000-0000-0000-0000-000000000000'],
)
await explain(
  'owner console: pending report queue',
  "SELECT id FROM reports WHERE status = 'PENDING' ORDER BY created_at ASC LIMIT 50",
  [],
  'Uses reports(status, created_at).',
)
await explain(
  'retention: prune read / old notifications',
  "DELETE FROM notifications WHERE (read_at IS NOT NULL AND read_at < now() - interval '90 days') OR created_at < now() - interval '180 days'",
  [],
  'Mirrors runRetentionCleanup notification prune (read 90 d, any 180 d).',
)
await explain(
  'retention: prune ended sessions',
  "DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')",
  [],
  'Mirrors endedSessions 30 d.',
)
await explain(
  'retention: prune evidence of closed reports',
  "DELETE FROM evidence WHERE report_id IN (SELECT id FROM reports WHERE status IN ('RESOLVED', 'DISMISSED') AND resolved_at IS NOT NULL AND resolved_at < now() - interval '180 days')",
  [],
  'Mirrors closedReportEvidence 180 d.',
)
await explain(
  'retention: prune closed reports',
  "DELETE FROM reports WHERE status IN ('RESOLVED', 'DISMISSED') AND resolved_at IS NOT NULL AND resolved_at < now() - interval '720 days'",
  [],
  'Mirrors closedReports 730 d.',
)
await explain(
  'retention: expire pending room invites',
  "UPDATE room_invites SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at < now()",
  [],
  'Uses room_invites(status, expires_at).',
)

await client.end()

const report = {
  tool: 'tools/measure-db-plans.mjs',
  measuredAt: new Date().toISOString(),
  database: 'local PostgreSQL (development database)',
  counts,
  plans,
}
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, JSON.stringify(report, null, 2))
console.log(`Wrote ${relative(repoRoot, outFile)}`)
for (const plan of plans) {
  console.log(
    `\n[${plan.name}] ${plan.kind ?? ''} exec=${plan.executionMs ?? '-'}ms plan=${plan.planningMs ?? '-'}ms${plan.error ? ' ERROR ' + plan.error : ''}`,
  )
  for (const node of plan.scanNodes ?? []) console.log('   ' + node)
}
