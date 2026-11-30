#!/bin/bash
# Export the POCUS post-test for the reviewer environment — on this Mac only, from the encrypted backup.
#
#   bash scripts/review/export.sh            # newest hosted backup
#
# 1. restores the newest hosted backup into the disposable, localhost-only stack (restore-test.sh --keep;
#    nothing is read from the US project)
# 2. lists the examinations; you choose one
# 3. exports it (with its authorized media) into the encrypted image: /Volumes/POCUS-Backups/review-content/<date>/
#    using the exclusion file /Volumes/POCUS-Backups/review-content/exclusions.json (created empty the first time)
# 4. removes the disposable stack and verifies its removal
# Shows the decisions report (keys and reasons only). Nothing goes to the cloud or the repository.
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SELF_DIR/../.."
if command -v brew >/dev/null && [ -d "$(brew --prefix node@22 2>/dev/null)/bin" ]; then
  export PATH="$(brew --prefix node@22)/bin:$PATH"
fi
VOL=/Volumes/POCUS-Backups
[ -d "$VOL/hosted" ] || { echo "Mount the backup image first: hdiutil attach ~/POCUS-Private/POCUS-Backups.sparsebundle"; exit 1; }
BK=$(ls -1d "$VOL"/hosted/*/ 2>/dev/null | sort | tail -1); BK=${BK%/}
echo "backup: $(basename "$BK")"
mkdir -p "$VOL/review-content" && chmod 700 "$VOL/review-content"
EXCL="$VOL/review-content/exclusions.json"
[ -f "$EXCL" ] || { printf '{\n  "media_keys": {},\n  "question_keys": {},\n  "corrections": {}\n}\n' > "$EXCL"; chmod 600 "$EXCL"; }

echo "→ 1. restoring the backup into the disposable, localhost-only stack…"
bash scripts/ops/restore-test.sh --keep "$BK"
SRC=postgresql://postgres:postgres@127.0.0.1:55322/postgres
cleanup() { echo "→ 4. removing the disposable stack…"; printf 'y\n' | bash scripts/ops/restore-test.sh --teardown | tail -2; }
trap cleanup EXIT

echo "→ 2. examinations in the backup:"
SOURCE_DB_URL=$SRC node scripts/review/export-content.mjs --list
read -r -p "Examination id to export: " EXAM
CONVERT=""
if command -v ffmpeg >/dev/null; then CONVERT="--convert"; else echo "   (ffmpeg not installed: videos that are not Apple-compatible will be reported, not converted)"; fi
OUT="$VOL/review-content/$(date +%Y-%m-%d-%H%M)"
echo "→ 3. exporting…"
SOURCE_DB_URL=$SRC BACKUP_DIR="$BK" OUT_DIR="$OUT" EXCLUDE_FILE="$EXCL" node scripts/review/export-content.mjs --exam "$EXAM" $CONVERT
echo
echo "Review the decisions above. In $EXCL you can"
echo "  - correct a medium's text for the review copy only:   \"corrections\": {\"KEY\": {\"description\": \"…\"}}"
echo "  - leave out a medium (and its questions) if you decide to: \"media_keys\": {\"KEY\": \"reason\"}"
echo "and run this again. The bundle to import is: $OUT"
