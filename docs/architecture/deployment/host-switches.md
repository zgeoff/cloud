# Host switches

The `Main` workflow switches the NixOS host before it applies a change that touches a host input,
and the owner switches it by hand with `bun run ops:switch-host` when the workflow's switch holds.
The workflow then switches [the home server](#the-home-server) the same way. Both build the commit
and activate that exact build. The host and the cluster can ship changes separately, and a switch
doesn't compare their releases. Either one moves `deployed/host` to the commit after it verifies the
running build and its dependencies. See [the unattended switch](#the-unattended-switch). The
sections up to [the home server](#the-home-server) describe the switch of geoffcloud, the OVH host,
and that section gives what differs on the other.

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
broken. With `--build-only`, the command applies the same checkout rules and stops before copying.

## Release compatibility

The atc gateway routes requests for host sessions to the host's atc daemon. Nixie uses impd, the
daemon that manages imp guests, for its sandboxes. A switch compares neither the gateway nor nixie
with the releases the new build runs, so a mismatch shows only after the activation:

- When nixie doesn't accept the commit's impd major, nixie reports itself not ready. The
  [checks after the activation](#the-checks-and-the-rollback) fail. The switch rolls back when those
  checks passed before it.
- When the gateway runs another atc major than the daemon pin, every gateway call to that daemon
  fails, and the error names the side to upgrade. No check after the activation calls the gateway,
  so the switch doesn't roll back.
- When impd stores a secret kind that the atc daemon pin doesn't accept, atc refuses a session that
  needs it, with an error such as `auth_secret_mismatch`. The switch doesn't roll back.

## The active system

The command copies the system and its dependencies only after the build succeeds and returns a valid
Nix store path. An activation can stop or restart `k3s.service`, and neither the owner's switch nor
the unattended one warns first. The single-node cluster can lose nixie for minutes while k3s
recovers.

During a window to change the huge page pool, pass `--stop-ordinary-page-imps` to stop the running
and sleeping guests that the command finds on ordinary pages before activation reserves the pool.
The guests lose their running state and keep their disks. With that flag, the switch aborts before
stopping any guest if it finds a running or sleeping builder on ordinary pages, because the stop
command cannot stop builders. See [Guest memory](../compute/guest-memory.md) for which guests can
use the pool.

The command takes the host's switch lock, sets the system profile to the copied store path and
records the commit beside that path for the host's build lag check. It then activates the same path
in a systemd unit that can continue if SSH drops. The lock refuses a second switch while one runs.
Keep the build, copy and activation tied to that path. Once the profile changes, the host can boot
into the new build even if activation fails. The lag check looks up the latest commit recorded for
the running path.

## The checks and the rollback

Before the activation and again after it, the command runs the same health checks:

- nixie's `/health/ready` reports every listed part and dependency ready;
- impd reports zero missing or unreadable boot and restore artifacts;
- when the system configures a huge page pool, the kernel reserved at least that many pages;
- impd starts a throwaway imp, runs a command in it and removes it.

A ready service can still have an unusable artifact, too few pages for a guest to boot or an impd
that starts no guest, so all four must pass. The command also prints the failed systemd units,
without failing the switch on them.

When the activation fails, or the checks after it fail, and the checks passed before the switch, the
command rolls the host back. It first puts back
[the atc daemon's database](../data/backup-and-recovery.md#the-atc-daemons-database) if the failed
system's atc migrated it. When the switch copied impd's database and the failed system's impd
migrated it, the rollback also puts
[that copy](../data/backup-and-recovery.md#imp-disks-and-the-impd-database) back. It then activates
the system the host ran before, under the same lock, and records the commit of that system again.
Then it runs the checks once more, and fails. Its last line holds the reason for the failure, a
semicolon, and one of these outcomes:

- `rolled back to <commit>, which passes the checks`;
- `rolled back to <commit>, which still fails the checks`;
- `the rollback to <commit> failed with exit <status>`.

`<commit>` is the short commit that `deployed/host` held, or `the previous system` when the tag held
none. When the checks failed before the switch too, the command rolls nothing back, because the
switch may be the fix. The outcome is then `no rollback, the checks failed before the switch too`.
In a `Main` run, the last line also goes to the job's summary. When the lock refuses a switch,
nothing has changed, so the command rolls nothing back.

## The deployed host tag

After the checks pass, the owner's command moves `deployed/host` on `origin`. After an unattended
switch, the `switch-host` job moves it, as [The tag](#the-tag) says. A failed switch leaves the tag
where it was. A failed tag push leaves the host on the new build while the tag still points to the
previous commit, so check the running system before using the tag to diagnose a failed switch. The
[guest image retention code](guest-images.md) protects agent images named in the tagged
configuration and skips unpinning if the initial fetch or read fails.

## The unattended switch

The `switch-host` job of the `Main` push run switches the host to the commit the run tested, then
the `release` job applies Pulumi. A change that adds a nixie model profile and its gateway route
ships as one pull request this way, with no step from the owner.

```mermaid
flowchart TD
    Push["Checked push to main"] --> Decide{"Host input changed since deployed/host?"}
    Decide -->|No| Skip["Skip the switch"]
    Decide -->|Yes| Build["Build and copy"]
    Build --> Hold{"Boot, access or disk change, or impd upgrade on a failing host?"}
    Hold -->|Yes| Held["Hold, alert, skip the apply"]
    Hold -->|No| Lock["Activate under the host lock"]
    Lock --> Checks{"Checks pass?"}
    Checks -->|No| Back["Roll back, alert, skip the apply"]
    Checks -->|Yes| Tag["Move deployed/host"]
    Tag --> Release["release job applies"]
```

The job runs in its own GitHub environment, `host-switch`, so its OpenID Connect token has a subject
that only the two switch jobs' tokens match. Each joins the tailnet as `tag:cloud-host-switch`, the
only tag the tailnet policy lets SSH to the host, and only as root. The job runs only the switch,
from the pinned Nix image and the flake lock, and no code it fetches at run time. The nixie doctor
and every other check stay in `release`, whose runner has no SSH access.

### What decides a switch

A commit that touches a host input needs a switch. The host inputs are the paths in
`scripts/host-inputs.txt`: the flake, the files it reads outside `nixos/`, and the files the drift
check copies. A test fails when the flake reads a path that the list lacks, and when a listed path
is no input of the `nixos-checks` job in `.github/ci.yml`. The job compares the commit the run
tested with the commit that `deployed/host` holds. It does nothing when the tag already holds the
commit. It fails when the tag is no ancestor of the commit, because the owner must say what the host
runs. A held or failed switch fails the job, and GitHub skips `release`.

### What holds a switch

The unattended switch holds only what no agent can put right: lost data, or a host that no agent can
reach. Everything else goes ahead, and the rollback undoes a switch that breaks the host. A held
switch exits with status 3 and prints why. It leaves the system profile untouched, so the host keeps
running its current system. The job fails and alerts, and GitHub skips the `release` job.

`deployed/host` stays behind, so each later push runs the checks again over every commit from the
tag to its own revision. When those commits cause the hold, such as with a new disk layout or a new
kernel, every later push holds until the owner switches the host by hand. A hold on the host's
state, such as no SSH access, clears on the first push after the owner fixes that state. The switch
holds when:

- the commits since the host's commit touch the disk layout or the ZFS datasets, which the owner
  approves first;
- the new system differs from the running one in kernel, initrd, kernel parameters, boot loader
  installer, mount table or mount units, any of which can stop the host booting;
- the new system changes the sshd configuration, the Tailscale settings or the nftables rules, any
  of which can cut off access to the host. The switch compares a hash of each such file and unit on
  both systems, with `scripts/host/read-system-manifest.sh`, and holds when it cannot read one;
- the switch moves the imp pin and the host already fails a health check. Without a rollback, a
  newer impd's migration would stay.

An imp upgrade on a healthy host goes ahead, because the switch copies impd's database first and
[a rollback](#the-checks-and-the-rollback) can put that copy back.

The switch neither holds nor warns on a release mismatch, a k3s restart or a huge page pool change.
When one of them leaves nixie not ready or the pool short, the checks after the switch fail, and the
rollback runs if those checks passed before the switch. A gateway of another atc major fails no
check, so nothing rolls back.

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

## The home server

The `switch-home` job switches `geoffcloud-home` after `switch-host`, with the same scripts, the
same `host-switch` environment and the same tailnet tag. Each script reads `SWITCH_TARGET`, and
[`scripts/switch-target.sh`](../../../scripts/switch-target.sh) holds what differs between the two
servers. An operator switches it by hand with `bun run ops:switch-home`, as
[Run the home server](../../runbooks/home-server.md#switch-by-hand) says.

The server differs from geoffcloud in these ways:

- Its tag is `deployed/home`, and its inputs are `scripts/home-inputs.txt`. With no `deployed/home`
  tag the job switches nothing and passes.
- A change to its disk layout or pool script holds the switch. So do the boot, access and imp
  upgrade cases in [What holds a switch](#what-holds-a-switch).
- It runs no k3s and no nixie. Its checks are impd's artifacts, the huge page pool, a throwaway imp
  on the `agent` image, and an `atc-daemon.service` that is active and listens on its port.
- The switch refuses to activate while `/boot` or `/boot-fallback` is not mounted, because the
  activation would write the boot files to the system pool and the server would restart into its old
  system.
- After an activation, the switch waits for impd to answer, as
  [`scripts/wait-for-impd.sh`](../../../scripts/wait-for-impd.sh) says. It then compacts memory and
  reserves the rest of a short huge page pool.
- It has no host alert unit, so the job's own alert is the only one.
- A server that is off fails the job, on each push that changes one of its inputs.

The `release` job doesn't wait for `switch-home`, because Pulumi applies nothing to the server, so a
fault there holds no apply. The switch doesn't wait for running agent turns either. A change that
restarts imp-host cuts them off, and the owner accepts that. Releases don't wait for agents.
