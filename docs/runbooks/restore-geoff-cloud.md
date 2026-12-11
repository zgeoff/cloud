# Restore geoff.cloud

Recover the smallest failed part of geoff.cloud. Get the owner's approval for the recovery points,
outage and exact data you will replace before changing production. Keep writers, scheduled backups
and callers away from the stores you are recovering until you verify them. Consult
[Backup and recovery](../architecture/data/backup-and-recovery.md) to see what each recovery point
covers.

| What failed                             | Where to start                                             |
| --------------------------------------- | ---------------------------------------------------------- |
| A guest or its disk                     | [Restore a guest](#1-restore-imps-from-restic)             |
| The impd database or a schema upgrade   | [Roll back the database](#2-roll-impds-database-back)      |
| A host configuration change             | [Roll back the host](#3-roll-the-host-back-one-generation) |
| The system disk, data disk or both      | [Recover a lost disk](#4-recover-a-lost-disk)              |
| The k3s datastore, with the pool intact | [Rebuild the cluster](#5-rebuild-the-cluster)              |

## 1. Restore imps from restic

1. A backup can omit a guest or checkpoint. Run `podman exec imp-host impz backup ls` on the host.
   Expect the manifest for the selected UTC time to contain the guest and the checkpoints you need.
2. A restore under a name in use will fail. Run
   `podman exec imp-host impz backup restore <name> --at <backup_time_utc>`. If the name is taken,
   add `--as <spare_name>`. Expect the guest to appear stopped in `impz ls`.
3. The copy can resume the original guest's jobs against live services. Isolate the copy or stop the
   original and its writers before running `podman exec imp-host impz start <restored_name>`. Use
   the spare name if you supplied one. Expect to read known recovered data inside the guest before
   switching callers.

## 2. Roll impd's database back

1. A rollback discards later metadata and can revive revoked tokens. Record the current generation,
   guest inventory and changes to access since the copy. Choose a copy in `/root/imp-db-backups/`
   and a Podman generation whose imp-host image digest matches `COPY-INFO`. Expect an integrity
   result of `ok` and a matching image in the generation's `imp-host.service`.
2. A generation switch can start impd. Pause host switches, block callers and run
   `systemctl stop imp-host`. Expect the container to stop and `findmnt -rn -S tank/imp` to return
   no mounts.
3. The next command replaces the live database. Run
   `restore-impd-db /root/imp-db-backups/<copy> <generation>` as root on the host. Expect the
   matching imp-host to start and the command to report a saved `pre-restore-*` directory. If it
   fails, follow
   [Continue an interrupted database restore](#continue-an-interrupted-database-restore).
4. Disks and checkpoints can outlive their database rows. Compare `impz ls` with the recovery point.
   Keep unreferenced files until you reconcile the inventory. With impd up, run
   `bash scripts/check-impd-artifacts.sh root@geoffcloud` on generations that report artifact
   health. If `pv-base` has missing files, re-add the reference from the `preview-image` unit and
   recheck. Expect the intended guests and readable artifacts.
5. The restored database can grant access to clients you revoked. Reapply revocations while callers
   are blocked. Replace credentials issued after the copy and recover missing secret values from
   their original sources or the saved `secrets/` directory. Expect each consumer to authenticate
   with its intended scope and grants. Then run [the final checks](#after-any-restore).

### Continue an interrupted database restore

1. A reboot can start impd and migrate the database it finds. Stop imp-host again and verify the
   container exited. Keep the first attempt's saved directory and inspect the last restore step and
   the database on `tank/imp`. If the script removed the WAL before the rename, the old database may
   lack committed writes. If the script reached the rename, impd may have migrated the selected copy
   in place. Expect to identify the last completed step. If you cannot, recover from a known copy.
2. A retry can preserve an incomplete database as its new saved copy. To finish the rollback,
   unmount any leftover restore mount and rerun step 3 of
   [the database rollback](#2-roll-impds-database-back) with the original checked copy. Expect
   success and a separate saved directory. Continue with the inventory and access checks.
3. Mixing the saved database with a WAL from another attempt can lose writes. To undo the rollback,
   keep imp-host stopped and mount `tank/imp` temporarily. Move the interrupted database and
   sidecars aside. Restore the first attempt's verified `imp.sqlite` and its saved WAL together
   under `db/`. Recover the first attempt's saved secret files with their original ownership and
   root-only access. Check SQLite integrity with the WAL present. Flush and unmount the dataset
   before activating the original generation. Expect SQLite to report `ok` and impd to show the
   pre-restore inventory. If you lack a complete saved pair, keep imp-host down and agree on a
   checked recovery point with the owner.

## 3. Roll the host back one generation

1. An older binary can fail to read a newer store. Run
   `nix-env -p /nix/var/nix/profiles/system --list-generations` and select a known good generation.
   Check its k3s version against the live datastore. If its imp-host image differs, run
   `bash scripts/copy-impd-db.sh <label>` while imp-host is running and the backup destination is
   mounted. Compare the copy's applied migrations, including durable migrations if present, with the
   target imp release. Expect compatibility with both stores. If only impd is incompatible, use
   [the database rollback](#2-roll-impds-database-back) with a matching copy.
2. Activation can restart services or cut off SSH. Keep the Onidel console open. As root on the
   host, select the checked generation and run the switch. Expect `/run/current-system` to resolve
   to the selected generation. If activation fails, check the running and boot generations at the
   console before retrying.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --switch-generation <generation> &&
     systemd-run --collect --wait --pipe --quiet --service-type=exec --unit=rollback-geoffcloud \
       /nix/var/nix/profiles/system-<generation>-link/bin/switch-to-configuration switch
   ```

3. A service can start with unreadable data. After the switch, check the service that prompted the
   rollback and run [the final checks](#after-any-restore). Confirm you can use the service and read
   its data.

## 4. Recover a lost disk

### Recover the system disk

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
3. A reinstall erases `/dev/vda`. If the old host still runs, take the approved
   [system disk snapshot](./host-switches.md#prepare-and-switch) and wait until it is available.
   Stop k3s, imp-host and the pool's import unit before exporting a surviving `tank`. If the pool is
   busy, stop the remaining users and unmount their filesystems before retrying without force. Ask
   the owner for Onidel console access if needed. Disable Secure Boot and boot the NixOS minimal
   installer ISO in noVNC. Set the static network settings from `nixos/hosts/geoffcloud/`, add your
   public key and start SSH. If `edge` blocks installer SSH, get approval to detach it for the
   install. Verify the installer's SSH host key against the console. Expect root SSH to the
   installer.
4. Removing the wrong Tailscale device drops a surviving identity. With the old host offline, remove
   its `geoffcloud` device in the Tailscale admin console. Ask the owner for help if you lack
   console access. Mint a single-use, pre-approved, non-ephemeral `tag:cloud` key. Keep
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
     --flake '.?dir=nixos#geoffcloud' --phases disko,install \
     --extra-files "<staging_directory>" root@<installer_address>
   ```

6. A changed SSH host key can indicate a connection to the wrong machine. After reinstalling, shut
   down the installer, detach the ISO and boot from disk. If Tailscale enrollment fails, use noVNC
   or rescue boot to check the installed network and staged key. Verify the host's SSH key to
   confirm you are connecting to the right host. If the address changed,
   [restore the host's tailnet address](./leak-response.md#keep-the-tailnet-addresses). Restart
   services that failed to bind. Expect tailnet SSH. Remove local staging files after enrollment. If
   the pool was lost, continue with [Recover the data disk](#recover-the-data-disk).
7. A reachable host can be using the wrong store. Check that both encryption roots unlock and that
   `/var/lib/rancher` and the host secret directories are mounted from the pool. If either
   encryption root fails to unlock,
   [recover the key](./tank-cloud.md#if-the-key-fails-to-load-at-boot). Check the cluster UID
   through the host and the existing vault kubeconfig. Expect the original UID, a Ready node and the
   expected impd guests. If the CA or datastore is missing, diagnose the loss before
   [rebuilding the cluster](#5-rebuild-the-cluster).
8. Detaching `edge` changes the public firewall. If you detached it, follow
   [Apply by hand](./prod-apply.md#apply-by-hand) with refresh and check that the plan reattaches
   it. Expect tailnet SSH and no unexplained drift. Run [the final checks](#after-any-restore).

### Recover the data disk

1. Creating `tank` erases the disk you name. After owner approval, have Onidel attach an empty
   replacement. Confirm `/dev/vdb` is that disk and `/dev/vda` is the boot disk. Create `tank` and
   the encrypted legacy-mounted `tank/imp` as root. If a command fails, inspect what it created
   before continuing. Expect `tank` online and the guest key available.

   ```bash
   zpool create -O mountpoint=none -O compression=lz4 -O atime=off -O xattr=sa tank /dev/vdb &&
     zfs create -o encryption=aes-256-gcm -o keyformat=hex \
       -o keylocation=file:///var/lib/zfs-keys/tank.key -o mountpoint=legacy tank/imp
   ```

2. Formatting an existing zvol destroys the cluster data on it. Follow steps 1 through 3 of
   [Create the datasets](./tank-cloud.md#create-the-datasets) on the replacement pool. Mount the
   host secrets and database backup datasets first. Create the bind sources for imp-host and atc on
   the mounted secrets dataset with mode `0700`. Start `tank-cloud.target`. Expect the secrets binds
   on ZFS and `/var/lib/rancher` on the replacement zvol before writing files or starting services.
3. Two imp-host containers can clear each other's restic locks. Keep the old impd offline. Remove
   the lost `imp-geoffcloud` device and mint a single-use, pre-approved, non-ephemeral `tag:imp` key
   in the console. Stage `tailscale-authkey`, `imp-host.env` and `backup-password` on the mounted
   secrets bind. Recover the repository settings from `r2-backups` and the password from
   `imp-restic` in `cloud`. Send values on stdin and use root-only files. Set
   `IMP_BACKUP_FORGET=false` to prevent impd from pruning recovery points during recovery. Run
   `bash scripts/install-imp-dns-token.sh` once the secrets bind and environment file exist. Start
   imp-host with callers blocked.
   [Restore the imp node's tailnet address](./leak-response.md#keep-the-tailnet-addresses) and
   restart imp-host. Expect the selected snapshot in `podman exec imp-host impz backup ls`.
   [Install impd's tunnel token](./host-switches.md#install-impds-tunnel-token) before returning
   public MCP traffic.
4. Importing the database can revive revoked tokens. Read the selected snapshot's manifest and check
   its `database` field. If the snapshot has no database copy, add the guest secrets by name before
   restoring. On the empty destination run
   `podman exec imp-host impz backup restore --all --at <backup_time_utc>`. Expect the included
   guests stopped. If the restore imported a database copy, reapply revocations before refilling
   secrets. Use `impz secret add <name> ... --replace` with their original bindings. Record
   exclusions and reapply skipped grants with their original filters. If restore fails part way,
   inventory the imported credentials and guests before retrying. If access records imported
   successfully, restore missing guests by name from the same point. If you cannot account for the
   imports, get approval to retry on a clean destination. Keep the guests stopped until their grants
   work.
5. Replaced tokens can lock out consumers that still use the old values. Restore the operator login
   and verify the `cloud-prod-apply` token from both vaults. If the operator login is lost, mint a
   manage token inside imp-host. Keep a saved token only if it authenticates with the intended
   scope. Revoke stale records before replacing lost values. Restore
   [build](./agent-image.md#stage-the-build-token) and [preview](./preview.md#set-the-service-up)
   credentials. Restore the atc daemon bearer from `cloud` to the encrypted bind before running
   `bun scripts/install-atc-gateway-credentials.ts`. Restore
   [the git clone credential](./boxxy.md#add-a-repository) before starting the daemon. On home-pc,
   update the existing cloud target credential source if its token changed. If the source uses a
   systemd credential, update the unit's source file and restart the daemon. Check
   [nixie's impd token](./nixie.md#mint-nixies-impd-token) before applying workloads and retain its
   original `deployment_key`. Restore the model gateway's
   [control token](./model-gateway.md#set-up-the-control-token) and
   [plan route key](./model-gateway.md#add-the-chatgpt-plan-route) from the existing vault items.
   [Restore drift credentials](./prod-apply.md#set-up-host-drift-credentials). Expect
   `impz token whoami` to confirm each recovered impd login. Then rebuild the cluster.

## 5. Rebuild the cluster

1. Bypassing the k3s guard can initialize a blank cluster on the wrong disk. Confirm the old
   datastore is lost and `findmnt --mountpoint /var/lib/rancher` shows the intended zvol. Clear
   `AssertPathExists` with a runtime drop-in for one start attempt. Remove the drop-in and reload
   systemd when the attempt ends. Expect `k3s kubectl get nodes` to show Ready. If the start fails,
   check what k3s wrote before trying again.
2. Publishing the wrong kubeconfig can redirect applies to another cluster. Verify the fresh cluster
   before running `bash scripts/connect-k3s.sh`. Copy the resulting `k3s-kubeconfig` document from
   `cloud` to `cloud-deploy`. Check that both copies reach the fresh cluster because the kubeconfig
   directs applies. Keep the Pulumi cluster mode `managed`.
3. Pulumi can discard state for Kubernetes objects it cannot reach. Confirm the old cluster is gone
   and keep callers, writers and backups blocked through the rebuild. Use
   [Apply by hand](./prod-apply.md#apply-by-hand) to pause other applies and record baseline drift.
   Account for the cluster loss and any approved firewall reattachment. Set
   `PULUMI_K8S_DELETE_UNREACHABLE=true` only for the recovery preview and its approved refresh
   apply. Expect the plan to recreate missing objects and include only approved infrastructure
   changes. If the apply fails, inspect live objects and rerun the preview before retrying.
4. A bound claim can still hold an empty store. Check replacement claims with
   `k3s kubectl get pvc -A`. With the recovery flag unset, run
   `bun run ops:preview -- --refresh --diff`. Review and apply any remaining service-account token
   Secret change through the manual procedure. Run `bun run ops:store-nixie-verify-kubeconfig` once
   the verification account exists. Expect the new verification credential and a clean preview apart
   from recorded recovery holds. Restore workload data before removing those holds.

## Restore the backed-up workload stores

1. A restore can overwrite data written by a live service or race its backup. Pause deploys and
   backup jobs for each destination. Confirm each target claim against the replacement cluster. If
   the old volume files survived, keep them until you verify recovery. Follow the
   [atc gateway](./atc-gateway.md#restore-gateway-state), [Boxxy](./boxxy.md#restore-from-a-backup),
   [files](./files.md#restore-the-live-claim) and [nixie](./nixie.md#restore-from-a-backup) restore
   procedures. Use the original nixie deployment key. Reapply any access revocations made after the
   selected backups. Expect gateway sign-in, a known Boxxy task, a known file download and verified
   nixie records while nixie is paused. Get the owner's approval before resuming nixie.
2. Live ingest can overwrite recovered events.
   [Restore the event log](./pepys.md#restore-the-event-log) with ingest and backups paused. Expect
   a known event to replay into the query store before reopening ingest.

## After any restore

1. Healthy processes can still serve empty data or honor stale access. Check a known record, file or
   guest through each affected service. Check the caller's route with controlled access. For impd,
   expect HTTP `200` from `https://dash.impz.geoff.cloud/health` on the tailnet. Check
   [Grafana](./observe.md#check-alerts-metrics-and-logs-in-grafana) for fresh samples and logs.
   Reopen traffic only after the data, access and route checks pass.
2. An early backup can publish an empty or partial recovery. Restore normal workload settings,
   backup schedules and imp retention after verifying the stores. Check the next backup runs and run
   `bun run ops:preview -- --refresh`. Expect successful backups and zero changes.
   [Account for drift](./prod-apply.md#resolve-production-drift) before resuming applies. Record the recovery
   points, evidence and any data you could not recover.

## Rehearse on a scratch VM

1. A clone can take over the live host's address or identity on its first boot. Get the owner's
   approval to create and delete the scratch VM. Block inbound and outbound network access at the VM
   boundary before restoring the snapshot. If Onidel cannot arrange that before the first boot, use
   an offline VM. Use a disk large enough for the snapshot and leave the live pool detached. Disable
   Tailscale, cloudflared, k3s and imp-host from rescue before booting the restored system. Expect
   to verify the generation and service states from the console while the VM stays isolated.
2. A rehearsal can change backup locks or production data. Use read-only source credentials and
   `restic --no-lock` for any repository access from a scratch VM. For an impd copy, compare its
   checksum with the source and its newest migration with `COPY-INFO`. Expect both to match and
   SQLite integrity to report `ok` in read-only mode.
3. Deleting the scratch VM discards the restored data and rehearsal evidence. Record the recovery
   points and results first. Delete the approved scratch VM even if the rehearsal failed. Expect the
   VM to be gone in the provider console.
