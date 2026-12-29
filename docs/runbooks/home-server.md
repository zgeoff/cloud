# Run the home server

Update `geoffcloud-home`, the server at the owner's home, or give a machine access to its imps or
its agent sessions. To reinstall it, follow [Reinstall the home server](./home-server-reinstall.md).
The `Host` run switches this server when a merged commit changes one of its inputs. To switch it by
hand, you need Docker on your machine, which runs Nix, and
[tailnet SSH as an admin](#let-the-host-run-switch-it). When the tailnet is down, sign in over the
home network with the agent key at `~/.ssh/zgeoff-agent`.

The two NVMe drives mirror each other. Each holds an EFI partition, half of `rpool` for the system
and half of `fast` for imps. The hard drive holds `bulk` alone, with no mirror. Nothing backs this
server up, so keep nothing on it that exists nowhere else. The exceptions are the
[GitHub mirror](./github-mirror.md), which may hold the last copy of a repo that is gone from
GitHub, and the [PC's backups](./pc-backup.md), which hold older versions of files that the PC no
longer has.

## Update the server

Merge to `main`. When a commit after `deployed/home` changes a path in
[`scripts/home-inputs.txt`](../../scripts/home-inputs.txt), the `switch-home` job of the `Host` run
builds the system, activates it, checks the server and moves `deployed/home`. For any other commit,
expect the run to skip the job. A switch that changes imp-host's unit restarts it, which stops every
running imp, and the job doesn't wait for agents. While the server is off, the job fails on that
push and on each later one, until a switch passes. The job is skipped when `nixos-checks` fails, or
when `switch-host` is held or fails. See
[host switches](../architecture/deployment/host-switches.md).

## Read a held or failed switch

1. Open the `switch-home` job of the `Host` push run, and read the log of the failed step.
2. When the job could not SSH to the server, check that the server is on and in the tailnet. Then
   rerun the job.
3. When the log shows `held:` and a reason, the server still runs its last commit. When the reason
   is a change to the boot, access or disk layout, [switch by hand](#switch-by-hand), because each
   later push checks every commit since `deployed/home` again and holds until you do. Get the
   owner's approval before you switch a change to the disk layout. The switch doesn't apply it to
   the drives.
4. At the end of a failed switch's log, read the reason, then what the rollback did. After
   `rolled back to <commit>, which passes the checks`, fix the change in a new pull request. After
   any other outcome, check the server:

   ```bash
   ssh root@geoffcloud-home 'journalctl -u switch-geoffcloud -b --no-pager; systemctl --failed'
   ssh root@geoffcloud-home 'readlink /run/current-system; tail -n 1 /var/lib/host-build-lag/switches'
   ```

5. When the switch says that a boot partition is not mounted, nothing switched. Mount it with
   `mount /boot` or `mount /boot-fallback` on the server, then rerun the job. If it doesn't mount,
   check that drive.
6. When a switch refuses with exit 70, or says that the tag did not move, the server records another
   commit than `deployed/home`. When the server runs the commit it records last, move the tag to it
   with `git push --force origin <commit>:refs/tags/deployed/home`, then rerun the job.

## Switch by hand

From a clean checkout of `main`, run:

```bash
bun run ops:switch-home
```

The command builds `main`, copies the system, activates it over Tailscale SSH, checks the server and
moves `deployed/home`. It rolls a failed switch back when the checks passed before it. Pass
`-- --build-only` to build without reaching the server. To reach the server at a destination other
than its tailnet address, set `GEOFFCLOUD_HOME_HOST`. See
[host switches](../architecture/deployment/host-switches.md#the-checks-and-the-rollback) for the
checks.

## Let the Host run switch it

Do this once, in this order. Any other order can lock you out of SSH on the tailnet. The job
switches nothing until step 6 makes the `deployed/home` tag.

1. Get the owner's review of the tailnet policy change that names `tag:cloud-home`, and
   [apply it by hand](./prod-apply.md#apply-by-hand), because the `release` job
   [holds a change to the policy](./prod-apply.md#answer-a-held-run).
2. In the Tailscale admin console, give the `geoffcloud-home` device `tag:cloud-home` in place of
   `tag:imp`. Leave `imp-geoffcloud-home` on `tag:imp`.
3. Switch by hand from `main` over the home network, which turns Tailscale SSH on and opens port
   2222 for the [nightly copy](./home-copy.md). The copy fails each night until you do. Keep a
   second SSH session on the home network open until step 5 passes. From the repository root, open a
   shell in the Nix image that the repo pins.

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

   Copy impd's database with the new system's tool, because the switch can start a newer impd that
   migrates it, and the older impd then refuses it. **Stop if the copy fails.** Keep the folder in
   the last line of the copy's output, and the output of `readlink` and `date`.

   ```bash
   readlink -f /run/current-system
   date -u +%Y%m%dT%H%M%SZ
   COPY_IMPD_DB_ALLOW_UNMOUNTED=1 <system_path>/sw/bin/copy-impd-db-host pre-home-set-up
   ```

   Then switch to the path that the build printed.

   ```bash
   nix-env -p /nix/var/nix/profiles/system --set <system_path>
   <system_path>/bin/switch-to-configuration switch
   systemctl --failed
   ```

   Expect no failed unit. To go back, get the owner's approval, because you lose what impd and atc
   saved since the copy. Put the databases back first. The commands stop the atc daemon and
   imp-host, and each replaces its database only when the new release migrated it.

   ```bash
   <system_path>/sw/bin/atc-daemon-database roll-back <switch_time>
   IMPD_DATASET=fast/imp <system_path>/sw/bin/restore-impd-db --roll-back <copy_folder> <old_system_path>
   ```

   Then run `nix-env -p /nix/var/nix/profiles/system --rollback`, and
   `/nix/var/nix/profiles/system/bin/switch-to-configuration switch`.

4. Add `-p 2222` to the SSH command of the [PC's backups](./pc-backup.md#connect-to-the-repository)
   on the PC, and run one backup. Port 22 no longer takes the backup key, and no alert tells you
   when the backups stop.
5. Check SSH over the tailnet, at the address that the scripts use. Accept the host key only when
   its fingerprint matches the server's own.

   ```bash
   ssh root@$(bash scripts/print-geoffcloud-address.sh geoffcloudHome) true
   ```

6. Record the commit and make the tag, which turns the job on. If `main` has moved since step 3, do
   step 3 again first, because this switch takes no copy of impd's database. From a clean checkout
   of `main`, run `bun run ops:switch-home`. It activates the same system, writes the commit to
   `/var/lib/host-build-lag/switches` on the server and pushes `deployed/home`. Expect
   `git ls-remote origin refs/tags/deployed/home` to show the commit.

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

## Manage home impd

Change [home impd](../../infra/impd/create-home-impd.ts) through a PR. The `Main` release applies
the same prod stack to both servers. The scheduled drift check on OVH reads both. If home is down,
restore it before retrying the failed run. Never remove the provider to get a release through.

Before adoption, apply the [reviewed tailnet policy](./prod-apply.md#answer-a-held-run). Give the
release its [own token](#give-pulumi-access). On home, recheck the inventory.

```bash
podman exec imp-host impz secrets list --human
podman exec imp-host impz tokens list --human
podman exec imp-host impz images list --human
```

Check every binding and the full grant list against the PR. Expect `grafana-mcp-agents` both as a
secret and on `atc-home`. Expect no SSH keys, stale grants or image prefixes on the three imported
tokens. Stop if anyone changes the inventory before the release. Run the
[refreshed preview](./prod-apply.md#preview-a-change-before-merging). Expect the new provider and
imports of eight secrets, three tokens and the unpinned `ubuntu` image. Stop on any home update,
replacement, creation of a credential or deletion. Check the preview again after the release. Keep
the existing CLI and service credentials. Pulumi cannot read back their values.

The host builds and promotes the `agent` images. impd owns `imp-builder`. Sessions grant secrets to
individual guests. As on OVH, keep the [files token](./files.md#replace-the-copies-in-impd), Claude
setup token and [ChatGPT login](#sign-codex-in) with their holders.

### Give Pulumi access

Get the owner's approval first. The
[provider](https://github.com/zgeoff/impz/blob/v9.0.0-rc.16/apps/pulumi/src/provider/configure-impd.ts)
requires manage access to every imp. A narrower token hides resources from the refresh. Give each
server its own `cloud-prod-apply` token with no grantable secrets. Never replace a working token
during adoption.

Run these commands on your machine. For OVH, set `server` to `geoffcloud-ovh` and `item` to
`impd-prod-apply-token`. In `.env`, use `IMPD_TOKEN` for OVH and `IMPD_HOME_TOKEN` for home.

```bash
server=geoffcloud-home
name=cloud-prod-apply
item=impd-home-apply-token
set -o pipefail
ssh root@"$server" podman exec imp-host impz tokens create "$name" --scope manage --human |
  jq -Res --arg item "$item" 'rtrimstr("\n") | select(length > 0) |
    {title: $item, category: "API_CREDENTIAL", fields: [
      {id: "credential", label: "credential", type: "CONCEALED", value: .}]}' |
  op item create --vault cloud-deploy - > /dev/null
```

If storage fails, check for the item and token before retrying. To rotate, run the same commands
with fresh names for both `name` and `item`. Point the server's variable in `.env` at the new item's
`credential` field through a PR. After a successful refresh, release and drift check with the new
token, get the owner's approval to revoke the old one. Set `old` to the previous name.

```bash
old=cloud-prod-apply
ssh root@"$server" podman exec imp-host impz tokens remove "$old"
```

### Rotate a home secret

Before the first change to an imported resource, remove its adoption hooks alone in the PR that
makes the change. Keep token protection. If impd evicts or replaces the unpinned Ubuntu image,
review the source and digest before updating
[the accepted digest](../../infra/impd/require-home-ubuntu-ref.ts). For a secret, verify its vault
source and stop ignoring `value` for that secret alone in
[home impd](../../infra/impd/create-home-impd.ts). An import cannot compare the live value with the
vault copy. Expect one value update on home, with no binding change. Check access from a guest
before retiring the old credential. For later rotations, follow
[Rotate stack credentials](./prod-apply.md#rotate-stack-credentials). A change to a binding can drop
every guest grant. Review it separately and supply the matching value in that change.

This impd holds its own copy of each secret. When you replace a Claude setup token on
geoffcloud-ovh, replace it here too:

```bash
op read op://fleet/claude-setup-token-<slot>/credential |
  impz --host geoffcloud-home secrets add claude-setup-token \
    --kind static --hosts api.anthropic.com --replace
```

## Set up its atc daemon

The server runs an atc daemon of its own, so its agent sessions keep running when every other
machine is off. While `geoffcloud-ovh` is down, those sessions can't use 1Password Connect, pepys
ingest, the stickybeak API or Grafana. The daemon needs three files, and doesn't start without the
first two. A reinstall loses them.

1. Check [home impd](#manage-home-impd) before restarting the daemon. A reinstall keeps the database
   on `fast`. If the database or credential files are missing, stop releases and
   [recover access](./home-server-reinstall.md#recover-lost-credentials) before you refresh. If you
   lost the signing keys, [update the trust file](./pepys.md#trust-an-imp-host).
2. Restore the daemon's files from the [reinstall procedure](./home-server-reinstall.md). Never
   revoke `atc-home` to add a grant. Change the declaration through a PR.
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
5. Give the atc gateway the new bearer token and the daemon's ID, which changes when a reinstall
   empties the daemon's database. Until you do, boxxy and nixie can't start a session here. On your
   machine, put the token in the `credential` field of the `atc-daemon-token-geoffcloud-home` item
   in `cloud-deploy`. When the item is missing, create it:

   ```bash
   ssh -i ~/.ssh/zgeoff-agent root@geoffcloud-home cat /var/lib/atc-daemon-secrets/gateway-token |
     jq -Rs '{title: "atc-daemon-token-geoffcloud-home", category: "API_CREDENTIAL",
       fields: [{id: "credential", label: "credential", type: "CONCEALED", value: rtrimstr("\n")}]}' |
     op item create --vault cloud-deploy -
   ```

   On the server, print the ID:

   ```bash
   systemd-run --wait --pipe --quiet --uid=atc --gid=atc \
     -p "Environment=$(systemctl show -P Environment atc-daemon)" "$(command -v atc)" daemon id
   ```

   Compare it with `daemonID` of `geoffcloud-home` in
   [`Pulumi.prod.yaml`](../../infra/Pulumi.prod.yaml). When it differs, change it there through a
   PR. When only the token changed, [apply by hand](./prod-apply.md#apply-by-hand).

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

The machine must be on the tailnet as one of the owner's own devices. Of the tagged devices, only
`geoffcloud-ovh` can reach the daemon under the tailnet policy, for the atc gateway.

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
