# Operate the atc gateway

Check the guest image and the running gateway after the `Host` run switches the atc daemon on
`geoffcloud-ovh`. Rotate the gateway and daemon copies of the bearer token in one window. Run a
brokered smoke turn after either change. To recover gateway state, choose a snapshot before taking
the gateway offline. See [Coding sessions](../architecture/compute/coding-sessions.md) and
[Backup and recovery](../architecture/data/backup-and-recovery.md#cluster-databases-and-uploaded-files).

## Roll out an atc release

1. After the release pins merge, [check the host build](./agent-image.md#the-hosts-build) because
   `agent` can still point to an earlier image. Fetch `origin/main`. Use the commit for the image
   behind `agent` as `<image_commit>` in
   `git show <image_commit>:images/agent/Dockerfile | grep '^ARG ATC_VERSION='`. Expect the intended
   daemon release.
2. For a new atc major, pick a cutover window before you merge the bump, because a gateway and a
   daemon of different majors can't serve sessions. The bump's `Host` push run switches the host to
   the new daemon, and the new gateway goes live only when its pin PR merges. Check `switch-host` in
   the `Host` run, and `store-images` and `pin-atc-gateway-images` in the `Main` run. Expect the
   host to run the new daemon pin, and the pull request from `release-check/atc-gateway-images` to
   pin the intended gateway and backup digests. After you fix a temporary failure, run
   `gh run rerun <run_id> --failed` on the push run that failed. Once the host runs the new daemon,
   merge the pin in the same window, then
   [check the production apply](./prod-apply.md#the-images-an-apply-ships).
3. Check the rollout and every gateway pod's image because old pods can still serve the previous
   protocol.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc rollout status deployment/atc-gateway --timeout=5m'
   bun run ops:host -- 'k3s kubectl -n atc get pods -l app=atc-gateway -o custom-columns=POD:.metadata.name,IMAGE:.spec.containers[*].image'
   ```

   Confirm that the rollout completed and every pod uses the intended digest. Match each image tag's
   major version to the pin in `nixos/packages/atc.nix`. Fix a stalled rollout before the smoke
   turn.

4. If the `switch-host` job failed, follow
   [Recover a failed switch](./host-switches.md#recover-a-failed-switch). Then
   [run the smoke turn](#run-a-brokered-smoke-turn). For a release rollout, verify that the guest
   uses atc from the image at the intended version.

## Rotate the gateway bearer

1. If the bearer tokens differ, the gateway loses access to the daemon. Pick one window for the
   manual apply and daemon restart. Keep the previous bearer available privately for rollback unless
   it was exposed. Arrange write access to `cloud-deploy`. Complete the window and baseline steps in
   [Apply by hand](./prod-apply.md#apply-by-hand).
2. Update the `atc-daemon-token` item in `cloud-deploy` during the window. An apply during staging
   can pick up the replacement early. With 1Password access, run these Bash commands from the repo
   root to write the same bearer to the mounted daemon file over standard input.

   ```bash
   set -o pipefail
   (bearer=$(op read op://cloud-deploy/atc-daemon-token/credential) &&
     [ -n "$bearer" ] &&
     cat scripts/host/write-atc-gateway-token.sh &&
     printf '%s\n' "$bearer") |
     bun run ops:host -- 'mountpoint -q /var/lib/atc-daemon-secrets && bash -s -- /var/lib/atc-daemon-secrets'
   ```

   Expect exit zero. If staging fails, reconcile the vault copies and host file before applying.

3. The new gateway pod can lose access to the daemon until you restart the daemon to load the staged
   bearer. Resume [Apply by hand](./prod-apply.md#apply-by-hand) at the preview step. Check that the
   plan calls for replacing the daemon bearer Secret and rolling out the gateway. Run the rollout
   status command in [Roll out an atc release](#roll-out-an-atc-release). Expect a ready pod using
   the replacement Secret. If the apply fails partway, check which Secret the live pod references
   before retrying.
4. A daemon restart interrupts access to its sessions. After the gateway rollout, run
   `bun run ops:host -- 'systemctl restart atc-daemon && systemctl is-active atc-daemon'`. Expect
   `active` and a passing [smoke turn](#run-a-brokered-smoke-turn). If you need to roll back, put
   the same usable bearer in `cloud-deploy` and the host file. Repeat the apply and restart. If the
   old bearer was exposed, finish the rotation with a fresh bearer.

## Rotate the daemon's imp token

1. Revoking `atc-cloud` cuts off imp operations until the daemon loads its replacement. Ask the
   owner: "May I revoke the `atc-cloud` token? It can't be restored." After a yes, revoke the record
   and remove the mounted `imp-token` file. Once you have removed both, run
   `bun scripts/install-atc-gateway-credentials.ts` with matching gateway bearer copies and root SSH
   access. If the installer finds only the record or the file, follow its recovery instructions.
   Expect a replacement for `atc-cloud`.
2. Restarting the daemon interrupts access to its sessions. Run
   `bun run ops:host -- 'systemctl restart atc-daemon && systemctl is-active atc-daemon'`. Expect
   `active` and a passing [smoke turn](#run-a-brokered-smoke-turn).

## Check the daemon's GitHub token

The atc daemon's host git clones a private repo with a read-only token of the `zgeoff-agents` GitHub
App. The token grants contents and metadata read on every repo the App's installation holds. The
`atc-github-token` timer mints a new token every 15 minutes from the App key in
`/var/lib/atc-daemon-secrets/github-app.json`. Each token lasts an hour, so a failed mint leaves the
last token in use until it expires.

1. When the host has no App file, install it. Run `bun scripts/install-atc-gateway-credentials.ts`
   from the repo root, with root SSH access and the `cloud-deploy` vault. Its fourth step reads the
   `zgeoff-agents-github-app` item, writes the file, and mints the first token. Expect
   `ok: atc-github-token published a new token`.
2. Read a private repo the way the daemon does, as its user and with its environment. In place of
   `<private_repo>`, put a repo that the `zgeoff-agents` App is installed on:

   ```bash
   bun run ops:host -- 'systemd-run --wait --pipe --quiet --uid=atc --gid=atc -p "Environment=$(systemctl show -P Environment atc-daemon)" -E GIT_TERMINAL_PROMPT=0 sh -c "git ls-remote https://github.com/zgeoff/<private_repo>.git refs/heads/main"'
   ```

   Expect one line, a commit ID and `refs/heads/main`. When git asks for a username, the host has no
   current token. Read
   `bun run ops:host -- 'journalctl -u atc-github-token.service -n 20 --no-pager'` for the mint's
   error. HTTP 401 means GitHub refused the App's key or client ID, and HTTP 404 means the
   installation ID is wrong. Fix the `zgeoff-agents-github-app` item, delete the App file, and run
   the installer again.

## Run a brokered smoke turn

1. Sign in through the gateway with `read`, `spawn`, `transcript` and `kill` access to
   `geoffcloud-ovh`. You need `kill` to remove the session you start with `spawn`. Ask the owner to
   complete browser sign-in if needed. Call `atc_spawn_options_get`. Expect an available
   `geoffcloud` target and `brokerAuth: true` for both the target and Claude, with `geoffcloud` in
   Claude's `spawnTargets`.
2. Use a reviewed public checkout pinned to a commit with no project hooks. Claude can use the
   workspace's project settings and hooks once you trust the workspace. The test creates a fresh
   imp, runs one Claude turn, then destroys that imp and its files. Call `atc_session_spawn` with
   daemon `geoffcloud-ovh`, target `geoffcloud`, agent `claude`, `detached: true` and a Git
   workspace. Set `trustClonedWorkspace: true` and omit `cwd`. Use a unique name and idempotency key
   for the run.

   Ask Claude to write `gateway-smoke-ok` to `gateway-smoke.txt`, run `cat gateway-smoke.txt`, then
   run `gh api user --jq .login`. Expect a session in the checkout. Record its ID and imp name
   (`host.name`). If you lose the spawn response, retry with the same key. If atc reports an
   interrupted spawn, check the session ID from the error and the host's imp list before retrying.

3. Compare the recorded imp's guest image with the image behind `agent`. Check the imp's journal
   entry to compare the hook binary's version with the daemon's version. Claude can finish the turn
   even if the guest runs hooks through the wrong binary.

   ```sh
   bun run ops:host -- 'podman exec imp-host impz images list'
   bun run ops:host -- 'podman exec imp-host impz list'
   bun run ops:host -- 'journalctl -u atc-daemon --since -10min | grep -F "runs hooks through"'
   ```

   Expect the image behind `agent` and hooks at the daemon's version. During a release rollout,
   require the guest to run hooks through the image's binary.

4. Wait for the turn with `atc_session_get`. Use `atc_terminal_choose` to approve only the expected
   smoke commands. If Claude asks to trust the folder or the turn fails, go to cleanup. Call
   `atc_transcript_read` with `detail: "full"` because Claude can give a final reply even after a
   broker request fails. Expect `gateway-smoke-ok` from `cat` and a GitHub login from `gh`.
5. Confirming cleanup destroys the imp and all its files. Even after a failed check, verify the
   recorded test session ID. Call `atc_session_forget` with `stop: true`. Repeat with its
   `confirmToken`. Expect `forgotten: true` and `destroyed: true`. If the destroy fails, check what
   remains and get a fresh token before retrying.
6. Check `atc_sessions_list` and run `bun run ops:host -- 'podman exec imp-host impz list'`. Verify
   that the daemon is up because a disconnected daemon can make the session look gone. Expect to
   find neither the session ID nor the imp name. If either remains, continue cleanup. Report the
   remaining ID to the owner if you cannot remove it.

## Back up before changing gateway state

1. Leave the gateway running. Choose a window without other backup or restore Jobs so a scheduled
   backup or restore cannot overlap the manual backup.

   ```sh
   job=$(bun run ops:host -- "k3s kubectl -n atc create job --from=cronjob/atc-gateway-backup backup-manual-$(date +%s) -o name") &&
     bun run ops:host -- "k3s kubectl -n atc wait --for=condition=complete --timeout=10m $job" &&
     bun run ops:host -- "k3s kubectl -n atc logs $job"
   ```

   Expect `Complete` and a saved snapshot ID in the logs. If the wait fails, inspect the Job and
   wait for it to finish before retrying. Confirm the backup before changing gateway state.

## Restore gateway state

1. Keep the gateway running while you choose a snapshot to shorten downtime. Check that the
   `atc-gateway-state` claim and `atc-gateway-backup` Secret exist in namespace `atc`. Copy
   `images/atc-gateway/restore-job.yaml` to a temporary file and set `args` to `["ls"]`. Set
   `restore_manifest` to the copy's path.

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
   backup, list snapshots again to confirm that the chosen snapshot still exists. Ask the owner:
   "May I restore the gateway from snapshot `<snapshot_id>`? Grants issued after it are lost." After
   a yes, prevent deploys, backups and other Jobs from using the claim during the restore. If a
   backup is due before the gateway is ready, suspend the backup CronJob until the gateway is ready.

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
4. After the restore completes, start the gateway and check rollout and readiness. A pod can report
   ready while clients still lack access.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc scale deploy/atc-gateway --replicas=1' &&
     bun run ops:host -- 'k3s kubectl -n atc rollout status deploy/atc-gateway --timeout=5m' &&
     bun scripts/check-atc-gateway-readiness.ts
   ```

   Expect the readiness check to exit zero. Have clients whose grants were lost enroll again through
   browser sign-in. Verify that they can connect and record the snapshot ID, time and reason. If you
   suspended the backup CronJob, resume it once the gateway is ready.
