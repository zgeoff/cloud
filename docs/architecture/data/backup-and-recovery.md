# Backup and recovery

The owner recovers geoff.cloud a store at a time. The ZFS pool `tank` holds k3s state, imp state and
host secrets, and the pool `rpool` holds the system. Service backups cover selected data on `tank`,
and some need keys or related data held elsewhere. You can take a consistent copy of one database
during a live backup. When you replace live state, keep exclusive access to the destination.

Restic stores encrypted snapshots in a repository. To read a repository in Cloudflare R2, keep its
password and access to the bucket available even if the cluster is lost. Use the repository password
to open the backup. A service can still need its own keys to read the restored data.

## The system pool and the data pool

Nothing takes a copy of a whole pool, and the provider offers no disk snapshot. A mirror survives a
dead drive, and a deleted file is gone from both halves. NixOS rebuilds the system on `rpool` from
the repo, but not the service state beside it in `/var/lib`, so save that before a reinstall. A
reinstall leaves `tank` at its own point in time. Use the ZFS key to open the encrypted datasets on
the reinstalled host, and run software that can read the state on them. See
[Host storage](host-storage.md) for the dataset boundaries and mount requirements.

## Copies on the home server

The [copy to the home server](../../runbooks/home-copy.md) sends the `tank/cloud` datasets
`host-secrets`, `imp-db-backups` and `cluster-volumes` to the home server each night.
`cluster-volumes` is a file copy of k3s's state and volumes, which the sender fills from a snapshot
of the `rancher` volume; the volume itself is not sent. The originals stay on `geoffcloud-ovh`, and
no service on the home server reads or writes the copies. The copies stay encrypted, so you need the
ZFS key to open one. They cover the loss of `geoffcloud-ovh` but not the loss of the home server's
one bulk disk. `tank/imp` is not among them.

## Imp disks and the impd database

Recover a guest and its listed checkpoints from a backup with its disk and boot image. Impd can copy
a running guest and marks the copy unsynced if it cannot freeze the guest's filesystem. Impd can
skip a guest if you opt it out, the guest is busy or impd cannot copy it. Read the backup's manifest
to see which of the host's guests it includes.

`impz backups restore` creates stopped guests through the running daemon. Start with an empty guest
inventory when you restore all guests, unless you request a merge. The daemon stops a merge on a
duplicate guest name. If the backup includes the optional database copy, restoring all guests can
import token records and secret metadata. Keep the secret values separately. Metadata and grants
cannot reconstruct those values.

For an impd schema rollback, keep the local database copy and its record of the migration and image
digest together. Use a NixOS generation that runs the recorded image, because a valid SQLite copy
can still have the wrong schema for the daemon. The backup tool uses SQLite's `VACUUM INTO` while
impd runs, so the copy includes committed writes from the write-ahead log. By default it refuses to
write to an unmounted backup destination, where the copy would land on the system disk in the clear.
geoffcloud-ovh's impd also puts a copy of its database into its own backup. That copy and the ones
[on the home server](#copies-on-the-home-server) survive the host. The local database copy is stored
on the same pool as the original.

A switch that moves the imp pin takes this copy itself, and its
[rollback](../deployment/host-switches.md#the-checks-and-the-rollback) puts it back when the newer
impd migrated the database. Changes made after the copy are then gone from impd: an imp made since
is no longer listed, though its disk stays, and a token revoked since works again.

An imp that was asleep at the copy can have run since, so its saved memory no longer matches its
disk. Any restore compares the copy with the replaced database, and impd boots each such imp from
its disk, with the processes it had gone. impd would also finish operations that were open at the
copy, such as a wake, so any restore marks them as failed.

Before you run `restore-impd-db` by hand, stop the imp-host service and container and unmount the
guest dataset. The tool checks the copy, migration and target image before it changes the live
database. Keep the pre-restore database, its write-ahead log and the saved secret values together,
because impd can move aside secret files without a row in the rolled-back database. The tool checks
the replacement before it starts the matched daemon. A failure after replacement can leave the
restored database in place, with the old state in the saved copy.

## The atc daemon's database

The atc daemon migrates its database when a newer version first starts, and an older version refuses
to start on the result. So the daemon's unit saves the database before a version that differs from
the last one starts, while nothing writes to it. The host keeps the newest three copies in
`/var/lib/atc-daemon/database-copies` for undoing an upgrade. They are on the same disk as the
original, so a lost disk takes them too. The [host state backup](#host-state) keeps a copy off the
host.

When a switch [rolls back](../deployment/host-switches.md#the-checks-and-the-rollback), it puts back
the copy that the failed system saved, unless the newer version ran no migration. After a restore,
atc lists no session that started after the copy, though the session's imp still runs. The replaced
database stays beside the copies with those sessions in it.

## Host state

Some small state belongs to no cluster backup job and to nothing impd backs up: the databases of the
atc daemon, the preview service, Pepys's sign-in server and Grafana, and the model gateway's JSON
files. The host copies them to R2 each night, so a lost host costs what they gained since the last
run. The repository sits in the same bucket as impd's and the R2 key writes to both, but the
repository has its own password.

The run copies while the services write. Each database has its own read point, so two can differ by
a moment. The copies exist only in memory until restic encrypts them. One missing source fails the
whole run, so a snapshot never leaves one out in silence. A warning fires when a night passes with
no successful run. See [the runbook](../../runbooks/host-state-backup.md) to run a backup or restore
from one.

## The PC's backups

The home server, `geoffcloud-home`, receives the owner's PC backups in one restic repository on its
`bulk` pool. restic on the PC reaches rclone on the server through SSH, so the server runs no
listener for backups. The key that the PC holds runs only that rclone, in append-only mode, so the
PC adds snapshots and removes none. The server gives that key one SSH session at a time, because
rclone's append-only check doesn't guard against a write by a second rclone. The server stores no
password and holds ciphertext alone, so it can't prune by itself. To prune, the owner types the
password into restic on the server. A lost drive costs the history of the files, and the PC keeps
the files themselves. See [the runbook](../../runbooks/pc-backup.md) to restore or prune.

## Nixie records and keys

Keep nixie's encrypted records, their wrapped record keys and the original `deployment_key` together
for recovery. Nixie uses the deployment key to unwrap the record keys. An age key opens the
service's encrypted secrets, which hold the deployment key. Nixie's backup publisher keeps data and
keys in separate restic repositories with separate passwords. It keeps a history of data snapshots
and removes older key snapshots and their unused blobs. After pruning removes a forgotten record's
key, you can still find the record in an older data snapshot, but you cannot recover it.

By default, the restore Job picks the newest key backup set and looks for data with matching tags.
Compare publication numbers when both snapshots have them because nixie can reuse a set number after
a restore. A failed or unfinished publication can leave the matching data absent and cause the
default fetch to fail. The job can fetch an explicitly chosen older data snapshot with the newest
keys. If you choose a data snapshot whose tags place it after the key snapshot, the job refuses it
because the data can depend on missing keys.

The fetch container writes to scratch space, so it cannot alter the live volume. `nixie restore`
takes the writer and backup locks before replacing the databases. It refuses to replace the
databases while a server or local backup holds either lock, and the server refuses to open a pair
left half-replaced. After a completed restore, nixie starts paused so the owner can decide when
restored work can run again. Keep a rehearsal server away from the live impd even when it uses a
scratch volume, because startup recovery can remove live sandboxes.

## Cluster databases and uploaded files

Use the atc gateway backup to recover stored client state and the boxxy backup to recover its server
store. Their shared tool takes consistent SQLite copies of top-level `*.db` files while the service
runs. Each copy has its own read point. Use matching databases for the restore. The tool checks each
for integrity before it replaces the live copies and clears their write-ahead logs and shared-memory
files. Stop the service and keep other jobs off the destination during replacement, because multiple
pods on this single-node cluster can mount the same claim.

Use the same snapshot for upload metadata and file bytes. The backup copies the database first, so a
concurrent upload can leave bytes in the snapshot without a row. Restore removes bytes that the
restored metadata does not name. If an expiry sweep removes bytes during the backup, the snapshot
can still have their expired rows, which the next sweep clears. The job checks and stages the
metadata before touching the live bytes. The lock covers backup and restore jobs on the volume. Stop
the service before restoring. See [Uploaded files](uploaded-files.md) for how the service publishes
and expires uploads.

## Pepys event objects

The Pepys backup makes a live copy in R2 of the Garage bucket that holds the event log. An object
that Garage removes or replaces moves to the `deleted/` prefix of the same R2 bucket. A
[lifecycle rule](../../../infra/edge/build-pepys-backup-lifecycle.ts) deletes it a set time after it
arrives there, so you can recover an accidental deletion in Garage until then. Each backup moves
objects into a folder of its own under `deleted/`, so a later backup never overwrites what an
earlier one moved. A backup of an empty bucket moves the whole live copy to `deleted/`, and a backup
that can't list the bucket fails and moves nothing. When only part of the listing fails, the backup
fails and moves nothing that Garage removed, but an object that Garage holds with other contents
still moves to `deleted/`.

The job copies objects independently, so a recovery can get objects from different points in time,
and the live copy can lack a file that it names.
[Restore the event log](../../runbooks/pepys.md#restore-the-event-log) adds such files back from
`deleted/`. The job copies out of Garage only. If you write recovered objects back into the live
bucket, keep those writes separate from live ingest. See
[Event ingest and queries](event-ingest-and-queries.md) for how Pepys uses the log.
