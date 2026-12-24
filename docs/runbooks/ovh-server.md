# Install the OVH server

Use this runbook to install the staging system on the OVH dedicated server from OVH rescue mode, or
to reinstall it and keep the data pool `tank`. The live `geoff.cloud` host is still the Onidel VM,
and nothing here touches it. The staging system runs SSH, Tailscale and ZFS with no workload, and
never imports `tank` at boot. Each drive holds the system in the mirrored pool `rpool` and, in its
third partition, half of `tank`.

> [!CAUTION]
> Once `tank` holds data, never use OVH's reinstall button or reinstall API call, because OVH wipes
> the drives. Never run `nixos-anywhere` against this server with `--flake` unless `--phases` leaves
> out `disko`, and never run disko's `destroy` mode: both wipe whole drives, `tank` included.

## Before you start

You need:

- the OVH control panel, with its remote console (IPMI) open for the first boot;
- the server in rescue mode, with the public key of `~/.ssh/zgeoff-agent`;
- Docker on your machine, which runs Nix, so you need no local Nix;
- the public address your machine reaches the server from;
- a new Tailscale auth key from the admin console: single-use, pre-approved, non-ephemeral,
  `tag:cloud`. Remove any old `geoffcloud-ovh` device there first. Keep the key out of files on your
  machine: you paste it into step 9.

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

5. When you reinstall, destroy the old system pool. Skip this step on a first install. The script
   names `rpool` alone.

   ```bash
   ssh -i /key root@51.161.199.147 bash -s < nixos/hosts/geoffcloud-ovh/destroy-rpool.sh
   ```

6. Create whatever the layout is missing. This keeps every partition that exists.

   ```bash
   anywhere --store-paths "$format" "$system" --phases disko
   ```

7. In the OVH control panel, change the server's boot from rescue to the hard disk. The installer
   keeps running.

8. Mount the layout, install and reboot.

   ```bash
   anywhere --store-paths "$mount" "$system" --phases disko,install,reboot
   ```

   Expect the server to start from a drive, and the remote console to show a login prompt with the
   SSH host key's fingerprint above it, a line that ends in `(ED25519)`. NixOS never changes the
   firmware's boot entries. If OVH's loader does not start the drive, set the server's
   `efiBootloaderPath` to `\EFI\BOOT\BOOTX64.EFI` through the OVH API, and check the remote console.

9. Send the auth key to the installed server. `nixos-anywhere` accepts any SSH host key, so whoever
   answers in the server's place receives what it sends. Never send the key through it.

   ```bash
   ssh -i /key -o StrictHostKeyChecking=ask -o UserKnownHostsFile=/tmp/installed_hosts root@51.161.199.147 \
     'umask 077 && cat > /var/lib/tailscale/authkey && systemctl restart tailscaled-autoconnect'
   ```

   `ssh` shows the server's fingerprint and asks whether to continue. Answer `yes` only when it
   matches the fingerprint on the remote console. Otherwise answer `no`, which sends nothing. Then
   paste the key, press Enter and press Ctrl-D. Expect the command to return after the server joins
   the tailnet as `geoffcloud-ovh`.

10. Check the server over the tailnet.

    ```bash
    ssh root@geoffcloud-ovh 'zpool status && findmnt /boot && findmnt /boot-fallback && zpool list -H -o name'
    ```

    Expect `rpool` as an `ONLINE` mirror, both EFI partitions mounted, and no `tank` in the list of
    names.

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

After a reboot or a reinstall, the staging system leaves the pool alone. Import it by hand with
`zpool import tank`.

Run `zpool export tank` before another system takes over the server. The staging system has its own
ZFS host ID, so `geoffcloud-ovh` cannot import a pool that staging still holds.

## Change the system while a drive is missing

The server boots with either drive missing, but a switch to another configuration fails. NixOS
installs the boot loader on both EFI partitions in turn, and stops at the one that is gone.

1. Copy the system you want to the server, as in
   [Close the installer's address](#close-the-installers-address), and make it the boot default.

   ```bash
   ssh root@geoffcloud-ovh nix-env -p /nix/var/nix/profiles/system --set <system_store_path>
   ```

2. From a clone of the repo, install its boot loader on the drive that is left.

   ```bash
   ssh root@geoffcloud-ovh bash -s <system_store_path> < nixos/hosts/geoffcloud-ovh/install-boot-loader.sh
   ```

   Expect one `installed` line and one `skipped` line.

3. Activate the system without a restart.

   ```bash
   ssh root@geoffcloud-ovh <system_store_path>/bin/switch-to-configuration test
   ```

After both EFI partitions are mounted again, switch as usual, which writes both.
