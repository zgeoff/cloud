# Agent image

Change and test the image in a cloud pull request, then check which image new sessions boot. If a
build stalls, retry it. If a release breaks new sessions, roll back the `agent` alias. For an atc
release, check the guest image and the gateway before switching the host daemon. See
[Guest images](../architecture/deployment/guest-images.md) for how the host builds, promotes and
retains images.

## Update the image

1. Change the pins in `images/agent/`. Check the downloads with the commands beside their pins. For
   an automated dependency bump or a manual pin, follow [Release check](./release-check.md).
2. Run `bun run test:agent-image` with Docker before opening the pull request. Expect the image
   check and the gitleaks allowlist tests to pass. If an upstream file triggers gitleaks, verify the
   finding before adding an exception. For a false positive, scope the exception to the specific
   finding and file in `scripts/agent-image-gitleaks.toml`. Review the Bedrock rule exception on
   auto-mode bumps because it can also mask a matching key in the exempt files.
3. Before merging, find the `agent` alias in the image list and record the image name for rollback.
   After merging, [check the host build](#the-hosts-build). Record the passing image and its digest
   with the change.
4. Spawn a new session on a target set to `agent`. In `impz ls` on the host, expect the new imp to
   use the image that `agent` now points to. Existing imps keep their original image.

## Use the checkout's pinned Bun and packages

1. If the agent image lacks the Bun version a checkout pins, add that version to the Dockerfile and
   [update the image](#update-the-image). For a change to cloud's own `.bun-version`, put the image
   pin in the same pull request. In a new imp, expect `bun --version` from that checkout to print
   the pinned version without a fallback warning.
2. Before you run a hook or script that uses locked packages, check whether Claude Code has started
   the install it runs at startup. If it has, wait for the install to finish. Otherwise, run
   `bun install --frozen-lockfile` from the checkout. Expect to use the package versions in the
   checkout's lockfile.

## The host's build

1. After an image change merges, read the host's build journal.

   ```sh
   bun run ops:host -- 'journalctl -u agent-image-build --since -1d'
   ```

   Look for `agent-image-build: agent-<short-sha> <digest> check passed` for the image commit. If
   the timer had to retry promotion, look for `alias moved` for that image.

2. Run `bun run ops:host -- 'podman exec imp-host impz image ls'`. Expect `agent` on the checked
   image. If the journal reports a failed build or alias move, follow
   [the retry procedure](#agentimagebuildfailed).

### Stage the build token

1. On a fresh host, stage the named token before starting the build. The token and its file stay on
   the host. Run the command from the cloud checkout with root SSH access.

   ```sh
   bun run ops:host -- '
     dir=/var/lib/tank-cloud/host-secrets/agent-image-build
     install -d -m 0700 "$dir" &&
       test ! -e "$dir/imp-token" &&
       build_token=$(podman exec imp-host impz token new agent-image-build --scope manage) &&
       test -n "$build_token" &&
       (umask 377 && printf "%s\n" "$build_token" > "$dir/imp-token") &&
       echo ok
   '
   ```

   Expect `ok`. Keep the token name and scope when you rotate it, because Pulumi adopts it by name.

2. To rotate the token, get approval to revoke the old token and replace its file. Revoking the token
   stops the build service from authenticating until you stage its replacement. Run
   `bun run ops:host -- 'podman exec imp-host impz token rm agent-image-build'`. Remove the revoked
   token's file, then repeat step 1. Expect `ok` for the replacement.
3. Wait for the timer or run `bun run ops:host -- 'systemctl start agent-image-build.service'`. Read
   the journal to confirm the unit ran.

### `AgentImageBuildFailed`

1. Read the build journal and find the failure for the full commit SHA from the alert. Wait for the
   next run if imp-host was replaced and you see a retry scheduled in the journal. Otherwise, fix
   the cause. If the recipe needs a change, merge a fix under `images/agent/` and check the new build.
2. Before retrying, look for the failed commit's image. A timed-out build can finish in impd after
   the caller exits. The timer skips unchecked images. If you find one for the commit, confirm that
   no target needs it and get approval to delete it. After approval, run
   `bun run ops:host -- 'podman exec imp-host impz image rm agent-<short-sha>'` before clearing the
   failure record.
3. Remove only the failed commit's record. The next run can then retry that commit if it is still
   the latest change under `images/agent/`. Expect the host to retry the alias move for a checked,
   pinned image, or to build the image if it is missing.

   ```sh
   bun run ops:host -- 'rm /var/lib/agent-image-build/failed/<full-sha>'
   ```

4. Wait for the timer or start `agent-image-build.service` as in
   [Stage the build token](#stage-the-build-token). Check the journal and confirm that `agent`
   points to the intended image.

## Build a specific commit

1. From a cloud checkout, choose a commit on `origin/main`. For the same image the timer selects,
   use the latest commit that changed `images/agent/`. Use an `impz` client that calls geoffcloud
   with a manage token that has no imp patterns.
2. Confirm that you want to move `agent` to this image if it passes. Run
   `bun scripts/build-agent-image.ts <commit>`. Expect `agent-<short-sha> <digest> check passed`.
   After a timeout, check the image list before trying again.
3. Confirm the alias in the host's image list. If the timer is tracking a different pinned image, it
   can move `agent` back on its next run. To test an older image on one target,
   [pin that target](#pin-a-target-to-one-image).

## Roll back the agent alias

1. Find the last known good image in the build record. Check that it is still pinned in
   `impz image ls` on geoffcloud and that no target needs the bad image by name. Unpinning can
   expose the bad image to eviction. If only the local `cloud` target needs the earlier image,
   [pin that target](#pin-a-target-to-one-image).
2. Stop `agent-image-build.timer` with
   `bun run ops:host -- 'systemctl stop agent-image-build.timer'`. Wait for any active build or
   promotion in `agent-image-build.service` to finish before you roll back.
3. Unpin the bad image before moving the alias. If the timer runs again while impd still has the
   unpinned image, the build service skips it.

   ```sh
   bun run ops:host -- 'podman exec imp-host impz image unpin agent-<bad-sha> &&
     podman exec imp-host impz image alias agent agent-<good-sha>'
   ```

4. Spawn a new session on `geoffcloud` and check that its imp uses the good image. Keep the timer
   stopped until a fix under `images/agent/` merges. If impd evicts the bad image before the fix
   merges, the timer can build it again. If the host reboots first, recheck the timer and alias.
5. After the fix merges, run `bun run ops:host -- 'systemctl start agent-image-build.timer'`.
   [Check the host build](#the-hosts-build) and expect `agent` to point to the fixed image.

## Set the `cloud` target to `agent`

1. Check that `impz image ls` shows `agent` on the checked image you want to boot. If the alias is
   missing, [check the host build](#the-hosts-build) first.
2. On the machine that runs the daemon for `cloud`, edit `~/.config/atc/config.json`. In
   `targets.cloud`, set `image` to `agent` and `guestATC` to `/usr/local/bin/atc`.
3. Run `atc daemon restart --dry-run` to see which sessions a restart affects. When you can
   interrupt those sessions, run `atc daemon restart`. Spawn a new session on `cloud` and check its
   image in `impz ls`. After a later alias move, new imps use the image that `agent` points to
   without another daemon restart.

## Pin a target to one image

1. On the machine that runs the daemon for `cloud`, choose a checked image from `impz image ls`. For
   a rollback, use the last known good image from the build record.
2. Run `bun run ops:switch-agent-image -- agent-<short-sha>`. Check that the selected image is in
   `targets.cloud.image`. If you run the daemon on another machine, make its target config available
   to the host build through `AGENT_IMAGE_TARGET_CONFIGS`. See
   [Agent image retention](../architecture/deployment/guest-images.md#agent-image-retention).
3. Check `atc daemon restart --dry-run` before restarting with `atc daemon restart`. Spawn a new
   session on `cloud` and expect its imp to use the named image. To resume following new builds,
   [set the target back to `agent`](#set-the-cloud-target-to-agent).

## Roll out an atc release

1. After the atc pin merges, [check the host build](#the-hosts-build). Use the commit of the image
   that `agent` points to. The image commit can come after the pin commit. Run `git fetch origin main`,
   then check the image's release.

   ```sh
   git show <image-sha>:images/agent/Dockerfile | grep '^ARG ATC_VERSION='
   ```

   Expect the release you intend to run on the daemon.

2. Follow [the gateway image rollout](./release-check.md#the-atc-gateway-images). Before switching
   the host, check the rollout and the image of each gateway pod.

   ```sh
   bun run ops:host -- 'k3s kubectl -n atc rollout status deployment atc-gateway'
   bun run ops:host -- 'k3s kubectl -n atc get pods -l app=atc-gateway -o custom-columns=POD:.metadata.name,IMAGE:.spec.containers[*].image'
   ```

   Expect a completed rollout and the intended gateway image. Every gateway image must share the new
   daemon's major version. See [Switch the host](./workflows.md#switch-the-host).

3. Run `bun run ops:switch-host` from a clean checkout of `main` that pins the intended daemon
   release. Expect the switch to pass its checks. Run
   [the gateway smoke spawn](./atc-gateway-smoke.md#run-the-smoke) on `geoffcloud`. Check the host
   daemon's journal for the new imp. Expect a line containing `runs hooks through the image's atc`
   and the intended release.

### Update a separate daemon for `cloud`

1. Check the image and its release as in step 1 of
   [Roll out an atc release](#roll-out-an-atc-release). If the local target uses a fixed image, run
   `bun run ops:switch-agent-image -- agent-<short-sha>` to select the checked image. Save any
   target change before restarting.
2. On the daemon machine, run `systemctl --user cat atc-daemon.service` and find the binary in
   `ExecStart`. For a Linux x64 daemon with a locally installed binary, set `atc_bin` to that path
   and `VERSION` to the checked image's release. The following command replaces that binary after
   verifying the download.

   ```sh
   atc_download=$(mktemp -d) &&
     gh release download "@zgeoff/atc@$VERSION" -R zgeoff/atc \
       -p atc-linux-x64 -p SHA256SUMS -D "$atc_download" &&
     (cd "$atc_download" && grep ' atc-linux-x64$' SHA256SUMS | sha256sum -c -) &&
     install -m 0755 "$atc_download/atc-linux-x64" "${atc_bin:?set atc_bin}.new" &&
     mv -f "$atc_bin.new" "$atc_bin" &&
     "$atc_bin" --version
   ```

   Check that the binary reports the checked image's atc release before you restart.

3. Run `atc daemon restart --dry-run`. When you can interrupt the listed sessions, run
   `atc daemon restart` and spawn a fresh imp on `cloud`. Read
   `journalctl --user -u atc-daemon --since -10min` for that imp. Expect
   `runs hooks through the image's atc` with the intended release. If atc copies the daemon binary
   into the new imp, check which image the imp booted and which release the daemon started.
