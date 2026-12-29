#!/bin/sh
# nixie-store-backup copy|upload, the two containers of nixie's backup job
#
# copy:   in nixie's image, ask the running nixie for a backup of its store, keys and files into
#         $OUTGOING/nixie. nixie writes the folder itself, so the volume has the same path in both
#         pods. An earlier copy goes first, because a failed upload leaves a whole one there.
# upload: in the image with restic, upload that folder, remove it and apply retention.
#
# Environment: OUTGOING, and for the upload RESTIC_REPOSITORY, RESTIC_PASSWORD and the repository's
# credentials (AWS_* for R2). Nothing here prints them.
set -eu

outgoing="${OUTGOING:?set OUTGOING}"
host=nixie

case "${1:-}" in
  copy)
    rm -rf "$outgoing"
    mkdir -m 0700 "$outgoing"
    nixie backup --to "$outgoing/nixie"
    ;;
  upload)
    restic cat config > /dev/null 2>&1 || restic init
    (cd "$outgoing/nixie" && restic backup --host "$host" .)
    rm -rf "$outgoing/nixie"
    restic forget --host "$host" --group-by host --prune \
      --keep-hourly 24 --keep-daily 7 --keep-weekly 4 --keep-monthly 6
    ;;
  *)
    echo "usage: nixie-store-backup copy|upload" >&2
    exit 2
    ;;
esac
