# Reinstall the home server

Reinstall the system of `geoffcloud-home`, the server at the owner's home. A reinstall formats
`rpool` and keeps `fast` and `bulk`. To update the server instead, follow
[Run the home server](./home-server.md).

Before you format `rpool`, save the root-only files in `/var/lib/atc-daemon-secrets` and
`/var/lib/agent-image-build-secrets` in encrypted storage off the server. Verify you can restore
them. Stop if you cannot recover the credentials. impd retains the tokens on `fast` but cannot
return their values.

Ask the owner while the server still runs, and start only after a yes. Unless the drives are new,
ask: "May I destroy `rpool` on `geoffcloud-home`? The old system, and each file on it that I haven't
saved, are lost." When step 9 will make `bulk`, also ask: "May I erase the hard drive `<drive_id>`
on `geoffcloud-home`? Everything on it is lost."

1. Start the server from a NixOS installer that has ZFS and your SSH key. Check the drives' serial
   numbers against [the disk layout](../../nixos/hosts/geoffcloud-home/disko.nix).
2. In the shell of step 3 of
   [Let the Host run switch it](./home-server.md#let-the-host-run-switch-it), build the `toplevel`,
   `formatScript` and `mountScript` attributes of `config.system.build`, and copy all three to the
   installer.
3. Check that both NVMe drives still show a partition table, with partition 3 on each. **Stop if
   either shows none**: the format script then treats that drive as empty and wipes the table, with
   `fast` on it. Skip this step on new drives.

   ```bash
   for id in Samsung_SSD_980_PRO_1TB_S5GXNF0R407326D KINGSTON_SNV3S1000G_50026B7384732D6D; do
     blkid -p "/dev/disk/by-id/nvme-$id"
     sgdisk --info=3 "/dev/disk/by-id/nvme-$id"
   done
   ```

   Expect `PTTYPE="gpt"` and a partition name, `fast-a` or `fast-b`, for each drive.

4. Destroy `rpool` alone, and skip this step on new drives. **Never run disko's `destroy` mode**,
   because it wipes both drives, `fast` included.

   ```bash
   zpool import -N -f rpool && zpool destroy rpool
   ```

5. Run the format script, then the mount script. The format script keeps each partition that exists.
6. Install the system, and make a host key.

   ```bash
   nixos-install --system <system_path> --root /mnt --no-root-passwd --no-channel-copy
   ssh-keygen -A -f /mnt
   ```

7. Remove the old `geoffcloud-home` and `imp-geoffcloud-home` devices in the Tailscale admin
   console. Make two single-use, pre-approved, non-ephemeral auth keys there, one for
   `tag:cloud-home` and one for `tag:imp`. Put the `tag:cloud-home` key in
   `/mnt/var/lib/tailscale/authkey` and the `tag:imp` key in
   `/mnt/var/lib/imp-host/secrets/tailscale-authkey`, each with mode `0600`.
8. Run `umount -R /mnt && zpool export rpool`, then restart the server. On Tailscale's Machines
   page, set the `geoffcloud-home` device's IPv4 address to the one in
   `packages/topology/constants.json`, because the atc daemon binds to it. On each machine that
   saved the old SSH host key, check the new key's fingerprint against the server's own, then run
   `ssh-keygen -R geoffcloud-home`, and the same for its tailnet address.
9. When the drives hold no `fast` and no `bulk`, make both, then start imp-host, which can't start
   without `fast`. Check first that the hard drive is the one you mean, because `create-pools`
   erases it. The command refuses a drive with a partition table, a filesystem or data in its first
   1 MiB, but can't see data further in. Run it only with the owner's yes to erase that drive, from
   the question before step 1.

   ```bash
   create-pools
   systemctl start imp-zfs-dataset imp-host
   ```

10. Restore both directories as root with mode `0700` and the files with mode `0600`. Check
    [home impd](./home-server.md#manage-home-impd), then run `systemctl start agent-image-build`.
    Expect the `agent` alias in `podman exec imp-host impz images list` after the build passes.

11. [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon) again, its last step included,
    because the atc gateway refuses the new daemon until it has its ID. If the bearer token changed,
    copy it to each machine that uses it.
12. [Hand the mirrors on `bulk` to the GitHub mirror's user and stage its key](./github-mirror.md#stage-the-apps-key).
13. [Hand the PC's backups on `bulk` to their user](./pc-backup.md#after-a-reinstall).
14. Record the commit you installed, because the reinstall lost the record, and a switch refuses a
    server whose record doesn't match `deployed/home`. From your machine, put the commit in the
    `deployed/home` tag and in the server's own record.

    ```bash
    git push --force origin <commit>:refs/tags/deployed/home
    ssh root@geoffcloud-home 'mkdir -p /var/lib/host-build-lag &&
      echo "<commit> $(readlink -f /run/current-system)" >> /var/lib/host-build-lag/switches'
    ```

## Recover lost credentials

Use this only after losing the database or a credential file. Stop releases. Before you restore a
database, ask the owner: "May I restore this database copy? What was written after it is lost."
Before you revoke a token, ask: "May I revoke this token? It can't be restored." Prefer the last
good copy from before the switch and its matching secret files. Check which records survived with
[the home inventory](./home-server.md#manage-home-impd). Keep every working token. Never remove one
to change its grants.

If you cannot recover the database, first
[restore Pulumi access](./home-server.md#give-pulumi-access) with a fresh item. Restore the
[files token](./files.md#replace-the-copies-in-impd), the
[Claude token](./home-server.md#rotate-a-home-secret) without `--replace` and the
[ChatGPT login](./home-server.md#sign-codex-in). For each missing shared secret, use the vault item
from `.env` and the binding in the
[secret declarations](../../infra/impd/build-impd-secret-specs.ts). Run this on your machine,
substituting the name, reference and binding flags.

```bash
set -o pipefail
op read --no-newline '<reference>' |
  ssh root@geoffcloud-home podman exec -i imp-host impz secrets add <name> <binding_flags>
```

For GitHub use `--preset github` for the agent token. For each App key use
`--kind github-app --client-id <public_id> --permissions <permissions>` with the exact role's
comma-separated `key=value` permissions. Omitting permissions gives the role every App permission.
For static secrets use `--kind static --hosts <host>` and include `--upstream <url>` for a relay and
`--identity` for telemetry. Include the [Grafana binding](../../infra/impd/create-home-impd.ts).
Check the new [issuer keys](./pepys.md#trust-an-imp-host).

On the server, run only the commands for missing credentials. If a token record survived but you
lost the file, ask about that specific token, and revoke it before making its replacement. Set
`grants` to the complete comma-separated list of secrets in the home daemon declaration. Check it
against the inventory before continuing.

```bash
umask 077
mkdir -p /var/lib/agent-image-build-secrets /var/lib/atc-daemon-secrets
podman exec imp-host impz tokens create agent-image-build --scope manage --human \
  > /var/lib/agent-image-build-secrets/imp-token
cd /var/lib/atc-daemon-secrets
head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n' > gateway-token
podman exec imp-host impz tokens create atc-home --scope manage --imps 'harness-*' \
  --grantable "${grants:?set the full list first}" --human > imp-token
```

If you lost `cli-home-pc`, restore that machine's login with a new manage token of the same name for
all imps. Resume [daemon setup](./home-server.md#set-up-its-atc-daemon) at step 3. Check the daemon,
image build and CLI before resuming releases. Stop if a refreshed preview would replace a credential
or rebind a secret.
