# Switch the geoff.cloud host

Before you activate NixOS on geoff.cloud, roll out compatible cluster workloads. Copy impd's
database before changing imp. Agree with the owner on any service interruption or guest stops. See
[how host switches work](../architecture/deployment/host-switches.md).

## Prepare and switch

To test NixOS on a pushed branch before merging, run
`bun run ops:main-run -- --tests nixos-checks <branch>` with GitHub workflow access. You cannot
use this dispatch to qualify the commit for a host switch.

1. For an imp upgrade, review the release notes for database migrations and host changes. Check that
   the [release bump](./release-check.md#review-a-bump) pins the NixOS module, imp-host, imp-base
   and Pulumi provider to the intended release.

2. From a clean checkout of `main` at `origin/main`, run
   `bash scripts/find-nixos-check-run.sh HEAD`. Expect the URL of a successful push or scheduled
   `Main` run that covers the commit. If there is no URL, use
   `gh run list --workflow main.yml --branch main --event push` to find the push run for the merge.
   If a newer push superseded that run, use the newer run. For a transient failure, run
   `gh run rerun <run_id> --failed` on that push run. Fix checks broken by the commit in a pull
   request. If the apply is held, wait for a successful scheduled run. Recheck coverage before
   switching.

3. The gateway can lose access to the daemon during an atc major upgrade. Agree on a cutover window
   with the owner. When you upgrade the gateway, follow
   [the gateway rollout](./atc-gateway.md#roll-out-an-atc-release) through the pod image check.
   Expect all old gateway pods to have exited. If the running nixie release doesn't support the
   target impd major version, [deploy a nixie release](./nixie.md#deploy-or-upgrade) that accepts
   both versions before you change impd's major version. If impd adds a secret kind, pin an atc
   daemon that accepts it. Expect every pod to meet the
   [compatibility checks](../architecture/deployment/host-switches.md#release-compatibility). Repeat
   step 2 if `main` moved.

4. An imp migration can prevent the previous impd from opening the database. Before an imp change,
   leave the old impd running and run
   `bash scripts/copy-impd-db.sh imp-<old_version>-pre-<new_version>`. Check the copy's SQLite
   integrity result in `COPY-INFO` under `/root/imp-db-backups/`. Expect `integrity ok`. Keep the
   matching host generation for a
   [database restore](./restore-geoff-cloud.md#2-roll-impds-database-back).

5. Before a change that could leave the host unbootable or unreachable, get the owner's approval to
   create an Onidel system disk snapshot. The snapshot covers only `/dev/vda`. Run
   `op run --env-file=.env -- bun run onidel:snapshot pre-<change>`. Expect to see the snapshot
   under that name in Onidel. If the command fails after submitting the request, look up the
   snapshot before retrying.

6. Activation can restart services. If the switch reports a k3s stop or restart, get the owner's
   approval for the outage window before using `--allow-k3s-restart`. Stopping guests discards their
   running state and keeps their disks. For a huge page pool change that needs guest stops, run
   `bash scripts/stop-ordinary-page-imps.sh --plan root@geoffcloud`. Get the owner's approval for
   the listed stop order, if any, before using `--stop-ordinary-page-imps`. If an image builder
   blocks the plan, wait for the build to finish. If both overrides are needed, agree on one window
   and run `bash scripts/stop-ordinary-page-imps.sh root@geoffcloud` before switching with
   `--allow-k3s-restart`. If stopping guests fails partway, review a fresh plan before resuming.

7. From the checkout you verified in step 2, run `bun run ops:switch-host`. Pass an approved
   override after `--` when needed. Expect the live checks to pass and the `deployed/host` tag to
   move. Review any failed units or nixie advisories even when the tag moves. After an imp upgrade,
   [check the host's agent image build](./agent-image.md#the-hosts-build) for the intended imp-base
   version.

## Recover a failed switch

1. Activation can continue after SSH drops, and the boot profile can change before the running
   system does. Check the journal with
   `bun run ops:host -- 'journalctl -u switch-geoffcloud -b --no-pager'`. Compare
   `/run/current-system` and `/nix/var/nix/profiles/system` with the store path printed by the
   switch. If SSH stays down, use the Onidel console. Identify what is running and what will boot
   before retrying. Wait for any activation in progress to finish.

2. If the new system is running but a live check failed, fix the reported fault and rerun the
   switch. If the huge page pool is short, get approval for a reboot after checking the boot
   profile. Expect the pool check to pass on retry. Restoring impd's database discards changes made
   after the copy. If you need to roll back, follow
   [Restore geoff.cloud](./restore-geoff-cloud.md#3-roll-the-host-back-one-generation). Get the
   owner's approval before restoring the database.

3. If only the tag push failed, confirm that the host still runs the verified build and that no
   other switch is underway. A force push can overwrite the tag from a later switch. Run the push
   command printed by the switch. Expect `git ls-remote origin refs/tags/deployed/host` to show that
   commit.

## Install impd's tunnel token

1. After the first apply or a tunnel replacement, use the token from the applied stack. After a
   token rotation in Cloudflare, [apply by hand](./prod-apply.md#apply-by-hand) before installing
   the token. After a host reinstall, reuse the applied output if the mounted token file is missing.
   Use the prod output `impdMCPTunnelToken` only after the apply succeeds.

2. Restarting the connector can interrupt MCP connections. Keep the token on standard input because
   Tailscale SSH logs the remote command. Wait until the host has the connector unit and the secrets
   directory is mounted. In Bash, turn off shell tracing. Run the command from the checkout root.

   ```bash
   set -o pipefail
   (token=$(cd infra && op run --env-file=../.env -- pulumi stack output --stack prod --show-secrets impdMCPTunnelToken) &&
     printf %s "$token") |
     bun run ops:host -- 'mountpoint -q /var/lib/imp-host/secrets &&
       t=$(tr -d "\n") && [ -n "$t" ] &&
       printf %s "$t" | install -m 400 /dev/stdin /var/lib/imp-host/secrets/impd-mcp-tunnel-token &&
       systemctl restart cloudflared-impz && systemctl is-active cloudflared-impz'
   ```

   Expect `active` and a successful connection from an authorized MCP client at
   `https://impz.geoff.cloud/mcp`. If the restart fails, check the connector's journal and mount
   before retrying. If you need a new OAuth grant to test the connection, have the owner approve it
   with their passkey.
