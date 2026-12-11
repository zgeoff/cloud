# Leak response

If an Onidel snapshot, the Onidel account, a restic backup or the data disk leaks, start with the
section for what leaked. Check what else the same access exposed. Before you revoke access, delete a
snapshot, or restart a service, state the exact effect to the coordinating agent and get approval.
Check each replacement before you close the incident.

## An Onidel snapshot leaks

1. List the snapshots in the affected Onidel team. Match their creation times against the move of
   host credentials and k3s storage off the system disk. Use the
   [host storage layout](../architecture/data/host-storage.md) to identify what moved. If you cannot
   establish which credentials were on the snapshot, treat credentials from before the move as
   exposed.

   ```bash
   onidel() {
     curl -fsS -H @<(printf 'Authorization: Bearer %s\n' "$(op read op://cloud/onidel-api/credential)") "$@"
   }
   (set -o pipefail
    onidel https://api.cloud.onidel.com/snapshots | jq -r '.[] | [.id, .created_at, .name] | @tsv')
   ```

2. Delete the exposed snapshots by ID in the Onidel panel. This removes those recovery points from
   the account. Confirm the IDs are absent from a successful listing. Treat any downloaded copies as
   exposed.
3. [Rejoin the tailnet](#rejoin-the-tailnet) to revoke the host's leaked Tailscale identity and
   replace its SSH host keys. Treat the ZFS key in the snapshot as exposed. If the data disk leaked
   too, follow [A data disk leaks](#a-data-disk-leaks). Otherwise follow
   [Change the ZFS key](#change-the-zfs-key).
4. [Revoke exposed credentials](#revoke-exposed-credentials), including any that were moved off the
   system disk after the snapshot. Confirm their replacements work.

## The Onidel account leaks

1. Recover control in Onidel. Reset the login, enable a second factor and revoke unfamiliar access.
   Check which teams, keys and VMs the account could reach. Treat access to the running host as
   exposure of both disks and of the credentials used by the host and cluster.
2. Create a replacement API key. Update `onidel-api` in both `cloud` and `cloud-deploy`. Preview and
   apply through [Apply by hand](./workflows.md#apply-by-hand). Review the in-place provider key
   update and stop on unrelated changes. Revoke the old key in Onidel after the apply, then confirm
   `bun run drift` is clean with the old key revoked.
3. Inventory snapshots in every affected team. Follow steps 1 and 2 under
   [An Onidel snapshot leaks](#an-onidel-snapshot-leaks) to remove exposed recovery points.
4. If the running host was exposed, use [Restore geoff.cloud](./restore-geoff-cloud.md) to recover a
   trusted host before installing replacement secrets. Revoke exposed node identities, including
   the identity of imp-host if its state was exposed. Reclaim the nodes'
   [tailnet addresses](#keep-the-tailnet-addresses) after enrollment.
5. [Revoke exposed credentials](#revoke-exposed-credentials) and confirm their replacements work.

## Revoke exposed credentials

1. Inventory the affected host files, Kubernetes Secrets, impd credentials and backups. Use
   [Identity and credentials](../architecture/network/identity-and-credentials.md) to find who
   issues and uses each exposed credential.
2. Revoke each credential at its issuer. Deliver replacements with
   [Rotate a credential](./workflows.md#rotate-a-credential). For backup credentials, follow
   [A restic backup leaks](#a-restic-backup-leaks).
3. Verify each affected service with the replacement. Check that the issuer rejects the old
   credential.

## A restic backup leaks

1. Check what leaked. If a copy of the repository leaked, treat the encrypted data as exposed.
   Treat the contents as readable if the matching password or encryption key leaked too. Use the
   vault items below to find the affected backups. If nixie's R2 key leaked, check the whole bucket
   for other repositories, including hq's backup, which uses `hq-restic`.

   | Backup      | Restic password in `cloud` | R2 key in `cloud`       |
   | ----------- | -------------------------- | ----------------------- |
   | imp         | `imp-restic`               | `r2-backups`            |
   | atc gateway | `atc-gateway-restic`       | `r2-atc-gateway-backup` |
   | nixie data  | `nixie-restic`             | `r2-nixie-backup`       |
   | nixie keys  | `nixie-key-restic`         | `r2-nixie-backup`       |
   | files       | `files-restic`             | `r2-files-backup`       |
   | boxxy       | `boxxy-restic`             | `r2-boxxy-backup`       |

2. If an R2 key leaked, revoke it in Cloudflare and issue a replacement for the affected bucket.
   If the key allowed writes, check the old repository before using it for recovery. If only
   ciphertext leaked, check how the copy leaked and leave the password in place.
3. If a restic password or encryption key leaked, stop the affected backup writers and wait for
   active jobs to finish. Create a repository at a fresh destination with a new password and
   encryption key because [changing the old repository's password][restic-keys] leaves its
   encryption key in use. For a cluster backup, use a fresh bucket and a key scoped to it.
   Keep the repository paths that
   Pulumi expects. For nixie, move the data and key repositories together and check for a matching
   set. Keep any needed old recovery points isolated. Treat their data as exposed and revoke
   credentials contained in them.
4. Deliver the replacement settings and confirm that the writers have switched.

   - For imp, use the `put` helper under [Lose `vdb`](./lost-disk.md#lose-vdb) to install
     `backup-password` if it changed. Update `imp-host.env` with the selected repository and R2
     credentials. Keep the ACME contact entry and any other settings. Record the repository for
     future restores. Restart `imp-host` to load the settings. The restart puts awake imps to sleep.
   - For a cluster backup, update the affected 1Password items in `cloud` and `cloud-deploy`. Follow
     [Apply by hand](./workflows.md#apply-by-hand) and expect the affected backup and restore
     settings to change. Resume the backup schedule after the switch.

5. Find the new snapshot at its destination. For imp, run
   `bun run ops:host -- 'podman exec imp-host impz backup ls'`. For cluster backups, follow the
   backup and restore checks for [the gateway](./atc-gateway-backup-restore.md),
   [nixie](./nixie-backup.md), [files](./files.md), or [boxxy](./boxxy.md). Read data from the new
   snapshot with the replacement credentials before retiring old recovery points.

## A data disk leaks

1. Check whether the ZFS key leaked or someone gained access to the running host when `vdb` leaked.
   If only the disk leaked, assess the readable dataset metadata and public Git mirrors. Leave
   credentials stored solely in the encrypted datasets in place. See
   [Host storage](../architecture/data/host-storage.md).
2. If the key leaked or someone gained access to the host, treat the encrypted data and its
   credentials as exposed.
   [Revoke exposed credentials](#revoke-exposed-credentials) and rejoin affected tailnet nodes after
   removing their old identities. Recover into new encryption roots with fresh master keys. Use
   [Lose `vdb`](./lost-disk.md#lose-vdb) to rebuild on a replacement disk from trusted backups. See
   the [OpenZFS key change limits][zfs-keys].

## Rejoin the tailnet

1. Confirm that you can recover the host without its current Tailscale identity. Create a fresh
   `hostAuthKey` with the `geoffcloud-host` replacement from
   [the reinstall procedure](./reinstall-geoffcloud.md#steps). Use
   [Apply by hand](./workflows.md#apply-by-hand). Expect a new single-use key for `tag:cloud`.
2. Stage the key on the host while the old node is reachable. Expect `ok`.

   ```bash
   (cd infra && op run --env-file=../.env -- pulumi stack output --stack prod --show-secrets hostAuthKey) |
     bun run ops:host -- 'key=$(cat) && test -n "$key" && printf %s "$key" | install -m 600 /dev/stdin /var/lib/tailscale/authkey && echo ok'
   ```

3. Queue the local reset before you remove the node. The reset clears Tailscale state and OpenSSH
   host keys, then reboots. The reboot puts imps to sleep and restarts the cluster. Confirm that
   systemd started the timer.

   ```bash
   bun run ops:host -- 'systemd-run --on-active=120 --unit=tailnet-rejoin sh -c "systemctl stop tailscaled && rm -rf /var/lib/tailscale/tailscaled.state /var/lib/tailscale/ssh && rm -f /etc/ssh/ssh_host_* && systemctl reboot"'
   ```

4. Remove the old `geoffcloud` device in the Tailscale admin console before the timer fires. Confirm
   the old device disappears and a new device joins with `tag:cloud`. If the new device fails to
   join, use the independent recovery path to check the reset and Tailscale enrollment.
5. [Reclaim the IPv4 address](#keep-the-tailnet-addresses). Run `ssh-keygen -R geoffcloud` to clear
   the old cached OpenSSH key. Verify the new identity before trusting it. Check
   `bun run ops:host -- 'systemctl --failed'` and restart affected units after the address is back.
   Confirm the host and its services are reachable.

## Keep the tailnet addresses

1. In Tailscale's Machines page, edit the replacement node's IPv4 address to its `address` in
   `packages/topology/constants.json`.
2. Run `tailscale ip -4 <node>` from your machine. Expect the configured address before restarting
   services that bind to it.

## Change the ZFS key

If the wrapping key leaks, change it. OpenZFS keeps the master key and can leave the old wrapped key
on disk. If the disk leaked too, follow [A data disk leaks](#a-data-disk-leaks).

1. Generate a fresh key in a separate root-only file. Expect `ok`. If the file exists, resolve any
   interrupted rotation before you proceed.

   ```bash
   bun run ops:host -- 'umask 077; set -C; od -An -vtx1 -N32 /dev/urandom | tr -d " \n" > /var/lib/zfs-keys/tank.key.new && test "$(wc -c < /var/lib/zfs-keys/tank.key.new)" -eq 64 && echo ok'
   ```

2. Save the new key as the password in `zfs-tank-key` in `cloud`. Keep the old key file until both
   roots use the new key. Verify the vault copy against the staged file. Expect `same`.

   ```bash
   op item get zfs-tank-key --vault cloud --format json |
     jq -e --rawfile key <(ssh root@geoffcloud cat /var/lib/zfs-keys/tank.key.new) '
       select($key | test("^[0-9a-f]{64}$")) |
       (.fields[] | select(.id == "password" or .label == "password").value) = $key
     ' |
     op item edit zfs-tank-key --vault cloud >/dev/null
   op read --no-newline op://cloud/zfs-tank-key/password |
     bun run ops:host -- 'cmp - /var/lib/zfs-keys/tank.key.new && echo same'
   ```

3. On the host, change both roots to the staged key. Test each root with `zfs load-key -n` before
   replacing the boot key file. If a command fails, check both `keylocation` values and keep both
   files. Finish the change before rebooting.

   ```bash
   set -e
   cd /var/lib/zfs-keys
   for root in tank/cloud tank/imp; do
     zfs change-key -o keylocation=file:///var/lib/zfs-keys/tank.key.new "$root"
     zfs load-key -n "$root"
   done
   install -m 0400 tank.key.new tank.key.install
   mv tank.key.install tank.key
   for root in tank/cloud tank/imp; do
     zfs set keylocation=file:///var/lib/zfs-keys/tank.key "$root"
     zfs load-key -n "$root"
   done
   zfs get -H -o name,property,value keylocation,keystatus tank/cloud tank/imp
   ```

   Remove the staged copy once the boot key file passes both dry runs and `zfs get` reports
   `file:///var/lib/zfs-keys/tank.key` and `available` for both roots. If a root stays locked, follow
   [Recover a failed unlock](./tank-cloud.md#if-the-key-fails-to-load-at-boot).

[restic-keys]: https://restic.readthedocs.io/en/v0.18.0/design.html
[zfs-keys]: https://openzfs.github.io/openzfs-docs/man/v2.4/8/zfs-unload-key.8.html
