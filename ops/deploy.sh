#!/usr/bin/env bash
# ONE script, the whole deploy, no manual commands — per the explicit
# production-readiness requirement this rewrite exists to satisfy. Run from
# the repo root ON THE VPS, after `git pull`:
#
#   ./ops/deploy.sh
#
# What it does, in order: loads env centrally (fixes the exact
# "DATABASE_URL not visible to prisma db seed" incident this rewrite was
# triggered by — see docs/deployment.md's "post-mortem" section), backend
# npm install + prisma generate + migrate deploy + db seed + build, verifies
# a pre-built frontend standalone bundle is present, restarts both systemd
# services, then verifies the whole stack is actually healthy before
# declaring success. Any failure at any step aborts the script (set -e) —
# this deliberately does NOT try to leave a half-deployed state running.
#
# 2026-08-20: the frontend is no longer BUILT here — real, repeated `next
# build` flakiness on this single-vCPU VPS (see ops/build-frontend-local.sh's
# header for the full story and why a bigger VPS plan wasn't the fix). Run
# `./ops/build-frontend-local.sh` from a workstation FIRST — it builds off-box
# and ships `.next/standalone` here via rsync — then run this script as usual.
#
# Real architecture change (2026-08-05 audit): backend/frontend used to be
# Docker containers here. That's retired in favor of native systemd
# services (ops/systemd/*.service) — see docker-compose.prod.yml's own
# header comment for why. Postgres stays in Docker; everything else in this
# script is now plain npm/node on the host.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

BACKEND_ENV=/etc/sh-erp/backend.env
FRONTEND_ENV=/etc/sh-erp/frontend.env
# Procurement sourcing bot (2026-11-09) — deliberately OPTIONAL at the
# deploy-script level: this file won't exist yet on the very first deploy
# after this feature lands (no real Telegram bot token created yet), and
# this script must not start hard-failing every existing deploy because of
# a brand-new, separate component. See step 5/6 below for how its
# restart/health-check is skipped (with a warning) when absent.
SOURCING_BOT_ENV=/etc/sh-erp/sourcing-bot.env

echo "=== 0. Sanity checks ==="
for f in "$BACKEND_ENV" "$FRONTEND_ENV"; do
  if [ ! -f "$f" ]; then
    echo "ERROR: $f not found. See docs/deployment.md's env-var checklist — copy backend/.env.example / " >&2
    echo "frontend/.env.example there, fill in real values, chmod 640, chown root:shserp." >&2
    exit 1
  fi
done
if [ ! -f "$SOURCING_BOT_ENV" ]; then
  echo "NOTE: $SOURCING_BOT_ENV not found — the procurement sourcing bot will not be (re)started this" >&2
  echo "deploy. See ops/systemd/sourcing-bot.env.example to set it up when ready; safe to ignore until then." >&2
fi

echo "=== 1. Postgres up (Docker — see docker-compose.prod.yml's header comment for why only this stays containerized) ==="
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d postgres
echo "Waiting for Postgres to accept connections..."
for i in $(seq 1 30); do
  if docker compose -f docker-compose.prod.yml exec -T postgres pg_isready -U "${POSTGRES_SUPERUSER:-postgres}" -d sh_erp >/dev/null 2>&1; then
    echo "Postgres ready."
    break
  fi
  [ "$i" -eq 30 ] && { echo "ERROR: Postgres never became ready." >&2; exit 1; }
  sleep 2
done

echo "=== 2. Loading backend env centrally (this IS the fix for the real 'DATABASE_URL empty' incident — everything below inherits this same environment, nothing is re-exported by hand in a different shell) ==="
set -a
# shellcheck disable=SC1090
source "$BACKEND_ENV"
set +a
: "${DATABASE_URL:?DATABASE_URL is empty in $BACKEND_ENV — aborting rather than seeding/migrating against nothing}"

if [ -z "${SUPER_ADMIN_JWT_SECRET:-}" ]; then
  echo "WARNING: SUPER_ADMIN_JWT_SECRET is empty in $BACKEND_ENV — SuperAdminGuard fails closed without it," >&2
  echo "so the Super Admin panel will reject every request until this is set. This does NOT block the" >&2
  echo "rest of the app (regular company login/API is unaffected), so the deploy continues." >&2
fi
if [ -z "${SUPER_ADMIN_BOOTSTRAP_EMAIL:-}" ] || [ -z "${SUPER_ADMIN_BOOTSTRAP_PASSWORD:-}" ]; then
  echo "NOTE: SUPER_ADMIN_BOOTSTRAP_EMAIL/PASSWORD not both set in $BACKEND_ENV — seed will skip creating" >&2
  echo "the first Super Admin account (safe no-op). Set both before the next deploy if you need one." >&2
fi

echo "=== 3. Backend: install, generate, migrate, seed, build ==="
cd "$REPO_ROOT/backend"
# Full install, NOT --omit=dev: `nest build` needs the TypeScript
# toolchain, and `prisma db seed`'s ts-node invocation (package.json's
# "prisma":{"seed":...}) needs ts-node — both are devDependencies. There is
# no container-image-size reason to strip them anymore now that this runs
# natively, so this no longer tries to be clever about it.
# `--include=dev` is required, not just documentation, now that
# NODE_ENV=production is correctly set in backend.env (security-audit fix,
# 2026-10-31) and this script sources that same file into its own shell —
# bare `npm ci` respects NODE_ENV and silently skips devDependencies under
# it, which broke this exact step (`ts-node/register` missing) the first
# time this ran after that fix. The running service's own NODE_ENV is
# unaffected either way — this only controls what npm installs here.
npm ci --include=dev
npx prisma generate --schema=../prisma/schema.prisma

echo "--- Migrations (superuser connection — app_user intentionally lacks CREATEROLE, see .env.example) ---"
DATABASE_URL="${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is empty in $BACKEND_ENV}" \
  npx prisma migrate deploy --schema=../prisma/schema.prisma

echo "--- Seed (permissions catalogue, plan tiers, Super Admin bootstrap — idempotent, safe on every deploy) ---"
npx prisma db seed

echo "--- Build ---"
npm run build
cd "$REPO_ROOT"

echo "=== 4. Verifying pre-built frontend standalone bundle is present ==="
# Sanity-check the env file's shape even though this script no longer builds
# against it (systemd's own EnvironmentFile= still loads it at runtime for
# INTERNAL_API_BASE_URL/JWT_REFRESH_TTL_DAYS) — catches a corrupted/missing
# file early rather than as a confusing runtime failure later.
set -a
# shellcheck disable=SC1090
source "$FRONTEND_ENV"
set +a
: "${NEXT_PUBLIC_API_BASE_URL:?NEXT_PUBLIC_API_BASE_URL is empty in $FRONTEND_ENV}"

if [ ! -f "$REPO_ROOT/frontend/.next/standalone/server.js" ]; then
  echo "ERROR: $REPO_ROOT/frontend/.next/standalone/server.js not found." >&2
  echo "Run ./ops/build-frontend-local.sh from your workstation first — it builds the frontend" >&2
  echo "off-box (see that script's header for why) and ships the result here via rsync." >&2
  exit 1
fi

# The page Nginx shows for the ~10 seconds below, instead of a bare 502
# (2026-12-13 — "щоб була якась заглушка на сайт типу технічні роботи").
# Installed BEFORE the restart, so a changed page is already in place for
# the outage it describes. Nginx's own config points at this path; nothing
# is reloaded here, only the file is refreshed.
echo "--- Refreshing the maintenance page Nginx serves during the restart ---"
sudo install -d -m 755 /var/www/sh-erp-maintenance
sudo install -m 644 "$REPO_ROOT/ops/nginx/maintenance.html" /var/www/sh-erp-maintenance/maintenance.html

echo "=== 5. Restarting services ==="
sudo systemctl restart sh-erp-backend
sudo systemctl restart sh-erp-frontend
if [ -f "$SOURCING_BOT_ENV" ]; then
  sudo systemctl restart sh-erp-sourcing-bot
else
  echo "Skipping sh-erp-sourcing-bot restart — $SOURCING_BOT_ENV not present yet."
fi

echo "=== 6. Verifying ==="
echo "--- Waiting for backend /health ---"
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1; then
    echo "Backend healthy."
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "ERROR: backend did not become healthy within 60s. Recent logs:" >&2
    journalctl -u sh-erp-backend --no-pager -n 50 >&2
    exit 1
  fi
  sleep 2
done

echo "--- Checking frontend responds ---"
if ! curl -fsS http://127.0.0.1:3002/ >/dev/null 2>&1; then
  echo "ERROR: frontend is not responding on 127.0.0.1:3002. Recent logs:" >&2
  journalctl -u sh-erp-frontend --no-pager -n 50 >&2
  exit 1
fi

echo "--- Confirming backend/frontend systemd units report active ---"
systemctl is-active --quiet sh-erp-backend || { echo "ERROR: sh-erp-backend is not active." >&2; exit 1; }
systemctl is-active --quiet sh-erp-frontend || { echo "ERROR: sh-erp-frontend is not active." >&2; exit 1; }

if [ -f "$SOURCING_BOT_ENV" ]; then
  echo "--- Confirming sh-erp-sourcing-bot is active ---"
  if ! systemctl is-active --quiet sh-erp-sourcing-bot; then
    echo "ERROR: sh-erp-sourcing-bot is not active. Recent logs:" >&2
    journalctl -u sh-erp-sourcing-bot --no-pager -n 50 >&2
    exit 1
  fi
  # Mini App HTTP API (2026-11-10) — this process now also serves a real
  # /health endpoint (SourcingHealthController), same wait-loop shape as
  # the main backend's own check above. SOURCING_APP_PORT defaults to 3003
  # if the env file doesn't set it (matches main.ts's own fallback).
  SOURCING_APP_PORT_VALUE=$(grep -oP '^SOURCING_APP_PORT="?\K[0-9]+' "$SOURCING_BOT_ENV" || echo 3003)
  echo "--- Waiting for sourcing-bot Mini App API /health on :$SOURCING_APP_PORT_VALUE ---"
  for i in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:$SOURCING_APP_PORT_VALUE/health" >/dev/null 2>&1; then
      echo "Sourcing-bot Mini App API healthy."
      break
    fi
    if [ "$i" -eq 30 ]; then
      echo "ERROR: sourcing-bot Mini App API did not become healthy within 60s. Recent logs:" >&2
      journalctl -u sh-erp-sourcing-bot --no-pager -n 50 >&2
      exit 1
    fi
    sleep 2
  done
fi

echo "=== Deploy complete. No manual steps remain. ==="
