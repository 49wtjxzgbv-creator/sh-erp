#!/usr/bin/env bash
#
# Reads the invoices attached to customer orders and prints what is in
# them (2026-12-17). Read-only — downloads from R2, parses, writes
# nothing, restarts nothing, no downtime.
#
#   ssh root@<host> 'cd /opt/sh-erp && git pull && ops/read-order-invoices.sh [--dump] [--limit=N]'
#
set -euo pipefail

# The BOT's env: DATABASE_URL and all four R2_* variables live there, and
# it is the file the existing read-only ops scripts already load — see
# ops/verify-assistant-tools.sh for the same arrangement and why loading
# the environment centrally (rather than per-command) is the only one that
# does not silently end up with an empty DATABASE_URL.
BOT_ENV=/etc/sh-erp/sourcing-bot.env
[ -r "$BOT_ENV" ] || { echo "ERROR: $BOT_ENV is not readable." >&2; exit 1; }

set -a
# shellcheck disable=SC1090
. "$BOT_ENV"
set +a

cd "$(dirname "$0")/../backend"
npx ts-node -r tsconfig-paths/register scripts/read-order-invoices.ts "$@"
