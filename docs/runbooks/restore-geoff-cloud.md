# Restore geoff.cloud

Recover the smallest part of geoff.cloud that failed. Before you restore a database or a snapshot
over live data, destroy or erase a disk, a pool, a volume or a backup, or revoke a credential, ask
the owner one question that names what is lost. Keep writers, scheduled backups and callers away
from the stores you are recovering until you verify them. Consult
[Backup and recovery](../architecture/data/backup-and-recovery.md) to see what each recovery point
covers.

| What failed                             | Where to start                                             |
| --------------------------------------- | ---------------------------------------------------------- |
| A guest or its disk                     | [Restore a guest](#1-restore-imps-from-restic)             |
| The impd database or a schema upgrade   | [Roll back the database](#2-roll-impds-database-back)      |
| A host configuration change             | [Roll back the host](#3-roll-the-host-back-one-generation) |
| One of the host's two drives            | [Replace a drive](./replace-a-drive.md)                    |
| The system pool, the data pool or both  | [Recover a lost pool](#4-recover-a-lost-pool)              |
| The k3s datastore, with the pool intact | [Rebuild the cluster](#5-rebuild-the-cluster)              |

## 1. Restore imps from restic

1. Run `podman exec imp-host impz backups list` on the host. Check the manifest for the selected UTC
   time because a backup can omit guests or checkpoints. Expect to find the guest and the
   checkpoints you need.
2. Use an unused name because the restore fails if the name is taken. Run
   `podman exec imp-host impz backups restore <name> --at <backup_time_utc>`. If the name is taken,
   add `--as <spare_name>`. Expect the guest to appear stopped in `impz list`.
3. Isolate the copy or stop the original guest and its writers because the copy can resume the
   original guest's jobs against live services. Then run
   `podman exec imp-host impz start <restored_name>`. Use the spare name if you supplied one. Check
   that you can read known recovered data inside the guest before switching callers.

## 2. Roll impd's database back

1. When you roll back, you discard later metadata and revoked tokens can work again. Record the
   current generation, guest inventory and changes to access since the copy. Choose a copy in
   `/root/imp-db-backups/` and a NixOS generation that runs imp-host under Podman. Check for an
   integrity result of `ok`. Match the image digest in `imp-host.service` to `COPY-INFO`. When
   `COPY-INFO` shows an `impVersion` before 9.0.0-rc.17, run step 3 with the `restore-impd-db` of
   the system that took the copy, at `<system>/sw/bin/restore-impd-db`.
2. Ask the owner while impd still runs: "May I restore impd's database from `<copy>`? Every change
   made in impd since that copy is lost." Then pause other host switches because switching
   generations can start impd. Block callers and run `systemctl stop imp-host`. Expect the container
   to stop and `findmnt -rn -S tank/imp` to return no mounts.
3. If you choose a NixOS generation other than the one running, the restore sets the boot profile
   and activates that generation. Run `restore-impd-db /root/imp-db-backups/<copy> <generation>` as
   root on the host. Expect the matching imp-host to start and the command to report a saved
   `pre-restore-*` directory. If the command fails, follow
   [Continue an interrupted database restore](#continue-an-interrupted-database-restore).
4. Compare `impz list` with the recovery point. Keep unreferenced files until you reconcile the
   inventory because disks and checkpoints can remain after their database rows are gone. With impd
   up, run `bash scripts/check-impd-artifacts.sh root@<geoffcloud_tailnet_address>` on generations
   that report artifact health. Expect the intended guests and readable artifacts.
5. Reapply revocations while callers are blocked because clients can regain access after the
   restore. Replace credentials issued after the copy and recover missing secret values from their
   original sources or the saved `secrets/` directory. Expect each consumer to authenticate with its
   intended scope and grants. Then run [the final checks](#after-any-restore).

### Continue an interrupted database restore

1. After a reboot, impd can start and migrate the database it finds. Stop imp-host again and verify
   the container exited. Keep the first attempt's saved directory. Inspect the last restore step and
   the database on `tank/imp`. If the script removed the WAL before the rename, the old database may
   lack committed writes. If the script reached the rename, impd may have migrated the selected copy
   in place. If you cannot identify the last completed step, recover from a known copy.
2. To finish the rollback, unmount any leftover restore mount. Rerun step 3 of
   [the database rollback](#2-roll-impds-database-back) with the original checked copy because a
   retry can save an incomplete database. Expect the command to succeed and save a separate
   directory. Continue with the inventory and access checks.
3. You can lose writes if you mix the saved database with a WAL from another attempt. Before you
   undo the rollback, ask the owner: "May I put back the database from before the restore? What impd
   wrote since is lost." To undo it, keep imp-host stopped and mount `tank/imp` temporarily. Move
   the interrupted database and sidecars aside. Restore the first attempt's verified `imp.sqlite`
   and its saved WAL together under `db/`. Recover the first attempt's saved secret files with their
   original ownership and root-only access. Check SQLite integrity with the WAL present. Flush and
   unmount the dataset before activating the original generation. Expect SQLite to report `ok` and
   impd to show the pre-restore inventory. If you lack a complete saved pair, keep imp-host down,
   pick a checked recovery point, and ask the question in step 2 of
   [the database rollback](#2-roll-impds-database-back) about it.

## 3. Roll the host back one generation

1. Run `nix-env -p /nix/var/nix/profiles/system --list-generations` and select a known good
   generation. Check its k3s version against the live datastore because older binaries can fail to
   read newer stores. If its imp-host image differs, run `bash scripts/copy-impd-db.sh <label>`
   while imp-host is running and the backup destination is mounted. Compare the copy's applied
   migrations, including durable migrations if present, with the target imp release. Expect
   compatibility with both stores. If only impd is incompatible, use
   [the database rollback](#2-roll-impds-database-back) with a matching copy.
2. An older atc can't start on a database that a newer one migrated. If the selected generation runs
   an older atc, put back
   [the copy from before the upgrade](../architecture/data/backup-and-recovery.md#the-atc-daemons-database).
   atc then no longer lists the sessions that started after that copy. As root on the host, run
   `grep '' /var/lib/atc-daemon/database-copies/*-before-*/last-version`. It prints the atc version
   that ran before each copy, or nothing after the colon for a version from before the host kept
   copies. Find the newest copy from the generation's atc version, and run
   `atc-daemon-database roll-back <time>` with the time in its name. atc stays down until the switch
   in the next step. Expect `put back`, or `so it stays` when no migration ran since.
3. Keep the server's remote console (IPMI) open in the OVH control panel because activation can
   restart services or cut off SSH. As root on the host, select the checked generation and run the
   switch. Expect `/run/current-system` to resolve to the selected generation. If activation fails,
   check the running and boot generations at the console before retrying.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --switch-generation <generation> &&
     systemd-run --collect --wait --pipe --quiet --service-type=exec --unit=rollback-geoffcloud \
       /nix/var/nix/profiles/system-<generation>-link/bin/switch-to-configuration switch
   ```

4. After the switch, check the service that prompted the rollback and run
   [the final checks](#after-any-restore). A service can start even when it cannot read its data.
   Confirm you can use the service and read its data.

## 4. Recover a lost pool

Each of the host's two drives holds half of the system pool `rpool` and half of the data pool
`tank`, so a dead drive loses neither. Come here when a pool is lost on both drives. None of these
steps has been rehearsed on the server.

### Recover the system pool

1. The system and `tank` have separate recovery points. If `tank` survives, keep the original ZFS
   key and identify the k3s and impd versions that last wrote it, from the revision that
   `deployed/host` names. If you can reach the host, record the cluster's `kube-system` namespace
   UID and guest inventory. Expect a checkout that can read both stores before proceeding. If both
   pools are gone, confirm access to the backup repositories, passwords and Pulumi state first. You
   can use a replacement ZFS key for the new pool.
2. Follow [Install the OVH server](./ovh-server.md) for a reinstall, up to step 12 of its install.
   It erases `rpool` and keeps `tank`. Never use OVH's own reinstall, which erases both.
3. If `tank` is lost too, make it again as step 1 of [Recover the data pool](#recover-the-data-pool)
   says, up to `create-tank`, which refuses while the old third partitions exist. The staging system
   isn't on the tailnet yet, so run each command through `installed` in the install's shell. Then
   run `installed zpool export tank`.
4. [Run geoffcloud again](./ovh-server.md#run-geoffcloud-again). It says what to do for each file
   you couldn't save. Keep the `imp-geoffcloud` device in Tailscale if `tank` survives. Restart the
   services that failed to bind to the tailnet address. If `tank` is new, skip step 5: continue with
   [Recover the data pool](#recover-the-data-pool), then
   [rebuild the cluster](#5-rebuild-the-cluster).
5. Check that both encryption roots unlock and that `/var/lib/rancher` and the host secret
   directories are mounted from the pool. You can reach the host even if it uses the wrong store. If
   either encryption root fails to unlock,
   [recover the key](./tank-cloud.md#if-the-key-fails-to-load-at-boot). Check the cluster UID
   through the host and the existing vault kubeconfig. Expect the original UID, a Ready node and the
   expected impd guests. If the CA or datastore is missing, diagnose the loss before
   [rebuilding the cluster](#5-rebuild-the-cluster). Run [the final checks](#after-any-restore).

### Recover the data pool

1. A pool that is only damaged can still give up data, so try to recover from it first. The host
   needs `rpool` working first. When the drives still have their third partitions, deleting them
   destroys what is left of `tank`, so ask the owner: "May I delete the `tank` partitions on both
   drives? Whatever is left on `tank` is lost." If the damaged pool is imported, run
   `zpool export tank` first. For each drive, clear the old pool's labels, because `create-tank`
   refuses a partition that holds data, and then delete the partition. `<drive>` is the drive that
   holds `tank-<a_or_b>`.

   ```bash
   zpool labelclear -f /dev/disk/by-partlabel/tank-<a_or_b> &&
     nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#gptfdisk --command sgdisk --delete=3 <drive>
   ```

   Make `tank` as [Make the data pool](./ovh-server.md#make-the-data-pool) says. Leave it imported
   on `geoffcloud-ovh`. If the key leaked, put a fresh key in the vault. Then
   [stage and verify the key](./tank-cloud.md#stage-the-key) before creating either encryption root.
   As root, create the encrypted `tank/imp`. Expect `tank` online and the guest key available.

   ```bash
   zfs create -o encryption=aes-256-gcm -o keyformat=hex \
     -o keylocation=file:///var/lib/zfs-keys/tank.key -o mountpoint=legacy tank/imp
   ```

2. Use only the replacement pool, because these steps format a zvol, and formatting an existing zvol
   destroys its cluster data. Follow steps 1 through 3 of
   [Create the datasets](./tank-cloud.md#create-the-datasets). Mount the host secrets and database
   backup datasets first. Create the bind sources for imp-host and atc on the mounted secrets
   dataset with mode `0700`. Start `tank-cloud.target`. Expect the secrets binds on ZFS and
   `/var/lib/rancher` on the replacement zvol before writing files or starting services.
3. Keep the old impd offline because two imp-host containers can clear each other's restic locks.
   Remove the lost `imp-geoffcloud` device and mint a single-use, pre-approved, non-ephemeral
   `tag:imp` key in the console. Stage `tailscale-authkey`, `imp-host.env` and `backup-password` on
   the mounted secrets bind. Recover the repository settings from `r2-backups` and the password from
   `imp-restic` in `cloud`. Send values on stdin and use root-only files. Set
   `IMP_BACKUP_FORGET=false` to prevent impd from pruning recovery points during recovery. Run
   `bash scripts/install-imp-dns-token.sh` once the secrets bind and environment file exist. Start
   imp-host with callers blocked.
   [Restore the imp node's tailnet address](./leak-response.md#keep-the-tailnet-addresses) and
   restart imp-host. Expect the selected snapshot in `podman exec imp-host impz backups list`.
   [Install impd's tunnel token](./host-switches.md#install-impds-tunnel-token) before returning
   public MCP traffic.
4. When you import the database, revoked tokens can work again. Read the selected snapshot's
   manifest and check its `database` field. If the snapshot has no database copy, add the guest
   secrets by name before restoring. On the empty destination run
   `podman exec imp-host impz backups restore --all --at <backup_time_utc>`. Expect the included
   guests stopped. If the restore imported a database copy, reapply revocations before refilling
   secrets. Use `impz secrets add <name> ... --replace` with the original secret bindings. Record
   exclusions and reapply skipped grants with their original filters. If the restore fails partway
   through, list the imported credentials and guests before retrying. If the restore imported the
   access records successfully, restore missing guests by name from the same recovery point. If you
   cannot account for the imports, retry on a clean destination. Before you erase the destination,
   ask the owner: "May I erase the partial restore? The guests and secrets in it are lost." Keep the
   guests stopped until their grants work.
5. When you replace tokens, you can lock out consumers that still use the old values. Restore the
   operator login and verify the `cloud-prod-apply` token from `cloud-deploy`. If the operator login
   is lost, mint a manage token inside imp-host. Keep a saved token only if it authenticates with
   the intended scope. Before you revoke stale records, ask the owner: "May I revoke these token
   records? They can't be restored." Revoke them before replacing lost values. Restore
   [build](./agent-image.md#stage-the-build-token) credentials. If `impz secrets list` lacks
   `stickybeak`, [restore impd's secret](./stickybeak.md#restore-impds-secret), because the
   installer below stops without it. Restore the atc daemon bearer from `cloud-deploy` to the
   encrypted bind before running `bun scripts/install-atc-gateway-credentials.ts`, which also
   restores the daemon's [GitHub token](./atc-gateway.md#check-the-daemons-github-token). On
   home-pc, update the existing cloud target credential source if its token changed. If the source
   uses a systemd credential, update the unit's source file and restart the daemon. Check
   [nixie's impd token](./nixie.md#check-the-impd-token) before applying workloads and retain its
   original v2 root key. [Restore drift credentials](./prod-apply.md#set-up-host-drift-credentials).
   Expect `impz tokens whoami` to confirm each recovered impd login. Then rebuild the cluster.

## 5. Rebuild the cluster

1. Confirm the old datastore is lost and `findmnt --mountpoint /var/lib/rancher` shows the intended
   zvol. If you bypass the k3s guard, you can initialize a blank cluster on the wrong disk. Clear
   `AssertPathExists` with a runtime drop-in for one start attempt. Remove the drop-in and reload
   systemd when the attempt ends. Expect `k3s kubectl get nodes` to show Ready. If the start fails,
   check what k3s wrote before trying again.
2. Verify the fresh cluster before running `bun scripts/connect-k3s.ts`. If you publish the wrong
   kubeconfig, you can apply changes to another cluster. Check that the resulting `k3s-kubeconfig`
   document in `cloud-deploy` reaches the fresh cluster, because applies use the kubeconfig. Keep
   the Pulumi cluster mode `managed`.
3. Before any Pulumi run, pause automation and other applies. Keep callers, writers and backup jobs
   blocked. Pulumi reads `nixie/nixie-data` before it registers the managed claim. A fresh cluster
   cannot pass that check with the lost claim's UID.
4. Manually provision isolated replacement storage on the verified cluster. Check the `nixie`
   namespace and `local-path-retain` StorageClass, creating them if missing with the repo's
   settings. Require the local-path provisioner, `Retain` and `WaitForFirstConsumer`. Create
   `nixie-data` there with that class, `ReadWriteOnce` and 10 GiB. If a claim already exists, stop
   and identify its contents before proceeding.
5. Mount the claim at `/data` in an isolated recovery pod to trigger binding. Verify the bound
   volume and empty destination. Keep the pod off production impd and out of service endpoints.
   Fetch the chosen snapshot from the `nixie-store` repository with restic, and
   [restore it](https://github.com/zgeoff/nixie/blob/v0.195.3/docs/runbooks/backup-and-restore.md#restore)
   by hand with the original v2 root key. Use `/data/nixie.db` and `/data/files`. Verify the store
   opens held, check the restore point and files, then stop the recovery process and unmount the
   claim. Never resume the trial server.
6. Record the cluster, claim, bound volume, restore evidence and UID from
   `k3s kubectl -n nixie get pvc nixie-data -o jsonpath='{.metadata.uid}'`. Check that binding. Then
   update the vault item referenced by `NIXIE_IMPORTED_CLAIM_UID` with that UID. Verify it against
   the bound claim again before rollout. Never bypass the guard or register an empty claim.
7. Pulumi can discard state for Kubernetes objects it cannot reach. Confirm the old cluster is gone.
   Use [Apply by hand](./prod-apply.md#apply-by-hand) to record baseline drift. Verify Pulumi tracks
   the manually provisioned objects under their existing identities. If the preview would recreate
   or replace them, stop, reconcile the state and preview again. Account for the cluster loss and
   any firewall reattachment. Set `PULUMI_K8S_DELETE_UNREACHABLE=true` only for the recovery preview
   and its refresh apply. Expect the plan to recreate missing objects and include no other
   infrastructure change. If the apply fails, inspect live objects and rerun the preview before
   retrying.
8. Check replacement claims with `k3s kubectl get pvc -A`. A bound claim can still hold an empty
   store. With the recovery flag unset, run `bun run ops:preview -- --refresh --diff`. Review and
   apply any remaining service-account token Secret change through the manual procedure. Run
   `bun run ops:store-nixie-verify-kubeconfig` once the verification account exists. Expect the new
   verification credential and a clean preview apart from recorded recovery holds. Restore workload
   data before removing those holds.

## Restore the backed-up workload stores

1. Pause deploys and backup jobs for each destination. During a restore, you can overwrite live
   writes or interfere with a running backup. Confirm each target claim against the replacement
   cluster. If the old volume files survived, keep them until you verify recovery. Follow the
   [atc gateway](./atc-gateway.md#restore-gateway-state), [Boxxy](./boxxy.md#restore-from-a-backup),
   and [files](./files.md#restore-the-live-claim) restore procedures. If you already restored Nixie
   during the cluster rebuild, verify that store without restoring it again. Otherwise
   [recover nixie](./nixie.md#recover-nixie). Reapply any access revocations made after the selected
   backups. Expect gateway sign-in, a known Boxxy item, a known file download and verified nixie
   records while nixie is paused, then resume nixie.
2. [Restore the host state](./host-state-backup.md#restore-after-you-lose-the-host), such as the atc
   daemon's and Grafana's databases. Expect a session or a dashboard you know.
3. Pause ingest and backups before you [restore the event log](./pepys.md#restore-the-event-log)
   because live ingest can overwrite recovered events. Expect a known event to replay into the query
   store before reopening ingest.

## After any restore

1. Check a known record, file or guest through each affected service. A healthy process can still
   serve empty data or honor stale access. Check the caller's route with controlled access. For
   impd, expect HTTP `200` from `https://dash.impz.geoff.cloud/health` on the tailnet. Check
   [Grafana](./observe.md#check-alerts-metrics-and-logs-in-grafana) for fresh samples and logs.
   Reopen traffic only after the data, access and route checks pass.
2. Verify the stores before restoring normal workload settings, backup schedules and imp retention.
   If you back up too soon, you can publish an empty or partial recovery. Check the next backups and
   run `bun run ops:preview -- --refresh`. Expect successful backups and zero changes.
   [Account for drift](./prod-apply.md#resolve-production-drift) before resuming applies. Record the
   recovery points, evidence and any data you could not recover.

## Rehearse a restore

1. Restore into a scratch folder, a scratch namespace or a throwaway imp that no live service reads.
   Never rehearse on a machine that holds a copy of the host's Tailscale state, tunnel tokens or
   secrets while it can reach a network, because it can take over the live host's identity.
2. Use read-only source credentials and `restic --no-lock` for any repository access, so you leave
   backup locks and production data intact. For an impd copy, compare its checksum with the source
   and its newest migration with `COPY-INFO`. Expect both to match and SQLite integrity to report
   `ok` in read-only mode.
3. Record the recovery points and results before you delete the restored data, because deletion
   discards the evidence. Delete it even if the rehearsal failed.
