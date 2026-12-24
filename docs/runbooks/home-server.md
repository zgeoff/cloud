# Run the home server

Update `geoffcloud-home`, the server at the owner's home, give a machine access to its imps, or
reinstall it. Merging to `main` changes nothing on this server: you switch it by hand. You need the
agent key at `~/.ssh/zgeoff-agent`, and Docker on your machine, which runs Nix.

The two NVMe drives mirror each other. Each holds an EFI partition, half of `rpool` for the system
and half of `fast` for imps. The hard drive holds `bulk` alone, with no mirror. Nothing backs this
server up, so keep nothing on it that exists nowhere else.

## Update the server

A switch that changes imp-host's unit restarts it, which stops every running imp.

1. From the repository root, open a shell in the Nix image that the repo pins.

   ```bash
   . scripts/nix-image.sh
   docker run --rm -it --network host -v geoffcloud-home-nix-store:/nix \
     -v "$PWD":/src:ro -v "$HOME/.ssh/zgeoff-agent":/key:ro -w /src "$NIX_IMAGE" sh
   ```

2. In that shell, build the system and copy it to the server.

   ```bash
   export NIX_CONFIG='experimental-features = nix-command flakes'
   install -m 600 /key /tmp/key
   export NIX_SSHOPTS='-i /tmp/key -o StrictHostKeyChecking=accept-new'
   git config --global --add safe.directory '*'
   system=$(nix build --no-link --print-out-paths \
     'path:/src?dir=nixos#nixosConfigurations.geoffcloud-home.config.system.build.toplevel')
   nix copy --substitute-on-destination --to ssh://root@geoffcloud-home "$system"
   echo "$system"
   ```

3. On the server, switch to the path that step 2 printed.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --set <system_path>
   <system_path>/bin/switch-to-configuration switch
   systemctl --failed
   ```

   Expect no failed unit. To go back, run `nix-env -p /nix/var/nix/profiles/system --rollback`, then
   `/nix/var/nix/profiles/system/bin/switch-to-configuration switch`.

When the tailnet is down, reach the server at its address on the home network. OpenSSH answers there
with the same keys.

## Give a machine access to its imps

1. On the server, make a token. Limit an atc daemon's token to that daemon's imps and the secrets it
   grants.

   ```bash
   podman exec imp-host impz tokens create <token_name> --scope manage --imps '<prefix>-*' \
     --grantable claude-setup-token,gh-build,linear-imp-agents --human
   ```

2. On the machine, save the server in the CLI. Paste the token when the CLI asks for it.

   ```bash
   impz login http://imp-geoffcloud-home:7070 --name geoffcloud-home
   ```

3. Run `impz list --all`. Expect the imps of each host you saved.

This impd holds its own copy of each secret. When you replace a Claude setup token on geoffcloud,
replace `claude-setup-token` here too, with `impz secrets add claude-setup-token --replace` and the
value on standard input.

## Reinstall the system

A reinstall formats `rpool` and keeps `fast` and `bulk`.

1. Start the server from a NixOS installer that has ZFS and your SSH key. Check the drives' serial
   numbers against [the disk layout](../../nixos/hosts/geoffcloud-home/disko.nix).
2. In the shell of [Update the server](#update-the-server), build the `toplevel`, `formatScript` and
   `mountScript` attributes of `config.system.build`, and copy all three to the installer.
3. Destroy `rpool` alone. **Never run disko's `destroy` mode**, because it wipes both drives, `fast`
   included.

   ```bash
   zpool import -N -f rpool && zpool destroy rpool
   ```

4. Run the format script, then the mount script. The format script keeps each partition that exists.
5. Install the system, and make a host key.

   ```bash
   nixos-install --system <system_path> --root /mnt --no-root-passwd --no-channel-copy
   ssh-keygen -A -f /mnt
   ```

6. Remove the old `geoffcloud-home` and `imp-geoffcloud-home` devices in the Tailscale admin
   console. Make two single-use, pre-approved, non-ephemeral auth keys there. Put the key for
   `tag:cloud` in `/mnt/var/lib/tailscale/authkey`, and the key for `tag:imp` in
   `/mnt/var/lib/imp-host/secrets/tailscale-authkey`, each with mode `0600`.
7. Run `umount -R /mnt && zpool export rpool`, then restart the server.
8. When the drives hold no `fast` and no `bulk`, run `create-pools` once. It refuses a drive that
   holds data.
9. Make the token that builds the agent image, then start the build.

   ```bash
   umask 077
   mkdir -p /var/lib/agent-image-build-secrets
   podman exec imp-host impz tokens create agent-image-build --scope manage --human \
     > /var/lib/agent-image-build-secrets/imp-token
   systemctl start agent-image-build
   ```

   Expect the `agent` alias in `podman exec imp-host impz images list` after the build passes.
