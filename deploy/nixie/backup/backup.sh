#!/bin/sh
# nixie-store-backup copy|upload, the two containers of nixie's backup job
#
# copy:   in nixie's image, ask the running nixie for a backup of its store, keys and files into
#         /data/outgoing/<pod>/nixie. nixie writes the folder itself, so the volume has the same path
#         in nixie's pod and this one. When nixie is stopped, the command makes the backup.
# upload: in the image with restic, upload that folder, remove it and apply retention.
#
# nixie still makes a backup when it lacks some attachments, and says that the backup is not whole.
# An older backup can hold the only copy of one, so copy then leaves /data/outgoing/<pod>/not-whole,
# and upload deletes no older backup.
#
# Each pod uses a folder of its own, so two backups that overlap never touch each other's copy.
#
# Environment, for the upload: RESTIC_REPOSITORY, RESTIC_PASSWORD and the repository's credentials
# (AWS_* for R2). Nothing here prints them.
set -eu

outgoing=/data/outgoing
# the pod's name, which its two containers share
run="$outgoing/$(uname -n)"
host=nixie

case "${1:-}" in
  copy)
    mkdir -p "$outgoing"
    chmod 0700 "$outgoing"
    # what a killed pod left; a folder this old belongs to no running backup
    find "$outgoing" -mindepth 1 -maxdepth 1 -mtime +0 -exec rm -rf {} +
    mkdir -m 0700 "$run"
    report="$(nixie backup --to "$run/nixie")" || {
      printf '%s\n' "$report"
      rm -rf "$run"
      exit 1
    }
    printf '%s\n' "$report"
    case "$report" in
      *'this backup is not whole'*) touch "$run/not-whole" ;;
    esac
    ;;
  upload)
    trap 'rm -rf "$run"' EXIT
    restic cat config > /dev/null 2>&1 || restic init
    # an overlapping run holds the repository's lock while it prunes
    (cd "$run/nixie" && restic --retry-lock 5m backup --host "$host" .)
    if [ -e "$run/not-whole" ]; then
      echo "kept every older backup: this one lacks attachments, which the copy container's log lists, and an older one can hold the only copy"
      exit 0
    fi
    restic --retry-lock 5m forget --host "$host" --group-by host --prune \
      --keep-within 2d --keep-hourly 24 --keep-daily 7 --keep-weekly 4 --keep-monthly 6
    ;;
  *)
    echo "usage: nixie-store-backup copy|upload" >&2
    exit 2
    ;;
esac
