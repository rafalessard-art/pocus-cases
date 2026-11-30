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
# Owner-approved metadata corrections for the review copy only (Nov 30, 2026); the US portal is unchanged.
# Added to the exclusion file if missing; nothing is excluded by default.
EXCL="$EXCL" node -e '
  const fs = require("fs"); const f = process.env.EXCL;
  const x = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  x.media_keys ??= {}; x.question_keys ??= {}; x.corrections ??= {};
  const utah = "Original image: University of Utah Health Care, as incorporated into the existing departmental POCUS post-test.";
  const approved = {
    "PT-44-loop": { description: "Subcostal view: the liver with its vessels, the heart to the right. De-identified; no on-screen identifiers." },
    "PT-14-still": { attribution: utah },
    "PT-40-still": { attribution: utah },
  };
  for (const [k, v] of Object.entries(approved)) x.corrections[k] = { ...v, ...(x.corrections[k] ?? {}) };
  fs.writeFileSync(f, JSON.stringify(x, null, 2) + "\n", { mode: 0o600 });'

echo "→ 1. restoring the backup into the disposable, localhost-only stack…"
bash scripts/ops/restore-test.sh --keep "$BK"
SRC=postgresql://postgres:postgres@127.0.0.1:55322/postgres
cleanup() { echo "→ 4. removing the disposable stack…"; printf 'y\n' | bash scripts/ops/restore-test.sh --teardown | tail -2; }
trap cleanup EXIT

echo "→ 2. examinations in the backup:"
SOURCE_DB_URL=$SRC node scripts/review/export-content.mjs --list
CONVERT=""
if command -v ffmpeg >/dev/null; then CONVERT="--convert"; else echo "   (ffmpeg not installed: videos that are not Apple-compatible will be reported, not converted)"; fi
OUT="$VOL/review-content/$(date +%Y-%m-%d-%H%M)"
echo "→ 3. exporting…"
SOURCE_DB_URL=$SRC BACKUP_DIR="$BK" OUT_DIR="$OUT" EXCLUDE_FILE="$EXCL" node scripts/review/export-content.mjs \
  --exam-title "${EXAM_TITLE:-POCUS End-of-Block Examination}" --expect-items "${EXPECT_ITEMS:-50}" --expect-media "${EXPECT_MEDIA:-34}" $CONVERT
echo
echo "Review the decisions above. In $EXCL you can"
echo "  - correct a medium's text for the review copy only:   \"corrections\": {\"KEY\": {\"description\": \"…\"}}"
echo "  - leave out a medium (and its questions) if you decide to: \"media_keys\": {\"KEY\": \"reason\"}"
echo "and run this again. The bundle to import is: $OUT"
