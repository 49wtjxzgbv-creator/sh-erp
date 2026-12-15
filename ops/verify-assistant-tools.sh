#!/usr/bin/env bash
#
# Runs the assistant's business tools against the LIVE database and prints
# what they return (2026-12-15). Read-only: every tool is a query, nothing
# is written, no service is restarted, there is no downtime.
#
# Why a script rather than an ad-hoc ssh one-liner: the tools need the same
# environment the backend runs with, and `deploy.sh` already established
# that loading it centrally — in one shell, inherited by everything below —
# is the only arrangement that does not silently end up with an empty
# DATABASE_URL. This mirrors that, and nothing else.
#
#   ssh root@<host> 'cd /opt/sh-erp && git pull && ops/verify-assistant-tools.sh'
#
set -euo pipefail

BACKEND_ENV=/etc/sh-erp/backend.env
[ -r "$BACKEND_ENV" ] || { echo "ERROR: $BACKEND_ENV is not readable." >&2; exit 1; }

set -a
# shellcheck disable=SC1090
source "$BACKEND_ENV"
set +a
: "${DATABASE_URL:?DATABASE_URL is empty in $BACKEND_ENV}"
: "${SOURCING_BOT_COMPANY_ID:?SOURCING_BOT_COMPANY_ID is empty in $BACKEND_ENV}"

cd "$(dirname "$0")/../backend"
exec npx ts-node -r tsconfig-paths/register scripts/verify-assistant-business-tools.ts
