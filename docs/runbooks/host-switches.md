# Switch the geoff.cloud host

The `Main` workflow switches the host to the revision it applies, then applies Pulumi, so a change
that touches both, an imp upgrade included, ships as one pull request with no step from you. When
the change alters the disk layout, how the host boots or who can reach it, the workflow holds, and
you switch the host by hand. The workflow also holds an imp upgrade while the host fails a health
check. Fix the host, and the workflow switches it on the next push. Switch by hand from a clean
checkout of `main`. Neither switch warns when the cluster runs an atc gateway or a nixie that the
new host can't talk to, or when the activation stops or restarts k3s. Expect downtime until the
cluster catches up. See [how host switches work](../architecture/deployment/host-switches.md).

> [!IMPORTANT]
> The host is the OVH server. If `geoffcloud` still answers as the Onidel VM, never switch it by
> hand from `main`, because that installs the OVH server's boot setup on it. The server has no
> provider snapshots, and `onidel:snapshot` copies the disk of the Onidel VM that ran geoff.cloud
> before it, so skip each snapshot step below, but still get the owner's approval where a step asks
> for it. Where a step names the Onidel console, open the server's remote console (IPMI) in the OVH
> control panel, where the boot menu lists the earlier systems. While a drive is missing,
> [switch another way](./ovh-server.md#change-the-system-while-a-drive-is-missing).

## Switch a held change

1. Read the held switch's reason in the `switch-host` job of the `Main` push run, as
   [Read a held, failed or skipped switch](./prod-apply.md#read-a-held-failed-or-skipped-switch)
   says. A hold changes neither the host nor `deployed/host`.
2. Do the step in [Prepare and switch](#prepare-and-switch) that fits the reason. Get the owner's
   approval for a snapshot before a change to the disk layout, boot or access.
3. If `geoffcloud` still answers as the Onidel VM, stop here and revert the move to the OVH server.
   Otherwise run `bun run ops:switch-host` from a clean `main`. Expect the switch to move
   `deployed/host`, and the next push run to switch nothing and apply the held change. To apply a
   revision that the held run skipped, run `gh run rerun <run_id> --failed` on its push run.

## Prepare and switch

To test NixOS on a pushed branch before merging, run
`bun run ops:main-run -- --tests nixos-checks <branch>` with GitHub workflow access.

1. Find the merge's `Main` run with `gh run list --workflow main.yml --branch main --event push`,
   and read its `nixos-checks` job. The switch doesn't read that job, so it can switch a commit
   whose NixOS checks failed.

2. The gateway loses access to the daemon when the host runs another atc major, and nixie loses impd
   when the host runs an impd major it doesn't accept. To keep them up, roll the cluster out first.
   Follow [the gateway rollout](./atc-gateway.md#roll-out-an-atc-release) through the pod image
   check, and [deploy a nixie release](./nixie.md#deploy-or-upgrade) that accepts both impd majors.
   If impd adds a secret kind, pin an atc daemon that accepts it. The switch checks none of these
   first. See what each
   [mismatch does](../architecture/deployment/host-switches.md#release-compatibility).

   A nixie that doesn't accept the new impd major stops being ready, so the switch rolls back when
   the checks passed before it, and `deployed/host` stays where it was.

3. An imp migration can prevent the previous impd from opening the database. Before an imp change,
   leave the old impd running. The switch in step 6 copies its database to
   `/root/imp-db-backups/pre-<commit>-<time>`, and switches nothing when the copy fails. When step 6
   rolls back from an impd that migrated the database, it puts that copy back, and
   [drops what changed in impd since](../architecture/data/backup-and-recovery.md#imp-disks-and-the-impd-database).
   Keep the matching host generation for a
   [database restore](./restore-geoff-cloud.md#2-roll-impds-database-back).

4. Before a change that could leave the host unbootable or unreachable, get the owner's approval to
   create an Onidel system disk snapshot. The snapshot covers only `/dev/vda`. Run
   `op run --env-file=.env -- bun run onidel:snapshot pre-<change>`. Expect to see the snapshot
   under that name in Onidel. If the command fails after submitting the request, look up the
   snapshot before retrying.

5. Activation can restart services. The switch gives no warning before it stops or restarts k3s, and
   nixie can stay down for minutes after a k3s restart. Stopping guests discards their running state
   and keeps their disks. When a change grows the huge page pool, follow
   [Grow the huge page pool](#grow-the-huge-page-pool), which says when to do this step. For any
   huge page pool change, run `bash scripts/stop-ordinary-page-imps.sh --plan root@geoffcloud`.
   Leave the sleeping guests in the plan alone, because they hold no memory and the switch doesn't
   check them. When the plan lists a running guest, get the owner's approval to stop it. Then pass
   `--stop-ordinary-page-imps` in step 6, which stops every guest in the plan, the sleeping ones
   too. To spare the sleeping guests, leave out the flag and stop each running guest by name with
   `bun run ops:host -- 'podman exec imp-host impz stop <name>'`. If an image builder blocks the
   plan, wait for the build to finish. If stopping guests fails partway, review a fresh plan before
   resuming.

6. Wait for any running `switch-host` job to end, because the activation takes the host's switch
   lock and refuses while another switch holds it. Then, from a clean checkout of `main` at
   `origin/main`, run `bun run ops:switch-host`. Pass `--stop-ordinary-page-imps` after `--` when
   step 5 needs it. Expect the live checks to pass and the `deployed/host` tag to move. Review any
   failed units or nixie advisories even when the tag moves. After an imp upgrade,
   [check the host's agent image build](./agent-image.md#the-hosts-build) for the intended imp-base
   version.

## Grow the huge page pool

A host that has run for weeks holds few free blocks of 2 MiB, so a switch that grows the pool can
come up short and roll back. Reboot first, then switch while memory is still free. The reboot starts
the system the host already runs, so `deployed/host` and the host's record stay right.

1. Do steps 1 to 4 of [Prepare and switch](#prepare-and-switch). Get the owner's approval for the
   reboot, which puts running guests to sleep.
2. From a clean `main`, run `bun run ops:switch-host -- --build-only`, so the switch after the
   reboot finds the build in its cache. Expect `built /nix/store/…`.
3. The reboot ends every process on the host. Check that `/nix/var/nix/profiles/system` and
   `/run/current-system` name the same path, then run `bun run ops:host -- 'systemctl reboot'`. Open
   the Onidel console if SSH doesn't return.
4. Run the switch's four checks until each passes. The switch rolls back from a short pool only when
   all four passed before it, so stop here if one keeps failing.

   ```bash
   bash scripts/check-nixie-ready.sh root@geoffcloud &&
     bash scripts/check-impd-artifacts.sh root@geoffcloud &&
     bash scripts/check-hugetlb-pool.sh root@geoffcloud &&
     bash scripts/check-imp-start.sh root@geoffcloud
   ```

5. Count the free blocks of 2 MiB:

   ```bash
   bun run ops:host -- "awk '{ n += \$(NF-1) + 2 * \$NF } END { print n }' /proc/buddyinfo"
   ```

   Expect at least the pages the change adds to `vm.nr_hugepages`. When the count is lower, run
   `bun run ops:host -- 'echo 1 > /proc/sys/vm/compact_memory'` and count again.

6. Do step 5 of [Prepare and switch](#prepare-and-switch) now, because a guest can wake after the
   reboot. Then do step 6. Expect `reserved its whole hugetlb pool` with the new page count, and
   `deployed/host` to move.

## Recover a failed switch

1. Read the outcome at the end of the switch's last line, after the failure's reason. When it is
   `rolled back to <commit>, which passes the checks`, the host runs its previous system again and
   `deployed/host` never moved. Fix the change, and switch again. When you revert a release bump,
   the release check opens the bump again. Label that pull request `needs-review`, or it merges
   again. Any other outcome leaves the host broken, so go on to step 2. After
   `no rollback, the checks failed before the switch too`, the host runs the new system. After
   `which still fails the checks` or `the rollback to <commit> failed`, the host can run either
   system. Then follow whichever of steps 3 to 5 fits.
2. When the host has the alert unit and
   [its credentials file](./prod-apply.md#set-up-the-host-switch-identity), it posts a failed
   activation to the drift check's Discord webhook, even when the runner that started it is gone.
   Activation can continue after SSH drops, and the boot profile can change before the running
   system does. Wait for any activation in progress to finish. Check the journal with
   `bun run ops:host -- 'journalctl -u switch-geoffcloud -b --no-pager'`. Compare
   `/run/current-system` and `/nix/var/nix/profiles/system` with the store path printed by the
   switch. If SSH stays down, use the Onidel console. Identify what is running and what will boot
   before retrying.

3. If the new system is running after a failed live check, such as after `no rollback`, the host
   records the switch's commit and `deployed/host` stays behind, so a rerun refuses with exit 70.
   Fix the reported fault, move the tag to the recorded commit as step 5 says, and rerun the switch.
   If the huge page pool is short, check the boot profile, then get approval for a reboot. Expect
   the pool check to pass on retry. Restoring impd's database discards changes made after the copy.
   If you need to roll back, follow
   [Restore geoff.cloud](./restore-geoff-cloud.md#3-roll-the-host-back-one-generation). Get the
   owner's approval before restoring the database.

4. If only the tag push failed, confirm that the host still runs the verified build and that no
   other switch is underway. Your switch and the workflow's switch each push the tag with a lease on
   the value they read at the start, so a failed push can mean that a newer switch moved the tag.
   Check which commit the host records for its running system with
   `bun run ops:host -- 'tail -n 1 /var/lib/host-build-lag/switches'`. When the host records the
   switch's commit, run the push command printed by the switch. Expect
   `git ls-remote origin refs/tags/deployed/host` to show that commit. Otherwise leave the tag on
   the recorded commit. The printed command is a force push, so it can overwrite the tag from a
   later switch.
5. If a switch refused with exit 70, the host records another commit than `deployed/host` held when
   the switch started. Either another switch ran between that start and the activation, or a runner
   was lost after an activation and left the tag behind. Compare the host's last recorded commit
   with the tag as in step 4. Move the tag to the recorded commit when the host runs it. When the
   host records no commit for its running system and runs the tag's commit, record it with
   `bun run ops:host -- 'echo "<tag_commit> $(readlink -f /run/current-system)" >> /var/lib/host-build-lag/switches' < /dev/null`.
   Then switch again, or rerun the failed job.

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
