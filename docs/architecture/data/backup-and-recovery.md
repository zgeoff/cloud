# Backup and recovery

The owner recovers geoff.cloud a store at a time. An Onidel snapshot covers the VM's system disk, while the ZFS pool holds k3s state, imp state and host secrets on a separate disk. Service backups cover selected data on that pool, and some need keys or related data held elsewhere. A live backup can take a consistent copy of one database. A restore that replaces live state needs exclusive access to the destination.

Restic stores encrypted snapshots in a repository. To read a repository in Cloudflare R2, keep its password and access to the bucket available even if the cluster is lost. The repository password opens the backup, while a service can still need its own keys to read the restored data.

## The system disk and the ZFS pool

Treat a system disk snapshot and the pool as separate recovery points. `bun run onidel:snapshot` requests a snapshot and reports its status, so a successful request can still leave the owner waiting for Onidel to finish. Restoring the system disk leaves the pool at its own point in time. The restored host still needs the ZFS key to open the encrypted datasets, and its software must be able to read the state on them. See [Host storage](host-storage.md) for the dataset boundaries and mount requirements.

## Imp disks and the impd database

Recover a guest and its listed checkpoints from a backup with its disk and boot image. Impd can copy a running guest and marks the copy unsynced if it cannot freeze the guest's filesystem. A backup run can omit a guest that opted out, was busy or could not be copied. Read the backup's manifest before treating the point as a copy of the host's guests.

`impz backup restore` creates stopped guests through the running daemon. A restore of all guests requires an empty guest inventory unless the caller asks to merge, and a name collision still stops a merge. If the point carries the optional database copy, restoring all guests can import token records and secret metadata. Keep the secret values separately. Metadata and grants cannot reconstruct those values.

For an impd schema rollback, keep the local database copy and its record of the migration and image digest together. The owner needs a NixOS generation that runs that image, because a valid SQLite copy can still have the wrong schema for the daemon. The backup tool uses SQLite's `VACUUM INTO` while impd runs, so the copy includes committed writes from the write-ahead log. By default it refuses to write to an unmounted backup destination, where the copy would land on the system disk in the clear. The local copy covers the database and depends on the same pool as the original.

`restore-impd-db` requires the imp-host service and container to be stopped and the guest dataset to be unmounted. It checks the copy, migration and target image before touching the live database. Keep the pre-restore database, its write-ahead log and the saved secret values together, because impd can move aside secret files without a row in the rolled-back database. The tool checks the replacement before it starts the matched daemon. A failure after replacement can leave the restored database in place, with the old state in the saved copy.

## Nixie records and keys

Keep nixie's encrypted records, their wrapped record keys and the original `deployment_key` together for recovery. Nixie uses the deployment key to unwrap the record keys. An age key opens the service's encrypted secrets, which hold the deployment key. Nixie's backup publisher keeps data and keys in separate restic repositories with separate passwords. It keeps a history of data snapshots and removes older key snapshots and their unused blobs. Once pruning removes a forgotten record's key, an older data snapshot can still hold the record without making it recoverable.

The restore Job picks the newest key backup set and looks for data with matching tags by default. Compare publication numbers when both snapshots have them because nixie can reuse a set number after a restore. A failed or unfinished publication can leave the matching data absent and cause the default fetch to fail. The job can fetch an explicitly chosen older data snapshot with the newest keys. It refuses an explicit choice that the tags place after the key snapshot because that data can depend on missing keys.

The fetch container writes to scratch space, so it cannot alter the live volume. `nixie restore` takes the writer and backup locks before replacing the databases. It refuses to replace the databases while a server or local backup holds either lock, and the server refuses to open a pair left half-replaced. After a completed restore, nixie starts paused so the owner can decide when restored work can run again. Keep a rehearsal server away from the live impd even when it uses a scratch volume, because startup recovery can remove live sandboxes.

## Cluster databases and uploaded files

The atc gateway backup recovers its stored client state, and the boxxy backup recovers its server store. Their shared tool takes consistent SQLite copies of top-level `*.db` files while the service runs. Each copy has its own read point. Restore requires matching databases and checks each for integrity before replacing their live copies and clearing their write-ahead logs and shared-memory files. Stop the service and keep other jobs off the destination during replacement, because multiple pods on this single-node cluster can mount the same claim.

For uploaded files, resolve one snapshot for the metadata and the bytes. The backup copies the database first, so a concurrent upload can leave bytes in the snapshot without a row. Restore removes bytes that the restored metadata does not name. If an expiry sweep removes bytes during the backup, the snapshot can still have their expired rows, which the next sweep clears. The job checks and stages the metadata before touching the live bytes. Its lock covers backup and restore jobs on the volume, so stop the service before restoring. See [Uploaded files](uploaded-files.md) for how the service publishes and expires uploads.

## Pepys event objects

The Pepys backup copies the Garage bucket that holds the event log to R2. It keeps destination objects when the source loses them, so an accidental deletion in Garage does not propagate. A later copy can replace an object with the same key. The job copies objects independently, so a recovery can get objects from different points in time. The job copies out of Garage only. A recovery that writes back into the live bucket needs to keep those writes separate from live ingest. See [Event ingest and queries](event-ingest-and-queries.md) for how Pepys uses the log.
