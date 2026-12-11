# Operate the atc gateway

Check the guest image and the running gateway before switching the atc daemon on `geoffcloud`.
Rotate the gateway and daemon copies of the bearer token in one approved window. Run a brokered
smoke turn after either change. If you need to recover gateway state, choose the snapshot before
taking the gateway offline. See [Coding sessions](../architecture/compute/coding-sessions.md) and
[Backup and recovery](../architecture/data/backup-and-recovery.md#cluster-databases-and-uploaded-files).

## Roll out an atc release

1. An earlier image build can still hold the `agent` alias. After the release pins merge,
   [check the host build](./agent-image.md#the-hosts-build). Fetch `origin/main`. Use the commit for
   the image behind `agent` as `<image_commit>` in
   `git show <image_commit>:images/agent/Dockerfile | grep '^ARG ATC_VERSION='`. Expect the intended
   daemon release.
2. A gateway on a new major version can lose access to the old daemon. Agree on a cutover window
   with the owner before the new gateway goes live. In the build pin's `Main` push run, check
   `store-images` and `pin-atc-gateway-images`. Expect the pull request from
   `release-check/atc-gateway-images` to pin the intended gateway and backup digests. After you fix
   a temporary failure, run `gh run rerun <run_id> --failed` on the original push run. Once the pin
   merges, [check the production apply](./prod-apply.md#the-images-an-apply-ships).
3. Old gateway pods can still serve the previous protocol. Check the rollout and every gateway pod's
   image.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc rollout status deployment/atc-gateway --timeout=5m'
   bun run ops:host -- 'k3s kubectl -n atc get pods -l app=atc-gateway -o custom-columns=POD:.metadata.name,IMAGE:.spec.containers[*].image'
   ```

   Expect a completed rollout with only the intended image digest. Every gateway pod must share the
   daemon pin's major version. If the rollout stalls, fix the gateway before switching.

4. A failed switch can leave the new generation active. From a clean checkout of `main` with the
   intended daemon pin and [a passing host check](./host-switches.md#prepare-and-switch), run
   `bun run ops:switch-host`. Expect the live checks to pass. If the command fails, follow
   [Recover a failed switch](./host-switches.md#recover-a-failed-switch). Then
   [run the smoke turn](#run-a-brokered-smoke-turn). For a release rollout, verify that the guest
   uses atc from the image at the intended version.

## Rotate the gateway bearer

1. If the bearer tokens differ, the gateway loses access to the daemon. Get the owner's approval for
   one window covering the manual apply and daemon restart. Keep the previous bearer available
   privately for rollback unless you are replacing it because it was exposed. Arrange write access
   to both vaults. Expect no other applies during the window.
2. An apply during staging can pick up the replacement early. In the window, update the
   `atc-daemon-token` item in `cloud` and `cloud-deploy`. To write the same bearer to the mounted
   daemon file over standard input, run these commands in Bash from the repo root with 1Password
   access.

   ```bash
   set -o pipefail
   (bearer=$(op read op://cloud/atc-daemon-token/credential) &&
     [ -n "$bearer" ] &&
     cat scripts/host/write-atc-gateway-token.sh &&
     printf '%s\n' "$bearer") |
     bun run ops:host -- 'mountpoint -q /var/lib/atc-daemon-secrets && bash -s -- /var/lib/atc-daemon-secrets'
   ```

   Expect exit zero. If staging fails, reconcile the vault copies and host file before applying.

3. The gateway can lose access to the daemon as soon as its new pod starts.
   [Apply by hand](./prod-apply.md#apply-by-hand) with the daemon bearer Secret replacement and
   gateway rollout in the reviewed plan. Run the rollout status command from
   [Roll out an atc release](#roll-out-an-atc-release). Expect a ready pod using the replacement
   Secret. If the apply fails partway, check which Secret the live pod references before retrying.
4. A daemon restart interrupts access to its sessions. After the gateway rollout, run
   `bun run ops:host -- 'systemctl restart atc-daemon && systemctl is-active atc-daemon'`. Expect
   `active` and a passing [smoke turn](#run-a-brokered-smoke-turn). If you need to roll back, put
   the same usable bearer in both vaults and the host file. Repeat the apply and restart. If the old
   bearer was exposed, finish the rotation with a fresh bearer.

## Rotate the daemon's imp token

1. Revoking `atc-cloud` cuts off imp operations until the daemon loads its replacement. Get the
   owner's approval to revoke the record and remove the mounted `imp-token` file. Once you have
   removed both, run `bun scripts/install-atc-gateway-credentials.ts` with matching gateway bearer
   copies and root SSH access. If the installer creates only a record or only a file, follow its
   recovery instructions. Expect a replacement for `atc-cloud`.
2. Restarting the daemon interrupts access to its sessions. Run
   `bun run ops:host -- 'systemctl restart atc-daemon && systemctl is-active atc-daemon'`. Expect
   `active` and a passing [smoke turn](#run-a-brokered-smoke-turn).

## Run a brokered smoke turn

1. If you have `spawn` without `kill`, you can start a session you cannot remove. Sign in through
   the gateway with `read`, `spawn`, `transcript` and `kill` access to `geoffcloud`. Ask the owner
   to complete browser sign-in if needed. Call `atc_spawn_options_get`. Expect an available
   `geoffcloud` target and `brokerAuth: true` for both the target and Claude, with `geoffcloud` in
   Claude's `spawnTargets`.
2. Claude can use a workspace's project settings and hooks once you trust the workspace. Use a
   reviewed public checkout pinned to a commit with no project hooks. Get the owner's approval for a
   fresh imp, one Claude turn and destruction of the test imp and its files. Call
   `atc_session_spawn` with daemon and target `geoffcloud`, agent `claude`, `detached: true` and a
   Git workspace. Set `trustClonedWorkspace: true` and omit `cwd`. Use a unique name and idempotency
   key for the run.

   Ask Claude to write `gateway-smoke-ok` to `gateway-smoke.txt`, run `cat gateway-smoke.txt`, then
   run `gh api user --jq .login`. Expect a session in the checkout. Record its ID and imp name
   (`host.name`). If you lose the spawn response, retry with the same key. If atc reports an
   interrupted spawn, check the session ID from the error and the host's imp list before retrying.

3. Claude can finish the turn even if the guest runs hooks through the wrong binary. Compare the
   recorded imp's guest image with the image behind `agent`. In the imp's journal entry, check the
   version of the binary that runs the hooks against the daemon version.

   ```sh
   bun run ops:host -- 'podman exec imp-host impz image ls'
   bun run ops:host -- 'podman exec imp-host impz ls'
   bun run ops:host -- 'journalctl -u atc-daemon --since -10min | grep -F "runs hooks through"'
   ```

   Expect the image behind `agent` and hooks at the daemon's version. During a release rollout,
   require the guest to run hooks through the image's binary.

4. Claude can give a final reply after a broker request fails. Wait for the turn with
   `atc_session_get`. Use `atc_terminal_choose` to approve only the expected smoke commands. If
   Claude asks to trust the folder or the turn fails, go to cleanup. Read `atc_transcript_read` with
   `detail: "full"`. Expect `gateway-smoke-ok` from `cat` and a GitHub login from `gh`.
5. Confirming cleanup destroys the imp and all its files. Even after a failed check, verify the
   recorded test session ID. Call `atc_session_forget` with `stop: true`. Repeat with its
   `confirmToken`. Expect `forgotten: true` and `destroyed: true`. If the destroy fails, check what
   remains and get a fresh token before retrying.
6. A disconnected daemon can make the session look gone. Check `atc_sessions_list` and run
   `bun run ops:host -- 'podman exec imp-host impz ls'`. Expect the daemon to be up and both the
   session ID and imp name to be absent. If either remains, continue cleanup and report the
   remaining ID to the owner if you cannot remove it.

## Back up before changing gateway state

1. A scheduled backup or restore can overlap a manual backup. Leave the gateway running. Choose a
   window without other backup or restore Jobs.

   ```sh
   job=$(bun run ops:host -- "k3s kubectl -n atc create job --from=cronjob/atc-gateway-backup backup-manual-$(date +%s) -o name") &&
     bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job" &&
     bun run ops:host -- "k3s kubectl -n atc logs $job"
   ```

   Expect `Complete` and a saved snapshot ID in the logs. If the wait fails, inspect the Job and
   wait for it to finish before retrying. Confirm the backup before changing gateway state.

## Restore gateway state

1. If you stop the gateway before choosing a snapshot, the gateway stays down longer. While the
   gateway runs, check that the `atc-gateway-state` claim and `atc-gateway-backup` Secret exist in
   namespace `atc`. Copy `images/atc-gateway/restore-job.yaml` to a temporary file and set `args` to
   `["ls"]`. Set `restore_manifest` to the copy's path.

   ```sh
   job=$(bun run ops:host -- 'k3s kubectl create -f - -o name' < "$restore_manifest") &&
     bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job" &&
     bun run ops:host -- "k3s kubectl -n atc logs $job"
   ```

   Expect the snapshot list. Pick the newest known good snapshot from before the state loss or
   damage. Set `SNAPSHOT` to that ID and change `args` back to `["restore"]`.

2. Restoring replaces the saved databases and can discard grants issued after the snapshot. If you
   need to preserve the current state,
   [back it up before stopping the gateway](#back-up-before-changing-gateway-state). After the
   backup, list snapshots again to confirm that the chosen snapshot still exists. Get the owner's
   approval for the chosen snapshot, data loss and downtime. Prevent deploys, backups and other Jobs
   from using the claim during the restore. If a backup is due before the gateway is ready, suspend
   the backup CronJob until the gateway is ready.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc scale deploy/atc-gateway --replicas=0' &&
     bun run ops:host -- 'k3s kubectl -n atc get pods -l app=atc-gateway -o name'
   ```

   Repeat the pod check until it exits zero with no output. Wait for any terminating pods to go
   away.

3. A failed restore can leave only some databases replaced. Submit the prepared restore manifest
   with the same Job creation and wait commands as in step 1. Expect `Complete`. If the wait fails,
   inspect the Job status and logs. Keep the gateway stopped. If the Job failed, fix the cause and
   retry only after the Job stops. Start the gateway only once a restore completes.
4. A pod can report ready while clients still lack access. After the restore completes, start the
   gateway and check rollout and readiness.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc scale deploy/atc-gateway --replicas=1' &&
     bun run ops:host -- 'k3s kubectl -n atc rollout status deploy/atc-gateway --timeout=5m' &&
     bun scripts/check-atc-gateway-readiness.ts
   ```

   Expect the readiness check to exit zero. Have clients whose grants were lost enroll again through
   browser sign-in. Verify that they can connect and record the snapshot ID, time and reason. If you
   suspended the backup CronJob, resume it once the gateway is ready.
