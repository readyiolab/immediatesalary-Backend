#!/usr/bin/env bash
# =============================================================================
# Purge customer + lead + LAN from production DB
#
# Usage:
#   chmod +x scripts/purge-customer.sh
#   ./scripts/purge-customer.sh CUS000002 LM000002 LAN000002          # dry run
#   ./scripts/purge-customer.sh CUS000002 LM000002 LAN000002 --commit # real delete
#
# Reads DB_HOST, DB_PORT, DB_USER, DB_PASS, DB_NAME from .env
# =============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$PROJECT_ROOT/.env"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

DB_HOST="${DB_HOST:-localhost}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-admin}"
DB_PASS="${DB_PASS:-}"
DB_NAME="${DB_NAME:-AarshFinconDB}"

CUSTOMER_CODE=""
LEAD_ID=""
LAN=""
DO_COMMIT=0

for arg in "$@"; do
  case "$arg" in
    --commit) DO_COMMIT=1 ;;
    CUS*) CUSTOMER_CODE="$arg" ;;
    LM*) LEAD_ID="$arg" ;;
    LAN*) LAN="$arg" ;;
  esac
done

if [[ -z "$CUSTOMER_CODE" && -z "$LEAD_ID" && -z "$LAN" ]]; then
  echo "Usage: $0 <CUS00000X> <LM00000X> [LAN00000X] [--commit]"
  echo ""
  echo "Examples:"
  echo "  $0 CUS000002 LM000002 LAN000002           # preview (ROLLBACK)"
  echo "  $0 CUS000002 LM000002 LAN000002 --commit  # permanent delete"
  exit 1
fi

esc() { printf "%s" "$1" | sed "s/'/''/g"; }

if [[ -z "$DB_PASS" ]]; then
  MYSQL_BASE=(mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p)
else
  MYSQL_BASE=(mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -p"$DB_PASS")
fi

if [[ "$DO_COMMIT" -eq 1 ]]; then
  echo "WARNING: Permanent delete. Type YES to continue."
  read -r -p "> " confirm
  [[ "$confirm" == "YES" ]] || { echo "Aborted."; exit 1; }
  END_TXN="COMMIT;"
else
  echo "Dry run — will ROLLBACK at end. Add --commit for real delete."
  END_TXN="ROLLBACK;"
fi

TMP_SQL="$(mktemp)"
trap 'rm -f "$TMP_SQL"' EXIT

# Copy SQL but strip final ROLLBACK/COMMIT lines from template
grep -v -E '^(ROLLBACK|COMMIT);' "$SCRIPT_DIR/purge_customer_lead.sql" > "$TMP_SQL"

cat >> "$TMP_SQL" <<SQL
$END_TXN
SQL

# Patch the 3 input variables
sed -i "s/SET @customer_code = 'CUS000000';/SET @customer_code = '$(esc "$CUSTOMER_CODE")';/" "$TMP_SQL"
sed -i "s/SET @lead_id       = 'LM000000';/SET @lead_id       = '$(esc "$LEAD_ID")';/" "$TMP_SQL"
sed -i "s/SET @lan           = 'LAN000000';/SET @lan           = '$(esc "$LAN")';/" "$TMP_SQL"

echo "Purge: customer=${CUSTOMER_CODE:-—} lead=${LEAD_ID:-—} lan=${LAN:-—}"
"${MYSQL_BASE[@]}" "$DB_NAME" < "$TMP_SQL"
echo "Finished ($END_TXN)"
