#!/bin/bash
# Import an exported examination bundle into the SEPARATE Canadian review database, then run the release check.
# Run on the Mac after the owner has approved this step and created their review account.
#
#   bash scripts/review/import.sh <review-project-ref> [/Volumes/POCUS-Backups/review-content/<date>]   # default: newest bundle
#
# Credentials are typed into hidden prompts and never written down. The bundle never leaves the encrypted image
# except to be uploaded to the review project.
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SELF_DIR/../.."
if command -v brew >/dev/null && [ -d "$(brew --prefix node@22 2>/dev/null)/bin" ]; then
  export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
REF=${1:-}; BUNDLE=${2:-$(ls -1d /Volumes/POCUS-Backups/review-content/20*/ 2>/dev/null | sort | tail -1)}; BUNDLE=${BUNDLE%/}
case "$REF" in ''|*[!a-z0-9]*) echo "Usage: bash scripts/review/import.sh <review-project-ref> <bundle-dir>"; exit 2;; esac
[ ${#REF} -eq 20 ] && [ "$REF" != ngnggoekezucadlwiomp ] || { echo "ABORT: not a separate review project reference."; exit 1; }
case "$BUNDLE" in /Volumes/POCUS-Backups/review-content/*) ;; *) echo "ABORT: the bundle must be in the encrypted image."; exit 1;; esac
[ -f "$BUNDLE/MANIFEST.json" ] || { echo "ABORT: $BUNDLE has no MANIFEST.json"; exit 1; }
echo "Decisions for this bundle:"; sed -n '1,4p' "$BUNDLE/DECISIONS.txt"

echo "1) REVIEW project → Connect → Session pooler. Paste the connection string ([YOUR-PASSWORD] included):"
read -r POOL
case "$POOL" in
  postgresql://postgres.$REF:\[YOUR-PASSWORD\]@aws-*-ca-central-1.pooler.supabase.com:5432/postgres*) ;;
  *) echo "ABORT: not the Canada (Central) session-pooler string for project $REF."; exit 1;;
esac
read -rs -p "2) Review database password (hidden): " PW; echo
ENC=$(PW="$PW" node -e 'process.stdout.write(encodeURIComponent(process.env.PW))'); unset PW
DBURL="${POOL/\[YOUR-PASSWORD\]/$ENC}"; unset ENC
read -rs -p "3) Review project secret key (hidden): " SK; echo
read -r -p "Import this examination into the REVIEW project now? [y/N] " a; [ "$a" = y ] || [ "$a" = Y ] || { echo "Nothing done."; exit 0; }

REVIEW_PROJECT_REF="$REF" BUNDLE_DIR="$BUNDLE" DATABASE_URL="$DBURL" STORAGE_URL="https://$REF.supabase.co" SERVICE_ROLE_KEY="$SK" \
  node scripts/review/import-content.mjs
unset SK
mkdir -p .wp4
REVIEW_PROJECT_REF="$REF" DATABASE_URL="$DBURL" node scripts/review/release-check.mjs --stage=setup "--manifest=$BUNDLE/MANIFEST.json" \
  | tee ".wp4/review-release-check-import-$(date +%Y-%m-%d-%H%M).txt"
unset DBURL
