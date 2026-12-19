#!/usr/bin/env bash
#
# Sorts the warehouse into stock groups (2026-12-19). DRY RUN unless
# --apply is passed; read the output before writing anything.
#
#   ssh root@<host> 'cd /opt/sh-erp && git pull && ops/backfill-stock-groups.sh'
#   ssh root@<host> 'cd /opt/sh-erp && ops/backfill-stock-groups.sh --apply'
#
set -euo pipefail

BOT_ENV=/etc/sh-erp/sourcing-bot.env
[ -r "$BOT_ENV" ] || { echo "ERROR: $BOT_ENV is not readable." >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$BOT_ENV"
set +a

cd "$(dirname "$0")/../backend"
npx ts-node -r tsconfig-paths/register scripts/backfill-stock-groups.ts "$@"
