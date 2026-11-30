# Serve imps their workspace from a git mirror on the host

- **Status:** draft

A coding session on geoffcloud clones its workspace from GitHub inside a new imp. Over 17 spawns,
the ref lookup and that clone took a median 7.4 s of a 9.4 s spawn. The host runs a mirror service
that keeps a bare mirror of each public GitHub repo a session uses, and serves it to imps over
`git daemon`. The atc daemon asks the service for a clone URL in place of its ref lookup, and falls
back to GitHub whenever the service answers `ok: false`. A prototype on the host did the same work
in about 2.9 s: a host fetch of 0.8 s, a blobless clone of 0.5 s and a checkout of 1.6 s. Once the
owner approves this design, build each part below from it.

For the contract and the daemon's side, including the fallback, see atc's
[clone source design](https://github.com/zgeoff/atc/pull/1453).

```mermaid
flowchart LR
  daemon[atc daemon] -->|"oRPC fetch on a Unix socket"| service[mirror service]
  github[GitHub] -->|"isolated anonymous fetch"| mirrors[(bare mirrors)]
  service --> mirrors
  mirrors -->|"git daemon on imp-host's network"| imp[imp]
  daemon -.->|"on ok: false, clone as today"| github
```

## Parts

| Order | Repo  | Part                                                                                                    |
| ----- | ----- | ------------------------------------------------------------------------------------------------------- |
| 1     | impz  | `IMP_HOST_TCP_PORTS`: imp-host's network setup accepts the listed ports from imps                       |
| 2     | cloud | the mirror service, its `git daemon` unit, its address, the topology constants and `IMP_HOST_TCP_PORTS` |
| 3     | cloud | `cloneMirror` on the geoffcloud atc target                                                              |

- Start part 2 once atc publishes `@atcx/contract` with its `./clone-mirror` subpath, and an impz
  release holds part 1. In part 2, bump the imp pin to that release.
- Part 2 is done when the host runs the service and an imp clones from the mirror. Its switch
  changes imp, so copy impd's database first.
- Start part 3 once atc ships the `cloneMirror` target option. Until it lands, sessions clone from
  GitHub.

## Contracts

### impd's host ports

```sh
IMP_HOST_TCP_PORTS=9418   # comma-separated; empty by default
```

- impz's network setup accepts each listed port from `imp*` interfaces, and drops it on every other
  interface, for IPv4 and IPv6.

### Topology

```json
// packages/topology, constants.json. …existing keys
"gitMirror": {
  "socket": "/run/git-mirror/rpc.sock", // the service's oRPC endpoint
  "address": "169.254.77.1",    // a /32 on imp-host's loopback, which every imp reaches
  "port": 9418,                 // git daemon, on that address
  "dir": "/var/lib/git-mirror"  // the mountpoint of tank/git-mirror
}
```

- Import these values from topology in every reader of them: the service, the `git daemon` unit,
  impd's `IMP_HOST_TCP_PORTS` and the atc target.
- Add a kind to the exposure registry for a port in imp-host's network whose only callers are imps.
  The registry's Nix check matches the ports of that kind's entries against `IMP_HOST_TCP_PORTS`,
  both ways, and the `git daemon` entry against the unit's address and port. The `git daemon` port
  is the kind's first entry. The service's socket gets no entry, because it is no port.

### The service

The service implements `cloneMirrorContract` from `@atcx/contract`, over oRPC's RPC protocol on the
Unix socket in topology.

```ts
// request: { url: 'https://github.com/example-org/widgets', ref: 'main', sha?: '68f947421…' }
// → { ok: true, url: 'git://169.254.77.1:9418/github.com/example-org/widgets.git',
//     sha: '68f947421…', branch: 'main' }
// → { ok: false, reason: 'no mirror yet; cloning in the background' }
```

- `url` in the answer is `git://<address>:<port>/<path>`, where `<path>` is the mirror's path under
  `dir`.

## Constraints

### Which repos the service mirrors

- The URL matches `https://github.com/<owner>/<repo>`, with an optional `.git`, where `<owner>`
  matches `[A-Za-z0-9-]{1,39}` and `<repo>` matches `[A-Za-z0-9._-]{1,100}` and is neither `.` nor
  `..`.
- The mirror's path is `github.com/<owner>/<repo>.git`, in lower case.

### What the service answers

The service resolves the ref by the rules of atc's `resolveRemoteRef`. A ref that is a commit ID
stands for itself and wins over a pinned commit. Otherwise a pinned commit wins over the ref, with
`branch: null` when the ref is gone. A URL that differs only in case names the same mirror.

| Case                                                              | Answer                                                                                 |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| the URL fails the pattern                                         | `ok: false`                                                                            |
| the repo has no mirror yet                                        | `ok: false`, and a background clone starts, unless the upkeep rules below hold it back |
| the fetch, with any wait for another fetch, passes 8 s            | `ok: false`, and the fetch runs on to its end                                          |
| the fetch fails with a missing repo, an auth demand or a redirect | `ok: false`, and the service removes the mirror                                        |
| the fetch fails any other way, such as a network error or a 5xx   | `ok: false`                                                                            |
| the mirror lacks the pinned commit, or the commit the ref names   | `ok: false`                                                                            |
| the ref is missing and the request pins no commit                 | `ok: false`                                                                            |
| the fetch succeeds and the mirror holds the commit                | `ok: true`                                                                             |

- The service answers within 8 s, inside the atc client's 10 s.
- The service logs each `ok: false` reason with the repo's path. Each reason is fixed text, plus the
  repo's path at most.
- The service writes node exporter textfile metrics for its answers by outcome and for the total
  size of `dir`.

### The host fetch

- Every fetch and clone runs with an allowlisted environment: `PATH`, an empty temporary `HOME`,
  `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_TERMINAL_PROMPT=0`. The service
  passes `-c credential.helper= -c core.askPass= -c core.hooksPath=/dev/null` and `--template=`, and
  allows the https protocol alone, with `http.followRedirects=false`. A repo that needs auth fails,
  so a mirror never holds a repo that an imp couldn't fetch anonymously.
- The mirror holds `refs/heads/*` and `refs/tags/*` alone, and each fetch prunes refs the upstream
  deleted.
- The service runs every git command with an argument list, never through a shell. It passes `ref`
  and `sha` only after the checks of atc's `resolveRemoteRef` and `COMMIT_ID_PATTERN`, and never
  inside a refspec or as an option.
- One fetch runs per mirror at a time. A request that finds a fetch running waits for it and uses
  its result.
- `git daemon` may serve a mirror while a fetch writes into it, because git writes the objects
  before it moves a ref.

### The mirror's upkeep

- A background clone makes a bare repo in a staging directory under `dir`, sets the fetch refspecs,
  and fetches. When the fetch succeeds, the service renames the repo into place, then writes
  `git-daemon-export-ok` into it. The service removes leftover staging directories at startup.
- One background clone runs at a time, for up to 10 minutes. When a clone, or a later fetch, takes a
  mirror past 2 GiB, the service removes the mirror and skips that repo for 7 days.
- The service starts no background clone while the mirrors under `dir` total 10 GiB or more, and
  logs each clone it skips.
- The mirror keeps no reflog. Under the mirror's lock, the service removes an object no sooner than
  1 hour, and no later than 24 hours, after a fetch makes it unreachable. A `git daemon` read that
  started before the fetch has that hour to finish.
- Every 30 minutes, the service checks each mirror's repo with an isolated anonymous
  `git ls-remote`, and removes the mirror when the repo is missing, demands auth or redirects. It
  writes the time of each passing check into a file inside the mirror's directory, which
  `git daemon` can read and never serves.
- The service records the GitHub repo ID from GitHub's anonymous API when it clones a mirror, and
  checks it once a day. It removes the mirror when the ID differs, so a new repo at a moved repo's
  old path never inherits the old repo's objects.
- The service removes a mirror that no request has used for 30 days, under the mirror's lock.
- The service sets `uploadpack.allowFilter=true` on each mirror. No mirror holds
  `objects/info/alternates`, and nothing under `dir` is a symlink.
- The service keeps its own state, such as each mirror's last use and the skipped repos, outside
  `dir`.
- `dir` is the ZFS dataset `tank/git-mirror`, unencrypted, with a 12 GiB quota. It stays out of
  every backup, and Onidel never snapshots `tank`: the service refetches what it loses.

### The servers

- The service's oRPC endpoint is the Unix socket in topology, in a directory that only the service's
  user and the atc daemon's group can enter. No other process can bind the socket or connect to it.
  Imps reach only imp-host's network.
- The service runs as its own user, the only one with write access to `dir`. Its sandbox grants
  write access to only `dir`, its state and its socket's directory, with no capabilities and no new
  privileges. The visibility and repo ID checks and the cleanup run in the same sandbox. The service
  writes directories with mode 0755 and files readable by all, so the `git daemon` user can read
  them.
- `git daemon` listens on the topology address alone, serves `dir` as its base path, serves only a
  directory that holds `git-daemon-export-ok`, and enables neither `receive-pack` nor
  `upload-archive`.
- `git daemon` runs as a user with no write access to `dir`, in a sandbox that mounts `dir`
  read-only and hides all other host data. It trusts `dir` through `safe.directory`, and holds no
  capabilities.
- `git daemon` runs an access hook that refuses a mirror whose last passing check is more than 1
  hour old, so a repo that goes private stops being served within the hour even when the service is
  down.
- The `git daemon` unit adds the address to imp-host's loopback in a privileged step before the
  daemon starts, and restarts whenever imp-host's container does.
- `IMP_HOST_TCP_PORTS` lists only ports that a service on imp-host's network holds, each with an
  entry in the exposure registry. Today the `git daemon` port is the only one.

## Decisions

- **The mirror lives on the host, outside impd and atc.** impd stays unaware of git, and atc keeps
  only the contract and its client. The storage, the upkeep and the server belong to the host that
  runs the imps.
- **One fixed address on imp-host's loopback.** Each imp has its own gateway, so a URL built on a
  gateway would differ per imp, and imps have no shared name for the host. In a test, an imp cloned
  from a listener on a /32 on imp-host's loopback in 142 ms.
- **`git://` on imp-host's network, with no auth.** The isolated anonymous fetch and the visibility
  check keep each mirror to a repo that is public, so an imp learns nothing it couldn't fetch from
  GitHub. The owner accepts these risks:
  - a repo that goes private stays readable for up to 1 hour, and a clone already under way
    finishes;
  - a repo that moves, and whose old path a new public repo takes, stays readable for up to 1 day;
  - the objects of a pruned ref stay for up to 24 hours, and each was public when the service
    fetched it;
  - while `git daemon` is down, another process on imp-host's network that listens on its port is
    reachable from imps;
  - every imp reaches the `git daemon` port, image builders and nixie's imps included.
- **impd opens a list of host ports.** impd stays unaware of git, and the next host service needs no
  impd change.

## Builder decides

- Where the service's code lives in this repo, and how Nix packages it.
- How the `git daemon` unit enters imp-host's network: a container that shares it, or a unit that
  enters its namespace.
- How the service measures a mirror's size, and how it keeps to the bounds on removing unreachable
  objects.
- The names of internal functions, files and users, and the wording of each log line.

## Out of scope

- Private repos, and repos on a host other than github.com. atc clones them from GitHub as it does
  today.
- The auth-binding step of a spawn.
