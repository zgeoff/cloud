# Host switches

The `Main` workflow switches the NixOS host before it applies a change that touches a host input,
and the owner switches it by hand with `bun run ops:switch-host` when the workflow's switch holds.
Both build the commit and activate that exact build. The host and the cluster can ship changes
separately, so the switch checks that they can still work together. The owner's command warns when
they can't, and the workflow's switch holds. Either one moves `deployed/host` to the commit after it
verifies the running build and its dependencies. See
[the unattended switch](#the-unattended-switch).

```mermaid
flowchart LR
    Main["Commit on main"] --> Build["NixOS build"]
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
owner's command warns and activates anyway, and the unattended switch holds. The single-node cluster
can lose nixie for minutes while k3s recovers.

During a window to change the huge page pool, pass `--stop-ordinary-page-imps` to stop the running
and sleeping guests that the command finds on ordinary pages before activation reserves the pool.
The guests lose their running state and keep their disks. With that flag, the switch aborts before
stopping any guest if it finds a running or sleeping builder on ordinary pages, because the stop
command cannot stop builders. See [Guest memory](../compute/guest-memory.md) for which guests can
use the pool.

The command takes the host's switch lock, sets the system profile to the copied store path and
records the commit beside that path for the host's build lag check. It then activates the same path
in a systemd unit that can continue if SSH drops. The lock refuses a second switch while one runs.
Keep the build, plan and activation tied to that path. Once the profile changes, the host can boot
into the new build even if activation fails. The lag check looks up the latest commit recorded for
the running path.

## The deployed host tag

The command confirms the running store path and waits for nixie's `/health/ready` to report every
listed part and dependency ready. A ready service can still have an unusable artifact or too few
pages for a guest to boot. The command requires impd to report zero missing or unreadable boot and
restore artifacts. If the system configures a huge page pool, the kernel must reserve at least that
many pages. The command reports failed systemd units and nixie advisory failures and can still
complete when it finds them.

After those checks pass, the owner's command moves `deployed/host` on `origin`. After an unattended
switch, the `switch-host` job moves it, as [The tag](#the-tag) says. The push can move the tag
backward in Git history. If a check or the tag push fails, the host can run the new build while the
tag still points to the previous commit. Check the running system before using the tag to diagnose a
failed switch. The [guest image retention code](guest-images.md) protects agent images named in the
tagged configuration and skips unpinning if the initial fetch or read fails.

## The unattended switch

The `switch-host` job of the `Main` push run switches the host to the commit the run tested, then
the `release` job applies Pulumi. A change that adds a nixie model profile and its gateway route
ships as one pull request this way, with no step from the owner.

```mermaid
flowchart TD
    Push["Checked push to main"] --> Decide{"Host input after deployed/host?"}
    Decide -->|No| Skip["Skip the switch"]
    Decide -->|Yes| Build["Build, copy, dry-activate"]
    Build --> Hold{"Anything for the owner?"}
    Hold -->|Yes| Held["Hold: stop, alert, no apply"]
    Hold -->|No| Lock["Activate under the host lock"]
    Lock --> Tag["Move deployed/host"]
    Tag --> Release["release job applies"]
```

The job runs in its own GitHub environment, `host-switch`, so its OpenID Connect token has a subject
that no other job's token matches. It joins the tailnet as `tag:cloud-host-switch`, the only tag the
tailnet policy lets SSH to the host, and only as root. Until the owner sets up this host-switch
identity, the job switches nothing and says so in its summary, and `release` applies without waiting
for a host switch. The job runs only the switch, from the pinned Nix image and the flake lock, and
no code it fetches at run time. The nixie doctor and every other check stay in `release`, whose
runner has no SSH access.

### What decides a switch

A commit that touches a host input needs a switch. The host inputs are the paths in
`scripts/host-inputs.txt`: the flake, the files it reads outside `nixos/`, and the files the drift
check copies. A test fails when the flake reads a path that the list lacks, and when a listed path
is no input of the `nixos-checks` job in `.github/ci.yml`. The job compares the commit the run
tested with the commit that `deployed/host` holds. It does nothing when the tag already holds the
commit. It fails when the tag is no ancestor of the commit, because the owner must say what the host
runs. A held or failed switch fails the job, and GitHub skips `release`. Once the identity is set
up, `release` also checks the host itself before the apply, and holds when the host lacks a host
input of the commit, so an apply never runs against an older host than the commit needs.

### What holds a switch

A held switch exits with status 3 and prints why. It leaves the system profile untouched, so the
host keeps running its current system. The job fails and alerts, and GitHub skips the `release` job.
`deployed/host` stays behind, so each later push runs the checks again over every commit from the
tag to its own revision. A hold on what those commits change, such as a moved imp pin or a new
kernel, holds every later push until the owner switches the host by hand. A hold on the host's
state, such as too little free space or no SSH access, clears on the first push after the owner
fixes that state. The switch holds when:

- the commits since the host's commit move the imp pin, which needs
  [a copy of impd's database](../../runbooks/host-switches.md#prepare-and-switch), or touch the disk
  layout or the ZFS datasets, which need a disk snapshot;
- the host has no `switch-geoffcloud-alert` unit loaded, or no readable credentials file at the path
  the unit's `ConditionPathExists` names, so a failed activation could not alert from the host;
- a compatibility check warns or cannot read what it compares: the atc major, the nixie impd major,
  the atc secret kinds;
- the host's root file system has less free space than the closure and a margin for the boot files
  and the journal, or `/boot` has less free space than its floor or is not mounted, which the switch
  checks before the copy. The boot loader writes `/boot` after the profile moves, so a full `/boot`
  would fail the switch halfway;
- the dry activation cannot be read, or would stop, restart or reload a unit outside an allowlist in
  `scripts/check-switch-plan.sh`, or would restart systemd or stop a swap device. The list holds
  only the model gateway, whose restart ends the replies in progress and leaves the client to retry
  them. k3s and its mounts, sshd, tailscaled, the firewall and impd are outside it. The check also
  holds on a line it does not know, and on output that does not end with the marker line its caller
  adds once the dry activation exits 0;
- the new system differs from the running one in kernel, initrd, kernel parameters, huge page pool,
  boot loader installer, mount table or mount units, which need a reboot, a snapshot or a guest stop
  plan;
- the new system's activation script differs other than in store paths;
- the new system changes the sshd configuration, the Tailscale settings or the nftables rules, even
  when no unit restarts, because nftables reloads its rules in place. The switch compares a hash of
  each such file and unit on both systems, and holds when it cannot read one.

### The lock

Every switch activates through `scripts/host/activate-system.sh`, which takes an exclusive lock on
the host and refuses while another switch holds it. Under the lock, each switch compares the commit
that the host records for its running system with the commit that `deployed/host` held when the
switch started. It refuses when they differ, so a switch for an older commit never replaces a newer
one, whether the job or the owner started either. Each switch records its commit on the host under
the lock. The activation runs as a transient unit, so it finishes even when the SSH session or the
runner is lost, and it writes to the host's journal. The session waits for the unit, then prints the
unit's journal and exits with its status. When the unit fails, systemd starts
`switch-geoffcloud-alert.service`, which posts to the drift check's Discord webhook from the host.

### The tag

Once the checks after the activation pass, the job moves `deployed/host` with the deploy tag app's
token, as `release` moves `deployed/prod`. The push leases the tag on the value the job read at the
start, so a manual switch that moved the tag meanwhile keeps its tag, and the job fails with an
alert. The owner's switch leases the tag the same way, on the value it read before its build. When
the tag names a commit that `main` does not hold, the owner's switch refuses before its build,
because a newer `switch-host` run may have moved the tag. Pull `main` and switch again. A runner
lost between the activation and the push leaves the tag behind the running system. The next run's
lock check refuses and alerts, and the owner moves the tag by hand.
