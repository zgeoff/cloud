# Install the OVH server

Use this runbook to install the staging system on the OVH dedicated server from OVH rescue mode, or
to reinstall it and keep the data pool `tank`. To swap one drive, go to
[Replace a drive](./replace-a-drive.md), which needs no reinstall. The server is the live
`geoff.cloud` host, so everything in the cloud is down from the moment you start rescue mode until
the server runs the `geoffcloud` system again. The staging system runs SSH, Tailscale and ZFS with
no workload, and never imports `tank` at boot. See
[Host storage](../architecture/data/host-storage.md) for what each drive holds.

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
  non-ephemeral, `tag:cloud`. Remove any old `geoffcloud-ovh-staging` device there first. Keep the
  key out of files on your machine: you paste it into step 13.

## Save the host's own files

A reinstall erases `rpool`, which holds the ZFS key, the host's Tailscale state and SSH host keys,
and the state of the services outside `tank`. When the server still starts, copy them to your
machine before you start rescue mode. These commands are untested as written. The copy holds
secrets, so keep it in a folder that only you can read, outside any checkout, and delete it once the
host runs again.

```bash
umask 077 && mkdir <private_directory> && cd <private_directory>
ssh root@geoffcloud-ovh 'systemctl stop atc-daemon &&
  tar -C /var/lib --numeric-owner -cf - nixos atc-daemon host-build-lag alloy tailscale zfs-keys' > state.tar &&
  ssh root@geoffcloud-ovh 'cd /etc/ssh && tar -cf - ssh_host_*' > ssh-host-keys.tar &&
  tar -tf state.tar > state.list && tar -tf ssh-host-keys.tar > keys.list && echo readable
grep -xE 'zfs-keys/tank.key|tailscale/tailscaled.state|(nixos|atc-daemon|host-build-lag|alloy)/' state.list
cat keys.list
```

Expect no error from `tar`, then `readable`, 6 lines from `state.list`, and two host keys, each with
its `.pub` file. **Don't go on while a line is missing**, because the reinstall erases the original.

Before you start rescue mode, ask the owner: "May I destroy `rpool` on `geoffcloud-ovh`? The old
system, and each file on it that I haven't saved, are lost." Start only after a yes.

When the server no longer starts, follow step 6 below to read the old system from the installer.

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
   drives=$(nix eval --raw 'path:/src?dir=nixos#nixosConfigurations.geoffcloud-ovh-staging.config.disko.devices.disk' \
     --apply 'disk: "${disk.a.device} ${disk.b.device}"')
   ssh -i /key root@51.161.199.147 "for drive in $drives; do
     blkid \"\$drive\" || echo \"STOP: \$drive shows nothing\"; done"
   ```

   Expect two lines, one per drive, each with `PTTYPE="gpt"`.

   Rescue mode can have another SSH host key each time it starts. When `ssh` refuses a changed key,
   run `ssh-keygen -R 51.161.199.147` and try again.

6. When you reinstall, destroy the old system pool. Skip this step on a first install. First check
   that you [saved the host's own files](#save-the-hosts-own-files), because this step erases them.
   When the old system no longer started, mount it read-only in the installer and copy the same
   files from `/mnt/var/lib` and `/mnt/etc/ssh`. This mount is untested:

   ```bash
   ssh -i /key root@51.161.199.147 'zpool import -f -N -o readonly=on rpool && mount -t zfs -o ro rpool/root /mnt'
   ```

   Then run `umount /mnt && zpool export rpool` there, and ask the owner the question in
   [Save the host's own files](#save-the-hosts-own-files) if you haven't yet. Go on only after a
   yes. The script destroys `rpool` alone.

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
    the tailnet as `geoffcloud-ovh-staging`.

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

After a reinstall, put the saved files back and boot the `geoffcloud` system from the staging
system. This procedure is untested. Never do this while another machine runs with the same Tailscale
state, because the two would share one identity.

1. In the clone, check out the commit that the host last ran, because an older or newer k3s or impd
   can fail to read the data on `tank`. The host's own record names it. When `tank` is new, stay on
   `main`.

   ```bash
   tar -xOf <private_directory>/state.tar host-build-lag/switches | tail -n 1
   git switch --detach <commit>
   ```

   Without that record, use the commit of the `deployed/host` tag. First check in the last `Main`
   runs that no switch activated a newer commit and then failed, because the tag stays behind then.

2. In the shell from the install, build the system and copy it to the server. The copy accepts only
   the host key that you checked in step 12.

   ```bash
   full=$(nix build --no-link --print-out-paths 'path:/src?dir=nixos#nixosConfigurations.geoffcloud.config.system.build.toplevel')
   NIX_SSHOPTS='-i /key -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=/dev/null -o UserKnownHostsFile=/tmp/installed_hosts' \
     nix copy --substitute-on-destination --to ssh://root@51.161.199.147 "$full"
   echo "$full"
   cat /tmp/installed_hosts
   ```

3. On your machine, save the lines that the last command printed as `installed_hosts` in the private
   folder. In that folder, define `server`, which reaches the staging system at its public address.

   ```bash
   server() { ssh -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=/dev/null -o UserKnownHostsFile=installed_hosts -o IdentitiesOnly=yes -i ~/.ssh/zgeoff-agent root@51.161.199.147 "$@"; }
   server zpool list -H -o name
   ```

   Expect `rpool` alone. If `tank` is imported, run `zpool export tank` there, because the
   `geoffcloud` system can't import a pool that staging holds.

4. Put the saved files back. `/var/lib/nixos` holds the user and group IDs, so it has to be there
   before the first boot.

   ```bash
   server 'systemctl stop tailscaled && rm -rf /var/lib/tailscale && tar -C /var/lib --numeric-owner -xpf -' < state.tar
   server 'mkdir -m 700 /root/host-keys && tar -C /root/host-keys -xpf - && mv /root/host-keys/ssh_host_* /etc/ssh/' < ssh-host-keys.tar
   ```

   When you have no saved files, do these two things in place of those commands. The new system then
   makes its own SSH host keys and user IDs, so check the owner of each file on `tank` that a
   service can't read.

   - Send the ZFS key as [Stage the key](./tank-cloud.md#stage-the-key) says, with `server` in place
     of `bun run ops:host --`.
   - Have the owner remove the old `geoffcloud-ovh` device in the Tailscale admin console and create
     a single-use, pre-approved, non-ephemeral `tag:cloud` key. Run
     `server 'systemctl stop tailscaled && rm -rf /var/lib/tailscale && install -d -m 700 /var/lib/tailscale && umask 077 && cat > /var/lib/tailscale/authkey'`,
     paste the key, press Enter and press Ctrl-D.

5. Check the key, make `geoffcloud` the system to boot, and restart.

   ```bash
   server 'stat -c "%a %s %n" /var/lib/zfs-keys/tank.key'
   server "nix-env -p /nix/var/nix/profiles/system --set <system_store_path> &&
     <system_store_path>/bin/switch-to-configuration boot && systemctl reboot"
   ```

   Expect `400 64 /var/lib/zfs-keys/tank.key`, then `ssh root@geoffcloud-ovh` to answer within 5
   minutes. The public address no longer accepts SSH. After a new Tailscale key,
   [restore the tailnet address](./leak-response.md#keep-the-tailnet-addresses) first.

6. When `tank` is new, continue with
   [Recover the data pool](./restore-geoff-cloud.md#recover-the-data-pool). Otherwise check the
   storage as [Switch and check](./tank-cloud.md#switch-and-check) says. Then run the four checks of
   [Grow the huge page pool](./host-switches.md#grow-the-huge-page-pool), step 4, and
   [the final checks](./restore-geoff-cloud.md#after-any-restore).
7. Record the system that runs, with the commit you built, as step 5 of
   [Recover a failed switch](./host-switches.md#recover-a-failed-switch) says. Until `deployed/host`
   names the same commit, each switch refuses.

## Make the data pool

Run this once in the server's life, or after you lose `tank` on both drives. Both systems have the
command. Name the one that runs: `geoffcloud-ovh-staging` for the staging system, or
`geoffcloud-ovh` when only `tank` is lost.

```bash
ssh root@<server_name> create-tank
```

Expect `create-tank: created tank`. The script creates the third partition on both drives and the
mirrored pool. It refuses when the partition or the pool exists, and it creates no pool over data
that it finds.

If the script stops halfway, it refuses to run again until you delete the new partition with
`nix --extra-experimental-features 'nix-command flakes' shell nixpkgs#gptfdisk --command sgdisk --delete=3 <drive>`
on each drive that has it. Do that only while the new `tank` has never held data.

After a reboot or a reinstall, the staging system leaves the pool alone. Import it by hand with
`zpool import tank`.

On `geoffcloud-ovh`, leave the new pool imported. On the staging system, run `zpool export tank`
before the `geoffcloud` system takes over the server. The staging system has its own ZFS host ID, so
the system that runs the workloads cannot import a pool that staging still holds.
