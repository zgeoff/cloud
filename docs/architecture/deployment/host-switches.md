# Host switches

The owner switches the NixOS host with `bun run ops:switch-host`. For a live switch, the command builds a commit covered by a successful `Main` run and activates that exact build. It checks that the host and the cluster can still work together, because they can ship changes separately. The command publishes the commit in `deployed/host` after it verifies the running build and its dependencies.

```mermaid
flowchart LR
    Main["Commit covered by Main"] --> Build["NixOS build"]
    Build --> Copy["Build copied to the host"]
    Copy --> Active["Active system"]
    Active --> Verified["Live checks pass"]
    Verified --> Tag["deployed/host on origin"]
```

[Release pins](release-pins.md) explains how release versions enter the commit. [Pulumi applies](pulumi-applies.md) explains how cluster changes ship on their own.

## The checked commit

The command requires `main` to have no tracked edits and match the freshly fetched `origin/main`. It archives the whole commit so the build sees shared inputs outside the NixOS configuration and ignores untracked files and edits made after the check.

For a live switch, the command looks for a recent successful push or scheduled run of `Main` on the commit or an ancestor. An ancestor counts when the diff leaves the declared `nixos-checks` inputs, workflow files and `.github/ci.yml` untouched. Add new check inputs to the CI test selection rules so the workflow runs the checks when those inputs change and the switch knows when to require fresh results. A manual dispatch can select a subset of tests, so it cannot supply coverage. `--build-only` uses the same checkout rules, skips the workflow and compatibility checks, and stops before copying.

## Release compatibility

The atc gateway routes requests for host sessions to the host's atc daemon. Nixie uses impd, the daemon that manages imp guests, for its sandboxes. The switch checks pod images because the workload can name a new image while an old pod still serves requests. It checks before building and again before activating because a rollout can change the answer during the build. It requires a pod image from each service and refuses a release it cannot read or identify.

Each reported gateway image must share the daemon pin's atc major, the protocol boundary. For each reported nixie image, the command looks up the imp client locked by that nixie release and accounts for any extra impd majors it accepts. Keep those checks separate. The gateway and daemon share a release version scheme, while nixie ships a client with its own version.

The command checks secret kinds once because both host pins come from the same snapshot. It reads the secret kinds from the pinned impd and atc releases and requires atc to accept every kind impd can store. An unsupported kind can fail session creation or adoption with `auth_secret_mismatch` even when the protocol versions are compatible.

## The active system

The build must succeed and return a valid Nix store path before the command copies the system and its dependencies. The command runs a dry activation of that copy because the effect depends on what the host is running. It stops if the dry activation fails. A plan that stops or restarts `k3s.service` needs `--allow-k3s-restart` in a window the owner approves, because the single-node cluster can lose nixie while k3s recovers.

In a window to change the huge page pool, `--stop-ordinary-page-imps` stops the running and sleeping guests it finds on ordinary pages before activation reserves the pool. The guests lose their running state and keep their disks. With that flag, a running or sleeping builder on ordinary pages blocks the switch before any guest stops, because the stop command cannot stop builders. [Guest memory](../compute/guest-memory.md) explains which guests can use the pool.

The command sets the system profile to the copied store path, records the commit beside that path for the host's build lag check, then activates the same path in a systemd unit that can continue if SSH drops. Keep the build, plan and activation tied to that path. Once the profile changes, the next boot can pick the new build even if activation fails. The lag check looks up the latest commit recorded for the running path.

## The deployed host tag

The command confirms the running store path and waits for a ready report from nixie's `/health/ready` with every listed part and dependency ready. It requires impd to report zero missing or unreadable boot and restore artifacts. If the system configures a huge page pool, the kernel must reserve at least that many pages. A ready service can still have an unusable artifact or too few pages for a guest to boot. The command reports failed systemd units and nixie advisory failures without failing on their presence.

The command force-updates `deployed/host` on `origin` after those checks pass, so the tag can move backward in Git history. A failed check or tag push can leave the host on the new build with the tag still on the previous commit. Check the running system before using the tag to diagnose a failed switch. The [guest image retention code](guest-images.md) protects agent images named in the tagged configuration and skips unpinning if the initial fetch or read fails.
