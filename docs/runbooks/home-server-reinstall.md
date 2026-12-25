# Reinstall the home server

Reinstall the system of `geoffcloud-home`, the server at the owner's home. A reinstall formats
`rpool` and keeps `fast` and `bulk`. To update the server instead, follow
[Run the home server](./home-server.md).

1. Start the server from a NixOS installer that has ZFS and your SSH key. Check the drives' serial
   numbers against [the disk layout](../../nixos/hosts/geoffcloud-home/disko.nix).
2. In the shell of step 3 of
   [Let the Main run switch it](./home-server.md#let-the-main-run-switch-it), build the `toplevel`,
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

4. Destroy `rpool` alone. **Never run disko's `destroy` mode**, because it wipes both drives, `fast`
   included.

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
   1 MiB, but can't see data further in.

   ```bash
   create-pools
   systemctl start imp-zfs-dataset imp-host
   ```

10. Make the token that builds the agent image, then start the build. A token of that name outlives
    the reinstall in impd's database on `fast`, so remove it first.

    ```bash
    umask 077
    mkdir -p /var/lib/agent-image-build-secrets
    podman exec imp-host impz tokens remove agent-image-build || true
    podman exec imp-host impz tokens create agent-image-build --scope manage --human \
      > /var/lib/agent-image-build-secrets/imp-token
    systemctl start agent-image-build
    ```

    Expect the `agent` alias in `podman exec imp-host impz images list` after the build passes.

11. [Set up its atc daemon](./home-server.md#set-up-its-atc-daemon) again, its last step included,
    because the atc gateway refuses the new daemon until it has its ID. Copy the new bearer token to
    each machine that uses it.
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
