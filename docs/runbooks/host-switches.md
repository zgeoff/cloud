# Switch the geoff.cloud host

Switch the host from a clean checkout of `main`. The switch warns and goes on when the cluster runs
an atc gateway or a nixie that the new host can't speak, or when the activation stops or restarts
k3s. Expect downtime until the cluster catches up. Copy impd's database before changing imp. See
[how host switches work](../architecture/deployment/host-switches.md).

## Prepare and switch

To test NixOS on a pushed branch before merging, run
`bun run ops:main-run -- --tests nixos-checks <branch>` with GitHub workflow access.

1. For an imp upgrade, review the release notes for database migrations and host changes. Check that
   the [release bump](./release-check.md#review-a-bump) pins the NixOS module, imp-host, imp-base
   and Pulumi provider to the intended release.

2. Find the merge's `Main` run with `gh run list --workflow main.yml --branch main --event push`,
   and read its `nixos-checks` job. The switch doesn't read that job, so it can switch a commit
   whose NixOS checks failed.

3. The gateway loses access to the daemon when the host runs another atc major, and nixie loses impd
   when the host runs an impd major it doesn't accept. To keep them up, roll the cluster out first.
   Follow [the gateway rollout](./atc-gateway.md#roll-out-an-atc-release) through the pod image
   check, and [deploy a nixie release](./nixie.md#deploy-or-upgrade) that accepts both impd majors.
   If impd adds a secret kind, pin an atc daemon that accepts it. The switch prints a warning for
   each [compatibility check](../architecture/deployment/host-switches.md#release-compatibility)
   that fails, and switches anyway.

   When no nixie release accepts both impd majors, merge the nixie bump with the imp bump, and
   switch the host as soon as the `release` job of the merge's `Main` run starts its apply. The
   apply waits up to 30 minutes for the new nixie to report ready, and nixie reports ready only once
   the host runs an impd it accepts. If the apply timed out before the switch, follow the steps for
   [a failed apply](./prod-apply.md#read-a-run) after the switch.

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

6. Activation can restart services. When the activation stops or restarts k3s, the switch prints a
   warning with the dry-activate lines that name it, and switches anyway. nixie can stay down for
   minutes after a k3s restart. Stopping guests discards their running state and keeps their disks.
   For a huge page pool change that needs guest stops, run
   `bash scripts/stop-ordinary-page-imps.sh --plan root@geoffcloud`. Get the owner's approval for
   the listed stop order, if any, before using `--stop-ordinary-page-imps`. If an image builder
   blocks the plan, wait for the build to finish. If stopping guests fails partway, review a fresh
   plan before resuming.

7. From a clean checkout of `main` at `origin/main`, run `bun run ops:switch-host`. Pass
   `--stop-ordinary-page-imps` after `--` when step 6 needs it. Expect the live checks to pass and
   the `deployed/host` tag to move. Read each warning the switch prints. Review any failed units or
   nixie advisories even when the tag moves. After an imp upgrade,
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
