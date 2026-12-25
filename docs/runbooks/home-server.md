# Run the home server

Update `geoffcloud-home`, the server at the owner's home, give a machine access to its imps or its
agent sessions, or reinstall it. The `Main` run switches this server when a merged commit changes
one of its inputs. To switch it by hand, you need Docker on your machine, which runs Nix, and
[tailnet SSH as an admin](#let-the-main-run-switch-it). The agent key at `~/.ssh/zgeoff-agent` signs
in over the home network, which is the way in when the tailnet is down.

The two NVMe drives mirror each other. Each holds an EFI partition, half of `rpool` for the system
and half of `fast` for imps. The hard drive holds `bulk` alone, with no mirror. Nothing backs this
server up, so keep nothing on it that exists nowhere else. The [GitHub mirror](./github-mirror.md)
is the one exception: its copy of a repo that is gone from GitHub may be the last.

## Update the server

Merge to `main`. When a commit after `deployed/home` changes a path in
[`scripts/home-inputs.txt`](../../scripts/home-inputs.txt), the `switch-home` job of the `Main` run
builds the system, activates it, checks the server and moves `deployed/home`. Expect the job's
summary to say that nothing switched for any other commit. A switch that changes imp-host's unit
restarts it, which stops every running imp, and the job doesn't wait for agents. While the server is
off, the job fails on each such merge. See
[host switches](../architecture/deployment/host-switches.md).

## Read a held or failed switch

1. Open the `switch-home` job of the `Main` push run, and read the log of the failed step. Discord
   gets "The home server's switch is held for a manual switch" or "The home server's switch failed".
2. When the job could not SSH to the server, check that the server is on and in the tailnet. Then
   rerun the job.
3. A held switch logs `held:` and its reason, and leaves the server on its last commit. Each later
   push checks every commit since `deployed/home` again, so a change to the boot, access or disk
   layout holds every push until you [switch by hand](#switch-by-hand). A change to the disk layout
   needs the owner's approval first, and a switch doesn't apply it to the drives.
4. A failed switch ends with its reason, then what the rollback did. After
   `rolled back to <commit>, which passes the checks`, fix the change in a new pull request. After
   any other outcome, check the server:

   ```bash
   ssh root@geoffcloud-home 'journalctl -u switch-geoffcloud -b --no-pager; systemctl --failed'
   ssh root@geoffcloud-home 'readlink /run/current-system; tail -n 1 /var/lib/host-build-lag/switches'
   ```

5. When a switch refuses with exit 70, or says that the tag did not move, the server records another
   commit than `deployed/home`. When the server runs the commit it records last, move the tag to it
   with `git push --force origin <commit>:refs/tags/deployed/home`, then rerun the job.

## Switch by hand

From a clean checkout of `main`, run:

```bash
bun run ops:switch-home
```

The command builds `main`, copies the system, activates it over Tailscale SSH, checks the server and
moves `deployed/home`. It rolls a failed switch back when the checks passed before it. Pass
`-- --build-only` to build without reaching the server. Set `GEOFFCLOUD_HOME_HOST` to reach the
server under another destination than its tailnet address. See
[host switches](../architecture/deployment/host-switches.md#the-checks-and-the-rollback) for the
checks.

## Let the Main run switch it

Do this once, in this order. Any other order can lock you out of SSH on the tailnet. The job
switches nothing until step 5 makes the `deployed/home` tag.

1. Apply the tailnet policy that names `tag:cloud-home`. The `release` job
   [holds a change to the policy](./prod-apply.md#answer-a-held-run) for the owner, who reviews it
   and [applies it by hand](./prod-apply.md#apply-by-hand).
2. In the Tailscale admin console, give the `geoffcloud-home` device `tag:cloud-home` in place of
   `tag:imp`. Leave `imp-geoffcloud-home` on `tag:imp`.
3. Switch by hand from `main` over the home network, which turns Tailscale SSH on. Keep a second SSH
   session on the home network open until step 4 passes. From the repository root, open a shell in
   the Nix image that the repo pins.

   ```bash
   . scripts/nix-image.sh
   docker run --rm -it --network host -v geoffcloud-home-nix-store:/nix \
     -v "$PWD":/src:ro -v "$HOME/.ssh/zgeoff-agent":/key:ro -w /src "$NIX_IMAGE" sh
   ```

   In that shell, build the system and copy it to the server's address on the home network.

   ```bash
   export NIX_CONFIG='experimental-features = nix-command flakes'
   install -m 600 /key /tmp/key
   export NIX_SSHOPTS='-i /tmp/key -o StrictHostKeyChecking=accept-new'
   git config --global --add safe.directory '*'
   system=$(nix build --no-link --print-out-paths \
     'path:/src?dir=nixos#nixosConfigurations.geoffcloud-home.config.system.build.toplevel')
   nix copy --substitute-on-destination --to ssh://root@<lan_address> "$system"
   echo "$system"
   ```

   On the server, check that both EFI partitions are mounted. **Stop if either is missing**: the
   switch then writes the boot files to the system pool, where the server can't start from them.

   ```bash
   findmnt /boot && findmnt /boot-fallback
   ```

   Then switch to the path that the build printed.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --set <system_path>
   <system_path>/bin/switch-to-configuration switch
   systemctl --failed
   ```

   Expect no failed unit. To go back, run `nix-env -p /nix/var/nix/profiles/system --rollback`, then
   `/nix/var/nix/profiles/system/bin/switch-to-configuration switch`.

4. Check SSH over the tailnet, at the address that the scripts use. Accept the host key only when
   its fingerprint matches the server's own.

   ```bash
   ssh root@$(bash scripts/print-geoffcloud-address.sh geoffcloudHome) true
   ```

5. Record the commit and make the tag, which turns the job on. From a clean checkout of `main`, run
   `bun run ops:switch-home`. It activates the same system, writes the commit to
   `/var/lib/host-build-lag/switches` on the server and pushes `deployed/home`. This switch takes no
   copy of impd's database. Expect `git ls-remote origin refs/tags/deployed/home` to show the
   commit.

## Give a machine access to its imps

1. On the server, make a token. Limit an atc daemon's token to that daemon's imps and the secrets it
   grants.

   ```bash
   podman exec imp-host impz tokens create <token_name> --scope manage --imps '<prefix>-*' \
     --grantable claude-setup-token,gh-build,linear-imp-agents --human
   ```

2. On the machine, save the server in the CLI. Paste the token when the CLI asks for it.

   ```bash
   impz login http://geoffcloud-home:7071 --name geoffcloud-home
   ```

3. Run `impz list --all`. Expect the imps of each host you saved.

This impd holds its own copy of each secret. When you replace a Claude setup token on geoffcloud,
replace it here too:

```bash
op read op://fleet/claude-setup-token-<slot>/credential |
  impz --host geoffcloud-home secrets add claude-setup-token \
    --kind static --hosts api.anthropic.com --replace
```

## Set up its atc daemon

The server runs an atc daemon of its own, so its agent sessions keep running when every other
machine is off. The daemon needs three files, and doesn't start without the first two. A reinstall
loses them.

1. On the server, run `podman exec imp-host impz secrets list`. Expect `claude-setup-token`,
   `codex-chatgpt`, `github-imp-agents` and `linear-imp-agents`, which a session signs in with. A
   reinstall keeps them on `fast`. When `fast` is new, add each missing one first, because impd
   refuses a token that names a secret it doesn't hold. For `codex-chatgpt`,
   [sign Codex in](#sign-codex-in). Take the kind and host of the GitHub and Linear secrets from
   [geoffcloud's secret specs](../../infra/impd/build-impd-secret-specs.ts).
2. Make the daemon's bearer token and its impd token. The `atc-home` record outlives a reinstall in
   impd's database, so remove an old one first.

   ```bash
   umask 077
   mkdir -p /var/lib/atc-daemon-secrets && cd /var/lib/atc-daemon-secrets
   head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n' > gateway-token
   podman exec imp-host impz tokens remove atc-home || true
   podman exec imp-host impz tokens create atc-home --scope manage --imps 'harness-*' \
     --grantable claude-setup-token,github-imp-agents,linear-imp-agents,codex-chatgpt \
     --human > imp-token
   ```

3. On your machine, copy the key of the read-only `geoffcloud-home-git-mirror` GitHub App, which the
   daemon reads private repos with.

   ```bash
   set -o pipefail
   op item get home-git-mirror-github-app --vault cloud --format json |
     jq -e '[.fields[] | {(.label): .value}] | add | {client_id, installation_id, private_key}
       | select(all(.[]; . != null and . != ""))' |
     ssh -i ~/.ssh/zgeoff-agent root@geoffcloud-home '
       umask 077; cd /var/lib/atc-daemon-secrets &&
       cat > github-app.new && test -s github-app.new && mv github-app.new github-app.json'
   ```

4. On the server, run `systemctl restart atc-daemon && systemctl start atc-github-token`. Expect
   `systemctl is-active atc-daemon` to print `active`.

## Sign Codex in

Give this impd a ChatGPT sign-in of its own. Never copy geoffcloud's, because ChatGPT replaces the
refresh token at each renewal, and the other copy stops working.

1. On your machine, sign in to a new folder. Open the URL that Codex prints, and enter the code.

   ```bash
   CODEX_HOME=$(mktemp -d) && export CODEX_HOME &&
     codex -c 'cli_auth_credentials_store="file"' login --device-auth
   ```

2. Send the refresh token to impd, then delete the folder. To renew a sign-in that impd already
   holds, add `--replace` to the `impz` command.

   ```bash
   token=$(jq -er .tokens.refresh_token "$CODEX_HOME/auth.json") && printf %s "$token" |
     ssh -i ~/.ssh/zgeoff-agent root@geoffcloud-home podman exec -i imp-host \
       impz secrets add codex-chatgpt --kind oauth --hosts chatgpt.com --token-format json \
       --token-url https://auth.openai.com/oauth/token --client-id app_EMoamEEZ73f0CkXaXp7hrann &&
     rm -r "$CODEX_HOME" && unset CODEX_HOME token
   ```

   Expect `podman exec imp-host impz secrets list --human` on the server to show `codex-chatgpt` as
   `ready`.

## Give a machine access to its agent sessions

The machine must be on the tailnet as one of the owner's own devices. The tailnet policy gives a
tagged device, such as another server, no route to the daemon.

1. On the machine, copy the bearer token.

   ```bash
   (umask 077; mkdir -p ~/.config/atc && cd ~/.config/atc &&
     ssh -i ~/.ssh/zgeoff-agent root@geoffcloud-home cat /var/lib/atc-daemon-secrets/gateway-token \
       > geoffcloud-home-token.new && mv geoffcloud-home-token.new geoffcloud-home-token)
   ```

2. Add the daemon to `daemons` in `~/.config/atc/config.json`. Take `<client_id>` from
   `services.atc-daemon.principals` in
   [the server's configuration](../../nixos/hosts/geoffcloud-home/configuration.nix).

   ```json
   "geoffcloud-home": {
     "address": "geoffcloud-home:8415",
     "principal": "<client_id>",
     "tokenFile": "~/.config/atc/geoffcloud-home-token"
   }
   ```

3. Give the machine's agents the daemon's tools.

   ```bash
   claude mcp add --scope user atc-geoffcloud-home -- atc --daemon geoffcloud-home mcp
   ```

   Expect `atc --daemon geoffcloud-home` to open an empty session list.

## Reinstall the system

A reinstall formats `rpool` and keeps `fast` and `bulk`.

1. Start the server from a NixOS installer that has ZFS and your SSH key. Check the drives' serial
   numbers against [the disk layout](../../nixos/hosts/geoffcloud-home/disko.nix).
2. In the shell of step 3 of [Let the Main run switch it](#let-the-main-run-switch-it), build the
   `toplevel`, `formatScript` and `mountScript` attributes of `config.system.build`, and copy all
   three to the installer.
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

11. [Set up its atc daemon](#set-up-its-atc-daemon) again, and copy the new bearer token to each
    machine that uses it.
12. [Hand the mirrors on `bulk` to the GitHub mirror's user and stage its key](./github-mirror.md#stage-the-apps-key).
13. Record the commit you installed, because the reinstall lost the record, and every switch refuses
    a server that records none. From your machine, put the commit in both places.

    ```bash
    git push --force origin <commit>:refs/tags/deployed/home
    ssh root@geoffcloud-home 'mkdir -p /var/lib/host-build-lag &&
      echo "<commit> $(readlink -f /run/current-system)" >> /var/lib/host-build-lag/switches'
    ```
