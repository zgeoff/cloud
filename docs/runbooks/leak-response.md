# Respond to a leak

If someone may have copied a geoff.cloud credential, snapshot, disk or backup, check what else
they could read or change before choosing what to replace. Get the owner's approval through the
coordinating agent before deleting data, revoking access or interrupting service. Keep a tested
route back in before you replace a tailnet identity.

## Decide what leaked

1. Old snapshots can hold credentials you moved off the system disk. Check the deployed disk
   layout when Onidel took each snapshot. Treat uncertain move dates as exposure. Include SSH
   keys, Tailscale state and the ZFS wrapping key. Expect affected snapshot IDs and credentials. See
   [Host storage](../architecture/data/host-storage.md).
2. An Onidel account can expose running VMs as well as snapshots. Ask the owner to regain
   control and revoke unfamiliar access. Check reachable teams, API keys, snapshots and VMs.
   Treat both disks and their credentials as exposed if someone could access the running VM.
   Expect control of the account and an inventory of affected resources.
3. A copied data disk exposes unencrypted data and dataset metadata. Treat the whole pool as
   exposed if the wrapping key leaked with the disk or someone read the unlocked pool. If the
   disk and key both leaked, get approval for a recovery point and an empty replacement disk.
   [Recover the data disk](./restore-geoff-cloud.md#recover-the-data-disk) with fresh encryption roots and a fresh
   wrapping key. Expect both roots to unlock and services to pass their checks. If only the
   wrapping key leaked, [change the ZFS key](#change-the-zfs-key).
4. A storage credential can expose several repositories in one bucket. Check what someone could
   read or write, including hq in nixie's bucket. Check separately for a
   leaked restic password or encryption key. Treat encrypted backups as readable if the secrets
   needed to decrypt them also leaked. Expect an inventory of repositories, their exposed contents
   and any recovery points you still trust. See
   [Backup and recovery](../architecture/data/backup-and-recovery.md).

## Contain the leak

1. Deleting a snapshot removes a recovery point. Treat any downloaded copies as exposed. Tell
   the coordinating agent what you will delete, which access you will revoke and what will go offline. Get the
   owner's approval for those effects. Delete the approved snapshots by ID in the Onidel panel.
   Expect a fresh listing to omit those IDs.
2. Revocation can cut off the access you need to install a replacement. If someone is abusing a
   credential, get approval for immediate revocation and the outage. Otherwise, verify the
   replacement first if the issuer allows both credentials to work at once. If someone
   could modify the running host, recover a trusted host before installing replacement secrets.
   [Rotate stack credentials](./prod-apply.md#rotate-stack-credentials). Expect each consumer to
   work and each issuer to reject its old credential. See
   [Identity and credentials](../architecture/network/identity-and-credentials.md).

## Replace exposed tailnet identities

1. Removing a device cuts off its tailnet access. Ask the owner to open Onidel's noVNC console
   and verify root access without Tailscale. Keep the console open through
   enrollment. Expect a root shell on the installed host or a tested
   [rescue boot](./restore-geoff-cloud.md#recover-the-system-disk) that can mount its system disk.
2. Losing the old connection can block Pulumi. While the host and cluster are reachable,
   [apply by hand](./prod-apply.md#apply-by-hand) to replace the `geoffcloud-host` Tailscale key.
   If they are offline, have the owner [mint one in Tailscale](./restore-geoff-cloud.md#recover-the-system-disk). Transfer
   the key on stdin or stage it through rescue. Expect a nonempty, root-owned
   `/var/lib/tailscale/authkey` with mode `0600`. If only imp-host needs a new identity, go to step 4.
3. Get approval to reset the host, which disconnects SSH, puts imps to sleep and restarts the
   cluster. Ask the owner to remove the old `geoffcloud` device in Tailscale. From the console, stop
   `tailscaled` and remove `/var/lib/tailscale/tailscaled.state`, `/var/lib/tailscale/ssh` and
   `/etc/ssh/ssh_host_*`. If using rescue, remove those paths on the mounted system disk. Keep
   `/var/lib/tailscale/authkey` and boot the installed system. Expect a new device with
   `tag:cloud`. If the device fails to join, check Tailscale enrollment from the console. If the
   single-use key was consumed, stage a fresh one before retrying.
4. Stopping imp-host puts awake imps to sleep. If its identity leaked, get approval to stop it
   and remove its device. For a lost or untrusted pool, follow [data disk recovery](./restore-geoff-cloud.md#recover-the-data-disk).
   On a trusted pool, use that procedure to stage its fresh key. Stop imp-host and remove its
   old device in Tailscale. Temporarily mount `tank/imp` on the host and remove only
   `tailscale/tailscaled.state` from that mount. Unmount before starting imp-host. Expect a new
   `imp-geoffcloud` device with `tag:imp`. Check its container logs if enrollment fails.

### Keep the tailnet addresses

1. Services can fail to bind to a temporary address. In Tailscale's Machines page, set the node's
   IPv4 address to its address in `packages/topology/constants.json`. Expect the configured
   address in `tailscale ip -4` on that node.
2. A changed SSH key can point to the wrong host. If OpenSSH reports a change, verify the
   fingerprint from the console before running `ssh-keygen -R geoffcloud`. Check `systemctl --failed`
   and restart services that failed to bind. After moving imp-host, restart it so impd publishes
   DNS at its restored address. Expect SSH and affected services to work at their configured addresses.

## Move exposed restic backups

1. An exposed R2 key can let someone replace or delete backups. After approval, revoke it in
   Cloudflare and issue a bucket-scoped replacement. Verify recovery points if the old key allowed
   writes. If only ciphertext leaked, close the path that exposed the copy and stop here. Expect
   the compromised access to fail.
2. Changing a restic password keeps the master key. If the password or encryption key leaked,
   pause backup schedules and wait for active writers to finish. Initialize an empty repository
   with a fresh password at a fresh destination. For a cluster backup, use
   a fresh bucket and keep the repository paths Pulumi expects. Move nixie's data and key repositories
   together. Copy trusted snapshots you still need with `restic copy`. Isolate the old
   repositories. Expect the new repositories to have fresh master keys.
   See [Restic's key design](https://restic.readthedocs.io/en/v0.18.0/design.html).
3. A partial cutover can leave jobs writing to the old destination. For imp, update the mounted
   password and environment files using [the host file procedure](./restore-geoff-cloud.md#recover-the-data-disk). Keep
   unrelated entries. Get approval to restart `imp-host`, which puts awake imps to
   sleep. For cluster backups, update both vault copies and [apply by hand](./prod-apply.md#apply-by-hand).
   If the apply fails, check the live backup and restore settings before retrying. Check whether
   the apply resumed the schedule before starting a manual job. Expect writers and restore jobs
   to use the replacement settings.
4. Retiring a repository early can remove your last recovery point. Resume backups after the
   cutover and read from a fresh snapshot using the replacement credentials. For nixie, [test a restore](./nixie.md#test-a-restore) with a matching data and key set.
   Verify that you have a readable recovery point before asking the owner to approve retirement
   of the old repository. Revoke credentials found in backups whose contents were exposed.

## Change the ZFS key

If the wrapping key leaked and the data disk stayed under your control, change the wrapping key.
OpenZFS keeps the master keys during a wrapping key change. See
[OpenZFS key change limits](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-load-key.8.html).

1. Overwriting the only usable key can strand a root. If `/var/lib/zfs-keys/tank.key.new`
   exists, resume at step 2. Otherwise, as root, create it with a fresh 64-digit hex key and
   mode `0400`. Keep `tank.key` and save the old key securely before updating `zfs-tank-key` in
   `cloud`. Compare the vault copy with the staged file without printing the key. Expect a match.
2. A reboot during rotation can leave a root locked. Keep both files and defer reboot. Check each
   root's `keylocation` and `keystatus`. Test each saved key against each root with
   `zfs load-key -n -L file://<absolute-key-path> <encryption-root>`. If a file is missing, stage
   the matching vault or saved copy separately and repeat the test. If neither key opens a root,
   stop and check the saved copies. If staging left an invalid file and both roots accept the
   old key, move the invalid file aside and return to step 1. If the vault update failed,
   preserve the old key and retry with the verified staged key. Expect a tested key for each
   root and matching staged and vault copies of the new key.
3. Changing a root rewrites its wrapped key. Get approval first. For each of `tank/cloud` and `tank/imp` that has yet to pass the dry run with the staged key, load its
   current key if needed with `zfs load-key -L file://<absolute-key-path> <encryption-root>`. Run
   `zfs change-key -o keylocation=file:///var/lib/zfs-keys/tank.key.new <encryption-root>`.
   If a command fails, return to step 2. Expect both roots to pass a dry run with the staged key.
4. Replacing the boot key early can block services at the next boot. After both dry runs pass,
   rename a root-owned mode `0400` copy of the new key over `/var/lib/zfs-keys/tank.key`. Set both
   `keylocation` values to `file:///var/lib/zfs-keys/tank.key`. If a root is locked, load it
   with `zfs load-key <encryption-root>`. Expect both roots to report `available` and pass
   `zfs load-key -n` using their configured location.
   If interrupted, return to step 2 and keep every key file until both checks pass. If a reboot
   leaves a root locked, finish the rotation before
   [starting the mounts and services](./tank-cloud.md#if-the-key-fails-to-load-at-boot).
