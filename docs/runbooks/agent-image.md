# Agent image

`images/agent` is the imp image that agent sessions run on: `imp-base` plus the tools a session
needs, each at a pinned version and checked against a published sum. atc's `cloud` execution target
names it. It replaces imp's `dev` and `coder` images, so imp ships `imp-base` only.

The image holds binaries and two boot services for a 2 GiB imp:

- `overcommit` sets `vm.overcommit_memory=1`, so oxlint's allocator can reserve its buffers.
- `swap` creates `/swapfile` at the first boot, turns it on at each boot, and sets `vm.swappiness`
  to the kernel default of 60. A command that needs more memory than the imp holds, such as a
  type-aware lint, then pages out and slows down. Without swap, the imp stops answering.

The swap service sizes `/swapfile` from the free space on `/`, so the swapfile never fills the disk.
A 32 GiB agent imp gets 2 GiB. A small disk, such as a 4 GiB test imp, gets a smaller swapfile or
none, because the service keeps room free for the session's checkout and the broker's files. To see
the size it chose and the free space it read, run `impz logs <name> swap`.
`images/agent/sbin/setup-swap` holds the bounds and the reason for each.

Beside them, the image holds Claude Code managed settings: one hook, which
[Locked packages](#locked-packages) covers, and auto memory turned off. It holds no other
configuration, no login state and no secret: atc sets up grants, placeholder variables, the config
bundle and the seed for each session at launch. Its build runs no tool but Bun's install of noslop's
lock, because a tool can write state when it runs (`codex --version` creates `~/.codex`).

| Path                                  | Holds                                                     |
| ------------------------------------- | --------------------------------------------------------- |
| `images/agent/Dockerfile`             | the pins, each with the command that checks its sum       |
| `scripts/agent-image-check-guest.sh`  | the version sweep, login-state check and secret scan      |
| `scripts/agent-image-gitleaks.toml`   | gitleaks' default rules, less named upstream test files   |
| `/opt/auto-mode/mods/auto-mode`       | the auto-mode mod in the guest, for `--plugin-dir`        |
| `/usr/local/bin/atc`                  | atc in the guest, which the `cloud` target's hooks use    |
| `/usr/local/bin/boxxy`                | boxxy's CLI, which its hook plug-in runs                  |
| `/opt/boxxy/hook-plugin`              | boxxy's hook plug-in, for `--plugin-dir`                  |
| `images/agent/noslop/`                | noslop's package, its `bun.lock` and the release-age gate |
| `/usr/local/bin/noslop`               | the start script that runs noslop on the default Bun      |
| `/usr/local/bin/bun`                  | the shim that runs the Bun a checkout pins                |
| `/usr/local/bin/chromium`             | the Chrome start script that `BUN_CHROME_PATH` names      |
| `/usr/bin/sqlite3`                    | the SQLite CLI, which tests of exported databases run     |
| `/etc/imp/services.d/overcommit.json` | the boot service that sets `vm.overcommit_memory=1`       |
| `/etc/imp/services.d/swap.json`       | the boot service that runs `/usr/local/sbin/setup-swap`   |
| `/etc/claude-code/managed-settings.d` | the SessionStart package install, and auto memory off     |

Each image is named `agent-<short sha>`, after the zgeoff/cloud commit on `main` it builds from. So
each build gets a new imp image name, and the image that ran before stays on the host for a
rollback.

## Bun versions

A session runs the Bun version that its checkout pins, so a repo's hooks and tests run on the Bun
its CI runs. The image holds each Bun version that a zgeoff repo pins in its `.bun-version`, one
folder per version under `/opt/bun`. `bun` and `bunx` are a shim that reads the nearest
`.bun-version` from the current folder up to `/` and runs that version. Without a `.bun-version`,
the shim runs the newest version the image holds.

A pin the image lacks also runs the newest version, after a note on stderr that names both versions,
so a session keeps working. When a repo moves its `.bun-version` to a version the image lacks, add
that version to the Dockerfile's Bun pins, then build the image and wait for `agent` to move. For
cloud's own `.bun-version`, CI's image check fails until the image holds the pinned version, so a
Renovate bump of that pin adds the version in the same pull request.

## Locked packages

A session's hooks import the package versions that its checkout's `bun.lock` pins, as they do in an
installed checkout on a person's machine. Without `node_modules`, Bun's auto-install would load the
newest published version of an imported package, or whichever version its cache already holds,
because it reads neither `package.json` nor `bun.lock`. A repo's `.claude` hook, such as the skill
gate, would then run another version than the repo pins, and a broken version stays in the cache.

So the image adds a Claude Code SessionStart hook as a managed settings drop-in, which Claude Code
runs beside the hooks of the session's own settings. At each session start in a checkout with a
`bun.lock` and no `node_modules`, `/usr/local/sbin/install-checkout-packages` runs
`bun install --frozen-lockfile` there. A checkout that holds `node_modules` keeps it.

The hook runs in the background (`"async": true`), so the session starts without waiting for the
install. Until the install finishes, a hook or script that the session runs can import an unpinned
version. The install runs outside the hook's process tree, so it finishes even when a print-mode
session exits first. It stops after 600 seconds, with a KILL 10 seconds after the TERM. Two sessions
that start together in one checkout install it only once, because each checkout has a lock. A failed
install removes the `node_modules` it made, so the next session installs again. When the session is
still running, the hook also adds one line to its context on its next turn, telling it to run the
install itself. A resumed session may not get that line again.

Claude Code reads the managed settings file only while no server-managed settings apply to the
session. If an organization policy applies to the imp's sessions, add the same hook to that policy.

The hook's settings are in
[install-checkout-packages.json](../../images/agent/claude-code/managed-settings.d/install-checkout-packages.json),
and the script that starts the install and waits for it is
[install-checkout-packages](../../images/agent/sbin/install-checkout-packages). For how a background
hook runs, see Claude Code's [hooks reference](https://code.claude.com/docs/en/hooks).

## Build

The host builds each image itself, as [The host's build](#the-hosts-build) describes: once a commit
that changes `images/agent` lands on `main`, the `agent-image-build` timer runs the build script for
that commit. Run the script yourself only to build another commit, or to build again after a failed
build.

Build and check in one command, from any zgeoff/cloud clone, on a machine whose `impz` CLI calls the
geoffcloud host. The CLI's token needs `manage` scope with no imp patterns.

```sh
bun scripts/build-agent-image.ts            # origin/main's head, after a fetch
bun scripts/build-agent-image.ts <commit>   # or an older commit on main
```

To make the image the timer would make, name the newest commit that changed `images/agent`. A build
of `origin/main`'s head gets the same name only when that head changed `images/agent`.

The script builds from a `git archive` of the commit, so the clone's working tree never reaches the
image. It names the image `agent-<short sha>`, then boots the imp `agent-check-<short sha>` from it,
elastic at 1024 MiB and growing to 2048 MiB, so it stays off the host's huge page pool. It then runs
that commit's `scripts/check-agent-image.ts` there, and removes the imp. Its last line is
`agent-<short sha> <digest> check passed`; record that line on the PR. A passed check pins the image
in impd, because a daemon's target boots it by name, and impd's image eviction would otherwise
remove it while no imp uses it. It then moves the `agent` alias to the image, so a target whose
image is `agent` boots it from the next spawn on, as [The `agent` alias](#the-agent-alias)
describes. Last, it unpins every other pinned `agent-*` image except the newest two that passed, the
new one included, and each image that an atc target boots, so impd's eviction can remove the rest
when `tank/imp` fills.

The build reads a target's image from `targets.*.image` in `~/.config/atc/config.json`, in each file
that `AGENT_IMAGE_TARGET_CONFIGS` lists (paths separated by `:`) and in each config file that
`switch-agent-image.ts` changed on this machine, and from the `image` line of
`nixos/hosts/geoffcloud/configuration.nix` in the clone and at the commit that origin's
`deployed/host` tag marks, which is the commit the host runs. `switch-agent-image.ts` keeps its
record in `~/.local/state/cloud/agent-image-retention.json`.

An image that `switch-agent-image.ts` pinned because no passing check had pinned it is a target
image while a target boots it, and takes no slot among the passing images.

The build reads the targets again before each unpin and after it, and pins the image again if a
target names it now. When impd refuses that pin, the build tries it three times, and then exits 1
and names the image, which needs `impz image pin <image>`.

A target on another machine is invisible to the build: list that machine's config in
`AGENT_IMAGE_TARGET_CONFIGS` where the build can read it, or the image can lose its pin. When the
build cannot read a config, cannot fetch the `deployed/host` tag, or cannot read the file at it, it
unpins nothing and logs why.

An unpin never deletes an image, and a failed unpin is logged and leaves the build's result alone. A
passing image stays once it is pinned, so an interrupt during the unpins does not remove it.

`switch-agent-image.ts` pins the image before it changes the config and again after, and puts the
old config back when impd refuses the second pin.

A failed check removes the image, unless `--keep` keeps it for a look, and every failure exits 1. It
refuses a commit that is not on `main`, and an image or check imp name that already exists.

`impz image build` prints no progress off a terminal, so the build runs quietly for several minutes.
`AGENT_IMAGE_BUILD_TIMEOUT` (45m by default) stops a build that hangs. impd can still finish that
build afterwards, so read `impz image ls` before a retry.

## The host's build

The `agent-image-build` timer on geoffcloud fetches `main` of the public zgeoff/cloud repository
without a credential, into a clone under `/var/lib/agent-image-build`. It takes the newest commit on
`main` that changes `images/agent`, and runs the build script for that commit when impd holds no
image of its name. While impd does not answer, as when a host switch recreates imp-host, a run waits
up to 10 minutes and then leaves the build to the next run, so the unit does not fail the switch. A
build that fails while imp-host's container changes leaves the commit for the next run as well. The
timer copies `impz` out of the imp-host container for each build, so the CLI matches the impd it
calls. The build's token is a `manage` token with no imp patterns, so it controls every imp, grant
and image on the host. It lives in a root-only file on the host's encrypted secrets dataset, and
never in a GitHub secret.

Until the token file exists, systemd skips the unit. To stage the token, run this once from a
machine that reaches the host:

```bash
ssh root@geoffcloud 'install -d -m 0700 /var/lib/tank-cloud/host-secrets/agent-image-build && podman exec imp-host impz token new agent-image-build --scope manage | (umask 377 && cat > /var/lib/tank-cloud/host-secrets/agent-image-build/imp-token) && test -s /var/lib/tank-cloud/host-secrets/agent-image-build/imp-token && echo ok' < /dev/null
```

Expect `ok`. impz prints the token on its stdout, which goes straight into the file with mode 0400,
so the token never appears in a command line or the journal. To replace the token, remove the old
one with `podman exec imp-host impz token rm agent-image-build` and run the command again. The
Pulumi program owns the token's scope and adopts the new token by its name
([imp on the host](../architecture/host/imp.md#secrets-and-tokens-in-pulumi)), so mint it with the
same scope.

Each run writes its decision to the unit's journal, which Alloy ships to Loki, on a line that starts
with `agent-image-build:`. A build adds the build script's progress, and its last line repeats the
script's result line:

```bash
ssh root@geoffcloud journalctl -u agent-image-build --since -1d | grep 'agent-image-build:'
```

Expect `agent-image-build: agent-<short sha> <digest> check passed` after a pin merges. A failed
build, other than one that an imp-host change interrupts, fails the unit and records its time in
`/var/lib/agent-image-build/failed/<sha>`. Later runs skip that commit, so a broken commit is built
once. Read the build's output in the journal, fix the cause, then remove that file: the next run
builds the commit again. A failure before the build, such as an imp-host that does not answer,
records nothing, and the next run tries again.

## The `agent` alias

Each image that passes its check becomes `agent` on the host: the build runs
`impz image alias agent agent-<short sha>` after the pin. A failed check leaves `agent` where it
was. When the move fails, the build exits 1 and names it, and the image stays pinned.
`impz image ls` shows the alias on the image that holds it.

An impd that lacks image aliases cannot move the alias. The build then prints a warning that starts
with `warning:`, leaves `agent` where it was and exits 0. After the release that adds aliases
deploys, the host's timer moves the alias on its next run: when impd holds the newest build's image
pinned but `agent` is not on it, the timer runs
`bun scripts/promote-agent-image.ts agent-<short sha>` and prints
`agent-image-build: agent-<short sha> alias moved`. While impd still lacks aliases, each run prints
the warning and `alias skipped` instead. The timer leaves an image alone that is not pinned, or that
only a switch pinned (one listed in `switchOnlyImages` of the retention state), because only a
passed check makes an image take the alias. A failed move records the commit in
`/var/lib/agent-image-build/failed/<sha>` like a failed build, so read the journal, fix the cause,
and remove that file to try again.

Retention keeps the newest two passing images pinned, which are the image that `agent` names and the
one before it. A target whose image is `agent` counts as booting the image that `agent` names when
the build reads the targets.

## The geoffcloud target follows `agent`

The atc daemon's `geoffcloud` target names the image `agent` in
`nixos/hosts/geoffcloud/configuration.nix`, so a new session boots whichever image the alias names
at its create. After a passing build moves the alias, the next spawn boots the new image, with no
edit to that file and no switch of the host. An atc bump needs no change to the target, because the
pin's commit changes `images/agent` and the host builds and checks the image. A new session copies
the daemon's binary only while the image's atc differs from the daemon's, which lasts from the alias
move until the switch that brings in the new daemon. Follow
[Roll out an atc release](#roll-out-an-atc-release) to keep that time short. An imp keeps the image
it was created from.

Roll the alias back to the previous image, when a new image breaks sessions, inside imp-host. Unpin
the bad image first, because the host's timer moves `agent` to the newest image that holds a pin and
lacks the alias, within 5 minutes, and an unpinned image counts as unchecked, so the timer leaves it
alone:

```bash
ssh root@geoffcloud podman exec imp-host impz image ls < /dev/null
ssh root@geoffcloud podman exec imp-host impz image unpin agent-<bad sha> < /dev/null
ssh root@geoffcloud podman exec imp-host impz image alias agent agent-<previous sha> < /dev/null
```

The first command lists the images and shows `agent` on the current one. The previous passing image
stays pinned, because retention keeps it. The next spawn boots it. The next commit that changes
`images/agent` builds, and when it passes, moves the alias on.

### `AgentImageBuildFailed`

The alert fires when the build of the newest commit that changes `images/agent` has failed, and the
failure has stood for 15 minutes. `agent` is then still on the previous image, so sessions boot an
image without that commit's change. The build writes `agent_image_build_failed{commit="<sha>"}` to
node-exporter's textfile collector: 1 while the commit has a record in
`/var/lib/agent-image-build/failed/<sha>`, 0 once impd holds its image, a build starts or a build
passes. A script that fails after it moved the alias leaves no record and the metric at 0, because
`agent` already names the commit's image. A newer commit takes the series over, so the alert
resolves by itself once a build passes.

Read the build's output, fix the cause, and remove the record so the next run builds the commit
again:

```bash
ssh root@geoffcloud journalctl -u agent-image-build --since -1d < /dev/null
ssh root@geoffcloud rm /var/lib/agent-image-build/failed/<sha> < /dev/null
```

A cause in the image itself needs a new commit that changes `images/agent`; the host builds that
commit at its next run, and the alert resolves when it passes.

## Check

The check prints one line per item and exits non-zero on any failure:

- **Login state**: none of the files a tool writes when it signs in exists under `/root` or
  `/home/*`, and no environment variable has a credential-like name. It runs first, before any tool.
- **Secrets**: gitleaks 8.30.1 scans each top-level folder but `/proc`, `/sys`, `/dev` and `/run`,
  with `--redact`. It skips files over 50 MB: the pinned binaries, whose sums the build checks.
- **Versions**: each tool answers with the version the Dockerfile pins, and each Ubuntu package is
  installed at its pinned version. Under a `.bun-version` that holds this repo's own pin, `bun`
  prints that version with nothing on stderr.
- **Browser**: `BUN_CHROME_PATH` names `/usr/local/bin/chromium`, and a `Bun.WebView` with the
  `chrome` backend starts Chrome headless as root and reads a page's text back, as a repo's browser
  lane does.

`bun run test:agent-image` runs the same check on a local Docker build, before the host build. It
then runs `scripts/agent-image-gitleaks.bats`, which scans planted files with the image's gitleaks
to prove what the allowlist exempts and what it still reports. When gitleaks reports an upstream
file that holds no credential, add it to `scripts/agent-image-gitleaks.toml` with its reason,
narrowed to that file or folder.

## Set the `cloud` target to `agent`

Before you set the target, check that `agent` names an image: `impz image ls` on the host shows
`agent` on one image. When it shows none, or an older image than the newest build, see
[The `agent` alias](#the-agent-alias) first, because a target set to `agent` boots nothing while the
alias is unset.

The `cloud` target lives in `~/.config/atc/config.json` on the machine that runs the atc daemon. Set
its image to `agent` once:

```json
"cloud": { "provider": "imp", "image": "agent", "guestATC": "/usr/local/bin/atc", "...": "..." }
```

`guestATC` points the session hooks at the image's atc, so the daemon never copies its own binary
into a fresh imp. Without it, a compiled daemon uploads its binary, about 100 MB, before each new
imp's first session starts.

Restart the daemon after that edit, because it reads its targets at startup only. After it, each
passing build moves the alias, and the next spawn boots the new image with no config edit and no
restart. Spawn a session on `cloud`, and check that its imp runs the image that `impz image ls`
shows `agent` on: `impz ls` shows the image of each imp.

## Pin a target to one image

To hold the `cloud` target on one image, such as for a rollback or a test of a build, set its image
to that image's name: `agent-<short sha>`. `scripts/switch-agent-image.ts` does it.

1. Run `bun scripts/switch-agent-image.ts agent-<short sha>` on the machine that runs the daemon. It
   refuses an image the host lacks, pins the image so impd never evicts it (also when the config
   already names it), copies the config to `config.json.bak-<UTC stamp>-pre-<image>`, then sets
   `targets.cloud.image` and `targets.cloud.guestATC` and changes nothing else. A second argument
   names another config file.
2. Restart the daemon when no session needs it, with the command the script prints,
   `atc daemon restart`. It restarts the daemon through its systemd unit and restores the fleet;
   `--dry-run` first lists the sessions a restart interrupts. The script never restarts it. The
   daemon reads its targets at startup only, so the change reaches the next spawn after the restart.
3. Spawn a session on `cloud`, and check that its imp runs the image: `impz ls` shows the image of
   each imp.

To follow the newest passing image again, set the image back to `agent` and restart the daemon.

A change of image reaches new imps only. An imp keeps the image it was created from.

## A new atc release

The [release check](./release-check.md) opens the `release-check/atc` pull request for each new atc
release. It pins the release everywhere cloud runs atc. In the agent image, it changes only
`ARG ATC_VERSION` and `ARG ATC_SHA256`, and takes the sum of `atc-linux-x64` from the release's
SHA256SUMS. To pin a release by hand, run the manual pin from a clean checkout of `main`:

```sh
bun scripts/release/run-release-pin.ts atc "$VERSION"
```

After the pin merges, roll the release out in the order that
[Roll out an atc release](#roll-out-an-atc-release) gives.

## Roll out an atc release

The daemon copies its own binary into an imp whose image ships another atc, before the imp's first
session starts, so a fleet of such imps waits on one upload per imp. A new imp on an image that
ships the daemon's release skips the copy. So switch the `cloud` target to the image that ships a
release before the daemon runs that release. The daemon reads its targets at startup only, so one
restart brings the new release and the new image together. The `geoffcloud` target needs no edit,
because it boots `agent`, as [its section](#the-geoffcloud-target-follows-agent) describes. Switch
the host to the new daemon after the alias moves to the image that ships the release.

An imp that exists at the restart keeps the image it was created from, and takes the upload at its
next wake. Restart the daemon when few imps are live, so few wakes pay for it.

Run these steps on the machine that runs the daemon, after the pin pull request merges. `$VERSION`
is the release, such as `4.5.0`.

1. Wait for the host to build and check the image of the pin's commit, as
   [The host's build](#the-hosts-build) describes:

   ```bash
   ssh root@geoffcloud journalctl -u agent-image-build --since -2h | grep 'check passed'
   ```

   Expect `agent-image-build: agent-<short sha> <digest> check passed`, where `<short sha>` is the
   pin's commit on `main`. Record that line on the pin pull request.

2. Check that the image's commit pins the release:

   ```bash
   git fetch origin main
   git show <short sha>:images/agent/Dockerfile | grep '^ARG ATC_VERSION='
   ```

   Expect `ARG ATC_VERSION=$VERSION`. The image check proves that the image's atc answers with the
   version its Dockerfile pins, so this line proves the image ships the release.

3. Check that the `cloud` target's image is `agent`, and that `impz image ls` shows `agent` on
   `agent-<short sha>`. Leave the daemon running. To pin the target to this image instead, run
   `bun scripts/switch-agent-image.ts agent-<short sha>`, which prints `atc daemon restart`. Wait
   for step 4 to run it.

4. Install the release binary over the one the daemon's systemd unit starts, then restart the
   daemon:

   ```bash
   bin="$(command -v atc)"
   gh release download "@zgeoff/atc@$VERSION" -R zgeoff/atc -p atc-linux-x64 -p SHA256SUMS -D "/tmp/atc-$VERSION"
   (cd "/tmp/atc-$VERSION" && grep ' atc-linux-x64$' SHA256SUMS | sha256sum -c -) \
     && install -m 0755 "/tmp/atc-$VERSION/atc-linux-x64" "$bin.new" && mv "$bin.new" "$bin"
   "$bin" --version
   ```

   A failed sum check stops the install. Expect `$VERSION` from the last command, and stop when it
   prints another version, because a restart then runs the old release against the new image. The
   `mv` replaces the binary in one rename, so the running daemon keeps its open file. atc's install
   script installs the newest release, which may not be the one the image pins, so this step
   downloads `$VERSION` by name.

   Restart the daemon when the dry run lists no session that needs it:

   ```bash
   atc daemon restart --dry-run
   atc daemon restart
   ```

5. Spawn a session on `cloud`, so the daemon creates a new imp, and read the daemon's journal:

   ```bash
   journalctl --user -u atc-daemon --since -10min | grep 'runs hooks through'
   ```

   Expect `runs hooks through the image's atc $VERSION at /usr/local/bin/atc` for the new imp. When
   the new imp logs `runs hooks through the daemon's atc $VERSION, copied to /tmp/atc/bin/atc`, the
   target's image ships another atc: go back to step 2. An imp that existed before the restart logs
   that copy line too, as expected.

## A new boxxy CLI release

The [release check](./release-check.md) opens the `release-check/boxxy-cli` pull request for each
new `@boxxy/cli` release. It writes the version and the sums of `boxxy-linux-x64` and
`boxxy-hook-plugin.tar.gz` from the release's SHA256SUMS. To pin a release by hand, run the manual
pin from a clean checkout of `main`:

```sh
bun scripts/release/run-release-pin.ts boxxy-cli "$VERSION"
```

Only a session that passes `--plugin-dir /opt/boxxy/hook-plugin` runs the plug-in's hooks: atc's
`boxxy` agent entry passes it, and no managed setting names the plug-in. The image check fails when
a file under `/etc/claude-code` names boxxy, and when the plug-in's session-start hook runs without
`BOXXY_URL` and does not refuse. The CLI is a compiled Bun binary, so its version check on a live
imp also shows that it runs on the host's CPU.

## A new noslop release

The [release check](./release-check.md) opens the `release-check/noslop` pull request for each new
`@noslop/cli` release, once npm lists it. It writes the version to `ARG NOSLOP_VERSION` and to
`images/agent/noslop/package.json`, and regenerates that folder's `bun.lock`. The image build fails
when the two versions differ. To pin a release by hand, run the manual pin from a clean checkout of
`main`:

```sh
bun scripts/release/run-release-pin.ts noslop "$VERSION"
```

The build installs the lock with `bun install --frozen-lockfile --ignore-scripts`, so a release that
adds a package with a lifecycle script, such as a native build, installs without it. The image check
runs `noslop --version`, which loads the CLI and its dependencies on the default Bun.

## A new auto-mode release

The [release check](./release-check.md) opens the `release-check/auto-mode` pull request for each
new auto-mode release. It writes the pin from the npm tarball, after it checks the tarball against
npm's integrity hash and the version in its `package.json`. To pin a release by hand, run the manual
pin from a clean checkout of `main`:

```sh
bun scripts/release/run-release-pin.ts auto-mode "$VERSION"
```

The image's gitleaks allowlist (`scripts/agent-image-gitleaks.toml`) names the two files in the
auto-mode tarball that hold its secret-scanner rules, and exempts only the short-lived Bedrock
rule's pattern source in them. The image check on the bump pull request fails when a release moves
those rules or ships another finding, and the bump then waits for a person to review the allowlist
entry.

## Update

1. Change the pins in `images/agent/Dockerfile`. Check each new sum with the command in the comment
   above its pin.
2. Open a PR. CI's `test-agent-image` job runs `bun run test:agent-image` on every change to the
   image or its check; run it locally first to find a failure sooner.
3. After the PR merges, wait for the host's build line in the journal
   ([The host's build](#the-hosts-build)), and record it on the PR.
4. Check that `impz image ls` shows `agent` on the new image. A `cloud` target set to `agent` boots
   it from the next spawn.
5. Keep the image `agent` named before, for a rollback. The next build keeps the newest two passing
   images, so the previous image stays pinned until two newer ones exist. If a build passed its
   check but failed to move the alias, the previous alias target counts as one of the older images
   and a later build can unpin it: read its name from the PR record before then. Remove an older one
   with `impz image rm agent-<short sha>`; imp refuses to remove an image that an imp uses.

## Roll back

This section rolls back the `cloud` target. Roll the `geoffcloud` target back by moving the alias,
as [its section](#the-geoffcloud-target-follows-agent) describes.

A rollback pins the `cloud` target to the image `agent` named before: the `agent-<short sha>` its PR
records, `agent-1` before the first image named for a commit, or `coder` before the first agent
image. For an image without atc, such as `agent-1` or `coder`, also remove `guestATC` from the
target, so the daemon copies its binary in again.

1. Check that the earlier image is still on the host: `impz image ls`.
2. Pin the target to it with `scripts/switch-agent-image.ts`, as in
   [Pin a target to one image](#pin-a-target-to-one-image), and restart the daemon. The next passing
   build moves `agent` but leaves the pinned target where it is.
3. Spawn a session on `cloud`, and check its imp's image with `impz ls`.

Imps created from the new image keep it. Remove them, or let their sessions end, when the image is
at fault.
