#!/bin/bash
# Final (release-stage) check of the SEPARATE Canadian review database, against the newest exported bundle's manifest.
# Read-only. Run on the Mac after the owner has two authenticators and admin_mfa_required is on.
#
#   bash scripts/review/release-check.sh <review-project-ref> [/Volumes/POCUS-Backups/review-content/<date>]
#
# The database password is typed into a hidden prompt and never written down.
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SELF_DIR/../.."
if command -v brew >/dev/null && [ -d "$(brew --prefix node@22 2>/dev/null)/bin" ]; then
  export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
REF=${1:-}; BUNDLE=${2:-$(ls -1d /Volumes/POCUS-Backups/review-content/20*/ 2>/dev/null | sort | tail -1)}; BUNDLE=${BUNDLE%/}
case "$REF" in ''|*[!a-z0-9]*) echo "Usage: bash scripts/review/release-check.sh <review-project-ref> [bundle-dir]"; exit 2;; esac
[ ${#REF} -eq 20 ] && [ "$REF" != ngnggoekezucadlwiomp ] || { echo "ABORT: not a separate review project reference."; exit 1; }
[ -f "$BUNDLE/MANIFEST.json" ] || { echo "ABORT: no MANIFEST.json in '$BUNDLE' (is the encrypted backup drive attached?)"; exit 1; }

echo "1) REVIEW project → Connect → Session pooler. Paste the connection string ([YOUR-PASSWORD] included):"
read -r POOL
case "$POOL" in
  postgresql://postgres.$REF:\[YOUR-PASSWORD\]@aws-*-ca-central-1.pooler.supabase.com:5432/postgres*) ;;
  *) echo "ABORT: not the Canada (Central) session-pooler string for project $REF."; exit 1;;
esac
read -rs -p "2) Review database password (hidden): " PW; echo
ENC=$(PW="$PW" node -e 'process.stdout.write(encodeURIComponent(process.env.PW))'); unset PW
DBURL="${POOL/\[YOUR-PASSWORD\]/$ENC}"; unset ENC

mkdir -p .wp4
OUT=".wp4/review-release-check-release-$(date +%Y-%m-%d-%H%M).txt"
set +e
REVIEW_PROJECT_REF="$REF" DATABASE_URL="$DBURL" node scripts/review/release-check.mjs --stage=release "--manifest=$BUNDLE/MANIFEST.json" | tee "$OUT"
rc=${PIPESTATUS[0]}
unset DBURL
echo "Saved: $OUT"
exit $rc
