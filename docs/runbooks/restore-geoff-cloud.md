# Restore geoff.cloud

Recover the smallest part of geoff.cloud that failed. Get the owner's approval for the recovery
points, outage and exact data you will replace before changing production. Keep writers, scheduled
backups and callers away from the stores you are recovering until you verify them. Consult
[Backup and recovery](../architecture/data/backup-and-recovery.md) to see what each recovery point
covers.

> [!CAUTION]
> The host is the OVH server. [Recover a lost disk](#4-recover-a-lost-disk) and
> [Rehearse on a scratch VM](#rehearse-on-a-scratch-vm) are for the Onidel VM that ran geoff.cloud
> before it. Never run their `nixos-anywhere` or `zpool create` commands on the OVH server, because
> its two drives hold the system and `tank` together. To reinstall its system and keep `tank`,
> follow [Install the OVH server](./ovh-server.md). Where another section names Onidel's console,
> open the server's remote console (IPMI) in the OVH control panel.

| What failed                             | Where to start                                             |
| --------------------------------------- | ---------------------------------------------------------- |
| A guest or its disk                     | [Restore a guest](#1-restore-imps-from-restic)             |
| The impd database or a schema upgrade   | [Roll back the database](#2-roll-impds-database-back)      |
| A host configuration change             | [Roll back the host](#3-roll-the-host-back-one-generation) |
| The system disk, data disk or both      | [Recover a lost disk](#4-recover-a-lost-disk)              |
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
   integrity result of `ok`. Match the image digest in `imp-host.service` to `COPY-INFO`.
2. Include any generation switch in the owner's outage approval. Pause other host switches because
   switching generations can start impd. Block callers and run `systemctl stop imp-host`. Expect the
   container to stop and `findmnt -rn -S tank/imp` to return no mounts.
3. When you restore the copy, you replace the live database. If you choose a NixOS generation other
   than the one running, the restore sets the boot profile and activates that generation. Run
   `restore-impd-db /root/imp-db-backups/<copy> <generation>` as root on the host. Expect the
   matching imp-host to start and the command to report a saved `pre-restore-*` directory. If the
   command fails, follow
   [Continue an interrupted database restore](#continue-an-interrupted-database-restore).
4. Compare `impz list` with the recovery point. Keep unreferenced files until you reconcile the
   inventory because disks and checkpoints can remain after their database rows are gone. With impd
   up, run `bash scripts/check-impd-artifacts.sh root@geoffcloud` on generations that report
   artifact health. If `pv-base` has missing files, re-add the reference from the `preview-image`
   unit and recheck. Expect the intended guests and readable artifacts.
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
3. You can lose writes if you mix the saved database with a WAL from another attempt. To undo the
   rollback, keep imp-host stopped and mount `tank/imp` temporarily. Move the interrupted database
   and sidecars aside. Restore the first attempt's verified `imp.sqlite` and its saved WAL together
   under `db/`. Recover the first attempt's saved secret files with their original ownership and
   root-only access. Check SQLite integrity with the WAL present. Flush and unmount the dataset
   before activating the original generation. Expect SQLite to report `ok` and impd to show the
   pre-restore inventory. If you lack a complete saved pair, keep imp-host down and agree on a
   checked recovery point with the owner.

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
3. Keep the Onidel console open because activation can restart services or cut off SSH. As root on
   the host, select the checked generation and run the switch. Expect `/run/current-system` to
   resolve to the selected generation. If activation fails, check the running and boot generations
   at the console before retrying.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --switch-generation <generation> &&
     systemd-run --collect --wait --pipe --quiet --service-type=exec --unit=rollback-geoffcloud \
       /nix/var/nix/profiles/system-<generation>-link/bin/switch-to-configuration switch
   ```

4. After the switch, check the service that prompted the rollback and run
   [the final checks](#after-any-restore). A service can start even when it cannot read its data.
   Confirm you can use the service and read its data.

## 4. Recover a lost disk

### Recover the system disk

> [!CAUTION]
> These steps are for the Onidel VM. On the OVH server, follow
> [Install the OVH server](./ovh-server.md).

1. The system disk and pool have separate recovery points. If `vdb` survives, keep the original ZFS
   key and identify the k3s and impd versions that last wrote the pool. Use the deployed host
   revision or the running host. If you can reach the host, record the cluster's `kube-system`
   namespace UID and guest inventory. Expect a compatible boot generation or checkout before
   proceeding. If both disks are gone, confirm access to the backup repositories, passwords and
   Pulumi state first. You can use a replacement ZFS key for the new pool.
2. Onidel replaces the system disk and boots the VM after restoring a snapshot. Use a snapshot whose
   default generation can read both surviving stores. If you need another generation, require a way
   to hold the first boot in rescue until you can select it. Reinstall if you cannot establish
   compatibility or control the first boot. Open noVNC before
   [restoring the snapshot](https://kb.onidel.com/hc/kb/articles/1770981200-vm-snapshots#restoring-from-a-snapshot-full-vm-restore).
   Expect the checked generation to boot. If you selected a different generation, verify the stores
   before setting it as the default with
   `nix-env -p /nix/var/nix/profiles/system --switch-generation <generation>` and
   `/nix/var/nix/profiles/system/bin/switch-to-configuration boot`. Continue at step 6.
3. You will erase `/dev/vda` when you reinstall. If the old host still runs, take the approved
   [system disk snapshot](./host-switches.md#prepare-and-switch) and wait until it is available.
   Stop k3s, imp-host and the pool's import unit before exporting a surviving `tank`. If the pool is
   busy, stop the remaining users and unmount their filesystems before retrying without force. Ask
   the owner for Onidel console access if needed. Disable Secure Boot and boot the NixOS minimal
   installer ISO in noVNC. Set the static network settings from `nixos/hosts/geoffcloud/`, add your
   public key and start SSH. If `edge` blocks installer SSH, get approval to detach it for the
   install. Verify the installer's SSH host key against the console. Expect root SSH to the
   installer.
4. With the old host offline, remove only its `geoffcloud` device in the Tailscale admin console.
   You can drop a surviving identity if you remove the wrong device. Ask the owner for help if you
   lack console access. Mint a single-use, pre-approved, non-ephemeral `tag:cloud` key. Keep
   `imp-geoffcloud` if its pool survives. Stage the host key as `var/lib/tailscale/authkey` and the
   64-character hex ZFS key as `var/lib/zfs-keys/tank.key` in a private directory outside the
   checkout. Expect both files to be readable only by their owner and the ZFS key to have mode
   `0400`.
5. Disko formats the disk that the selected checkout specifies. Use `lsblk` and the checkout's Disko
   layout to confirm you will format only the system disk. From the repo root, run the install with
   the staged files. Expect the VM to stay in the installer after success. If the install fails
   after formatting, keep the ISO attached and inspect the target before rerunning any phase.

   ```bash
   nix run github:nix-community/nixos-anywhere -- \
     --flake '.?dir=nixos#geoffcloud-onidel' --phases disko,install \
     --extra-files "<staging_directory>" root@<installer_address>
   ```

6. After reinstalling, shut down the installer, detach the ISO and boot from disk. If Tailscale
   enrollment fails, use noVNC or rescue boot to check the installed network and staged key. Verify
   the host's SSH key because a changed key can mean you are connecting to the wrong host. If the
   address changed,
   [restore the host's tailnet address](./leak-response.md#keep-the-tailnet-addresses). Restart
   services that failed to bind. Expect tailnet SSH. Remove local staging files after enrollment. If
   the pool was lost, continue with [Recover the data disk](#recover-the-data-disk).
7. Check that both encryption roots unlock and that `/var/lib/rancher` and the host secret
   directories are mounted from the pool. You can reach the host even if it uses the wrong store. If
   either encryption root fails to unlock,
   [recover the key](./tank-cloud.md#if-the-key-fails-to-load-at-boot). Check the cluster UID
   through the host and the existing vault kubeconfig. Expect the original UID, a Ready node and the
   expected impd guests. If the CA or datastore is missing, diagnose the loss before
   [rebuilding the cluster](#5-rebuild-the-cluster).
8. If you detached `edge`, restore the public firewall. Follow
   [Apply by hand](./prod-apply.md#apply-by-hand) with refresh. Check that the plan reattaches the
   firewall. Expect tailnet SSH and no unexplained drift. Run
   [the final checks](#after-any-restore).

### Recover the data disk

> [!CAUTION]
> Step 1 is for the Onidel VM. Never run its `zpool create` on the OVH server. With two blank drives
> there, [install the server](./ovh-server.md) and
> [make the data pool](./ovh-server.md#make-the-data-pool) in its place. Then run only step 1's
> `zfs create`, and go on with step 2.

1. You will erase the disk you name when you create `tank`. After owner approval, have Onidel attach
   an empty replacement. Confirm `/dev/vdb` is that disk and `/dev/vda` is the boot disk. If the key
   leaked, put a fresh approved key in the vault. Then
   [stage and verify the approved key](./tank-cloud.md#stage-the-key) before creating either
   encryption root. As root, create `tank` and the encrypted `tank/imp`. If a command fails, inspect
   what it created before continuing. Expect `tank` online and the guest key available.

   ```bash
   zpool create -O mountpoint=none -O compression=lz4 -O atime=off -O xattr=sa tank /dev/vdb &&
     zfs create -o encryption=aes-256-gcm -o keyformat=hex \
       -o keylocation=file:///var/lib/zfs-keys/tank.key -o mountpoint=legacy tank/imp
   ```

2. Use the replacement pool because formatting an existing zvol destroys its cluster data. Follow
   steps 1 through 3 of [Create the datasets](./tank-cloud.md#create-the-datasets). Mount the host
   secrets and database backup datasets first. Create the bind sources for imp-host and atc on the
   mounted secrets dataset with mode `0700`. Start `tank-cloud.target`. Expect the secrets binds on
   ZFS and `/var/lib/rancher` on the replacement zvol before writing files or starting services.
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
   cannot account for the imports, get approval to retry on a clean destination. Keep the guests
   stopped until their grants work.
5. When you replace tokens, you can lock out consumers that still use the old values. Restore the
   operator login and verify the `cloud-prod-apply` token from `cloud-deploy`. If the operator login
   is lost, mint a manage token inside imp-host. Keep a saved token only if it authenticates with
   the intended scope. Revoke stale records before replacing lost values. Restore
   [build](./agent-image.md#stage-the-build-token) and [preview](./preview.md#set-the-service-up)
   credentials. Restore the atc daemon bearer from `cloud-deploy` to the encrypted bind before
   running `bun scripts/install-atc-gateway-credentials.ts`, which also restores the daemon's
   [GitHub token](./atc-gateway.md#check-the-daemons-github-token). On home-pc, update the existing
   cloud target credential source if its token changed. If the source uses a systemd credential,
   update the unit's source file and restart the daemon. Check
   [nixie's impd token](./nixie.md#mint-nixies-impd-token) before applying workloads and retain its
   original `deployment_key`. Restore the model gateway's
   [control token](./model-gateway.md#set-up-the-control-token) and
   [plan route key](./model-gateway.md#add-the-chatgpt-plan-route) from the existing vault items.
   [Restore drift credentials](./prod-apply.md#set-up-host-drift-credentials). Expect
   `impz tokens whoami` to confirm each recovered impd login. Then rebuild the cluster.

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
3. Pulumi can discard state for Kubernetes objects it cannot reach. Confirm the old cluster is gone
   and keep callers, writers and backups blocked through the rebuild. Use
   [Apply by hand](./prod-apply.md#apply-by-hand) to pause other applies and record baseline drift.
   Account for the cluster loss and any approved firewall reattachment. Set
   `PULUMI_K8S_DELETE_UNREACHABLE=true` only for the recovery preview and its approved refresh
   apply. Expect the plan to recreate missing objects and include only approved infrastructure
   changes. If the apply fails, inspect live objects and rerun the preview before retrying.
4. Check replacement claims with `k3s kubectl get pvc -A`. A bound claim can still hold an empty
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
   [files](./files.md#restore-the-live-claim) and [nixie](./nixie.md#restore-from-a-backup) restore
   procedures. Use the original nixie deployment key. Reapply any access revocations made after the
   selected backups. Expect gateway sign-in, a known Boxxy item, a known file download and verified
   nixie records while nixie is paused. Get the owner's approval before resuming nixie.
2. Pause ingest and backups before you [restore the event log](./pepys.md#restore-the-event-log)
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

## Rehearse on a scratch VM

1. Get the owner's approval to create and delete the scratch VM. Block inbound and outbound network
   access at the VM boundary before restoring the snapshot because the clone can take over the live
   host's address or identity on its first boot. If Onidel cannot block network access before the
   first boot, use an offline VM. Use a disk large enough for the snapshot and leave the live pool
   detached. Disable Tailscale, cloudflared, k3s and imp-host from rescue before booting the
   restored system. Expect to verify the generation and service states from the console while the VM
   stays isolated.
2. Use read-only source credentials and `restic --no-lock` for any repository access from a scratch
   VM so you leave backup locks and production data intact. For an impd copy, compare its checksum
   with the source and its newest migration with `COPY-INFO`. Expect both to match and SQLite
   integrity to report `ok` in read-only mode.
3. Record the recovery points and results before deleting the scratch VM because deletion discards
   the restored data and rehearsal evidence. Delete the approved scratch VM even if the rehearsal
   failed. Expect the VM to be gone in the provider console.
