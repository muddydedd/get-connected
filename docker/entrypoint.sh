#!/usr/bin/env bash
# Container entrypoint (P24.01). Runs as the unprivileged `node` user.
#   1. Applies committed Prisma migrations (retried while PostgreSQL boots).
#   2. Runs the idempotent academic catalog seed.
#   3. Starts API + web + gateway through docker/start-stack.mjs.
#
# Set RUN_MIGRATIONS=false to skip step 1 and RUN_SEED=false to skip step 2
# (for example when migrations run as a separate release job).
set -euo pipefail
cd "$(dirname "$0")/.."

# Fail once with an actionable message when the platform did not supply the
# runtime variables (for example a Render Web Service created manually instead
# of from render.yaml - docs/DEPLOYMENT.md section 3.7).
node docker/preflight.mjs

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  attempt=1
  until pnpm --filter @getconnected/db migrate; do
    if [ "$attempt" -ge 10 ]; then
      echo "[entrypoint] migrations failed after ${attempt} attempts" >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    echo "[entrypoint] database not ready for migrations; retry ${attempt}/10 in 3s" >&2
    sleep 3
  done
  echo "[entrypoint] migrations applied"

  if [ "${RUN_SEED:-true}" = "true" ]; then
    attempt=1
    until pnpm --filter @getconnected/db seed; do
      if [ "$attempt" -ge 5 ]; then
        echo "[entrypoint] catalog seed failed after ${attempt} attempts" >&2
        exit 1
      fi
      attempt=$((attempt + 1))
      echo "[entrypoint] seed retry ${attempt}/5 in 3s" >&2
      sleep 3
    done
    echo "[entrypoint] catalog seed complete"
  fi
fi

exec node docker/start-stack.mjs
