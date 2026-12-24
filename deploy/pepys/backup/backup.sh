#!/bin/sh
# pepys-backup <bucket>...: copy each named Garage bucket to $PEPYS_BACKUP_BUCKET/<bucket> in R2,
# run in the rclone image by the pepys-backup CronJob. An object that the bucket no longer holds, or
# holds with other contents, moves to $PEPYS_BACKUP_BUCKET/deleted/<bucket>/<run>, where <run> is
# the run's start time and a lifecycle rule of the R2 bucket keeps the object for 30 days. A folder
# per run keeps a later run from overwriting what an earlier one moved, and --retries 1 leaves a
# retry to the Job, whose next pod gets a folder of its own. An empty bucket moves every
# copy there. --checksum compares by hash, so an object rewritten with the same size and time still
# copies.
#
# Environment: PEPYS_BACKUP_BUCKET, and the remotes `garage` and `r2` as RCLONE_CONFIG_GARAGE_* and
# RCLONE_CONFIG_R2_*. Nothing here prints them.
set -eu

target="${PEPYS_BACKUP_BUCKET:?set PEPYS_BACKUP_BUCKET}"

if [ "$#" = 0 ]; then
  echo "usage: backup.sh <bucket>..." >&2
  exit 2
fi

run="$(date -u +%Y%m%dT%H%M%SZ)"

for bucket in "$@"; do
  rclone sync "garage:$bucket" "r2:$target/$bucket" --checksum --retries 1 \
    --backup-dir "r2:$target/deleted/$bucket/$run"
  echo "copied $bucket"
done
