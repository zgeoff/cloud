# Restore geoff.cloud

Recover the smallest part of geoff.cloud that failed. Get the owner's approval for the recovery
points, outage and exact data you will replace before changing production. Keep writers, scheduled
backups and callers away from the stores you are recovering until you verify them. Consult
[Backup and recovery](../architecture/data/backup-and-recovery.md) to see what each recovery point
covers.

| What failed                             | Where to start                                             |
| --------------------------------------- | ---------------------------------------------------------- |
| A guest or its disk                     | [Restore a guest](#1-restore-imps-from-restic)             |
| The impd database or a schema upgrade   | [Roll back the database](#2-roll-impds-database-back)      |
| A host configuration change             | [Roll back the host](#3-roll-the-host-back-one-generation) |
| One of the host's two drives            | [Replace a drive](./ovh-server.md#replace-a-drive)         |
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
2. Follow [Install the OVH server](./ovh-server.md) from
   [Save the host's own files](./ovh-server.md#save-the-hosts-own-files) through
   [Run geoffcloud again](./ovh-server.md#run-geoffcloud-again). It erases `rpool` and keeps `tank`.
   Never use OVH's own reinstall, which erases both. If `tank` is lost too,
   [make the data pool](./ovh-server.md#make-the-data-pool) from the staging system before you run
   `geoffcloud` again.
3. If you couldn't save the host's Tailscale state, remove only its `geoffcloud` device in the
   Tailscale admin console, with the old host offline. You can drop a surviving identity if you
   remove the wrong device. Mint a single-use, pre-approved, non-ephemeral `tag:cloud` key. Keep
   `imp-geoffcloud` if `tank` survives. On the staging system, write the key to
   `/var/lib/tailscale/authkey` with mode `0600`, over SSH's stdin. After the host joins,
   [restore its tailnet address](./leak-response.md#keep-the-tailnet-addresses), and restart
   services that failed to bind.
4. If you couldn't save the ZFS key, [stage it from the vault](./tank-cloud.md#stage-the-key).
   Expect a 64-character key file with mode `0400`.
5. Check that both encryption roots unlock and that `/var/lib/rancher` and the host secret
   directories are mounted from the pool. You can reach the host even if it uses the wrong store. If
   either encryption root fails to unlock,
   [recover the key](./tank-cloud.md#if-the-key-fails-to-load-at-boot). Check the cluster UID
   through the host and the existing vault kubeconfig. Expect the original UID, a Ready node and the
   expected impd guests. If the CA or datastore is missing, diagnose the loss before
   [rebuilding the cluster](#5-rebuild-the-cluster). Run [the final checks](#after-any-restore).

### Recover the data pool

1. A pool that is only damaged can still give up data, so get the owner's approval before you give
   up on `tank`. The host needs `rpool` working first. If the drives are new or blank, make `tank`
   as [Make the data pool](./ovh-server.md#make-the-data-pool) says. That script refuses while the
   old third partitions exist, and only the owner can approve deleting them. If the key leaked, put
   a fresh approved key in the vault. Then
   [stage and verify the approved key](./tank-cloud.md#stage-the-key) before creating either
   encryption root. As root, create the encrypted `tank/imp`. Expect `tank` online and the guest key
   available.

   ```bash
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

## Go back to the Onidel VM

The Onidel VM that ran geoff.cloud before the OVH server stays on as the way back until the owner
cancels its plan. It is `geoffcloud-old` on the tailnet, and the flake builds its system as
`geoffcloud-onidel`. It runs no service. Its `tank` is exported, and holds the data as it was at
20:42 Melbourne time on 24 December 2026. Its ZFS key file and Tailscale state have names that end
in `.moved`, so a reboot starts no service. A reboot does end `geoffcloud-old`, and then only
Onidel's console reaches the VM.

Go back only on the owner's word, and only for a loss that nothing on the server or in the backups
covers, because you lose every write since that time. Two hosts must never run the services or hold
the `geoffcloud` identity at once. These steps are untested.

1. Disable the `Main` workflow with `gh workflow disable main.yml`. Never run
   `bun run ops:switch-host` from `main` while `geoffcloud` answers as the VM, because that installs
   the OVH server's boot setup on it.
2. Stop the OVH server. When it still answers, take its key and identity away first. Expect
   `tailscale ping 100.69.47.33` to get no reply afterwards. When it doesn't answer, have the owner
   power it off in the OVH control panel.

   ```bash
   ssh root@geoffcloud 'systemctl stop imp-host k3s kubepods.slice; k3s-killall.sh > /dev/null 2>&1
     systemctl stop atc-daemon preview model-gateway cloudflared-impz git-mirror-daemon git-mirror
     mv /var/lib/zfs-keys/tank.key /var/lib/zfs-keys/tank.key.back
     systemd-run --setenv=PATH="$PATH" --on-active=3 sh -c "systemctl stop tailscaled; mv /var/lib/tailscale /var/lib/tailscale.back; systemctl poweroff"'
   ```

3. Start the VM's services. nixie's sign-in to a ChatGPT plan changes at each refresh, so the owner
   may have to sign in again.

   ```bash
   ssh root@geoffcloud-old 'set -e
     mv /var/lib/zfs-keys/tank.key.moved /var/lib/zfs-keys/tank.key
     mv /var/lib/tailscale.moved /var/lib/tailscale; systemctl start tailscaled
     zpool import -N tank; systemctl restart tank-cloud-key imp-dataset-key
     systemctl start tank-cloud.target imp-host k3s multi-user.target timers.target
     k3s kubectl -n nixie scale statefulset nixie --replicas=1'
   ```

   Expect `tailscale ip -4` on the VM to print `100.69.47.33`, a Ready node and active services.

4. In a pull request, make `geoffcloud` in `nixos/flake.nix` the Onidel hardware again, and `host`
   in `packages/topology/constants.json` the VM's addresses. Move `deployed/host` to the commit that
   the VM records, merge, and enable the workflow. Then run [the final checks](#after-any-restore).
