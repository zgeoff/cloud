# Host switches

The owner switches the NixOS host with `bun run ops:switch-host`. The command builds the commit at
the head of `main` and activates that exact build. The host and the cluster can ship changes
separately, so the command checks that they can still work together, and warns when they can't. The
command publishes the commit in `deployed/host` after it verifies the running build and its
dependencies.

```mermaid
flowchart LR
    Main["Commit at the head of main"] --> Build["NixOS build"]
    Build --> Copy["Build copied to the host"]
    Copy --> Active["Active system"]
    Active --> Verified["Live checks pass"]
    Verified --> Tag["deployed/host on origin"]
```

See [Release pins](release-pins.md) for how release versions enter the commit and
[Pulumi applies](pulumi-applies.md) for how cluster changes ship separately.

## The commit it switches

Run the command from `main` with no tracked edits. The branch must match the freshly fetched
`origin/main`. The command builds from an archive of the whole commit, which includes shared inputs
outside the NixOS configuration. The build ignores untracked files and edits made after the checkout
check.

The command doesn't read the result of the `nixos-checks` job, so it can switch a commit whose NixOS
checks failed or never ran. The checks after the activation fail a switch that leaves the host
broken. With `--build-only`, the command applies the same checkout rules, skips the compatibility
checks, and stops before copying.

## Release compatibility

The atc gateway routes requests for host sessions to the host's atc daemon. Nixie uses impd, the
daemon that manages imp guests, for its sandboxes. The command checks pod images because an old pod
can still serve requests after the workload specifies a new image. It checks before building and
again before activating because a rollout can change which images are running. When a check finds a
mismatch, finds no pod, or can't read or identify a release, the command prints a warning that ends
"switching anyway" and goes on. A switch past a real mismatch leaves the gateway or nixie unable to
reach the host until the cluster catches up. When a lookup fails, such as on a GitHub API error, you
can't tell from its warning whether the releases match.

For each reported gateway image, the atc major version must match the pinned daemon's atc major
version, which defines the protocol boundary. For each reported nixie image, the command looks up
the imp client pinned by that nixie release and accounts for any extra impd major versions the
release accepts. Keep those checks separate because the gateway and daemon share a release version
scheme and nixie ships a client with its own version.

The command checks secret kinds once because both host pins come from the same snapshot. It reads
the secret kinds from the pinned impd and atc releases and warns when atc doesn't accept every kind
impd can store. Creating or adopting a session with an unsupported kind can fail with
`auth_secret_mismatch` even when the protocol versions are compatible.

## The active system

The build must succeed and return a valid Nix store path before the command copies the system and
its dependencies. The command runs a dry activation of that copy because the effect depends on what
the host is running. When the plan stops or restarts `k3s.service`, or the dry activation fails, the
command warns and activates anyway. The single-node cluster can lose nixie for minutes while k3s
recovers.

During a window to change the huge page pool, pass `--stop-ordinary-page-imps` to stop the running
and sleeping guests that the command finds on ordinary pages before activation reserves the pool.
The guests lose their running state and keep their disks. With that flag, the switch aborts before
stopping any guest if it finds a running or sleeping builder on ordinary pages, because the stop
command cannot stop builders. See [Guest memory](../compute/guest-memory.md) for which guests can
use the pool.

The command sets the system profile to the copied store path and records the commit beside that path
for the host's build lag check. It then activates the same path in a systemd unit that can continue
if SSH drops. Keep the build, plan and activation tied to that path. Once the profile changes, the
host can boot into the new build even if activation fails. The lag check looks up the latest commit
recorded for the running path.

## The deployed host tag

The command confirms the running store path and waits for nixie's `/health/ready` to report every
listed part and dependency ready. A ready service can still have an unusable artifact or too few
pages for a guest to boot. The command requires impd to report zero missing or unreadable boot and
restore artifacts. If the system configures a huge page pool, the kernel must reserve at least that
many pages. The command reports failed systemd units and nixie advisory failures and can still
complete when it finds them.

After those checks pass, the command force-updates `deployed/host` on `origin` so the tag can move
backward in Git history. If a check or the tag push fails, the host can run the new build while the
tag still points to the previous commit. Check the running system before using the tag to diagnose a
failed switch. The [guest image retention code](guest-images.md) protects agent images named in the
tagged configuration and skips unpinning if the initial fetch or read fails.
