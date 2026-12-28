# Agent image

Stage the build token when you set up or restore the host. The timer retries a build that times out,
up to three timeouts. After the third, check whether impd is still running that build before you
retry. If new sessions boot a bad image, stop the build timer and wait for any build or promotion to
finish before you move the `agent` alias back. Before you restart a separate atc daemon, check which
sessions would lose work. See
[how the host builds and promotes agent images](../architecture/deployment/guest-images.md#agent-build-and-promotion).

## Stage the build token

1. If you lost the existing token's value or need to replace it, get the owner's approval to revoke
   the token and remove any stale file. Revoking the token blocks builds that still use it. Use
   `bun run ops:host -- 'podman exec imp-host impz tokens remove agent-image-build'` to revoke the
   token. Remove any stale file. Check that both the token record and the file are gone before you
   create a replacement.
2. The token grants host-wide access. Have the owner stage it, or run this with the owner's approval
   and root SSH access. Wait for impd and the host secrets mount. Confirm the token record and file
   are absent.

   ```sh
   bun run ops:host -- '
     dir=/var/lib/tank-cloud/host-secrets/agent-image-build
     install -d -m 0700 "$dir" &&
       test ! -e "$dir/imp-token" &&
       build_token=$(podman exec imp-host impz tokens create agent-image-build --scope manage --human) &&
       test -n "$build_token" &&
       (umask 377 && printf "%s\n" "$build_token" > "$dir/imp-token") &&
       echo ok
   '
   ```

   Expect `ok`. If impd created the token but you lost the value before saving it, return to step 1.

3. Once you have staged the token, start the build only if promotion is allowed because the build
   can promote an image. Run `bun run ops:host -- 'systemctl start agent-image-build.service'`.
   Expect the service to run with the token. [Check the build](#the-hosts-build).

## The host's build

1. Read the journal with `bun run ops:host -- 'journalctl -u agent-image-build'`. Look for a passing
   check for the intended commit because an earlier passing build can hide a failure. Check the
   image list with `bun run ops:host -- 'podman exec imp-host impz images list'`. If promotion
   succeeded, the `agent` alias points to the image that passed its check.

## Bun versions

Keep every Bun that a zgeoff repository pins in its `.bun-version` installed in the agent image, so
a session runs the Bun that its checkout pins. The release check's `bun-pins` job fails when a
public repository that is neither archived nor a fork pins one that the image lacks. The job cannot
read a private repository, so when a private repository moves to a Bun that the image lacks, add
that version yourself.

1. Read the `bun-linux-x64.zip` line of the release's `SHASUMS256.txt`, at
   `https://github.com/oven-sh/bun/releases/download/bun-v<version>/SHASUMS256.txt`.
2. In `images/agent/Dockerfile`, add a `BUN_<NAME>_VERSION` and `BUN_<NAME>_SHA256` pair, and name
   it in the `RUN` loop below them. Change `BUN_VERSION`, which `/opt/bun/default` links to, only to
   follow the Bun in the `engines` of `@noslop/cli`. The `stickybeak` CLI runs on
   `BUN_NEXT_VERSION`, so keep that pin at a version its `engines` accept. After your pull request
   merges, expect the `test-agent-image` job of the `Main` run to pass. It builds the image, and the
   build fails on a download that doesn't match its checksum.

## `AgentImageBuildFailed`

1. Impd can keep building after the caller times out. Run
   `bun run ops:host -- 'podman exec imp-host impz images builds'`. Wait while the build appears in
   the list. Then [check the journal and image list](#the-hosts-build) for the failed commit. Check
   whether the image exists and passed its check. If `agent` points to that image, stop here.
2. Deleting an image can break a target that boots it by name. If the image exists without a passing
   check, confirm that no alias or target needs it. Get the owner's approval before running
   `bun run ops:host -- 'podman exec imp-host impz images remove agent-<short-sha>'`. Expect the
   unchecked image to be gone. Keep a passing image pinned for promotion.
3. If you find in the journal that imp-host was replaced and the next run will retry, wait for that
   run. For a recorded failure, fix the cause before you clear the record because clearing it can
   make the next run hit the same failure. Check that the failed commit is still the latest on
   `main` that changed `images/agent/`. If it is, get the owner's approval to remove the failure
   record and run the command below.

   ```sh
   bun run ops:host -- 'rm /var/lib/agent-image-build/failed/<full-sha>'
   ```

   Expect the next timer run to build a missing image or retry promotion of a checked, pinned image.
   [Check the result](#the-hosts-build).

## Roll back the agent alias

1. Stop the timer with `bun run ops:host -- 'systemctl stop agent-image-build.timer'`. Wait for
   `agent-image-build.service` and any manual build or promotion to finish because a build in
   progress can move the alias after you roll back. Expect the timer to be inactive and no promotion
   to be in progress.
2. Moving `agent` changes which image new sessions boot. Use the build record and the image list to
   choose a pinned image you know works. Run
   `bun run ops:host -- 'podman exec imp-host impz images alias agent agent-<good-sha>'`. Expect
   `agent` to point to the selected image. Spawn a fresh session on a target that follows `agent`
   and confirm its image with `impz list` on the host.
3. Once you unpin the bad image, impd can evict it. If no target needs the image by name, get the
   owner's approval to run
   `bun run ops:host -- 'podman exec imp-host impz images unpin agent-<bad-sha>'`. Expect the bad
   image to be unpinned. If unpinning fails, keep the timer stopped.
4. Keep the timer stopped until a fix under `images/agent/` merges because the timer can rebuild an
   evicted image or promote a pinned one. If the host reboots first, repeat step 1 and check the
   alias. If `agent` points to the bad image again, repeat step 2. After the fix merges, run
   `bun run ops:host -- 'systemctl start agent-image-build.timer'`. Expect the timer to resume.
   [Verify the fixed image](#the-hosts-build).

## Restart a separate atc daemon for `cloud`

1. Restarting the daemon ends its agent processes. You lose any turn in progress. On the daemon's
   machine, run `atc daemon restart --dry-run`. Confirm that the daemon in the output is the one you
   intend to restart. If atc can read session states, check the output for sessions mid-turn or for
   confirmation that none are mid-turn. Otherwise, treat session state as unknown.
2. Check session state again immediately before restarting because sessions can start work after the
   dry run. If sessions are still working or their state is unknown, wait or get the owner's
   approval for the interruption. Run `atc daemon restart` from outside the sessions that daemon
   hosts. Expect the replacement daemon to answer. Spawn a fresh session on `cloud` and confirm that
   its imp uses the intended image.
