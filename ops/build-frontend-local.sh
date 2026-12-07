#!/usr/bin/env bash
# Builds the frontend OFF the production VPS — locally, or any machine with
# real CPU/RAM — then ships the finished `.next/standalone` bundle there via
# rsync. Exists because of real, repeated `next build` flakiness running
# directly on the VPS (see next.config.mjs's own comment + ops/deploy.sh's
# git history): that box is a single shared vCPU, plenty to RUN the app but
# not to reliably survive static-page generation. Checked against
# Hostinger's own usage graphs (2026-08-20): real day-to-day CPU there stays
# under ~25% outside of a build — the box isn't undersized for the app, only
# for the build — so paying for a permanently bigger VPS to survive a
# five-minute build window isn't worth it. Building elsewhere and shipping
# the artifact is free and removes the flakiness at its source.
#
# Run from the repo root, on a machine with the repo checked out and
# `ssh root@<vps>` access configured:
#
#   ./ops/build-frontend-local.sh
#
# Then run ops/deploy.sh ON the VPS as usual — it now only builds the
# backend and restarts both services; the frontend standalone build this
# script ships is already sitting there waiting for it.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

VPS_HOST="${VPS_HOST:-root@186.240.149.205}"
REMOTE_FRONTEND_ENV=/etc/sh-erp/frontend.env
REMOTE_FRONTEND_DIR=/opt/sh-erp/frontend

TMP_ENV="$(mktemp)"
trap 'rm -f "$TMP_ENV"' EXIT

echo "=== 1. Fetching production frontend env from $VPS_HOST (build-time NEXT_PUBLIC_* values must match exactly, or the shipped bundle silently points at the wrong API) ==="
ssh "$VPS_HOST" "cat $REMOTE_FRONTEND_ENV" > "$TMP_ENV"

set -a
# shellcheck disable=SC1090
source "$TMP_ENV"
set +a
: "${NEXT_PUBLIC_API_BASE_URL:?NEXT_PUBLIC_API_BASE_URL is empty in the env fetched from $VPS_HOST — aborting rather than building against nothing}"
case "$NEXT_PUBLIC_API_BASE_URL" in
  */api/v1)
    ;;
  *)
    echo "ERROR: NEXT_PUBLIC_API_BASE_URL must end in exactly '/api/v1' (got: '$NEXT_PUBLIC_API_BASE_URL')." >&2
    echo "This is a REAL past incident (2026-08-05): a value ending in '/api' instead of '/api/v1' built" >&2
    echo "successfully and 404'd on every single API call in production. Fix $REMOTE_FRONTEND_ENV and re-run." >&2
    exit 1
    ;;
esac

echo "=== 2. Building frontend locally (postbuild copies static assets automatically — see frontend/scripts/copy-standalone-static.js) ==="
cd "$REPO_ROOT/frontend"
rm -rf .next
npm ci
npm run build
cd "$REPO_ROOT"

echo "=== 3. Shipping .next/standalone to $VPS_HOST:$REMOTE_FRONTEND_DIR/.next/standalone ==="
ssh "$VPS_HOST" "mkdir -p $REMOTE_FRONTEND_DIR/.next"
rsync -az --delete "$REPO_ROOT/frontend/.next/standalone/" "$VPS_HOST:$REMOTE_FRONTEND_DIR/.next/standalone/"

# rsync from a workstation preserves the LOCAL machine's UID/GID (not a
# real account on the VPS), so the shipped tree ends up owned by whatever
# numeric UID this workstation happens to use — not `shserp`, the user
# ops/systemd/sh-erp-frontend.service actually runs as (User=shserp). Left
# as-is, Next.js's own ISR file-system cache (`.next/standalone/.next/cache`)
# can't be created at runtime and every request logs a swallowed EACCES
# (real incident, 2026-08-21/24 — happened identically on two separate
# deploys before this step existed). chown after every ship, not just once,
# since --delete means every deploy re-lays the tree with the shipping
# machine's UID again.
echo "=== 4. Fixing ownership for the shserp service user ==="
ssh "$VPS_HOST" "chown -R shserp:shserp $REMOTE_FRONTEND_DIR/.next/standalone"

# Real production outage, 2026-12-07 ("сайт на віндовс не відкривається
# нормально" — the site rendered as raw unstyled HTML). The rsync above is
# `--delete` against the LIVE tree, so the moment it finishes the running
# Next.js process is serving HTML that references the PREVIOUS build's
# chunk hashes while only the NEW ones exist on disk. Every stylesheet then
# 404/500s and the whole site loses its CSS. That window used to stay open
# until somebody remembered to run deploy.sh — in that incident the shipped
# bundle sat live and mismatched for a full day because only `git pull` was
# run afterwards, never deploy.sh.
#
# Restarting here closes the window at its source: the bundle is already
# self-contained on disk at this point, so the restart is exactly what makes
# it servable. deploy.sh still restarts both services later; doing it twice
# is harmless, missing it entirely is not.
echo "=== 5. Restarting the frontend so it serves the bundle just shipped ==="
ssh "$VPS_HOST" "systemctl restart sh-erp-frontend"
for i in $(seq 1 15); do
  if ssh "$VPS_HOST" "curl -fsS -o /dev/null http://127.0.0.1:3002/" 2>/dev/null; then
    echo "Frontend is up and serving the new bundle."
    break
  fi
  if [ "$i" -eq 15 ]; then
    echo "ERROR: frontend did not come back within 30s after the restart. Recent logs:" >&2
    ssh "$VPS_HOST" "journalctl -u sh-erp-frontend --no-pager -n 40" >&2
    exit 1
  fi
  sleep 2
done

echo "=== Done. The frontend is already live on this bundle. Run ops/deploy.sh on the VPS (git pull first) when the backend also needs rebuilding. ==="
