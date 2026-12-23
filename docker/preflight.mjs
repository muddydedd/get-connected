#!/usr/bin/env node
// Container preflight (run by docker/entrypoint.sh before migrations).
//
// Managed hosts and Compose inject configuration as environment variables; no
// .env is shipped in the image (.dockerignore). If a variable is missing the
// stack used to fail deep inside Prisma with "The datasource.url property is
// required in your Prisma config file when using prisma migrate deploy" - a
// misleading message when the real cause is a service without DATABASE_URL
// (for example a manually created Render Web Service, docs/DEPLOYMENT.md
// section 3.7). Fail once, name the variables, never print values.
//
// Only presence is checked here; ranges, formats and the production rules
// (https origin, example-secret rejection) are still validated by the shared
// environment contract when the API, gateway and web server start.
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = process.env
const production = (env.NODE_ENV?.trim() || 'development') === 'production'
const present = (name) => Boolean(env[name]?.trim())

const missing = ['DATABASE_URL', 'APP_SECRET'].filter((name) => !present(name))
if (production) {
  if (!present('REDIS_URL')) missing.push('REDIS_URL')
  if (!present('WEB_ORIGIN') && !present('RENDER_EXTERNAL_URL')) missing.push('WEB_ORIGIN')
}

if (missing.length === 0) process.exit(0)

console.error(`[entrypoint] missing required environment variable(s): ${missing.join(', ')}`)
console.error(
  '[entrypoint] The container reads only environment variables (no .env is shipped in the image).',
)
if (existsSync(resolve(repoRoot, 'render.yaml')) && env.RENDER) {
  console.error(
    '[entrypoint] Render: the Blueprint in render.yaml wires DATABASE_URL (from getconnected-db) and REDIS_URL (from getconnected-kv) automatically; a manually created Web Service starts without them - add them under Environment, then redeploy.',
  )
}
console.error(
  '[entrypoint] Variables needed: DATABASE_URL (PostgreSQL URL) and APP_SECRET (32+ chars); production also needs REDIS_URL (redis:// URL) and an https WEB_ORIGIN (derived from RENDER_EXTERNAL_URL on Render).',
)
console.error('[entrypoint] See docs/DEPLOYMENT.md section 3.7 in the repository.')
process.exit(1)
