# Recover a lost disk

If you lose geoffcloud's system disk (`vda`), its ZFS disk (`vdb`), or both, get the owner's approval
before restoring the live host. If the pool survives, choose software that can read its data before
booting from the recovered system disk. If you lose the pool, rebuild it before restoring guests and
cluster workloads. See [backup and recovery](../architecture/data/backup-and-recovery.md) for what
each backup covers.

## Lose `vda`

Keep `vdb` and the key that opens it. Before the first normal boot, identify the k3s version that
last wrote the surviving datastore and an impd image that can read the surviving database. Find the
pinned versions in the last deployed host revision. You need a working cluster for a regular
[host switch](../architecture/deployment/host-switches.md).

### Restore a system disk snapshot

Arrange rescue or console access before you start. We haven't rehearsed restoring a system disk
snapshot.

1. Choose an Onidel snapshot with a NixOS generation that can read both stores. If the k3s version
   is older than the one that wrote the datastore, or you cannot establish k3s compatibility,
   [reinstall the system disk](#reinstall-the-system-disk).
2. Restore the snapshot to the system disk in Onidel. If you need an older impd database for that
   generation, keep imp-host stopped before the first normal boot. Unlock the surviving pool and
   [roll back the database](./restore-geoff-cloud.md#2-roll-impds-database-back) with a copy for
   that generation. If you cannot keep imp-host stopped or lack a matching copy,
   [reinstall the system disk](#reinstall-the-system-disk) with compatible software.
3. At the first normal boot, select the matching generation in systemd-boot from the noVNC console.
   Check that the pool mounted, k3s can read the datastore, and impd lists the expected guests.
4. As root on the host, set the generation you checked as the boot default. Expect the same
   generation at the next boot.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --switch-generation <generation>
   /nix/var/nix/profiles/system/bin/switch-to-configuration boot
   ```

5. Run the [post-restore checks](./restore-geoff-cloud.md#after-any-restore). Check that a known
   workload still reads its data.

### Reinstall the system disk

1. Pick the checkout that runs compatible k3s and impd versions. Start the
   [installer](#boot-the-installer) and check that `nixos-anywhere` will format only `/dev/vda`.
2. In the Tailscale admin console, remove only the lost `geoffcloud` node. Mint a single-use,
   pre-approved, non-ephemeral `tag:cloud` key. The surviving pool still holds the identity for
   `imp-geoffcloud`.
3. Use the staging and install commands in [Reinstall geoffcloud](./reinstall-geoffcloud.md#steps).
   Skip the Pulumi key mint and the export from the old host. Stage only the `tag:cloud` key and the
   original ZFS key from `zfs-tank-key`. Pass the auth key to `cat` on stdin in a root-only staging
   file. Check that the staged ZFS key is 64 bytes before installing.
4. Detach the ISO after installation and boot from disk.
   [Restore the host's tailnet address](./leak-response.md#keep-the-tailnet-addresses), then restart
   services that failed to bind it. Expect `zpool status tank` to show the surviving pool, the
   encrypted datasets to unlock, and k3s and impd to read the existing state.
5. Follow [Apply by hand](./workflows.md#apply-by-hand) to reattach the `edge` firewall group.
   Expect the group to be the only change in the baseline drift and preview. Use
   `bun run ops:up -- --refresh` for the apply so it sees the detached group. Check that refresh
   shows no changes afterward.

## Lose `vdb`

Use the surviving NixOS installation, ZFS key and host tailnet identity. If you replaced both disks,
start with [Lose both disks](#lose-both-disks). The NixOS no-pool check tests boot and SSH without
the pool. We haven't rehearsed a full pool recovery.

Before you start, record the recovery point for each store. Read `manifest.json` from the selected
restic snapshot. Check which guests the snapshot includes and whether the manifest's `database`
field points to a copy. Keep any old impd offline while the replacement uses the same restic
repository. Keep the cluster's backup jobs and live writers from running during each workload
restore.

1. Ask Onidel to attach an empty replacement disk. Creating the pool erases the disk you name.
   Confirm that `/dev/vdb` is the replacement and that `/dev/vda` is the boot disk. Run the command
   as root on geoffcloud. Expect `zpool status tank` to show the new pool online.

   ```bash
   zpool create -O mountpoint=none -O compression=lz4 -O atime=off -O xattr=sa tank /dev/vdb
   ```

2. Create the guest dataset with the existing key. Expect `zfs get keystatus tank/imp` to show
   `available`.

   ```bash
   zfs create -o encryption=aes-256-gcm -o keyformat=hex \
     -o keylocation=file:///var/lib/zfs-keys/tank.key -o mountpoint=legacy tank/imp
   ```

3. [Create the datasets and format the k3s zvol](./tank-cloud.md#create-the-datasets). Expect both
   encryption roots to be available and the new zvol to hold an ext4 filesystem.
4. Mount the secrets and database backup datasets first. Create the source directories for the bind
   mounts before starting the target. Check that the guest secrets directory is on ZFS and
   `/var/lib/rancher` is on the new zvol.

   ```bash
   systemctl start "$(systemd-escape --path --suffix=mount /var/lib/tank-cloud/host-secrets)" \
     "$(systemd-escape --path --suffix=mount /var/lib/tank-cloud/imp-db-backups)" &&
     mountpoint -q /var/lib/tank-cloud/host-secrets &&
     mountpoint -q /var/lib/tank-cloud/imp-db-backups &&
     chmod 0700 /var/lib/tank-cloud/host-secrets /var/lib/tank-cloud/imp-db-backups &&
     install -d -m 0700 /var/lib/tank-cloud/host-secrets/{imp-host,atc-daemon} &&
     systemctl start tank-cloud.target &&
     findmnt --mountpoint /var/lib/imp-host/secrets &&
     findmnt --mountpoint /var/lib/rancher
   ```

5. If you came from [Lose both disks](#lose-both-disks), use the imp key you minted there and
   continue to step 6. Otherwise, remove the old `imp-geoffcloud` node in the Tailscale admin
   console. Mint a single-use, pre-approved, non-ephemeral `tag:imp` key there because Pulumi still
   points at the lost cluster.
6. From the checkout, send each imp-host file's contents on stdin to the mounted secrets directory.
   Use the existing repository and password. Expect `ok` for each file. Install the DNS token with
   `bash scripts/install-imp-dns-token.sh`, then
   [install impd's tunnel token](./workflows.md#install-impds-tunnel-token) and check that the
   connector is active.

   ```bash
   put() { bun run ops:host -- "mountpoint -q /var/lib/imp-host/secrets && cd /var/lib/imp-host/secrets && (umask 077 && cat > $1) && test -s $1 && chmod 400 $1 && echo ok"; }
   put tailscale-authkey # Paste the key, then press Ctrl-D.
   op read op://cloud/imp-restic/password | put backup-password
   printf '%s\n' \
     "IMP_BACKUP_REPOSITORY=s3:$(op read op://cloud/r2-backups/endpoint)/geoff-cloud-backups/imp/geoffcloud" \
     "AWS_ACCESS_KEY_ID=$(op read op://cloud/r2-backups/access-key-id)" \
     "AWS_SECRET_ACCESS_KEY=$(op read op://cloud/r2-backups/secret-access-key)" \
     "AWS_DEFAULT_REGION=auto" \
     | put imp-host.env
   ```

7. Start `imp-host`.
   [Set the replacement imp node's tailnet address](./leak-response.md#keep-the-tailnet-addresses),
   then restart imp-host so impd publishes DNS at that address. Expect HTTP `200` from
   `https://dash.impz.geoff.cloud/health` and the selected recovery point in `impz backup ls` inside
   the container.
8. If the selected backup has **no database copy**, add the guest secrets before restoring so impd
   can match grants to secrets by name. Use the declared bindings in `infra/impd/`, the host's
   atc profiles, [the preview setup](./preview.md#set-the-service-up), and
   [nixie's model secrets](./nixie.md#add-nixies-model-secrets-to-impd). Restore each value from its
   source. Check that every secret needed by the selected guests is present.
9. Restore the selected backup with `impz backup restore --all` inside imp-host. Pass
   `--at <backup_time_utc>` to select the recorded point. Expect the included guests to appear
   stopped. Record any excluded guests and skipped grants.

   If the backup **includes a database copy**, restore it before adding the secrets. Revoke any
   imported token that was revoked after the backup. Refill the imported secrets with
   `impz secret add <name> ... --replace` using their original bindings so their grants and token
   permissions survive. Restore missing secrets and reapply skipped grants with their original
   filters. Test the grants before starting a guest that needs them.

10. Before rebuilding the cluster, recover the credentials you and your services use to call impd.
    Keep each imported credential whose saved value still authenticates with the intended scope.
    If the restore skipped a record or you lost the value, replace the credential. Check the
    operator login and `cloud-prod-apply`. Check the credentials for the build and preview
    services, both atc daemons, and nixie. Check each replacement with `impz token whoami` using
    the consumer's stored credential.

    If the operator login fails, mint an unrestricted `manage` token inside imp-host and pipe it
    into `impz login https://dash.impz.geoff.cloud`. Verify `impd-prod-apply-token` in the `cloud`
    and `cloud-deploy` vaults. If you need to replace it, revoke any stale record, mint
    `cloud-prod-apply` with `--scope manage`, and save the same value in both vaults without
    printing it.

11. Restore the host's credential files. Use
    [Stage the build token](./agent-image.md#stage-the-build-token) and the credential commands in
    [Set the service up](./preview.md#set-the-service-up). If either token record was imported and
    its file is lost, revoke that record before minting. Reuse the webhook secret and GitHub App
    credentials. Restart preview directly after restoring the files. Check the build log and image
    list for a working `agent` alias. If a target pins a missing image,
    [build that commit](./agent-image.md#build-a-specific-commit) and verify the pin.

    Restore the atc daemon bearer from `op://cloud/atc-daemon-token/credential` to its encrypted
    bind mount before running the credential installer. The installer requires the host and vault
    copies to agree. Run `bun scripts/install-atc-gateway-credentials.ts` to check or mint
    `atc-cloud`. If the token record was imported but its file is lost, revoke that record first.
    [Restore the git clone token](./boxxy.md#add-a-repository), then start the daemon. Expect the
    daemon to authenticate and start a session.

    ```bash
    op read op://cloud/atc-daemon-token/credential | bun run ops:host -- 'mountpoint -q /var/lib/atc-daemon-secrets && (umask 077 && cat > /var/lib/atc-daemon-secrets/gateway-token) && test -s /var/lib/atc-daemon-secrets/gateway-token && chmod 0400 /var/lib/atc-daemon-secrets/gateway-token && echo ok'
    ```

12. On home-pc, if the `cloud` target needs a new credential, keep its configured token source, imp
    prefix and grantable secrets. Write the replacement to the configured file or environment source
    without printing it. For a file under `/run/credentials`, update the unit's source file. Restart
    the daemon if you changed a systemd credential or an environment value. Expect
    `impz token whoami` to show the intended token and a new session on `cloud` to start.
13. Check nixie's impd token against the value in its sops file. If you need to replace the token,
    [mint a new token into the file](./nixie.md#mint-nixies-impd-token) and land the change before
    applying the workloads. Preserve the original `deployment_key` for restoring nixie's data. Restore the
    model gateway's [control token](./model-gateway.md#set-up-the-control-token) and
    [plan route key](./model-gateway.md#add-the-chatgpt-plan-route) from the existing vault items.
    Restore the [drift check credentials](./drift-check.md#set-up-the-check). Check the model
    gateway status once the service starts.
14. Bootstrap k3s only after `findmnt --mountpoint /var/lib/rancher` shows the replacement zvol. The
    start guard requires the cluster CA and datastore, which the first start creates. Clear the
    guard in a runtime drop-in and remove the drop-in when the start attempt ends. Run this on
    geoffcloud as root.

    ```bash
    mountpoint -q /var/lib/rancher &&
      install -d /run/systemd/system/k3s.service.d &&
      (
        override=/run/systemd/system/k3s.service.d/first-start.conf
        trap 'rm -f "$override"; systemctl daemon-reload' EXIT
        printf '[Unit]\nAssertPathExists=\n' > "$override" &&
          systemctl daemon-reload &&
          systemctl start k3s
      )
    ```

    Expect `k3s kubectl get nodes` to show the node ready. Store the new kubeconfig with
    `bash scripts/connect-k3s.sh` and copy the updated document to `cloud-deploy` under the same
    name. Then [rebuild the cluster with Pulumi](./restore-geoff-cloud.md#5-rebuild-the-cluster).
    Expect the rebuilt claims and workloads to exist. Run
    `bun run ops:store-nixie-verify-kubeconfig` to issue nixie's verification kubeconfig for the new
    cluster.

15. Restore workload data before reopening traffic. Follow the
    [atc gateway restore](./atc-gateway-backup-restore.md#restore),
    [boxxy restore](./boxxy.md#restore-from-a-backup),
    [files restore](./files.md#restore-the-live-claim), and
    [nixie restore](./nixie.md#restore-from-a-backup). Use each runbook's checks before reopening
    that workload.

    For Pepys, keep ingest and consumers stopped while copying the backed-up R2 objects into the
    corresponding Garage bucket with a recovery credential that can write to it. See the
    [Pepys backup](./pepys-backup.md) for the copy from Garage to R2. Verify the object copy, then
    check that s2-lite can read a known event and that consumers can replay it into their empty
    stores. [Reinstall the backup's Garage key](./pepys-backup.md#give-the-backup-its-garage-key)
    before resuming backups. See
    [the event log and consumer progress](../architecture/data/event-ingest-and-queries.md#event-log-and-consumer-progress).

16. Run the [post-restore checks](./restore-geoff-cloud.md#after-any-restore). Check the restored
    guests, the workload restore results and the next backup runs. Record the recovery points used
    and anything you could not recover.

## Lose both disks

1. Gather the recovery credentials before reinstalling. Check access to the 1Password items for the
   ZFS key, the backup repositories and their passwords, and the Pulumi state and passphrase. You
   can use a replacement ZFS key because both encryption roots will be new.
2. [Boot the installer](#boot-the-installer). Remove both lost Tailscale nodes and mint a
   single-use, pre-approved, non-ephemeral key for each. Use `tag:cloud` for the host and `tag:imp`
   for the imp node.
3. Follow the staging and install commands in
   [Reinstall geoffcloud](./reinstall-geoffcloud.md#steps). Skip the Pulumi key mint and the export
   from the old host. Stage only the host auth key and the ZFS key on `vda`. Save the imp key for
   the pool restore.
4. Detach the ISO and boot from disk.
   [Restore the host's tailnet address](./leak-response.md#keep-the-tailnet-addresses). Expect SSH
   over the tailnet with k3s and imp-host stopped.
5. Follow [Lose `vdb`](#lose-vdb) with the imp key you minted in step 2. If you detached `edge` for
   the install, check that the cluster rebuild preview includes reattaching the group. Verify the
   firewall group when the rebuild completes.

### Boot the installer

1. Turn off Secure Boot and boot the NixOS installer ISO using
   [the reinstall runbook](./reinstall-geoffcloud.md#if-kexec-still-fails). Expect the installer
   login in noVNC.
2. In noVNC, set the VM's static address, route and DNS from the host configuration in
   `nixos/hosts/geoffcloud/`. Use `ip -br link` to find the installer interface. Install your public
   key in `/root/.ssh/authorized_keys` and start `sshd`.
3. If the `edge` group blocks SSH to the installer, detach it for the install. Verify the
   installer's SSH host key against the console before replacing the old entry and connecting.
   Expect root SSH at the VM's public address. After installation, SSH over the tailnet.

## Rehearse recovery on a scratch VM

Get approval to create and later delete a scratch VM. After either rehearsal, record the recovery
points, times and results. Delete the scratch VM even if the restore failed, and check in Onidel
that it is gone.

### Rehearse a system disk restore

1. Choose a disk at least as large as the snapshot. Arrange network isolation at the VM boundary
   before requesting the restore. The clone has the live host's static address and tailnet identity.
2. Restore the snapshot onto the isolated VM with Onidel. Use rescue boot to disable Tailscale,
   cloudflared, k3s and imp-host on the restored system.
3. Boot the clone and check the selected generation and service states from its console. Keep the
   VM's network isolation in place throughout the rehearsal. Leave the live pool detached from the
   clone.

### Rehearse an impd database or hq restore

1. Use a clean scratch VM with SQLite and restic. Keep source files and repositories read-only. Use
   `--no-lock` on every restic command.
2. For impd, copy the database and its `COPY-INFO` together. Check that the SHA-256 matches the
   source, SQLite reports `ok` in read-only mode, and the newest migration in `kysely_migration`
   matches `COPY-INFO`.
3. For hq, restore the selected snapshot from the `hq/` restic repository in nixie's R2 bucket. Load
   the password from `hq-restic` and R2 access from `r2-nixie-backup` without putting values on the
   SSH command line. Check that the restored `hq.db` is nonempty before running SQLite's read-only
   integrity check. Expect `ok`.

On 2026-10-16, we verified that the impd copy `imp-1.6.0-pre-2.0.3-20261015T214524` matched its
source checksum and passed the SQLite integrity check in 1.24 seconds. We restored hq snapshot
`f337c714` successfully in 15.76 seconds. We did not restore the root-disk snapshot
`pre-tank-cloud` because it did not fit the scratch disk.
