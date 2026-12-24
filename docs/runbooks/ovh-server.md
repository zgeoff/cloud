# Install the OVH server

Use this runbook to install the staging system on the OVH dedicated server from OVH rescue mode, or
to reinstall it and keep the data pool `tank`. The server is the live `geoff.cloud` host, so
everything in the cloud is down from the moment you start rescue mode until the server runs the
`geoffcloud` system again. A reinstall erases `rpool`, which holds the ZFS key, the host's Tailscale
state and SSH host keys, and the state of the services outside `tank`, so copy `/var/lib` and
`/etc/ssh` off the server first when it still starts. This runbook ends at the staging system, so
you still have to put those files back and switch to `geoffcloud`. The staging system runs SSH,
Tailscale and ZFS with no workload, and never imports `tank` at boot. Each drive holds the system in
the mirrored pool `rpool` and, in its third partition, half of `tank`.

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
   that you hold a copy of `/var/lib` and `/etc/ssh` off the server, because this step erases them.
   When the old system no longer started, mount it read-only in the installer and copy both from
   `/mnt`:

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
