# Respond to a leak

If someone may have copied a geoff.cloud credential, snapshot, disk or backup, check what else they
could read or change before choosing what to replace. Before you delete data or revoke a credential,
ask the owner one question that names what is lost. Before you replace a tailnet identity, test
another way to get back in.

## Decide what leaked

1. If a drive left the server, or someone copied one, treat everything on both pools as exposed.
   Each drive holds the ZFS key beside its half of `tank`, along with the SSH host keys, the
   Tailscale state and every credential on the host. Expect a list of those credentials. See
   [Host storage](../architecture/data/host-storage.md).
2. If someone accessed the OVH account, ask the owner to regain control and revoke unfamiliar
   access. Check which users, API keys and servers someone could reach through the account. It can
   start the server in rescue mode and open its remote console, so treat both drives and their
   credentials as exposed. Expect control of the account and an inventory of affected resources.
3. If the data and the key both leaked, changing the key protects nothing already copied. Replace
   the exposed credentials. A new data pool destroys the old one and needs a recovery point, so ask
   the owner: "May I make a new data pool? Whatever the recovery point lacks is lost."
   [Recover the data pool](./restore-geoff-cloud.md#recover-the-data-pool) with fresh encryption
   roots and a fresh wrapping key. Expect both roots to unlock and services to pass their checks. If
   only the wrapping key leaked, [change the ZFS key](#change-the-zfs-key).
4. If a storage credential leaked, check what someone could read or write in each repository. Check
   for several repositories in the same bucket, including hq in nixie's bucket. Check separately for
   a leaked restic password or encryption key. Treat encrypted backups as readable if the secrets
   needed to decrypt them also leaked. Expect an inventory of repositories, their exposed contents
   and any recovery points you still trust. See
   [Backup and recovery](../architecture/data/backup-and-recovery.md).
5. Until the owner cancels its plan, the [Onidel VM](./onidel-vm.md) and its snapshots still hold
   old copies of the data, the key and the credentials. If someone accessed the Onidel account,
   check which API keys, snapshots and VMs they could reach, and treat both of the VM's disks as
   exposed. An old snapshot can still contain credentials you moved off the system disk. Expect the
   affected snapshot IDs.

## Contain the leak

1. Treat any downloaded copies as exposed. You lose a recovery point for each snapshot you delete.
   Ask the owner: "May I delete these snapshots and revoke this access? Neither can be restored."
   Name each one, and what will go offline. Delete those snapshots by ID in the Onidel panel. Expect
   a fresh listing to omit those IDs.
2. If someone is abusing a credential, ask the owner: "May I revoke it now? It can't be restored,
   and its consumers fail until they get a replacement." Otherwise, if the issuer allows both
   credentials to work at once, verify the replacement before revoking the old credential because
   you may need the access to install the replacement. If someone could modify the running host,
   recover a trusted host before installing replacement secrets.
   [Rotate stack credentials](./prod-apply.md#rotate-stack-credentials). Expect each consumer to
   work and each issuer to reject its old credential. See
   [Identity and credentials](../architecture/network/identity-and-credentials.md).

## Replace exposed tailnet identities

1. Before you remove a device and cut off its tailnet access, ask the owner to open the server's
   remote console (IPMI) in the OVH control panel and verify root access without Tailscale. Keep the
   console open through enrollment. Expect a root shell on the installed host or a tested OVH rescue
   boot that can mount `rpool`.
2. While the host and cluster are reachable, [apply by hand](./prod-apply.md#apply-by-hand) to
   replace the `geoffcloud-host` Tailscale key. You may be unable to use Pulumi once you lose the
   old connection. If the host and cluster are offline, ask the owner to
   [mint a key in Tailscale](./restore-geoff-cloud.md#recover-the-system-pool). Transfer the key on
   stdin or stage it through rescue. Expect a nonempty, root-owned `/var/lib/tailscale/authkey` with
   mode `0600`. If only imp-host needs a new identity, go to step 4.
3. When you reset the host, you disconnect SSH, put imps to sleep and restart the cluster. Ask the
   owner: "May I reset the host's tailnet identity and SSH host keys? The old ones can't be
   restored." Ask the owner to remove the old `geoffcloud-ovh` device in Tailscale. From the
   console, stop `tailscaled` and remove `/var/lib/tailscale/tailscaled.state`,
   `/var/lib/tailscale/ssh` and `/etc/ssh/ssh_host_*`. If using rescue, remove those paths on the
   mounted system pool. Keep `/var/lib/tailscale/authkey` and boot the installed system. Expect a
   new device with `tag:cloud`. If the device fails to join, check Tailscale enrollment from the
   console. If the single-use key was consumed, stage a fresh one before retrying.
4. If the imp-host identity leaked, stop imp-host and remove its device, which puts awake imps to
   sleep. First ask the owner: "May I remove the `imp-geoffcloud` device? Its identity can't be
   restored." For a lost or untrusted pool, follow
   [data pool recovery](./restore-geoff-cloud.md#recover-the-data-pool). On a trusted pool, use that
   procedure to stage its fresh key. Stop imp-host and remove its old device in Tailscale.
   Temporarily mount `tank/imp` on the host and remove only `tailscale/tailscaled.state` from that
   mount. Unmount before starting imp-host. Expect a new `imp-geoffcloud` device with `tag:imp`.
   Check its container logs if enrollment fails.

### Keep the tailnet addresses

1. On Tailscale's Machines page, set the node's IPv4 address to the address in
   `packages/topology/constants.json` because services can fail to bind to a temporary address.
   Expect the configured address in `tailscale ip -4` on that node.
2. If OpenSSH reports a changed host key, verify the fingerprint from the console before running
   `ssh-keygen -R` for `geoffcloud-ovh` and for its tailnet address. You may have reached the wrong
   host. Check `systemctl --failed` and restart services that failed to bind. After moving imp-host,
   restart it so impd publishes DNS at its restored address. Expect SSH and affected services to
   work at their configured addresses.

## Move exposed restic backups

1. If an R2 key leaked, ask the owner: "May I revoke the leaked R2 key? It can't be restored."
   Revoke the key in Cloudflare and issue a bucket-scoped replacement. If the old key allowed
   writes, verify recovery points because someone could have replaced or deleted backups. If only
   ciphertext leaked, close the path that exposed the copy and stop here. Expect the compromised
   access to fail.
2. If the restic password or encryption key leaked, pause backup schedules and wait for active
   writers to finish. Restic keeps the master key when you change a repository's password.
   Initialize an empty repository with a fresh password at a fresh destination. For a cluster
   backup, use a fresh bucket and keep the repository paths Pulumi expects. Copy trusted snapshots
   you still need with `restic copy`. Isolate the old repositories. Expect the new repositories to
   have fresh master keys. See
   [Restic's key design](https://restic.readthedocs.io/en/v0.18.0/design.html).
3. For imp, update the mounted password and environment files using
   [the host file procedure](./restore-geoff-cloud.md#recover-the-data-pool). Keep unrelated
   entries. Restart `imp-host`, which puts awake imps to sleep. For cluster backups, update both
   vault copies and [apply by hand](./prod-apply.md#apply-by-hand). Jobs can keep writing to the old
   destination if you update only some settings. If the apply fails, check the live backup and
   restore settings before retrying. Check whether the apply resumed the schedule before starting a
   manual job. Expect writers and restore jobs to use the replacement settings.
4. After you switch to the new repository, resume backups and read from a fresh snapshot using the
   replacement credentials. For Nixie,
   [test only on scratch storage](./nixie.md#test-a-backup-on-scratch-storage). Leave the live claim
   untouched. Verify that you have a readable recovery point. Then ask the owner: "May I retire the
   old repository? Its snapshots are lost." You could lose your last recovery point if you retire
   the old repository too early. Revoke credentials found in backups whose contents were exposed,
   after you ask the owner: "May I revoke these credentials? They can't be restored."

## Change the ZFS key

If the wrapping key leaked and both drives stayed under your control, change the wrapping key.
OpenZFS keeps the master keys during a wrapping key change. See
[OpenZFS key change limits](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-load-key.8.html).

1. If `/var/lib/zfs-keys/tank.key.new` exists, resume at step 2. Otherwise, as root, create the file
   with a fresh 64-digit hex key and mode `0400`. Keep `tank.key` and save the old key securely
   before updating `zfs-tank-key` in `cloud`. If you overwrite the only usable key, you can lose
   access to an encryption root. Compare the vault copy with the staged file without printing the
   key. Expect a match.
2. Keep both files and defer reboot because a reboot during rotation can leave an encryption root
   locked. Check each root's `keylocation` and `keystatus`. Test each saved key against each root
   with `zfs load-key -n -L file://<absolute-key-path> <encryption-root>`. If a file is missing,
   stage the matching vault or saved copy separately and repeat the test. If neither key opens a
   root, stop and check the saved copies. If staging left an invalid file and both roots accept the
   old key, move the invalid file aside and return to step 1. If the vault update failed, preserve
   the old key and retry with the verified staged key. Expect a tested key for each root and
   matching staged and vault copies of the new key.
3. Rewrite the wrapped key on each encryption root that needs it. For each of `tank/cloud` and
   `tank/imp` that has yet to pass the dry run with the staged key, load its current key if needed
   with `zfs load-key -L file://<absolute-key-path> <encryption-root>`. Run
   `zfs change-key -o keylocation=file:///var/lib/zfs-keys/tank.key.new <encryption-root>`. If a
   command fails, return to step 2. Expect both roots to pass a dry run with the staged key.
4. Wait for both dry runs to pass because replacing the boot key early can block services at the
   next boot. Rename a root-owned mode `0400` copy of the new key over `/var/lib/zfs-keys/tank.key`.
   Set both `keylocation` values to `file:///var/lib/zfs-keys/tank.key`. If a root is locked, load
   it with `zfs load-key <encryption-root>`. Expect both roots to report `available` and pass
   `zfs load-key -n` using their configured location. If interrupted, return to step 2 and keep
   every key file until both checks pass. If a reboot leaves a root locked, finish the rotation
   before [starting the mounts and services](./tank-cloud.md#if-the-key-fails-to-load-at-boot).
5. Keep the saved old key until every [copy on the home server](./home-copy.md) opens with the new
   one. On `geoffcloud-ovh`, run `systemctl start home-copy-sender.service`. Then stage the new key
   in `/run` on the home server, as step 1 of [Restore a dataset](./home-copy.md#restore-a-dataset)
   says, and run `zfs load-key -n -L file:///run/home-copy-restore.key bulk/geoffcloud/<dataset>`
   for each dataset. Expect each to verify, then remove the key file. A copy that was set aside
   still opens only with the old key, so keep the old key for as long as you keep that copy.
