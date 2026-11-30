#!/bin/bash
# Second, independent copy of the encrypted backup image on an external drive, verified.
#
#   bash scripts/ops/backup-copy.sh /Volumes/<external-drive>
#
# 1. Checks the destination is an EXTERNAL drive, formatted APFS (Encrypted), not a synced folder.
# 2. Detaches the backup image (so it is copied in a consistent state) and copies the whole
#    .sparsebundle to <drive>/POCUS-Backups-copy/ with rsync (only changed parts on later runs).
# 3. Opens the COPY read-only (you type the image password) and checks every file listed in every
#    SHA256SUMS inside it, then closes it.
# Nothing is decrypted onto the drive: the copy stays an AES-256 encrypted image on an encrypted drive.
# A content-free result goes to ~/pocus-portal/.wp4/.
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SELF_DIR/../.."
SRC="$HOME/POCUS-Private/POCUS-Backups.sparsebundle"
DEST_VOL=${1:-}
[ -d "$SRC" ] || { echo "ABORT: no backup image at $SRC"; exit 1; }
case "$DEST_VOL" in /Volumes/*) ;; *) echo "Usage: bash scripts/ops/backup-copy.sh /Volumes/<external-drive>"; exit 2;; esac
[ -d "$DEST_VOL" ] || { echo "ABORT: $DEST_VOL is not mounted"; exit 1; }
[ "$DEST_VOL" != "/Volumes/POCUS-Backups" ] || { echo "ABORT: that is the backup image itself, not a drive"; exit 1; }

INFO=$(diskutil info "$DEST_VOL")
loc=$(echo "$INFO" | sed -n 's/^ *Device Location: *//p')
internal=$(echo "$INFO" | sed -n 's/^ *Internal: *//p')
enc=$(echo "$INFO" | grep -E '^ *(FileVault|Encrypted): *Yes' || true)
fs=$(echo "$INFO" | sed -n 's/^ *File System Personality: *//p')
echo "destination: $DEST_VOL · location ${loc:-?}${internal:+ (internal: $internal)} · $fs · encrypted: $([ -n "$enc" ] && echo yes || echo NO)"
if [ "$loc" != "External" ] && [ "$internal" != "No" ]; then echo "ABORT: $DEST_VOL is not an external drive"; exit 1; fi
[ -n "$enc" ] || { echo "ABORT: the drive is not encrypted. In Disk Utility, erase it as 'APFS (Encrypted)' (this deletes what is on it), then run this again."; exit 1; }

DEST="$DEST_VOL/POCUS-Backups-copy"
mkdir -p "$DEST"
if mount | grep -q ' on /Volumes/POCUS-Backups '; then
  echo "→ closing the backup image so it is copied in a consistent state…"
  hdiutil detach /Volumes/POCUS-Backups >/dev/null
fi
echo "→ copying the encrypted image (first copy takes a few minutes)…"
rsync -a --delete "$SRC" "$DEST/"
sync

echo "→ opening the COPY read-only to verify it (type the backup image password)…"
MNT=$(mktemp -d /tmp/pocus-copy-check.XXXXXX)
hdiutil attach "$DEST/POCUS-Backups.sparsebundle" -readonly -nobrowse -noautoopen -mountpoint "$MNT" >/dev/null
sets=0; ok=0; files=0; bad=0
while IFS= read -r -d '' sums; do
  d=$(dirname "$sums"); sets=$((sets+1)); n=$(grep -c . "$sums" || true); files=$((files+n))
  if (cd "$d" && shasum -a 256 -c SHA256SUMS --quiet >/dev/null 2>&1); then ok=$((ok+1)); else bad=$((bad+1)); fi
done < <(find "$MNT" -name SHA256SUMS -type f -print0)
hdiutil detach "$MNT" >/dev/null; rmdir "$MNT" 2>/dev/null || true

STAMP=$(date +%Y-%m-%d-%H%M)
mkdir -p .wp4
{
  echo "Second encrypted copy at $(date '+%Y-%m-%d %H:%M')"
  echo "  destination: external drive, $fs, encrypted (drive name not recorded)"
  echo "  copy size: $(du -sh "$DEST/POCUS-Backups.sparsebundle" | cut -f1)"
  echo "  checksum sets verified in the copy: $ok of $sets · files covered: $files · sets with a mismatch: $bad"
  if [ "$sets" -gt 0 ] && [ "$bad" = 0 ]; then echo "  result: VERIFIED"; else echo "  result: NOT VERIFIED"; fi
} | tee ".wp4/backup-copy-$STAMP.txt"
echo
echo "Eject the drive in Finder when done, and store it away from the Mac."
echo "Re-open the main image when you need it: hdiutil attach ~/POCUS-Private/POCUS-Backups.sparsebundle"
