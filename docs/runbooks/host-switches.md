# Switch the geoff.cloud host

The `Host` workflow switches the host when a merged change touches a host input, including an imp
upgrade and a change to the disk layout, boot or access, with no step from you. The `Main` workflow
deploys the apps on its own, in no set order with the switch. When an app needs a change to the
host, merge the host's change first, and merge the app's once the host runs it. The workflow fails
an imp upgrade while the host fails a health check. Fix the host, and the workflow switches it on
the next push.

Switch by hand to recover a failed switch or to roll the host back, from a clean checkout of `main`.
Neither switch warns when the cluster runs an atc gateway or a nixie that the new host can't talk
to, or when the activation stops or restarts k3s. Expect downtime until the cluster catches up. See
[how host switches work](../architecture/deployment/host-switches.md).

## Prepare and switch

To test NixOS on a pushed branch before merging, run
`gh workflow run host.yml -R zgeoff/cloud --ref <branch>` with GitHub workflow access. A run on a
branch runs the checks and switches nothing.

Do steps 2 to 5 before you merge a change that they cover, because the merge starts the switch. Do
steps 1 and 6 only to switch by hand.

1. Find the merge's `Host` run with `gh run list --workflow host.yml --branch main --event push`,
   and read its `nixos-checks` job. The switch by hand doesn't read that job, so it can switch a
   commit whose NixOS checks failed.

2. The gateway loses access to the daemon while the two run different atc majors, so follow
   [the gateway rollout](./atc-gateway.md#roll-out-an-atc-release) in one window. nixie loses impd
   when the host runs an impd major it doesn't accept, so first
   [deploy a nixie release](./nixie.md#deploy-or-upgrade) that accepts both impd majors. If impd
   adds a secret kind, pin an atc daemon that accepts it. The switch checks none of these first. See
   what each [mismatch does](../architecture/deployment/host-switches.md#release-compatibility).

   A nixie that doesn't accept the new impd major stops being ready, so the switch rolls back when
   the checks passed before it, and `deployed/host` stays where it was.

3. An imp migration can prevent the previous impd from opening the database. Before an imp change,
   leave the old impd running. The switch copies its database to
   `/root/imp-db-backups/pre-<commit>-<time>`, and switches nothing when the copy fails. When the
   switch rolls back from an impd that migrated the database, it puts that copy back, and
   [drops what changed in impd since](../architecture/data/backup-and-recovery.md#imp-disks-and-the-impd-database).
   Keep the matching host generation for a
   [database restore](./restore-geoff-cloud.md#2-roll-impds-database-back).

4. The provider takes no disk snapshot, so nothing undoes a wrong disk layout. For a boot or access
   change that leaves the host unbootable or unreachable, the way back is the boot menu, which lists
   the last 8 systems, in the server's remote console (IPMI) in the OVH control panel. While a drive
   is missing,
   [switch another way](./replace-a-drive.md#change-the-system-while-a-drive-is-missing).

5. Activation can restart services. The switch gives no warning before it stops or restarts k3s, and
   nixie can stay down for minutes after a k3s restart. Stopping guests discards their running state
   and keeps their disks. When a change grows the huge page pool, follow
   [Grow the huge page pool](#grow-the-huge-page-pool), which says when to do this step. For any
   huge page pool change, run
   `bash scripts/stop-ordinary-page-imps.sh --plan root@<geoffcloud_tailnet_address>`. Leave the
   sleeping guests in the plan alone, because they hold no memory and the switch doesn't check them.
   When the plan lists a running guest, stop it by name with
   `bun run ops:host -- 'podman exec imp-host impz stop <name>'`. In a switch by hand you can
   instead pass `--stop-ordinary-page-imps` in step 6, which stops every guest in the plan, the
   sleeping ones too. If an image builder blocks the plan, wait for the build to finish. If stopping
   guests fails partway, review a fresh plan before resuming.

6. Wait for any running `switch-host` job to end, because the activation takes the host's switch
   lock and refuses while another switch holds it. Then, from a clean checkout of `main` at
   `origin/main`, run `bun run ops:switch-host`. Pass `--stop-ordinary-page-imps` after `--` when
   step 5 needs it. Expect the live checks to pass and the `deployed/host` tag to move. Review any
   failed units even when the tag moves. After an imp upgrade,
   [check the host's agent image build](./agent-image.md#the-hosts-build) for the intended imp-base
   version.

## Grow the huge page pool

A host that has run for weeks holds few free blocks of 2 MiB, so a switch that grows the pool can
come up short and roll back. When one does, reboot, then switch by hand while memory is still free.
The reboot starts the system the host already runs, so `deployed/host` and the host's record stay
right.

1. Do steps 1 to 4 of [Prepare and switch](#prepare-and-switch). The reboot puts running guests to
   sleep.
2. From a clean `main`, run `bun run ops:switch-host -- --build-only`, so the switch after the
   reboot finds the build in its cache. Expect `built /nix/store/…`.
3. The reboot ends every process on the host. Check that `/nix/var/nix/profiles/system` and
   `/run/current-system` name the same path, then run `bun run ops:host -- 'systemctl reboot'`.
   Expect SSH back within 5 minutes. If it doesn't return, open the server's remote console in the
   OVH control panel.
4. Run the switch's four checks until each passes. The switch rolls back from a short pool only when
   all four passed before it, so stop here if one keeps failing.

   ```bash
   bash scripts/check-nixie-ready.sh root@<geoffcloud_tailnet_address> &&
     bash scripts/check-impd-artifacts.sh root@<geoffcloud_tailnet_address> &&
     bash scripts/check-hugetlb-pool.sh root@<geoffcloud_tailnet_address> &&
     bash scripts/check-imp-start.sh root@<geoffcloud_tailnet_address>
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
2. The host records a failed activation for `HostSwitchFailed`, even when the runner that started it
   is gone. Activation can continue after SSH drops, and the boot profile can change before the
   running system does. Wait for any activation in progress to finish. Check the journal with
   `bun run ops:host -- 'journalctl -u switch-geoffcloud -b --no-pager'`. Compare
   `/run/current-system` and `/nix/var/nix/profiles/system` with the store path printed by the
   switch. If SSH stays down, use the server's remote console in the OVH control panel. Identify
   what is running and what will boot before retrying.

3. If the new system is running after a failed live check, such as after `no rollback`, the host
   records the switch's commit and `deployed/host` stays behind, so a rerun refuses with exit 70.
   Fix the reported fault, move the tag to the recorded commit as step 5 says, and rerun the switch.
   If the huge page pool is short, check the boot profile, then reboot. Expect the pool check to
   pass on retry. Restoring impd's database discards changes made after the copy. If you need to
   roll back, follow
   [Restore geoff.cloud](./restore-geoff-cloud.md#3-roll-the-host-back-one-generation). When that
   restores a database, first ask the owner: "May I restore the database from the copy? What was
   written since the copy is lost."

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
