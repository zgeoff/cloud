# Restore geoff.cloud

If a guest, database, host or cluster failed, follow its restore procedure. If a disk failed, start
with [Recover a lost disk](./lost-disk.md). Before changing the live host, get the owner's approval
for your chosen recovery point, the outage and the data you will replace. See
[Backup and recovery](../architecture/data/backup-and-recovery.md) for what each backup covers.

## 1. Restore imps from restic

1. On `geoffcloud`, run `podman exec imp-host impz backup ls`. Choose a snapshot whose manifest
   includes the guests and checkpoints you need. If the host cannot list backups after a disk loss,
   [restore its backup configuration](./lost-disk.md#lose-vdb) first.
2. To restore one imp through the running impd, run
   `podman exec imp-host impz backup restore <name>`. If the name is in use, add `--as <spare_name>`
   so you can check the copy before switching over. For an empty host, run
   `podman exec imp-host impz backup restore --all`. If you are adding guests to an existing host,
   check for duplicate names before using `--merge`. For an older backup, pass the backup's UTC
   timestamp with `--at <timestamp>`. Expect the restored guests to appear stopped in
   `podman exec imp-host impz ls`.
3. Start a restored guest with `podman exec imp-host impz start <name>`. Check that the guest boots.
   Read the recovered data from inside the guest. If you restored all guests onto a replacement pool,
   reconcile credentials before reopening workloads as described in
   [Recover a lost disk](./lost-disk.md#lose-vdb).

## 2. Roll impd's database back

Before upgrading imp, take a copy with `bash scripts/copy-impd-db.sh <label>`. Keep its `COPY-INFO`
and a NixOS generation that runs the recorded image.

A rollback discards database changes after the copy, including guest metadata, grants and token
changes. Disks and checkpoints can outlive their database rows. Keep them until you have reconciled
the guest inventory. A revoked token can become valid again.

1. On `geoffcloud`, choose a copy in `/root/imp-db-backups/` with an integrity result of `ok` in
   `COPY-INFO`. Match the recorded image name and digest to a generation that runs imp-host under
   Podman. Read the generation number from the path in the output.

   ```sh
   grep -H -o 'ghcr.io/zgeoff/imp-host:[^ ;]*' /nix/var/nix/profiles/system-*-link/etc/systemd/system/imp-host.service
   ```

2. Pause changes to the host and stop imp-host with `systemctl stop imp-host`. Check that its
   container has stopped. Run `findmnt -rn -S tank/imp` and expect no output. Keep imp-host stopped
   until the restore activates the matched generation because a generation switch can start the
   service.
3. The restore command replaces the live database, activates the matched generation if needed and
   starts imp-host. Run the restore on the host as root. Check the output for the generation and the
   path to the preserved database and secret files under `/root/imp-db-backups/pre-restore-*`.

   ```sh
   restore-impd-db /root/imp-db-backups/<copy> <generation>
   ```

4. Run `podman exec imp-host impz info` and `podman exec imp-host impz ls`. Match the version and
   guest inventory to the recovery point, and check the API health for that generation. Inspect the
   artifact report in `impz info --json` before starting workloads. If `pv-base` has missing files,
   read `PREVIEW_IMAGE_REF` from `systemctl show preview-image -p Environment`. Re-add that
   reference with `podman exec imp-host impz image add <reference> --name pv-base` and check the
   artifact report again.
5. Reapply token revocations and replace credentials issued after the copy. Restore missing secrets
   from their original source or the saved `secrets/` directory. Keep the values out of terminal
   output and SSH command arguments. Check that dependent workloads can authenticate with the
   intended grants.

### Continue an interrupted database restore

1. If the restore fails or the host reboots, stop imp-host again and confirm the container has
   stopped. A reboot can start the selected boot generation, and impd can migrate the database
   it finds. Check the last restore step and keep any saved directory from that attempt through the
   retry.
2. Inspect `tank/imp` while imp-host is stopped. If the script stopped after removing the WAL and
   before renaming `imp.sqlite.restore`, the old `imp.sqlite` may lack its last committed writes.
   Use the saved database and WAL together to recover those writes. After the rename, the selected
   copy is in place. If impd started after the rename, it may have migrated the selected copy.
3. To finish the restore, unmount any copy of `tank/imp` left mounted by the interrupted run. Repeat
   the rollback with the original checked copy and its matching generation. Expect a successful
   restore and a fresh `pre-restore-*` directory.
4. To undo the attempt, keep imp-host stopped. Restore the saved files by hand because the saved
   directory lacks the `COPY-INFO` that `restore-impd-db` requires.
   Mount `tank/imp` at a temporary directory as root.
   Move the interrupted database and its sidecar files aside. Install `imp.sqlite` and any saved
   `imp.sqlite-wal` from the first attempt's saved directory together under `db/`. Recover the saved
   secret values under `secrets/` with their original ownership and root-only access. Check SQLite
   integrity with the saved WAL present, then flush and unmount the dataset. Activate the original
   generation only after the original database is back in place. Expect impd to report the
   pre-restore guest inventory.

## 3. Roll the host back one generation

1. On the host, list the generations and choose the last known good one. If the imp-host image
   differs, take a fresh database copy and check its applied migrations against those in the target
   image's imp release. Check both `kysely_migration` and `kysely_migration_durable` if present. If
   you cannot confirm compatibility, [restore a database copy from the target image](#2-roll-impds-database-back).
   `restore-impd-db` activates that generation if needed. After the database restore, continue at
   step 3.

   ```sh
   nix-env -p /nix/var/nix/profiles/system --list-generations
   ```

2. Activating a generation can restart services. Keep access to the Onidel console during the
   switch. If the target generation can read the current database, select and activate that
   generation as root on `geoffcloud`. Expect the target generation to be current.

   ```sh
   nix-env -p /nix/var/nix/profiles/system --switch-generation <generation> &&
     systemd-run --collect --wait --pipe --quiet --service-type=exec --unit=rollback-geoffcloud \
       /nix/var/nix/profiles/system-<generation>-link/bin/switch-to-configuration switch
   ```

3. Check the service that prompted the rollback. Run the [post-restore checks](#after-any-restore)
   before returning traffic.

## 4. Recover a lost disk

Follow [Recover a lost disk](./lost-disk.md) to identify the failed disk, recover or replace it, and
check which stores survived. If k3s is intact on the pool, verify the cluster identity
before you use its existing kubeconfig.

## 5. Rebuild the cluster

Rebuild the cluster after losing k3s state. [Recover storage](./lost-disk.md) first only if the
pool is missing or damaged.

1. If the replacement k3s volume is empty,
   [bootstrap k3s on the mounted replacement volume](./lost-disk.md#lose-vdb). On the host, run
   `k3s kubectl get nodes` and wait for `Ready`. Check that you are on the fresh cluster before
   directing Pulumi to it.
2. From the repository root, run `bash scripts/connect-k3s.sh` to update `k3s-kubeconfig` in the
   `cloud` vault. Update the matching document in `cloud-deploy` before resuming automated applies.
   Keep `cluster` set to `managed` in the Pulumi stack.
3. Pause concurrent applies and record the expected loss in the
   [pre-apply drift check](./prod-apply.md#apply-by-hand). Confirm that the old cluster is gone
   before setting `PULUMI_K8S_DELETE_UNREACHABLE`, because Pulumi can discard state for objects
   whose cluster it cannot reach. From the approved revision, build the SDK and preview with the
   flag. Expect Pulumi to recreate the missing cluster objects. Stop if the plan includes
   unrelated changes.

   ```sh
   bun run sdk:build &&
     PULUMI_K8S_DELETE_UNREACHABLE=true bun run ops:preview -- --refresh --diff
   ```

4. Keep callers away from the replacement workloads before applying. Apply the reviewed plan after
   approval. Expect the namespaces and workloads to come back. Check the replacement claims with
   `k3s kubectl get pvc -A` on the host.

   ```sh
   PULUMI_K8S_DELETE_UNREACHABLE=true bun run ops:up -- --refresh
   ```

5. With the recovery flag unset, preview again with `bun run ops:preview -- --refresh --diff`. If
   you still see a change to a service-account token Secret, review and apply the change with
   `bun run ops:up -- --refresh`. Expect the next refreshed preview to show zero changes. Run
   `bun run ops:store-nixie-verify-kubeconfig` to replace nixie's verification kubeconfig for the
   new cluster.
6. [Restore the workload data](#restore-the-backed-up-workload-stores) before sending traffic to the
   replacement stores.

## Restore the backed-up workload stores

Pause deploys while you restore a store. Keep writers and other jobs off the destination until the
restore completes. On a fresh cluster, inspect the replacement claims before targeting them with a
live restore Job.

| Store       | Procedure                                                                                                  | Before reopening traffic                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| atc gateway | [Restore the gateway's SQLite state](./atc-gateway-backup-restore.md#restore).                             | Check gateway readiness and a client sign-in. Ask clients with grants issued after the snapshot to sign in again. |
| Boxxy       | [Restore the server store and public sign-in database](./boxxy.md#restore-from-a-backup).                  | Check the owner listener and read a known restored task. Check public sign-in if enabled.                         |
| Files       | [Restore the upload metadata and bytes together](./files.md#restore-the-live-claim).                       | Download a known file from the selected snapshot.                                                                 |
| Nixie       | [Restore the records with their keys](./nixie.md#restore-from-a-backup) using the original deployment key. | Check recovery while nixie is paused. Resume only with the owner's approval.                                      |
| Pepys       | [Restore the event log into Garage](#restore-the-pepys-event-log).                                         | Read a known event and check that the processor rebuilds the query store.                                         |

### Restore the Pepys event log

1. Scale `deployment/pepys-ingest`, `statefulset/pepys-host` and `deployment/pepys-s2` in the
   `pepys` namespace to zero. Leave Garage running. Suspend the backup CronJob and wait for any
   active backup to finish. Keep ingest stopped until you verify the replay.
2. Give the recovery client read access to R2 and read and write access to Garage. From the
   workstation, connect to Garage through a local port-forward to `svc/pepys-garage` in `pepys`. Use
   `rclone copy` from each backed-up R2 prefix into the corresponding empty Garage bucket. The
   [Pepys backup](./pepys-backup.md) uses a read-only Garage key to copy from Garage to R2. Run
   `rclone check --download` on the same paths and resolve any differences before restarting
   s2-lite.
3. Start s2-lite and the processor. Check that the processor replays a known event into the rebuilt
   query store, then restart ingest. Reinstall
   [the backup's Garage key](./pepys-backup.md#give-the-backup-its-garage-key) and run the backup
   before returning it to its normal schedule. On a fresh cluster,
   [sign Pepys API clients in again](./pepys-api.md#sign-a-client-in-to-the-api) if their OAuth
   state was lost.

## After any restore

1. Check the restored service through the route its callers use. For the current impd generation,
   check that `https://dash.impz.geoff.cloud/health` returns HTTP `200` from the tailnet.
2. Check for new metric samples and log entries from the restored services in
   [Grafana](./observe.md#check-alerts-metrics-and-logs-in-grafana).
3. Run `bun run ops:preview -- --refresh` after restoring normal workload settings. Expect zero
   changes. If drift remains, [account for it](./drift-check.md#answer-drift) before resuming
   applies. Record the recovery points, verification results and any data that could not be
   recovered.
