# Install the OVH server

Use this runbook to install the staging system on the OVH dedicated server from OVH rescue mode, or
to reinstall it and keep the data pool `tank`. To swap one drive, go to
[Replace a drive](#replace-a-drive), which needs no reinstall. The server is the live `geoff.cloud`
host, so everything in the cloud is down from the moment you start rescue mode until the server runs
the `geoffcloud` system again. The staging system runs SSH, Tailscale and ZFS with no workload, and
never imports `tank` at boot. Each drive holds the system in the mirrored pool `rpool` and, in its
third partition, half of `tank`.

For a reinstall, first [save the host's own files](#save-the-hosts-own-files). Then do steps 1 to 12
of [Install or reinstall](#install-or-reinstall), and [run geoffcloud again](#run-geoffcloud-again).

> [!CAUTION]
> Once `tank` holds data, never use OVH's reinstall button or reinstall API call, because OVH wipes
> the drives. Never run `nixos-anywhere` against this server with `--flake` unless `--phases` leaves
> out `disko`, and never run disko's `destroy` mode: both wipe whole drives, `tank` included.

## Before you start

You need:

- the OVH control panel, and its remote console (IPMI) in case the server doesn't start;
- the server in rescue mode, with the public key of `~/.ssh/zgeoff-agent`;
- Docker on your machine, which runs Nix, so you need no local Nix;
- the public address your machine reaches the server from;
- to join the tailnet, a new Tailscale auth key from the admin console: single-use, pre-approved,
  non-ephemeral, `tag:cloud`. Remove any old `geoffcloud-ovh` device there first. Keep the key out
  of files on your machine: you paste it into step 13.

## Save the host's own files

A reinstall erases `rpool`, which holds the ZFS key, the host's Tailscale state and SSH host keys,
and the state of the services outside `tank`. When the server still starts, copy them to your
machine before you start rescue mode. These commands are untested as written. The copy holds
secrets, so keep it in a folder that only you can read, outside any checkout, and delete it once the
host runs again.

```bash
umask 077 && mkdir <private_directory> && cd <private_directory>
ssh root@geoffcloud 'systemctl stop atc-daemon preview model-gateway;
  tar -C /var/lib --numeric-owner -cf - nixos atc-daemon private/preview model-gateway host-build-lag alloy tailscale zfs-keys' > state.tar
ssh root@geoffcloud 'cd /etc/ssh && tar -cf - ssh_host_*' > ssh-host-keys.tar
tar -tf state.tar | grep -c . && tar -tf ssh-host-keys.tar
```

Expect `zfs-keys/tank.key` in `state.tar` and two host keys, each with its `.pub` file, in
`ssh-host-keys.tar`.

When the server no longer starts, step 6 below says how to read the old system from the installer.
Without the files, take the ZFS key from the vault as [Stage the key](./tank-cloud.md#stage-the-key)
says, and give the host a new tailnet identity as
[Replace exposed tailnet identities](./leak-response.md#replace-exposed-tailnet-identities) says.

## Install or reinstall

1. Clone `main` into a new folder.

   ```bash
   git clone https://github.com/zgeoff/cloud <clone_directory>
   ```

2. From the clone, open a shell in the Nix image that the repo pins.

   ```bash
   . scripts/nix-image.sh
   docker run --rm -it --network host -v geoffcloud-ovh-nix-store:/nix \
     -v "$PWD":/src:ro \
     -v "$HOME/.ssh/zgeoff-agent":/key:ro -w /src "$NIX_IMAGE" sh
   ```

3. In that shell, build the system and the two disk scripts. Your address goes into this build
   alone, never into the repo.

   ```bash
   export NIX_CONFIG='experimental-features = nix-command flakes'
   system=$(nix build --impure --no-link --print-out-paths --expr '
     ((builtins.getFlake "path:/src?dir=nixos").nixosConfigurations.geoffcloud-ovh-staging.extendModules {
       modules = [ { geoffcloud.ovhStaging.installerSSHSources = [ "<your_address>" ]; } ];
     }).config.system.build.toplevel')
   config='path:/src?dir=nixos#nixosConfigurations.geoffcloud-ovh-staging.config.system.build'
   format=$(nix build --no-link --print-out-paths "$config.formatScript")
   mount=$(nix build --no-link --print-out-paths "$config.mountScript")
   anywhere() { nix run github:nix-community/nixos-anywhere/1.14.0 -- -i /key "$@" root@51.161.199.147; }
   ```

4. Start the NixOS installer in place of rescue. Expect `nixos-anywhere` to reconnect to it.

   ```bash
   anywhere --store-paths "$format" "$system" --phases kexec
   ```

5. Once `tank` holds data, check that both drives still show a partition table. **Stop if either
   drive shows nothing**: step 7 then treats that drive as empty and wipes its partition table, with
   `tank` on it. Skip this step on a first install.

   ```bash
   ssh -i /key root@51.161.199.147 '
     for serial in 1851BC803563 192733445810; do
       blkid "/dev/disk/by-id/nvme-WDC_CL_SN720_SDAQNTW-512G-2000_$serial" || echo "STOP: $serial shows nothing"
     done'
   ```

   Expect one line per drive, with `PTTYPE="gpt"`.

   Rescue mode can have another SSH host key each time it starts. When `ssh` refuses a changed key,
   run `ssh-keygen -R 51.161.199.147` and try again.

6. When you reinstall, destroy the old system pool. Skip this step on a first install. First check
   that you [saved the host's own files](#save-the-hosts-own-files), because this step erases them.
   When the old system no longer started, mount it read-only in the installer and copy the same
   files from `/mnt/var/lib` and `/mnt/etc/ssh`. This mount is untested:

   ```bash
   ssh -i /key root@51.161.199.147 'zpool import -f -N -o readonly=on rpool && mount -t zfs -o ro rpool/root /mnt'
   ```

   Then run `umount /mnt && zpool export rpool` there. The script destroys `rpool` alone.

   ```bash
   ssh -i /key root@51.161.199.147 bash -s < nixos/hosts/geoffcloud-ovh/destroy-rpool.sh
   ```

7. Create whatever the layout is missing. This keeps every partition that exists. For each of those,
   `sgdisk` prints `Error encountered; not saving changes`, which is harmless.

   ```bash
   anywhere --store-paths "$format" "$system" --phases disko
   ```

8. In the OVH control panel, change the server's boot from rescue to the hard disk. The installer
   keeps running.

9. Mount the layout and install.

   ```bash
   anywhere --store-paths "$mount" "$system" --phases disko,install
   ```

10. Create the installed system's SSH host keys, and note the ED25519 fingerprint that this prints.

    ```bash
    ssh -i /key root@51.161.199.147 \
      'mkdir -p /mnt/etc/ssh && ssh-keygen -A -f /mnt && ssh-keygen -l -f /mnt/etc/ssh/ssh_host_ed25519_key.pub'
    ```

11. Restart into the installed system.

    ```bash
    ssh -i /key root@51.161.199.147 'umount -R /mnt && zpool export rpool && reboot'
    ```

    Expect the server to start from a drive by itself. Only if it doesn't, set the server's
    `efiBootloaderPath` to `\EFI\BOOT\BOOTX64.EFI` through the OVH API, and check the remote
    console.

12. Check the server over its public address, in the same shell.

    ```bash
    installed() { ssh -i /key -o StrictHostKeyChecking=ask -o UserKnownHostsFile=/tmp/installed_hosts root@51.161.199.147 "$@"; }
    installed 'zpool status && findmnt /boot && findmnt /boot-fallback && zpool list -H -o name'
    ```

    `ssh` shows the server's fingerprint and asks whether to continue. Answer `yes` only when it
    matches the one from step 10. The remote console shows it too, above the login prompt, which is
    the one check that doesn't rely on the installer's unverified connection. Expect `rpool` as an
    `ONLINE` mirror, both EFI partitions mounted, and no `tank` in the list of names.

13. To join the tailnet, which is optional for the staging system, send the auth key. Never send it
    through `nixos-anywhere`, which accepts any SSH host key.

    ```bash
    installed 'umask 077 && cat > /var/lib/tailscale/authkey && systemctl restart tailscaled-autoconnect'
    ```

    Paste the key, press Enter and press Ctrl-D. Expect the command to return after the server joins
    the tailnet as `geoffcloud-ovh`.

    Without a key, `tailscaled-autoconnect` fails after 90 seconds and `systemctl status` reports
    `degraded`. Expect both. Run the later commands in this runbook through `installed`, and leave
    your address open, because it's your way in.

## Close the installer's address

The installed system accepts public SSH from your address until you switch it to the configuration
in the repo. In the shell from step 2, after the server is on the tailnet:

```bash
closed=$(nix build --no-link --print-out-paths 'path:/src?dir=nixos#nixosConfigurations.geoffcloud-ovh-staging.config.system.build.toplevel')
NIX_SSHOPTS='-i /key' nix copy --to ssh://root@<staging_tailnet_address> "$closed"
ssh -i /key root@<staging_tailnet_address> "nix-env -p /nix/var/nix/profiles/system --set $closed && $closed/bin/switch-to-configuration switch"
```

Expect `nft list table inet nixos-fw` on the server to accept port 22 from the Onidel host's address
alone.

## Run geoffcloud again

After a reinstall that kept `tank`, put the saved files back and boot the `geoffcloud` system from
the staging system. This procedure is untested as written. It follows the steps that moved
geoff.cloud to this server, which delivered the ZFS key after the first boot. Never do this while
another machine runs with the same Tailscale state, because the two would share one identity.

1. In the shell from step 2 of the install, build the system and copy it to the server.

   ```bash
   full=$(nix build --no-link --print-out-paths 'path:/src?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel')
   NIX_SSHOPTS='-i /key' nix copy --substitute-on-destination --to ssh://root@51.161.199.147 "$full"
   echo "$full"
   ```

2. On your machine, define `server` as SSH to the staging system's public address with
   `~/.ssh/zgeoff-agent`, and put the files back. `/var/lib/nixos` holds the user and group IDs, so
   it has to be there before the first boot.

   ```bash
   server() { ssh -o IdentitiesOnly=yes -i ~/.ssh/zgeoff-agent root@51.161.199.147 "$@"; }
   server 'systemctl stop tailscaled; rm -rf /var/lib/tailscale; tar -C /var/lib --numeric-owner -xpf -' < state.tar
   server 'mkdir -m 700 /root/host-keys && tar -C /root/host-keys -xpf -' < ssh-host-keys.tar
   server 'stat -c "%a %s %n" /var/lib/zfs-keys/tank.key; zpool import'
   ```

   Expect `400 64 /var/lib/zfs-keys/tank.key`, and `tank` in the list of pools to import. If `tank`
   is already imported, run `zpool export tank` there, because the `geoffcloud` system can't import
   a pool that staging holds.

3. Make `geoffcloud` the system to boot, put the host keys in place and restart.

   ```bash
   server "set -e; nix-env -p /nix/var/nix/profiles/system --set <system_store_path>
     <system_store_path>/bin/switch-to-configuration boot
     mv /root/host-keys/ssh_host_* /etc/ssh/; systemctl reboot"
   ```

   Expect `ssh root@geoffcloud` to answer within 5 minutes. The public address no longer accepts
   SSH.

4. Check the storage as [Switch and check](./tank-cloud.md#switch-and-check) says. Then run the four
   checks of [Grow the huge page pool](./host-switches.md#grow-the-huge-page-pool), step 4, and
   [the final checks](./restore-geoff-cloud.md#after-any-restore).
5. Record the system that runs, with the commit you built, as step 5 of
   [Recover a failed switch](./host-switches.md#recover-a-failed-switch) says. Until `deployed/host`
   names the same commit, each switch refuses.

## Make the data pool

Run this once in the server's life.

```bash
ssh root@geoffcloud-ovh create-tank
```

Expect `create-tank: created tank`. The script creates the third partition on both drives and the
mirrored pool. It refuses when the partition or the pool exists, and it creates no pool over data
that it finds.

If the script stops halfway, it refuses to run again until you delete the new partition with
`sgdisk --delete=3 <drive>` on each drive that has it. Do that only while `tank` has never held
data.

After a reboot or a reinstall, the staging system leaves the pool alone. Import it by hand with
`zpool import tank`.

Run `zpool export tank` before another system takes over the server. The staging system has its own
ZFS host ID, so the system that runs the workloads cannot import a pool that staging still holds.

## Replace a drive

Both pools are mirrors, so the server runs on one drive while you replace the other. It is off while
OVH swaps the drive. Only the commands in step 1 are tested on this server.

1. On the host, find the drive.

   ```bash
   zpool status
   lsblk -o NAME,SIZE,SERIAL,PARTLABEL,PARTUUID
   ```

   `zpool status` names each half of a pool by its partition's ID. Note the bad drive's serial
   number, the IDs of its second and third partitions, and its letter, `a` or `b`, from its
   partition labels. When the drive is gone from `lsblk`, take its serial from
   `nixos/hosts/geoffcloud-ovh/disko.nix`, and its partition IDs from `zpool status`. **Stop if the
   other drive isn't `ONLINE` in both pools**, because taking this one out can then lose `tank`.

2. Check that the last backups succeeded. Then get the owner's approval for the swap and its outage.
   The drive carries the data and the ZFS key together, so when it still answers, get approval to
   erase it too. This destroys everything on the drive you name:

   ```bash
   zpool offline rpool <old_system_partition_id>
   zpool offline tank <old_tank_partition_id>
   umount <boot_path>
   blkdiscard -f /dev/disk/by-id/nvme-WDC_CL_SN720_SDAQNTW-512G-2000_<old_serial>
   ```

   `<boot_path>` is `/boot` for drive `a` and `/boot-fallback` for drive `b`. When the drive doesn't
   answer, treat it as [a copied drive](./leak-response.md#decide-what-leaked) once it leaves.

3. Ask the owner to open a ticket with OVH for a drive swap, and to give the serial number of the
   drive to take out and of the one to keep. Never accept a reinstall as part of the swap. Expect
   the server to start from the drive that stayed.

4. Find the new drive with the `lsblk` command above. Then partition it like the old one, which
   erases it. Set `letter` to the old drive's letter.

   ```bash
   disk=/dev/disk/by-id/<new_drive_id>
   letter=<a_or_b>
   nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#gptfdisk --command sgdisk \
     --new=1:0:+1G --typecode=1:EF00 --change-name="1:disk-$letter-ESP" \
     --new=2:0:+100G --typecode=2:BF00 --change-name="2:disk-$letter-system" \
     --new=3:0:+370G --typecode=3:BF00 --change-name="3:tank-$letter" "$disk"
   udevadm settle
   mkfs.vfat "/dev/disk/by-partlabel/disk-$letter-ESP" && mount <boot_path>
   ```

   Expect three partitions on the new drive in `lsblk`, and the EFI partition mounted.

5. Put the new halves into the pools.

   ```bash
   zpool replace rpool <old_system_partition_id> "/dev/disk/by-partlabel/disk-$letter-system"
   zpool replace tank <old_tank_partition_id> "/dev/disk/by-partlabel/tank-$letter"
   ```

   Expect `zpool status` to end with both pools `ONLINE` and a resilver with 0 errors. Keep the
   server running until then.

6. In a pull request, change the drive's serial, and its model if it differs, in
   `nixos/hosts/geoffcloud-ovh/disko.nix` and `nixos/checks/geoffcloud-ovh-eval.nix`. The switch
   holds, because the file sets the disk layout, so
   [switch by hand](./host-switches.md#switch-a-held-change). That installs the boot loader on the
   new drive. Expect `grub/grub.cfg` under both `/boot` and `/boot-fallback`.

## Change the system while a drive is missing

The server boots with either drive missing, but a switch then fails, because NixOS installs the boot
loader on both EFI partitions in turn and stops at the missing one. Replace the drive first when you
can. When you can't wait, copy the new system to the server and run this there as root:

```bash
system=<system_store_path>
nix-env -p /nix/var/nix/profiles/system --set "$system"
. <(grep '^export INSTALL_BOOTLOADER=' "$system/bin/switch-to-configuration")
sed '/^set -e$/d' "$INSTALL_BOOTLOADER" > /tmp/install-boot-loader
bash /tmp/install-boot-loader "$system"
"$system/bin/switch-to-configuration" test
```

Expect one failed install, for the missing partition, and one that ends with
`Installation finished. No error reported.`
